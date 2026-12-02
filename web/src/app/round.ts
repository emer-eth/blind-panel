// A round is nothing but transactions to its mailbox address, read back in block order.
//
// Each stage is a 1 uqor send to the round's mailbox with a short memo, `bus1 <kind> <round> ...`. Bigger
// things (sealed envelopes, key bindings) are documents in a content-addressed store; the memo carries their
// SHA-256 and every reader re-hashes what it fetches. Folding the ledger in order gives the round's state and,
// more to the point, the proof of order: block heights say the scores were locked before any identity opened.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { bech32 } from "@scure/base";
import { fromBase64Url, toBase64Url } from "@qorechain/qoreseal";
import { REST } from "../../../lib/tx.mjs";
import { LEGACY_QUESTIONS, MODES, WORDS, type Mode, type Question } from "./presets";

export const TAG = "bus1";
export const APP = "blind-until-scored";
export const shaHex = (s: string | Uint8Array) => bytesToHex(sha256(typeof s === "string" ? utf8ToBytes(s) : s));
export const b64 = toBase64Url, unb64 = fromBase64Url;

/** The round's mailbox: an address nobody holds a key for, derived from the round id. */
export const mailbox = (id: string) => bech32.encode("qor", bech32.toWords(sha256(utf8ToBytes(`${APP}/round/${id}`)).slice(0, 20)));
export const newRoundId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(4)));

// ---------- documents ----------
const docs = new Map<string, any>();
/** JSON with byte arrays kept as { $b: base64url }, so signatures survive the round trip exactly. */
export const pack = (v: any) => JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? { $b: b64(x) } : x));
export const unpack = (t: string) => JSON.parse(t, (_k, x) => (x && typeof x === "object" && typeof x.$b === "string" && Object.keys(x).length === 1 ? unb64(x.$b) : x));

export async function putDoc(doc: any): Promise<string> {
  const text = pack({ app: APP, v: 1, ...doc });
  const sha = shaHex(text);
  const r = await fetch("/api/doc", { method: "POST", headers: { "content-type": "text/plain" }, body: text });
  if (!r.ok) throw new Error(`the document store said ${r.status}: ${(await r.text()).slice(0, 120)}`);
  if ((await r.json()).sha !== sha) throw new Error("the document store hashed it differently");
  docs.set(sha, unpack(text));
  return sha;
}
export async function getDoc(sha: string): Promise<any | null> {
  if (docs.has(sha)) return docs.get(sha);
  const r = await fetch(`/api/doc?sha=${sha}`).catch(() => null);
  if (!r?.ok) return null;
  const text = await r.text();
  if (shaHex(text) !== sha) return null; // the store is untrusted
  const d = unpack(text);
  docs.set(sha, d);
  return d;
}

// ---------- ledger ----------
export type Entry = {
  hash: string; height: number; time: string; sender: string; pq: boolean; memo: string;
  kind: string; args: string[]; ok: boolean; why?: string; note?: string; doc?: any;
};

export async function fetchLedger(id: string): Promise<Entry[]> {
  const box = mailbox(id);
  const q = encodeURIComponent(`transfer.recipient='${box}'`);
  const out: Entry[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await fetch(`${REST}/cosmos/tx/v1beta1/txs?query=${q}&order_by=ORDER_BY_ASC&limit=100&page=${page}`);
    if (!r.ok) throw new Error(`the testnet API said ${r.status}`);
    const j = await r.json();
    const txs = j.tx_responses ?? [];
    for (const t of txs) {
      if (t.code !== 0) continue;
      const body = t.tx?.body ?? {};
      const send = (body.messages ?? []).find((m: any) => m["@type"]?.endsWith("MsgSend") && m.to_address === box);
      if (!send) continue;
      const memo: string = body.memo ?? "";
      const parts = memo.trim().split(/\s+/);
      if (parts[0] !== TAG || parts[2] !== id) continue;
      out.push({
        hash: t.txhash, height: Number(t.height), time: t.timestamp, sender: send.from_address,
        pq: (body.extension_options ?? []).some((o: any) => /PQCHybridSignature/.test(o["@type"] ?? "")),
        memo, kind: parts[1], args: parts.slice(3), ok: false,
      });
    }
    if (txs.length < 100) break;
  }
  return out.sort((a, b) => a.height - b.height);
}

