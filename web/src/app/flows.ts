// The six steps of a round, plus reading what a viewer is allowed to read.
import { envelopeFromText, envelopeToText, open, parseEnvelope, seal, toHex } from "@qorechain/qoreseal";
import { fetchKemKey } from "@qorechain/qoreseal/network";
import { verifyMessageWithChain } from "@qorechain/qoresign/network";
import { CHAIN_ID, REST } from "../../../lib/tx.mjs";
import { sealKeys, sealKeysOrNew, type Actor } from "./actors";
import type { Mode, Question } from "./presets";
import { TAG, newRoundId, panelFingerprint, putDoc, scoreCommit, shaHex, type Criterion, type Round } from "./round";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const purpose = (what: "work" | "who" | "unveil" | "score", id: string) => `bus/${what}/${id}`;

export type RoundDraft = { title: string; mode: Mode; brief: string; criteria: Criterion[]; questions: Question[]; panel: string[]; closesAt?: string };

export async function openRound(a: Actor, draft: RoundDraft) {
  const id = newRoundId();
  const sha = await putDoc({ kind: "round", id, organizer: a.address, created: new Date().toISOString(), scoring: "sealed", ...draft });
  const tx = await a.post(id, `${TAG} open ${id} ${sha}`);
  return { id, ...tx };
}

export function bindingMessage(id: string, address: string, kemPub: Uint8Array, at = new Date().toISOString()) {
  return `Blind Until Scored · panel sealing key\nround ${id}\naccount ${address}\nML-KEM-1024 sha256 ${shaHex(kemPub)}\nsigned ${at}`;
}

/** A reviewer binds their sealing key to their account (ML-DSA-87 hybrid signature) and posts it. */
export async function publishKey(a: Actor, R: Round) {
  const keys = sealKeysOrNew(a.address);
  const message = bindingMessage(R.id, a.address, keys.mlkemPublicKey);
  const signature = await a.signText(message);
  const v = await verifyMessageWithChain({ rest: REST, chainId: CHAIN_ID, signer: a.address, data: message, signature, requirePq: true });
  if (!v.possessionProven) throw new Error("the chain didn't confirm the ML-DSA signature");
  const sha = await putDoc({ kind: "key", round: R.id, account: a.address, kemPub: keys.mlkemPublicKey, message, signature });
  return a.post(R.id, `${TAG} key ${R.id} ${sha}`);
}

/** Anyone can check a published key: the message names this key and account, and the chain verifies the signature. */
const keyChecks = new Map<string, Promise<KeyCheck>>();
export type KeyCheck = { ok: boolean; why: string; registry: boolean; type?: string };
export function checkKey(R: Round, addr: string): Promise<KeyCheck> {
  const k = R.keys.get(addr)!;
  if (!keyChecks.has(k.sha)) keyChecks.set(k.sha, (async () => {
    const d = k.doc;
    const expect = bindingMessage(R.id, addr, k.kemPub, "").replace(/signed $/, "signed ");
    if (!String(d.message).startsWith(expect)) return { ok: false, why: "the signed message names a different key, round or account", registry: false };
    let registry = false;
    try { const reg = await fetchKemKey({ rest: REST, address: addr }); registry = !!reg.registered && toHex(reg.publicKey!) === toHex(k.kemPub); } catch { /* registry is a bonus */ }
    try {
      const v = await verifyMessageWithChain({ rest: REST, chainId: CHAIN_ID, signer: addr, data: d.message, signature: d.signature, requirePq: true });
      return { ok: !!v.possessionProven, why: v.possessionProven ? "" : "possession not proven", registry, type: d.signature?.signatureType };
    } catch (e) { return { ok: false, why: String((e as any)?.message ?? e).slice(0, 140), registry }; }
  })());
  return keyChecks.get(k.sha)!;
}

export type Work = Record<string, string>;
export type Who = Record<string, string>;