// ---------- fold ----------
export type Criterion = { name: string; weight: number };
export type Candidate = {
  n: number; address: string; entry: Entry; doc: any;
  scores: Map<string, { values: number[]; entry: Entry }>;
  /** Sealed rounds: commitments made before the lock, opened (into `scores`) after it. */
  sealed: Map<string, { commit: string; entry: Entry; doc: any; reveal?: Entry }>;
  /** Reviewers who said they recognised this applicant; their scores for them don't count. */
  recused: Map<string, Entry>;
  unveil?: { entry: Entry; doc: any };
};
export type Round = {
  id: string; mailbox: string; entries: Entry[];
  doc?: any; open?: Entry; organizer?: string; panel: string[]; criteria: Criterion[]; mode: Mode; questions: Question[];
  keys: Map<string, { kemPub: Uint8Array; entry: Entry; doc: any; sha: string }>;
  keysReadyAt?: number; closesAt?: number; candidates: Candidate[]; lock?: Entry; lockDoc?: any;
  /** Sealed scoring: nobody sees a score until the lock. Rounds opened before it existed score in public. */
  sealedScores: boolean; results?: Entry;
  stage: "none" | "panel" | "applications" | "locked" | "results" | "unveiled";
};

/** What a sealed score commits to. The reviewer's address is inside, so nobody can copy another's commitment. */
export const scoreCommit = (id: string, n: number, reviewer: string, values: number[], salt: string) =>
  shaHex(`${TAG}-score|${id}|${n}|${reviewer}|${values.join(",")}|${salt}`);
/** Scores are final (and identities may open) once this is true. */
export const scoresFinal = (R: Round) => (R.sealedScores ? !!R.results : !!R.lock);

export const panelFingerprint = (keys: Uint8Array[]) => shaHex(keys.map((k) => shaHex(k)).join(","));

export async function foldRound(id: string, entries: Entry[]): Promise<Round> {
  const R: Round = { id, mailbox: mailbox(id), entries, panel: [], criteria: [], mode: "hiring", questions: [], keys: new Map(), candidates: [], sealedScores: false, stage: "none" };
  const shaOf = (e: Entry) => (["score", "recuse", "reveal"].includes(e.kind) ? null : e.args[e.kind === "unveil" || e.kind === "seal" ? 1 : 0]);
  await Promise.all(entries.map(async (e) => { const s = shaOf(e); if (s && /^[0-9a-f]{64}$/.test(s)) e.doc = await getDoc(s); }));

  const bad = (e: Entry, why: string) => { e.ok = false; e.why = why; };
  for (const e of entries) {
    e.ok = false; e.why = undefined; e.note = undefined;
    const d = e.doc;
    if (!R.open) {
      if (e.kind !== "open") { bad(e, "before the round was opened"); continue; }
      if (!d || d.kind !== "round" || d.id !== id) { bad(e, "its document is missing or isn't this round"); continue; }
      if (d.organizer !== e.sender) { bad(e, "sent by someone other than the organizer it names"); continue; }
      if (!Array.isArray(d.panel) || !d.panel.length || !Array.isArray(d.criteria) || !d.criteria.length) { bad(e, "no panel or criteria"); continue; }
      R.open = e; R.doc = d; R.organizer = d.organizer; R.panel = d.panel; R.criteria = d.criteria; R.mode = MODES.includes(d.mode) ? d.mode : "hiring";
      R.questions = Array.isArray(d.questions) && d.questions.length ? d.questions : LEGACY_QUESTIONS;
      const close = Date.parse(d.closesAt ?? "");
      if (Number.isFinite(close)) R.closesAt = close;
      R.sealedScores = d.scoring === "sealed";
      e.ok = true; continue;
    }
    const inPanel = R.panel.includes(e.sender);
    switch (e.kind) {
      case "key": {
        if (!inPanel) { bad(e, "not on the panel"); break; }
        if (R.candidates.length) { bad(e, "keys can't change once applications are sealed to them"); break; }
        if (!d || d.kind !== "key" || d.round !== id || d.account !== e.sender || !(d.kemPub instanceof Uint8Array)) { bad(e, "its key document doesn't match"); break; }
        const prev = R.keys.get(e.sender);
        if (prev) prev.entry.note = "replaced by a later key";
        R.keys.set(e.sender, { kemPub: d.kemPub, entry: e, doc: d, sha: e.args[0] });
        e.ok = true;
        if (!R.keysReadyAt && R.panel.every((p) => R.keys.has(p))) R.keysReadyAt = e.height;
        break;
      }
      case "apply": {
        if (!R.keysReadyAt) { bad(e, "the panel hadn't published all its keys yet"); break; }
        if (R.lock) { bad(e, "after the lock"); break; }
        // the block's own timestamp decides, so everyone reading the chain agrees
        if (R.closesAt && Date.parse(e.time) > R.closesAt) { bad(e, "sent after the closing time"); break; }
        if (inPanel || e.sender === R.organizer) { bad(e, "the organizer and panel can't apply"); break; }
        if (R.candidates.some((c) => c.address === e.sender)) { bad(e, "this account already applied"); break; }
        if (!d || d.kind !== "apply" || d.round !== id || d.candidate !== e.sender || !d.work || !d.who || !/^[0-9a-f]{64}$/.test(d.commit ?? "")) { bad(e, "its application document doesn't match"); break; }
        const fp = panelFingerprint(R.panel.map((p) => R.keys.get(p)!.kemPub));
        if (d.panelKeys !== fp) { bad(e, "sealed to a different set of panel keys"); break; }
        R.candidates.push({ n: R.candidates.length + 1, address: e.sender, entry: e, doc: d, scores: new Map(), sealed: new Map(), recused: new Map() });
        e.ok = true; break;
      }
      case "score": {
        if (!inPanel) { bad(e, "not on the panel"); break; }
        if (R.sealedScores) { bad(e, "this round takes sealed scores only"); break; }
        if (R.lock) { bad(e, "after the lock, so it doesn't count"); break; }
        const c = R.candidates.find((x) => String(x.n) === e.args[0]);
        if (!c) { bad(e, "no such candidate yet"); break; }
        const values = (e.args[1] ?? "").split(",").map(Number);
        if (values.length !== R.criteria.length || values.some((v) => !Number.isInteger(v) || v < 1 || v > 10)) { bad(e, "scores must be 1–10 for each criterion"); break; }
        if (c.recused.has(e.sender)) { bad(e, "this reviewer had stepped aside for this applicant"); break; }
        const prev = c.scores.get(e.sender);
        if (prev) prev.entry.note = "replaced by a later score";
        c.scores.set(e.sender, { values, entry: e });
        e.ok = true; break;
      }
      case "seal": {
        if (!R.sealedScores) { bad(e, "this round scores in public"); break; }
        if (!inPanel) { bad(e, "not on the panel"); break; }
        if (R.lock) { bad(e, "after the lock, so it doesn't count"); break; }
        const c = R.candidates.find((x) => String(x.n) === e.args[0]);
        if (!c) { bad(e, "no such candidate yet"); break; }
        if (c.recused.has(e.sender)) { bad(e, "this reviewer had stepped aside for this applicant"); break; }
        if (!d || d.kind !== "seal" || d.round !== id || d.n !== c.n || d.reviewer !== e.sender || !/^[0-9a-f]{64}$/.test(d.commit ?? "")) { bad(e, "its sealed-score document doesn't match"); break; }
        const prev = c.sealed.get(e.sender);
        if (prev) prev.entry.note = "replaced by a later sealed score";
        c.sealed.set(e.sender, { commit: d.commit, entry: e, doc: d });
        e.ok = true; break;
      }
      case "reveal": {
        if (!R.sealedScores) { bad(e, "this round scores in public"); break; }
        if (!R.lock) { bad(e, "before the lock, so it doesn't count"); break; }
        if (R.results) { bad(e, "after the results were published"); break; }
        const c = R.candidates.find((x) => String(x.n) === e.args[0]);
        const sl = c?.sealed.get(e.sender);
        if (!c || !sl) { bad(e, "no sealed score from this reviewer to open"); break; }
        if (sl.reveal) { bad(e, "already revealed"); break; }
        const values = (e.args[1] ?? "").split(",").map(Number), salt = e.args[2] ?? "";
        if (values.length !== R.criteria.length || values.some((v) => !Number.isInteger(v) || v < 1 || v > 10)) { bad(e, "scores must be 1–10 for each criterion"); break; }
        if (scoreCommit(id, c.n, e.sender, values, salt) !== sl.commit) { bad(e, "doesn't match the sealed commitment"); break; }
        sl.reveal = e;
        c.scores.set(e.sender, { values, entry: e });
        e.ok = true; break;
      }
      case "results": {
        if (!R.sealedScores) { bad(e, "this round scores in public"); break; }
        if (e.sender !== R.organizer) { bad(e, "only the organizer can publish results"); break; }
        if (!R.lock) { bad(e, "before the lock"); break; }
        if (R.results) { bad(e, "already published"); break; }
        R.results = e; e.ok = true; break;
      }
      case "recuse": {
        if (!inPanel) { bad(e, "not on the panel"); break; }
        if (R.lock) { bad(e, "after the lock"); break; }
        const c = R.candidates.find((x) => String(x.n) === e.args[0]);
        if (!c) { bad(e, "no such applicant yet"); break; }
        if (c.recused.has(e.sender)) { bad(e, "already stepped aside"); break; }
        const prev = c.scores.get(e.sender);
        if (prev) { prev.entry.note = "withdrawn: the reviewer later said they recognised this applicant"; c.scores.delete(e.sender); }
        const sl = c.sealed.get(e.sender);
        if (sl) { sl.entry.note = "withdrawn: the reviewer later said they recognised this applicant"; c.sealed.delete(e.sender); }
        c.recused.set(e.sender, e);
        e.ok = true; break;
      }
      case "lock": {
        if (e.sender !== R.organizer) { bad(e, "only the organizer can lock"); break; }
        if (R.lock) { bad(e, "already locked"); break; }
        if (!R.candidates.length) { bad(e, "nothing to lock yet"); break; }
        R.lock = e; R.lockDoc = d; e.ok = true; break;
      }
      case "unveil": {
        const c = R.candidates.find((x) => String(x.n) === e.args[0]);
        if (!R.lock) { bad(e, "before the lock, so it doesn't count"); break; }
        if (R.sealedScores && !R.results) { bad(e, "before the results were published, so it doesn't count"); break; }
        if (!c || c.address !== e.sender) { bad(e, "only the candidate can unveil themselves"); break; }
        if (c.unveil) { bad(e, "already unveiled"); break; }
        if (!d || d.kind !== "unveil" || d.round !== id || d.n !== c.n || !d.who) { bad(e, "its document doesn't match"); break; }
        c.unveil = { entry: e, doc: d }; e.ok = true; break;
      }
      case "open": bad(e, "the round is already open"); break;
      default: bad(e, `unknown step "${e.kind}"`);
    }
  }
  R.stage = !R.open ? "none" : !R.keysReadyAt ? "panel" : !R.lock ? "applications" : R.candidates.every((c) => c.unveil) ? "unveiled" : R.results ? "results" : "locked";
  return R;
}