/** Two envelopes: the work sealed to every panel key; who they are sealed to the applicant alone, with a commitment. */
export async function apply(a: Actor, R: Round, work: Work, who: Who) {
  const panelKeys = R.panel.map((p) => R.keys.get(p)!.kemPub);
  const own = sealKeysOrNew(a.address);
  const whoText = JSON.stringify({ ...who, salt: toHex(crypto.getRandomValues(new Uint8Array(16))) });
  const workEnv = seal({ chainId: CHAIN_ID, purpose: purpose("work", R.id), mode: "mlkem", recipients: panelKeys.map((k) => ({ mlkemPublicKey: k })), plaintext: enc(JSON.stringify(work)) });
  const whoEnv = seal({ chainId: CHAIN_ID, purpose: purpose("who", R.id), mode: "mlkem", recipients: [{ mlkemPublicKey: own.mlkemPublicKey }], plaintext: enc(whoText) });
  const sha = await putDoc({ kind: "apply", round: R.id, candidate: a.address, panelKeys: panelFingerprint(panelKeys), work: envelopeToText(workEnv), who: envelopeToText(whoEnv), commit: shaHex(whoText) });
  return a.post(R.id, `${TAG} apply ${R.id} ${sha}`);
}

/** Public scoring, for rounds opened before sealed scores existed. */
const scorePublic = (a: Actor, R: Round, n: number, values: number[]) => a.post(R.id, `${TAG} score ${R.id} ${n} ${values.join(",")}`);

/**
 * Sealed scoring. The chain gets a commitment; the scores and salt go in an envelope sealed to the reviewer's own
 * key, so they can be recovered from the key backup to reveal after the lock. Nobody, the organizer included,
 * sees a score before then, so reviewers can't anchor on each other.
 */
export async function score(a: Actor, R: Round, n: number, values: number[]) {
  if (!R.sealedScores) return scorePublic(a, R, n, values);
  const own = sealKeys(a.address);
  if (!own) throw new Error("this browser doesn't have your sealing key. Restore your backup first.");
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const box = seal({ chainId: CHAIN_ID, purpose: purpose("score", R.id), mode: "mlkem", recipients: [{ mlkemPublicKey: own.mlkemPublicKey }], plaintext: enc(JSON.stringify({ n, values, salt })) });
  const sha = await putDoc({ kind: "seal", round: R.id, n, reviewer: a.address, commit: scoreCommit(R.id, n, a.address, values, salt), box: envelopeToText(box) });
  return a.post(R.id, `${TAG} seal ${R.id} ${n} ${sha}`);
}

/** Your own sealed score, opened with your key. Only you can read it before the reveal. */
export function readMySeal(R: Round, n: number, viewer: string | null): { values: number[]; salt: string } | null {
  const sl = viewer ? R.candidates.find((x) => x.n === n)?.sealed.get(viewer) : undefined;
  const k = viewer ? sealKeys(viewer) : null;
  if (!sl || !k) return null;
  try {
    const v = JSON.parse(dec(open({ chainId: CHAIN_ID, purpose: purpose("score", R.id), envelope: envelopeFromText(sl.doc.box), keys: k })));
    return scoreCommit(R.id, n, viewer!, v.values, v.salt) === sl.commit ? { values: v.values, salt: v.salt } : null;
  } catch { return null; }
}

/** After the lock: open each of your sealed scores on chain. One transaction per applicant. */
export async function reveal(a: Actor, R: Round) {
  let last: any = null;
  for (const c of R.candidates) {
    const sl = c.sealed.get(a.address);
    if (!sl || sl.reveal) continue;
    const mine = readMySeal(R, c.n, a.address);
    if (!mine) throw new Error(`couldn't open your sealed score for #${c.n}. Restore your sealing-key backup first.`);
    last = await a.post(R.id, `${TAG} reveal ${R.id} ${c.n} ${mine.values.join(",")} ${mine.salt}`);
  }
  return last;
}
export const unrevealed = (R: Round, reviewer: string) => R.candidates.filter((c) => { const s = c.sealed.get(reviewer); return s && !s.reveal; }).length;