/** Weighted total out of 100 for one reviewer's scores. */
export const weighted = (crit: Criterion[], v: number[]) => crit.reduce((s, c, i) => s + (v[i] / 10) * c.weight, 0);
export function totals(R: Round) {
  return R.candidates.map((c) => {
    const list = [...c.scores.values()].map((s) => weighted(R.criteria, s.values));
    return { n: c.n, total: list.length ? list.reduce((a, b) => a + b, 0) / list.length : null, count: list.length };
  });
}

/** What the chain's block order proves, as plain checks. */
export function orderChecks(R: Round) {
  const scores = R.candidates.flatMap((c) => [...c.scores.values()].map((s) => s.entry.height));
  const unveils = R.candidates.filter((c) => c.unveil).map((c) => c.unveil!.entry.height);
  const firstApply = R.candidates[0]?.entry.height;
  const lastApply = R.candidates.at(-1)?.entry;
  // Submissions end at the closing time, or earlier if the organizer locks first.
  const shut = !!R.closesAt && (Date.now() > R.closesAt || !!R.lock);
  const inTime = R.candidates.every((c) => Date.parse(c.entry.time) <= R.closesAt!);
  const n = R.candidates.length, apps = `${n} submission${n === 1 ? "" : "s"}`, w = WORDS[R.mode];
  const one = w.applicant.toLowerCase(), aOne = `${/^[aeiou]/.test(one) ? "an" : "a"} ${one}`, judge = w.reviewer.toLowerCase();
  const closing = R.closesAt ? [{ ok: shut && inTime, wait: !shut, text: shut ? `All ${apps} sealed before submissions closed${lastApply ? ` (last at block ${lastApply.height})` : ""}` : `Submissions open: ${apps} so far` }] : [];
  return [
    { ok: !!R.keysReadyAt && (!firstApply || R.keysReadyAt < firstApply), wait: !R.keysReadyAt, text: R.keysReadyAt ? `Panel keys bound at block ${R.keysReadyAt}${firstApply ? `, before the first submission at ${firstApply}` : ""}` : "Panel keys not all published yet" },
    ...closing,
    ...(() => {
      const rec = R.candidates.flatMap((c) => [...c.recused.values()]);
      return rec.length ? [{ ok: true, wait: false, text: `${rec.length} ${judge}${rec.length > 1 ? "s" : ""} stepped aside after recognising ${aOne}; ${rec.length > 1 ? "their scores" : "that score"} for them ${rec.length > 1 ? "don't" : "doesn't"} count` }] : [];
    })(),
    ...(R.sealedScores ? sealedChecks(R) : [
      { ok: !!R.lock && scores.every((h) => h < R.lock!.height), wait: !R.lock, text: R.lock ? `All ${scores.length} counted scores signed before the lock at block ${R.lock.height}` : `${scores.length} score${scores.length === 1 ? "" : "s"} signed; not locked yet` },
    ]),
    ...(() => {
      const after = R.sealedScores ? R.results : R.lock;
      return [{ ok: !!after && unveils.length > 0 && unveils.every((h) => h > after.height), wait: !unveils.length, text: unveils.length ? `${unveils.length} of ${R.candidates.length} identities opened, all after ${R.sealedScores ? "the results at block" : "the lock at block"} ${after?.height}` : "No identity opened yet" }];
    })(),
  ];
}

function sealedChecks(R: Round) {
  const seals = R.candidates.flatMap((c) => [...c.sealed.values()]);
  const revealed = seals.filter((s) => s.reveal);
  const out = [{ ok: !!R.lock && seals.every((s) => s.entry.height < R.lock!.height), wait: !R.lock,
    text: R.lock ? `All ${seals.length} scores sealed before the lock at block ${R.lock.height}; nobody could see a score before it` : `${seals.length} score${seals.length === 1 ? "" : "s"} sealed; nobody can see them until the lock` }];
  if (R.lock) out.push({ ok: !!R.results && revealed.length === seals.length, wait: !R.results,
    text: R.results
      ? revealed.length === seals.length ? `All ${seals.length} scores revealed after the lock, each matching its commitment` : `${revealed.length} of ${seals.length} scores revealed; ${seals.length - revealed.length} never opened and ${seals.length - revealed.length === 1 ? "doesn't" : "don't"} count`
      : `${revealed.length} of ${seals.length} scores revealed so far, each matching its commitment` });
  if (R.results) out.push({ ok: true, wait: false, text: `Results published at block ${R.results.height}, before any identity could open` });
  return out;
}