/** The organizer closes the reveal and publishes the totals. Identities can open only after this. */
export async function publishResults(a: Actor, R: Round) {
  const seals = R.candidates.flatMap((c) => [...c.sealed.entries()].map(([rev, s]) => ({ candidate: c.n, reviewer: rev, revealed: !!s.reveal })));
  const sha = await putDoc({ kind: "results", round: R.id, lock: R.lock!.hash, seals });
  return a.post(R.id, `${TAG} results ${R.id} ${sha}`);
}
/** "I think I know who this is": on the record, and this reviewer's score for them stops counting. */
export const recuse = (a: Actor, R: Round, n: number) => a.post(R.id, `${TAG} recuse ${R.id} ${n}`);

export async function lock(a: Actor, R: Round) {
  const table = R.sealedScores
    ? R.candidates.flatMap((c) => [...c.sealed.entries()].map(([rev, s]) => ({ candidate: c.n, reviewer: rev, commit: s.commit, tx: s.entry.hash })))
    : R.candidates.flatMap((c) => [...c.scores.entries()].map(([rev, s]) => ({ candidate: c.n, reviewer: rev, values: s.values, tx: s.entry.hash })));
  const recused = R.candidates.flatMap((c) => [...c.recused.entries()].map(([rev, e]) => ({ candidate: c.n, reviewer: rev, tx: e.hash })));
  const sha = await putDoc({ kind: "lock", round: R.id, scores: table, recused });
  return a.post(R.id, `${TAG} lock ${R.id} ${sha}`);
}

/** After the lock: open your own identity envelope and re-seal it to the panel. */
export async function unveil(a: Actor, R: Round, n: number) {
  const c = R.candidates.find((x) => x.n === n)!;
  const own = sealKeys(a.address);
  if (!own) throw new Error("this browser doesn't have the key you applied with. Restore your sealing-key backup first.");
  const whoBytes = open({ chainId: CHAIN_ID, purpose: purpose("who", R.id), envelope: envelopeFromText(c.doc.who), keys: own });
  const env = seal({ chainId: CHAIN_ID, purpose: purpose("unveil", R.id), mode: "mlkem", recipients: R.panel.map((p) => ({ mlkemPublicKey: R.keys.get(p)!.kemPub })), plaintext: whoBytes });
  const sha = await putDoc({ kind: "unveil", round: R.id, n, who: envelopeToText(env) });
  return a.post(R.id, `${TAG} unveil ${R.id} ${n} ${sha}`);
}

// ---------- reading ----------
export const envelopeInfo = (text: string) => {
  const e = envelopeFromText(text);
  return { bytes: e.length, recipients: parseEnvelope(e).entries.length };
};

/** Try to open with the viewer's key. null = sealed to someone else. */
export function readWork(R: Round, n: number, viewer: string | null): Work | null {
  const c = R.candidates.find((x) => x.n === n)!;
  const k = viewer ? sealKeys(viewer) : null;
  if (!k) return null;
  try { return JSON.parse(dec(open({ chainId: CHAIN_ID, purpose: purpose("work", R.id), envelope: envelopeFromText(c.doc.work), keys: k }))); } catch { return null; }
}
export function readWho(R: Round, n: number, viewer: string | null): { who: Who; matches: boolean; via: "unveil" | "own" } | null {
  const c = R.candidates.find((x) => x.n === n)!;
  const k = viewer ? sealKeys(viewer) : null;
  if (!k) return null;
  const tryOpen = (p: string, text: string) => { try { return open({ chainId: CHAIN_ID, purpose: p, envelope: envelopeFromText(text), keys: k }); } catch { return null; } };
  if (c.unveil) {
    const b = tryOpen(purpose("unveil", R.id), c.unveil.doc.who);
    if (b) return { who: JSON.parse(dec(b)), matches: shaHex(b) === c.doc.commit, via: "unveil" };
  }
  if (viewer === c.address) {
    const b = tryOpen(purpose("who", R.id), c.doc.who);
    if (b) return { who: JSON.parse(dec(b)), matches: shaHex(b) === c.doc.commit, via: "own" };
  }
  return null;
}
