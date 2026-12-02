import "./style.css";
import {
  backupFile, backupText, cast, onPhase, castMember, castOrNew, connectQorex, friendly, local, prepareCastMember, qorexActor, rehearsalActor, restoreFile, restoreText, sealKeys,
  type Actor, type CastMember,
} from "./actors";
import { apply, checkKey, envelopeInfo, lock, openRound, publishKey, publishResults, readMySeal, readWho, readWork, recuse, reveal, score, unrevealed, unveil, type KeyCheck } from "./flows";
import { toHex } from "@qorechain/qoreseal";
import { findLeaks, redact, words, type Leak } from "./leaks";
import { APPLICANTS, MODES, TEMPLATE, WORDS, type Mode, type Question } from "./presets";
import { fetchLedger, foldRound, orderChecks, scoresFinal, totals, weighted, type Entry, type Round } from "./round";

const EXPLORER = "https://explore.qore.network";

// ---------- state ----------
const S = {
  route: { name: "home", id: "" },
  qorex: "" as string,
  round: null as Round | null,
  roundErr: "",
  ledgerSig: "",
  viewer: "" as string,
  busy: "",
  toast: null as null | { kind: "ok" | "bad"; text: string },
  drafts: {} as Record<string, string>,
  keyChecks: new Map<string, KeyCheck>(),
  seen: new Set<string>(),
  autoplay: false,
  questions: null as Question[] | null,
  leakAck: false,
  confirmRecuse: 0,
  confirmResults: false,
  /** The booth: which applicant is open, whether the ledger drawer is out, scores being changed before the lock. */
  sel: 0,
  drawer: false,
  rescore: new Set<number>(),
  holding: false,
  /** Wallet lifecycle for the action in flight: "wallet" (waiting on QoreX), "pending" (sent, waiting for a block). */
  phase: "" as "" | "wallet" | "pending",
  setup: [] as { text: string; state: "wait" | "busy" | "done" | "fail"; note?: string }[],
};

const $ = (s: string) => document.querySelector(s) as HTMLElement | null;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const short = (a: string) => (a ? `${a.slice(0, 8)}…${a.slice(-5)}` : "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const txLink = (h: string, label = "tx") => `<a class="tx" href="${EXPLORER}/tx/${h}" target="_blank" rel="noreferrer">${label} ↗</a>`;
const clock = (t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// ---------- who's who ----------
function roleOf(R: Round | null, addr: string): { key: string; label: string; kind: "organizer" | "reviewer" | "candidate" | "visitor" } {
  const m = castMember(addr);
  if (!R) return { key: "visitor", label: m?.label ?? "Visitor", kind: "visitor" };
  const w = WORDS[R.mode];
  if (m) m.label = castLabel(R, m);
  const ri = R.panel.indexOf(addr), c = R.candidates.find((x) => x.address === addr);
  if (addr && addr === R.organizer && ri < 0) return { key: "org", label: m?.label ?? "Organizer", kind: "organizer" };
  if (ri >= 0) return { key: `r${ri}`, label: m?.label ?? `${w.reviewer} ${ri + 1}${addr === R.organizer ? " · organizer" : ""}`, kind: "reviewer" };
  if (c) return { key: `c${c.n}`, label: m?.label ? `${m.label} · #${c.n}` : `${w.applicant} #${c.n}`, kind: "candidate" };
  if (m?.role === "candidate") return { key: m.preset ?? "c", label: m.label, kind: "candidate" };
  return { key: "visitor", label: addr ? short(addr) : "Visitor", kind: "visitor" };
}
/** Cast labels follow the round's wording ("Bidder A" and "Evaluator 1" in a tender, "Team A" and "Judge 1" at a hackathon). */
const castLabel = (R: Round, m: CastMember) =>
  m.role === "candidate" ? `${WORDS[R.mode].applicant} ${m.preset}` : m.role === "reviewer" ? m.label.replace(/^\S+/, WORDS[R.mode].reviewer) : m.label;
const asMode = (x?: string): Mode => (MODES.includes(x as Mode) ? (x as Mode) : "hackathon");
const isRehearsal = (R: Round | null) => !!R?.organizer && !!castMember(R.organizer);

function actorFor(addr: string): Actor | null {
  const m = castMember(addr);
  if (m) return rehearsalActor(m);
  if (addr && addr === S.qorex) return qorexActor(addr);
  return null;
}

// ---------- routing & loading ----------
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, id] = h.split("/");
  S.route = name === "r" && id ? { name: "round", id } : name === "rehearse" ? { name: "rehearse", id: asMode(id) } : name === "new" ? { name: "new", id: "" } : { name: "home", id: "" };
  S.toast = null;
  if (S.route.name === "round") {
    if (S.round?.id !== S.route.id) { S.round = null; S.ledgerSig = ""; S.roundErr = ""; }
    S.viewer = local.get(`bus:viewer:${S.route.id}`) ?? S.qorex ?? "";
    load();
  }
  render();
  window.scrollTo({ top: 0 });
}

let loading = false;
async function load(force = false) {
  if (S.route.name !== "round" || loading) return;
  loading = true;
  try {
    const entries = await fetchLedger(S.route.id);
    const sig = entries.map((e) => e.hash).join();
    if (force || sig !== S.ledgerSig || !S.round) {
      S.ledgerSig = sig;
      S.round = await foldRound(S.route.id, entries);
      S.roundErr = S.round.open ? "" : entries.length ? "This round's opening transaction isn't valid." : "No round with this id on testnet yet. If it was just opened, give it a few seconds.";
      if (!S.viewer && isRehearsal(S.round)) S.viewer = cast().find((c) => c.role === "reviewer")?.address ?? "";
      for (const p of S.round.panel) if (S.round.keys.has(p)) checkKey(S.round, p).then((k) => { S.keyChecks.set(`${S.round!.id}:${p}`, k); softRender(); });
      softRender();
    }
  } catch (e) {
    S.roundErr = friendly(e);
    softRender();
  } finally { loading = false; }
}
setInterval(() => { if (!document.hidden && !S.busy && !S.holding) load(); }, 5000);

// ---------- closing time ----------
const isClosed = (R: Round) => !!R.closesAt && Date.now() > R.closesAt;
const fmtClose = (t: number) => new Date(t).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const localInput = (t: number) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000); return d.toISOString().slice(0, 16); };
function left(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return [[d, "d"], [h, "h"], [m, "m"], [x, "s"]].map(([n, u], i) => `<span class="cd-u ${i === 0 && !d ? "zero" : ""}"><b>${i ? p(n as number) : n}</b>${u}</span>`).join("");
}
/** Ticks on its own (see the interval below) so typing in a form is never interrupted by a re-render. */
function countdown(R: Round) {
  const open = !isClosed(R) && !R.lock;
  return `<div class="countdown ${open ? "open" : "shut"}" data-close="${R.closesAt}" data-locked="${R.lock ? 1 : 0}">
    <span class="cd-k">${open ? "Submissions close in" : R.lock ? "Submissions closed · scores locked" : "Submissions closed"}</span>
    <span class="cd-v" aria-live="off">${open ? left(R.closesAt! - Date.now()) : ""}</span>
    <span class="cd-at">${esc(fmtClose(R.closesAt!))} · judged by block time</span>
  </div>`;
}
setInterval(() => {
  const el = document.querySelector<HTMLElement>(".countdown.open");
  if (!el) return;
  const ms = Number(el.dataset.close) - Date.now();
  if (ms <= 0) { softRender(); return; }
  const v = el.querySelector(".cd-v");
  if (v) v.innerHTML = left(ms);
}, 1000);

/** Re-render unless someone is typing; their draft is kept in S.drafts either way. */
function softRender() {
  const a = document.activeElement;
  if (a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && (a as HTMLInputElement).type === "text"))) return;
  render();
}

// ---------- actions ----------
async function run(label: string, fn: () => Promise<any>, okText?: string) {
  if (S.busy) return;
  S.busy = label; S.toast = null; S.phase = ""; render();
  try {
    const r = await fn();
    S.toast = { kind: "ok", text: `${okText ?? "Done"}${r?.height ? ` · block ${r.height}` : ""}` };
    S.busy = "";
    await load(true);
  } catch (e) {
    S.toast = { kind: "bad", text: (S.phase as string) === "wallet" ? `Not sent: ${friendly(e)} Nothing went on chain.` : friendly(e) };
    S.busy = "";
  }
  S.phase = "";
  render();
}
onPhase((p) => { if (S.busy) { S.phase = p; render(); } });

const draft = (k: string, fallback = "") => S.drafts[k] ?? fallback;
/** Slider fill that lines up with the 16px thumb. */
const fillPct = (v: string | number) => `calc(8px + (100% - 16px) * ${((Number(v) - 1) / 9).toFixed(3)})`;

function nextCue(R: Round) {
  const c = cast();
  if (!c.length || !isRehearsal(R)) return null;
  const w = WORDS[R.mode];
  const reviewers = c.filter((m) => m.role === "reviewer"), applicants = c.filter((m) => m.role === "candidate");
  const org = c.find((m) => m.role === "organizer")!;
  for (const r of reviewers) if (!R.keys.has(r.address)) return { who: r, text: `${castLabel(R, r)} binds a sealing key`, act: () => publishKey(rehearsalActor(r), R) };
  if (!R.lock) {
    for (const a of applicants) if (!R.candidates.some((x) => x.address === a.address)) {
      const p = APPLICANTS[R.mode]?.[a.preset!];
      if (!p) continue;
      return { who: a, text: `${castLabel(R, a)} answers the questions and seals two envelopes`, act: () => apply(rehearsalActor(a), R, p.work, p.who) };
    }
    for (const [ri, r] of reviewers.entries()) for (const cand of R.candidates) if (!(R.sealedScores ? cand.sealed : cand.scores).has(r.address) && !cand.recused.has(r.address)) {
      const a = applicants.find((x) => x.address === cand.address);
      const preset = a ? APPLICANTS[R.mode]?.[a.preset!]?.scores[ri] : undefined;
      if (preset === null) return { who: r, text: `${castLabel(R, r)} recognises ${w.applicant.toLowerCase()} #${cand.n} and steps aside`, act: () => recuse(rehearsalActor(r), R, cand.n) };
      const values = preset ?? R.criteria.map(() => 7);
      return { who: r, text: `${castLabel(R, r)} reads ${w.applicant.toLowerCase()} #${cand.n}'s answers and ${R.sealedScores ? "seals a score nobody else can see yet" : "signs a score"}`, act: () => score(rehearsalActor(r), R, cand.n, values) };
    }
    return { who: org, text: "The organizer locks the scores", act: () => lock(rehearsalActor(org), R) };
  }
  if (R.sealedScores && !R.results) {
    for (const r of reviewers) if (unrevealed(R, r.address)) return { who: r, text: `${castLabel(R, r)} reveals their sealed scores`, act: () => reveal(rehearsalActor(r), R) };
    return { who: org, text: "The organizer publishes the results", act: () => publishResults(rehearsalActor(org), R) };
  }
  for (const cand of R.candidates) if (!cand.unveil) {
    const a = applicants.find((x) => x.address === cand.address);
    if (a) return { who: a, text: `${castLabel(R, a)} unveils to the panel`, act: () => unveil(rehearsalActor(a), R, cand.n) };
  }
  return null;
}

async function playCue() {
  const R = S.round;
  if (!R) return;
  const cue = nextCue(R);
  if (!cue) return;
  setViewer(cue.who.address);
  await run(cue.text, cue.act, cue.text);
}
async function playAll() {
  S.autoplay = true; render();
  while (S.autoplay && S.round && nextCue(S.round)) {
    await playCue();
    if (S.toast?.kind === "bad") break;
    await sleep(900);
  }
  S.autoplay = false;
  // finish seeing as a reviewer, who can now read everything
  const r1 = cast().find((m) => m.role === "reviewer");
  if (r1 && S.round?.lock) setViewer(r1.address);
  render();
}

function setViewer(addr: string) {
  if (addr !== S.viewer && !S.busy) { S.toast = null; S.leakAck = false; S.confirmRecuse = 0; S.confirmResults = false; S.sel = 0; S.rescore.clear(); for (const k of Object.keys(S.drafts)) if (k.startsWith("ap-") || k.startsWith("sc-")) delete S.drafts[k]; }
  S.viewer = addr;
  if (S.route.id) local.set(`bus:viewer:${S.route.id}`, addr);
  render();
}

async function rehearse(mode: Mode) {
  if (S.busy) return;
  const steps: typeof S.setup = S.setup = [
    { text: "Making five test wallets in this browser", state: "wait" },
    { text: "Funding them from the testnet faucet (0.3 QOR each)", state: "wait" },
    { text: "Registering each wallet's ML-DSA-87 key on chain", state: "wait" },
    { text: "Publishing the reviewers' ML-KEM-1024 keys in the chain's registry", state: "wait" },
    { text: "The organizer opens the round", state: "wait" },
  ];
  const step = async (i: number, fn: () => Promise<string | void>) => {
    steps[i].state = "busy"; render();
    try { const note = await fn(); steps[i].state = "done"; if (note) steps[i].note = note; render(); }
    catch (e) { steps[i].state = "fail"; steps[i].note = friendly(e); S.busy = ""; render(); throw e; }
  };
  S.busy = "Setting the stage";
  try {
    let c: CastMember[] = [];
    await step(0, async () => { c = castOrNew(); return c.map((m) => `${m.label} ${short(m.address)}`).join(" · "); });
    await step(1, async () => {
      const r = await fetch("/api/fund", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ addresses: c.map((m) => m.address) }) });
      const t = await r.text();
      if (!r.ok) throw new Error(t);
      const j = JSON.parse(t);
      return j.txHash ? `funded ${j.funded.length} · <a class="tx" href="${EXPLORER}/tx/${j.txHash}" target="_blank" rel="noreferrer">tx ↗</a>` : "already funded";
    });
    await step(2, async () => { const n = (await Promise.all(c.map((m) => prepareCastMember({ ...m, role: m.role === "reviewer" ? "organizer" : m.role })))).flat().length; return n ? `${n} registered` : "already registered"; });
    await step(3, async () => { const n = (await Promise.all(c.filter((m) => m.role === "reviewer").map(prepareCastMember))).flat().length; return n ? `${n} published` : "already published"; });
    let id = "";
    await step(4, async () => {
      const org = c.find((m) => m.role === "organizer")!;
      const r = await openRound(rehearsalActor(org), { ...TEMPLATE[mode], panel: c.filter((m) => m.role === "reviewer").map((m) => m.address), closesAt: new Date(Date.now() + 15 * 60_000).toISOString() });
      id = r.id;
      return `round ${id} at block ${r.height}`;
    });
    S.busy = "";
    const first = c.find((m) => m.role === "reviewer")!;
    local.set(`bus:viewer:${id}`, first.address);
    location.hash = `#/r/${id}`;
  } catch { S.busy = ""; render(); }
}

// ---------- views ----------
const glyphCache = new Map<string, string>();
function glyph(seed: string, cls = "glyph") {
  const k = seed + cls;
  if (glyphCache.has(k)) return glyphCache.get(k)!;
  let h = 2166136261;
  const bits: number[] = [];
  for (let i = 0; i < 64; i++) { h ^= seed.charCodeAt(i % seed.length) + i; h = Math.imul(h, 16777619); bits.push((h >>> 7) & 1); }
  let cells = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) if (bits[y * 4 + x]) cells += `<rect x="${x}" y="${y}" width="1" height="1"/><rect x="${7 - x}" y="${y}" width="1" height="1"/>`;
  const svg = `<svg class="${cls}" viewBox="0 0 8 8" aria-hidden="true">${cells}</svg>`;
  glyphCache.set(k, svg);
  return svg;
}

function header() {
  return `<header class="top">
    <a class="mark" href="#/" aria-label="Blind Panel, home"><svg width="20" height="20" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7.25" stroke="currentColor" stroke-width="1.5"/><path d="M9 1.75a7.25 7.25 0 0 1 0 14.5z" fill="currentColor"/></svg><span>Blind Panel</span></a>
    <nav class="nav">
      <a href="#/rehearse/hackathon">Rehearse</a>
      <a href="#/new">New round</a>
      <a href="/soundcheck.html">Soundcheck</a>
      <span class="net">diana testnet</span>
      ${S.qorex ? `<span class="who-pill" title="${esc(S.qorex)}"><i></i>${short(S.qorex)}</span>` : `<button class="btn ghost sm" data-act="qorex">Connect QoreX</button>`}
    </nav>
  </header>`;
}

const ORDER: [string, string, string][] = [
  ["Round opened", "The organizer opens the round", "Questions, word limits, weights and the panel are fixed in one signed transaction. Nothing about them can change once applications arrive."],
  ["Panel keys bound", "Reviewers bind their sealing keys", "Each reviewer makes an ML-KEM-1024 key in their browser and signs it to their account with ML-DSA-87. Applications open only after every key is bound."],
  ["Applications sealed", "Applicants seal two envelopes", "The work goes to every panel key. Who they are stays sealed to themselves, with a SHA-256 hash on chain so the name can't be swapped later."],
  ["Scores sealed", "Reviewers score the work, sealed", "Each score goes on chain as a signed commitment. Nobody can see it, the organizer included, so no reviewer can follow another."],
  ["Lock", "The organizer locks the scores", "One transaction ends scoring for good. Everything after this block has to match what was sealed before it."],
  ["Results published", "Scores revealed, results published", "Reviewers open their scores and each must match its commitment. The ranking is final while every name is still sealed."],
  ["Identities unveiled", "Applicants unveil to the panel", "Each applicant re-seals who they are to the panel. It must match the hash from the day they applied, and it must land after the results block."],
];

function home() {
  return `<main class="home">
    <section class="hero">
      <div class="hero-copy">
        <p class="eyebrow">Post-quantum blind judging on QoreChain</p>
        <h1>Judge the work.<br><em>Meet the person after.</em></h1>
        <p class="lede">For any panel judging any submission: hackathon entries, grant proposals, tenders, job applications, exam scripts. Every submission is sealed in two envelopes. The panel reads the work, scores it blind and locks the scores on chain. Names open only after that block, and anyone can check the order.</p>
        <div class="cta">
          <a class="btn ink" href="#/rehearse/hackathon">Rehearse a round</a>
          <button class="btn ghost" data-act="to-audit">Audit a round</button>
        </div>
        <p class="fine">Rehearsals run on the real testnet with five test wallets made in your browser. No wallet needed. With QoreX on testnet you can <a href="#/new">open a real round</a>.</p>
      </div>
      <div class="specimen" aria-hidden="true">
        <div class="sheet">
          <p class="sheet-k">Team 1 · Open Build Week · sample</p>
          <div class="sheet-sec"><b>What it does, in plain words</b><p>A shared house kitty. Flatmates add receipts, and every Sunday it settles who owes whom: six flatmates in at most five transfers…</p></div>
          <div class="sheet-sec who"><b>The team</b>
            <p><span class="ink-line">Kitty Labs · sample</span></p><p><span class="ink-line">@kittylabs · Best UX, spring hackathon</span></p>
          </div>
          <div class="stamp">Results published<br><small>names open after this block</small></div>
        </div>
      </div>
    </section>

    <section class="evidence">
      <div class="sec-head"><h2>The bias is real, and documented.</h2><p class="lede">Knowing who made something changes how it's judged. So does seeing someone else's score first.</p></div>
      <div class="use-grid three">
        <div><b>Auditions behind a screen</b><p>When orchestras auditioned players behind a screen, more women advanced to the next round.</p><p class="cite">Goldin &amp; Rouse, <i>American Economic Review</i>, 2000</p></div>
        <div><b>Names in peer review</b><p>In a controlled experiment, reviewers who could see authors' names favoured famous authors and top institutions.</p><p class="cite">Tomkins, Zhang &amp; Heavlin, <i>PNAS</i>, 2017</p></div>
        <div><b>The first number wins</b><p>Estimates lean toward the first number people see. On a panel, the first visible score anchors the rest.</p><p class="cite">Tversky &amp; Kahneman, <i>Science</i>, 1974</p></div>
      </div>
    </section>

    <section class="order">
      <div class="sec-head"><h2>The order is the proof.</h2><p class="lede">Seven steps, each in its own block. An identity that opens before the results block fails the audit, in public.</p></div>
      <ol class="order-list">${ORDER.map(([k, t, b], i) => `<li class="${k === "Lock" ? "lock" : ""}"><span class="o-n mono">${i + 1}</span><div><p class="o-k">${esc(k)}</p><p class="o-t">${esc(t)}</p><p class="o-b">${esc(b)}</p></div></li>`).join("")}</ol>
    </section>

    <section class="envs">
      <div class="sec-head"><h2>Two envelopes, one application.</h2><p class="lede">Keys are made in the browser and never leave it. QoreX only signs.</p></div>
      <div class="env-cards">
        <div class="env-card paper"><p class="ec-k">Envelope 1</p><h3>The work</h3><p>Answers to the round's fixed questions, sealed with ML-KEM-1024 to every panel key.</p><p class="ec-when"><span>Opens for the panel</span><b>At once</b></p></div>
        <div class="env-card"><p class="ec-k">Envelope 2</p><h3>Who they are</h3><p>Name, school, past employers. Sealed to the applicant alone, with a SHA-256 hash on chain so it can't be swapped later.</p><p class="ec-when"><span>Opens for the panel</span><b>After the results block</b></p></div>
      </div>
    </section>

    <section class="guard">
      <div class="sec-head"><h2>A seal can't hide a giveaway. These can.</h2><p class="lede">A sharp reviewer can still spot someone from a link, an employer or a familiar project.</p></div>
      <div class="use-grid three">
        <div><b>Leak check before sealing</b><p>Answers are checked against the applicant's own envelope 2, plus links and handles. In the browser, before anything is sealed.</p><p class="g-demo"><mark>Kitty Labs</mark> matches net balances, so six flatmates settle in five transfers. Code: <mark>github.com/kittylabs</mark></p></div>
        <div><b>Same questions for everyone</b><p>Fixed questions, word limits and choices. Answers compare like for like and carry fewer fingerprints.</p></div>
        <div><b>"I recognise this one"</b><p>A judge who knows who made it steps aside on chain. Their score for that entry doesn't count, and the record shows it.</p></div>
      </div>
    </section>

    <section class="why-admin">
      <div class="sec-head"><h2>Why not just trust the admin?</h2><p class="lede">Most blind review runs on a spreadsheet and a promise. Each promise below can be broken without anyone noticing. Here, breaking it leaves public evidence in block order, and entrants can rerun every check themselves.</p></div>
      <div class="use-grid three">
        <div><b>Peeking at names</b><p class="was">With an admin: they open the names early and say they didn't.</p><p>Here: names are sealed with ML-KEM-1024. An identity that opens before the results block fails the audit.</p></div>
        <div><b>Changing a score</b><p class="was">With an admin: a spreadsheet cell is edited quietly.</p><p>Here: each score is a commitment sealed before the lock. A reveal that doesn't match it is rejected by every reader.</p></div>
        <div><b>Following the loudest judge</b><p class="was">With an admin: judges see each other's scores and drift toward them.</p><p>Here: nobody, the organizer included, can read a score before the lock.</p></div>
      </div>
    </section>

    <section class="why-now">
      <div class="sec-head"><h2>Why now.</h2></div>
      <div class="use-grid three">
        <div><b>The standards are final</b><p>NIST published ML-KEM and ML-DSA as federal standards, FIPS 203 and FIPS 204, in August 2024. Blind Panel uses exactly these, through QoreChain's kits.</p></div>
        <div><b>Sealed today, read tomorrow</b><p>A public ledger keeps everything for good. Encryption a future quantum computer can break would expose today's tender prices and applicants' names later. Harvest now, decrypt later: so the envelopes are post-quantum from day one.</p></div>
        <div><b>Panels have moved online</b><p>Hackathons, grant programmes and tenders are judged remotely, and some panels now include AI judges. Sealed scores keep every judge, human or model, from anchoring on another.</p></div>
      </div>
    </section>

    <section class="uses">
      <div class="sec-head"><h2>Any panel. Any submission.</h2><p class="lede">The protocol never changes: sealed work, sealed scores, a lock, then names. Each template only sets the questions and the words. Every one runs a full rehearsal on testnet.</p></div>
      <div class="use-table" role="table" aria-label="Templates">
        <div class="ut-row ut-h" role="row"><span role="columnheader"></span><span role="columnheader">Scored first</span><span role="columnheader">Opens after the results</span><span role="columnheader"></span></div>
        ${([["Hackathons", "The build: what it does, what to try", "Team, socials, past wins, backers", "hackathon"], ["Grants", "The problem and the plan", "Team, organisation, past funding", "grant"], ["Tenders", "The technical proposal", "Bidder, price and terms", "tender"], ["Hiring", "Skills, system answers, the take-home", "Name, school, past employers", "hiring"], ["Exams", "The script", "Student, class and school", "exam"], ["Your own", "Any questions you set", "Whatever should stay sealed", ""]] as const).map(([n, a, b, m]) => `<div class="ut-row" role="row"><b role="cell">${n}</b><span role="cell">${a}</span><span role="cell">${b}</span><span role="cell">${m ? `<a class="btn quiet sm" href="#/rehearse/${m}">Rehearse</a>` : `<a class="btn quiet sm" href="#/new">Open a round</a>`}</span></div>`).join("")}
      </div>
    </section>

    <section class="audit" id="audit">
      <div><label for="audit-id">Check any round's order.</label><p class="fine">Anyone can read a round's ledger and rerun every check. Only the panel can read the work.</p></div>
      <div class="audit-row"><input id="audit-id" data-draft="audit" placeholder="Round id, e.g. 9f2c41ab" value="${esc(draft("audit"))}" autocomplete="off" spellcheck="false"><button class="btn ink" data-act="audit">Open audit</button></div>
    </section>
  </main>`;
}

function rehearsePage(mode: Mode) {
  const w = WORDS[mode];
  const icon = (s: string) => (s === "done" ? "✓" : s === "busy" ? "◌" : s === "fail" ? "✕" : "·");
  return `<main class="narrow">
    <p class="eyebrow">Rehearsal · ${esc(w.round)}</p>
    <h1 class="h-page">${esc(TEMPLATE[mode].title)}</h1>
    <p class="lede">A full round on the real testnet with five test wallets: an organizer, two ${esc(w.reviewer.toLowerCase())}s and two ${esc(w.applicants.toLowerCase())}. The protocol is the same for every template; only the questions and the words change. You can play each part yourself or let it run.</p>
    <div class="switch-mode" role="group" aria-label="Template">${MODES.map((m) => `<a class="${mode === m ? "on" : ""}" href="#/rehearse/${m}">${WORDS[m].name}</a>`).join("")}</div>
    <div class="tpl-peek" aria-label="What this template asks">
      <div><p class="tp-k">${esc(w.work)} · sealed to the ${esc(w.panel.toLowerCase())}</p><ol>${TEMPLATE[mode].questions.map((q) => `<li>${esc(q.prompt)}<span>${q.kind === "choice" ? "pick one" : `${q.limit ?? 150} words`}</span></li>`).join("")}</ol></div>
      <div><p class="tp-k">${esc(w.who)} · opens after the results</p><ul>${w.whoFields.map(([, l]) => `<li>${esc(l)}</li>`).join("")}</ul>
        <p class="tp-k">Scored on</p><ul class="tp-crit">${TEMPLATE[mode].criteria.map((c) => `<li>${esc(c.name)}<span>${c.weight}</span></li>`).join("")}</ul></div>
    </div>
    ${S.setup.length ? `<ol class="setup">${S.setup.map((s) => `<li class="${s.state}"><span class="ic">${icon(s.state)}</span><div><p>${esc(s.text)}</p>${s.note ? `<p class="fine">${s.state === "fail" ? esc(s.note) : s.note}</p>` : ""}</div></li>`).join("")}</ol>` : ""}
    <div class="row"><button class="btn ink" data-act="rehearse" data-mode="${mode}" ${S.busy ? "disabled" : ""}>${S.busy ? "Setting the stage…" : cast().length ? "Open a new round with the same cast" : "Set the stage"}</button></div>
    <p class="fine">The wallets live in this browser's storage and hold test QOR only. Names are samples.</p>
  </main>`;
}

function questionsDraft(mode: Mode): Question[] {
  if (!S.questions) S.questions = structuredClone(TEMPLATE[mode].questions);
  return S.questions;
}

function questionEditor(mode: Mode) {
  const qs = questionsDraft(mode);
  return `<fieldset class="qedit"><legend>Questions every applicant answers</legend>
    <p class="fine">Same questions, word limits and fixed choices for everyone: answers compare like for like and carry fewer personal fingerprints.</p>
    ${qs.map((q, i) => `<div class="qrow">
      <span class="qn">${i + 1}</span>
      <textarea rows="2" aria-label="Question ${i + 1}" data-q="${i}" data-field="prompt">${esc(q.prompt)}</textarea>
      <div class="qmeta">
        <select aria-label="Answer type ${i + 1}" data-q="${i}" data-field="kind"><option value="text" ${q.kind === "text" ? "selected" : ""}>Written answer</option><option value="choice" ${q.kind === "choice" ? "selected" : ""}>Pick one</option></select>
        ${q.kind === "text"
          ? `<label class="inline">Word limit <input type="number" min="10" max="1000" data-q="${i}" data-field="limit" value="${q.limit ?? 150}"></label>`
          : `<input aria-label="Choices ${i + 1}, comma-separated" data-q="${i}" data-field="options" value="${esc((q.options ?? []).join(", "))}" placeholder="Choices, comma-separated">`}
        <button type="button" class="btn ghost sm" data-act="q-remove" data-i="${i}" ${qs.length < 2 ? "disabled" : ""} aria-label="Remove question ${i + 1}">Remove</button>
      </div>
    </div>`).join("")}
    <div class="row"><button type="button" class="btn ghost sm" data-act="q-add" ${qs.length >= 8 ? "disabled" : ""}>Add a question</button></div>
  </fieldset>`;
}

function newPage() {
  const mode = (draft("new-mode", "hackathon") as Mode);
  const p = TEMPLATE[mode];
  return `<main class="narrow">
    <p class="eyebrow">New round · QoreX on testnet</p>
    <h1 class="h-page">Open a round</h1>
    ${!S.qorex ? `<p class="lede">Connect QoreX first. On the phone, open this page in the QoreX app's browser with testnet selected.</p><div class="row"><button class="btn ink" data-act="qorex">Connect QoreX</button></div>` : `
    <form class="form" data-form="new">
      <div class="switch-mode" role="group" aria-label="Template">${MODES.map((m) => `<button type="button" class="${mode === m ? "on" : ""}" data-act="new-mode" data-mode="${m}">${WORDS[m].name}</button>`).join("")}</div>
      <label>Title<input data-draft="new-title" value="${esc(draft("new-title", p.title))}"></label>
      <label>Brief<textarea rows="3" data-draft="new-brief">${esc(draft("new-brief", p.brief))}</textarea></label>
      ${questionEditor(mode)}
      <fieldset><legend>Criteria and weights (out of 100)</legend>
        ${p.criteria.map((c, i) => `<div class="crit"><input aria-label="Criterion ${i + 1}" data-draft="new-c${i}" value="${esc(draft(`new-c${i}`, c.name))}"><input aria-label="Weight ${i + 1}" type="number" min="0" max="100" data-draft="new-w${i}" value="${esc(draft(`new-w${i}`, String(c.weight)))}"></div>`).join("")}
      </fieldset>
      <label>Submissions close<input type="datetime-local" data-draft="new-close" value="${esc(draft("new-close", localInput(Date.now() + 3 * 86_400_000)))}"></label>
      <label>Panel: one qor1 address per line<textarea rows="3" data-draft="new-panel" spellcheck="false" placeholder="qor1…">${esc(draft("new-panel", S.qorex))}</textarea></label>
      <p class="fine">You can sit on the panel yourself. Panel members can't apply.</p>
      <div class="row"><button class="btn ink" data-act="open-round" ${S.busy ? "disabled" : ""}>Open the round</button></div>
    </form>`}
    ${toast()}
  </main>`;
}

function toast() {
  if (S.busy) {
    const [t, b] = S.phase === "wallet" ? ["Confirm in QoreX", "Approve it in your wallet. Nothing is sent until you do."]
      : S.phase === "pending" ? ["Submitted", "Waiting for the next block on qorechain-diana."] : [`${S.busy}…`, ""];
    return `<p class="toast busy" role="status"><span class="spin"></span><span><b>${esc(t)}</b>${b ? `<br><span class="t-sub">${esc(b)}</span>` : ""}${S.phase ? `<br><span class="t-sub">${esc(S.busy)}</span>` : ""}</span></p>`;
  }
  if (S.toast) return `<p class="toast ${S.toast.kind}" role="status">${esc(S.toast.text)}</p>`;
  return "";
}

function stages(R: Round) {
  const w = WORDS[R.mode];
  const st = [
    { k: "open", label: "Opened", h: R.open?.height },
    { k: "panel", label: `${w.panel} keys`, h: R.keysReadyAt },
    { k: "apps", label: w.applicants, h: R.candidates[0]?.entry.height },
    { k: "lock", label: R.sealedScores ? "Sealed scores locked" : "Scores locked", h: R.lock?.height },
    ...(R.sealedScores ? [{ k: "results", label: "Scores revealed", h: R.results?.height }] : []),
    { k: "unveil", label: "Unveiled", h: R.stage === "unveiled" ? Math.max(...R.candidates.map((c) => c.unveil!.entry.height)) : undefined },
  ];
  const cur = st.findIndex((s) => !s.h);
  return `<ol class="stages" aria-label="Round stages">${st.map((s, i) => `<li class="${s.h ? "done" : i === cur ? "current" : ""} ${s.k === "lock" ? "lock" : ""}" ${i === cur ? 'aria-current="step"' : ""}><span>${esc(s.label)}</span><small>${s.h ? `block ${s.h}` : "—"}</small></li>`).join("")}</ol>`;
}

function viewerBar(R: Round) {
  const me = roleOf(R, S.viewer);
  if (isRehearsal(R)) {
    const c = cast();
    return `<div class="viewer">
      <p class="viewer-k">Seeing the round as</p>
      <div class="chips" role="group" aria-label="Seeing the round as">
        ${c.map((m) => `<button class="chip ${m.address === S.viewer ? "on" : ""} r-${m.role}" data-act="view" data-addr="${m.address}" aria-pressed="${m.address === S.viewer}">${glyph(m.address, "mini")}${esc(roleOf(R, m.address).label)}</button>`).join("")}
        <button class="chip ${!S.viewer ? "on" : ""}" data-act="view" data-addr="" aria-pressed="${!S.viewer}">Public</button>
      </div>
    </div>`;
  }
  return `<div class="viewer"><p class="viewer-k">Seeing the round as</p><p class="viewer-me">${S.viewer ? `${glyph(S.viewer, "mini")}<b>${esc(me.label)}</b> <span class="mono">${short(S.viewer)}</span>` : "<b>Public</b>"} ${!S.qorex ? `<button class="btn ghost sm" data-act="qorex">Connect QoreX</button>` : ""}</p></div>`;
}

function cuePanel(R: Round) {
  const w = WORDS[R.mode];
  const me = roleOf(R, S.viewer);
  const a = actorFor(S.viewer);
  const lines: string[] = [];
  const btn = (act: string, label: string, extra = "") => `<button class="btn ink" data-act="${act}" ${extra} ${S.busy || !a ? "disabled" : ""}>${label}</button>`;
  const missing = R.panel.filter((p) => !R.keys.has(p)).length;
  if (!S.viewer) lines.push(`<p>Everyone can see this ledger and check its order. The envelopes stay sealed: only the panel can read the work${R.sealedScores ? ", scores stay sealed until the lock," : ""} and only after ${R.sealedScores ? "the results" : "the lock"} do they learn who did it.</p>`);
  else if (me.kind === "organizer" || S.viewer === R.organizer) {
    if (!R.keysReadyAt) lines.push(`<p>Waiting for the panel to bind keys: ${R.panel.length - missing} of ${R.panel.length}.</p>`);
    else if (!R.lock) {
      const want = R.panel.length * R.candidates.length - R.candidates.reduce((s, c) => s + c.recused.size, 0), got = R.candidates.reduce((s, c) => s + (R.sealedScores ? c.sealed : c.scores).size, 0);
      lines.push(R.sealedScores
        ? `<p>${R.candidates.length} ${esc(w.applicants.toLowerCase())}, ${got} of ${want} sealed scores in. You can't see them either. Locking ends scoring for good; then the panel reveals.</p>`
        : `<p>${R.candidates.length} ${esc(w.applicants.toLowerCase())}, ${got} of ${want} scores in. Locking ends scoring for good; after it, ${esc(w.applicants.toLowerCase())} can unveil.</p>`);
      lines.push(`<div class="row"><button class="btn danger hold" data-hold="lock" ${S.busy || !a || !R.candidates.length ? "disabled" : ""}><span class="hold-fill" aria-hidden="true"></span><span class="hold-l">Hold to lock the scores</span></button><button class="btn ghost sm" data-act="copy-link">Copy invite link</button></div><p class="fine">Locking is for good. Press and hold, or hold Space. Let go early to cancel.</p>`);
    } else if (R.sealedScores && !R.results) {
      const seals = R.candidates.flatMap((c) => [...c.sealed.values()]), open = seals.filter((x) => x.reveal).length, all = open === seals.length;
      lines.push(`<p>Locked at block ${R.lock.height}. ${open} of ${seals.length} sealed scores revealed. Publishing the results closes the reveal; after it, ${esc(w.applicants.toLowerCase())} can unveil.</p>`);
      lines.push(S.confirmResults && !all
        ? `<p class="warn-text">${seals.length - open} score${seals.length - open > 1 ? "s haven't" : " hasn't"} been revealed. If you publish now, ${seals.length - open > 1 ? "they" : "it"} won't count, and that shows in the record.</p><div class="row">${btn("results", "Publish without them")}<button class="btn ghost sm" data-act="results-no">Wait</button></div>`
        : `<div class="row">${btn(all ? "results" : "results-ask", "Publish the results")}</div>`);
    } else lines.push(`<p>Locked at block ${R.lock.height}${R.results ? `, results at ${R.results.height}` : ""}. ${R.candidates.filter((c) => c.unveil).length} of ${R.candidates.length} unveiled.</p>`);
  }
  if (S.viewer && me.kind === "reviewer") {
    const k = R.keys.get(S.viewer), mine = sealKeys(S.viewer);
    // "Here" means this browser holds the very key that was bound, not just some key for this account.
    const here = !!mine && (!k || toHex(mine.mlkemPublicKey) === toHex(k.kemPub)), wrong = !!mine && !!k && !here;
    if (!k) {
      lines.push(`<p><b>Bind your sealing key.</b> A new ML-KEM-1024 key is made in this browser and signed to your account with ML-DSA-87. ${esc(w.applicants)} seal their work to it.</p><div class="row">${btn("publish-key", here ? "Sign and publish my key" : "Make, sign and publish my key")}</div>`);
    } else if (!here) {
      lines.push(`<p class="warn-text">${wrong ? "The sealing key in this browser isn't the one you bound to this round, so it can't open the work." : "Your bound key isn't in this browser."} Restore your sealing-key backup to read the work.</p><div class="row"><label class="btn ghost sm file">Restore from file<input type="file" accept="application/json" data-act="restore" hidden></label></div><label class="paste-backup">Or paste the backup text<textarea rows="3" data-draft="restore-text" spellcheck="false" autocomplete="off"></textarea></label><div class="row"><button class="btn ghost sm" data-act="restore-text">Restore pasted backup</button></div>`);
    } else {
      const left = R.sealedScores && R.lock && !R.results ? unrevealed(R, S.viewer) : 0;
      if (left) lines.push(`<p><b>Scores are locked.</b> Reveal your ${left} sealed score${left > 1 ? "s" : ""} now. ${left > 1 ? "Each is" : "It's"} checked against the commitment you made before the lock, so ${left > 1 ? "they" : "it"} can't change.</p><div class="row">${btn("reveal", left > 1 ? `Reveal my ${left} scores` : "Reveal my score")}</div>`);
      lines.push(`<p>Your key is bound${R.keysReadyAt ? "" : `; waiting for ${missing} more`}. ${R.lock ? "Scoring is closed." : R.candidates.length ? `Score each application below.${R.sealedScores ? " Your scores are sealed: nobody, the organizer included, sees them until the lock." : ""}` : `No ${esc(w.applicants.toLowerCase())} yet.`}</p><div class="row"><button class="btn ghost sm" data-act="backup">Download key backup</button><button class="btn ghost sm" data-act="backup-copy">Copy backup</button></div>`);
    }
  }
  if (S.viewer && me.kind === "candidate") {
    const c = R.candidates.find((x) => x.address === S.viewer);
    if (!c) {
      if (!R.keysReadyAt) lines.push(`<p>Applications open once the panel has bound its keys (${R.panel.length - missing} of ${R.panel.length}).</p>`);
      else if (R.lock) lines.push(`<p>This round is locked. Applications are closed.</p>`);
      else if (isClosed(R)) lines.push(`<p>Submissions closed ${esc(fmtClose(R.closesAt!))}.</p>`);
      else lines.push(applyForm(R));
    } else if (!R.lock) lines.push(`<p><b>Sealed.</b> The panel can read your work. Who you are stays sealed to you until the organizer locks the scores.</p><div class="row"><button class="btn ghost sm" data-act="backup">Download key backup</button><button class="btn ghost sm" data-act="backup-copy">Copy backup</button></div>`);
    else if (!scoresFinal(R)) lines.push(`<p><b>Scores are locked at block ${R.lock.height}.</b> The panel is revealing them. You can unveil who you are once the results are published.</p>`);
    else if (!c.unveil) lines.push(`<p><b>${R.sealedScores ? `Results published at block ${R.results!.height}.` : `Scores are locked at block ${R.lock.height}.`}</b> You can now unveil who you are to the panel.</p><div class="row">${btn("unveil", "Unveil to the panel", `data-n="${c.n}"`)}</div>`);
    else lines.push(`<p>Unveiled at block ${c.unveil.entry.height}, after ${R.results ? `the results at ${R.results.height}` : `the lock at ${R.lock.height}`}.</p>`);
  }
  if (S.viewer && me.kind === "visitor" && !isRehearsal(R)) {
    if (R.keysReadyAt && !R.lock && !isClosed(R)) lines.push(applyForm(R));
    else if (isClosed(R) && !R.lock) lines.push(`<p>Submissions closed ${esc(fmtClose(R.closesAt!))}. The panel is scoring.</p>`);
    else lines.push(`<p>You're not in this round.</p>`);
  }
  if (S.viewer && !a && me.kind !== "visitor") lines.push(`<p class="fine">Connect QoreX as this account to act.</p>`);
  return lines.length ? `<section class="cue-panel" aria-label="Your part">${lines.join("")}</section>` : "";
}

/** A rehearsal applicant's form starts filled in, with one deliberate giveaway for the leak check to catch. */
function presetFor(R: Round) {
  const m = castMember(S.viewer);
  const p = m?.role === "candidate" ? APPLICANTS[R.mode]?.[m.preset!] : undefined;
  return p ? { work: { ...p.work, ...(p.leaky ?? {}) }, who: p.who } : null;
}
const answersNow = (R: Round) => { const p = presetFor(R); return Object.fromEntries(R.questions.map((q) => [q.id, draft(`ap-q-${q.id}`, p?.work[q.id] ?? "")])); };
const whoNow = (R: Round) => { const p = presetFor(R); return Object.fromEntries(WORDS[R.mode].whoFields.map(([k]) => [k, draft(`ap-h-${k}`, p?.who[k] ?? "")])); };
const leaksNow = (R: Round) => findLeaks(Object.fromEntries(R.questions.filter((q) => q.kind === "text").map((q) => [q.id, answersNow(R)[q.id]])), whoNow(R));

function leakPanel(R: Round, leaks: Leak[]) {
  const a = answersNow(R);
  const qn = (id: string) => R.questions.findIndex((q) => q.id === id) + 1;
  if (!leaks.length) return `<p class="leak-ok">✓ Nothing in your answers points to who you are: no names, links, handles or contacts, and nothing from envelope 2.</p>`;
  return `<p class="leak-head"><b>${leaks.length} possible giveaway${leaks.length > 1 ? "s" : ""}</b> in your answers. Reviewers shouldn't be able to tell who you are. This check runs only in your browser.</p>
    <ul class="leak-list">${leaks.map((l, i) => {
      const t = a[l.q] ?? "", from = Math.max(0, l.start - 28), to = Math.min(t.length, l.end + 28);
      return `<li><span class="leak-q">Answer ${qn(l.q)}</span><span class="leak-ctx">${from ? "…" : ""}${esc(t.slice(from, l.start))}<mark>${esc(t.slice(l.start, l.end))}</mark>${esc(t.slice(l.end, to))}${to < t.length ? "…" : ""}</span><span class="leak-why">${esc(l.why)}</span><button type="button" class="btn ghost sm" data-act="redact" data-i="${i}">Remove it</button></li>`;
    }).join("")}</ul>`;
}

/** Live updates while typing, without a re-render (which would steal focus). */
function refreshApply() {
  const R = S.round;
  const box = document.getElementById("leaks");
  if (!R || !box) return;
  box.innerHTML = leakPanel(R, leaksNow(R));
  const a = answersNow(R);
  for (const q of R.questions) {
    const wc = document.querySelector<HTMLElement>(`[data-wc="${q.id}"]`);
    if (wc && q.limit) { const n = words(a[q.id] ?? ""); wc.textContent = `${n} / ${q.limit} words`; wc.classList.toggle("over", n > q.limit); }
  }
}

function applyForm(R: Round) {
  const w = WORDS[R.mode];
  const a = answersNow(R), who = whoNow(R);
  const qField = (q: Question, i: number) => q.kind === "choice"
    ? `<fieldset class="choice"><legend><span class="qn">${i + 1}</span>${esc(q.prompt)}</legend><div class="opts">${(q.options ?? []).map((o) => `<label class="opt"><input type="radio" name="ap-q-${esc(q.id)}" data-draft="ap-q-${esc(q.id)}" value="${esc(o)}" ${a[q.id] === o ? "checked" : ""}><span>${esc(o)}</span></label>`).join("")}</div></fieldset>`
    : `<label class="qa"><span><span class="qn">${i + 1}</span>${esc(q.prompt)}</span><textarea rows="4" data-draft="ap-q-${esc(q.id)}">${esc(a[q.id])}</textarea>${q.limit ? `<small class="wc ${words(a[q.id]) > q.limit ? "over" : ""}" data-wc="${esc(q.id)}">${words(a[q.id])} / ${q.limit} words</small>` : ""}</label>`;
  return `<div class="apply">
    <div class="env-form">
      <p class="env-k">Envelope 1 · ${esc(w.work)} <span>sealed to ${R.panel.length} panel key${R.panel.length > 1 ? "s" : ""}</span></p>
      ${R.questions.map(qField).join("")}
    </div>
    <div class="env-form who">
      <p class="env-k">Envelope 2 · ${esc(w.who)} <span>sealed to you until the lock</span></p>
      ${w.whoFields.map(([k, l]) => `<label>${esc(l)}<input data-draft="ap-h-${k}" value="${esc(who[k])}"></label>`).join("")}
    </div>
    <div class="leaks" id="leaks" aria-live="polite">${leakPanel(R, leaksNow(R))}</div>
    <div class="row"><button class="btn ink" data-act="apply" ${S.busy ? "disabled" : ""}>${S.leakAck ? "Seal anyway" : "Seal both and apply"}</button></div>
  </div>`;
}

function rehearsalBar(R: Round) {
  if (!isRehearsal(R)) return "";
  const cue = nextCue(R);
  return `<div class="playbar">
    <div><p class="eyebrow">Rehearsal · real testnet transactions</p><p class="next">${cue ? `Next: <b>${esc(cue.text)}</b>` : "The round is complete. Switch roles to see what each one can read."}</p></div>
    <div class="row">${cue ? `<button class="btn ink sm" data-act="play" ${S.busy ? "disabled" : ""}>Play this cue</button><button class="btn ghost sm" data-act="play-all" ${S.busy || S.autoplay ? "disabled" : ""}>Play to the end</button>` : `<a class="btn ghost sm" href="#/rehearse/${R.mode}">New rehearsal</a>`}</div>
  </div>`;
}

/** The veil shows the real sealed bytes, blurred: there is something here, and nobody can read it. */
function bars(sealed: string, n: number) {
  const raw = String(sealed).replace(/[^0-9A-Za-z]/g, "");
  const text = raw.length > 900 ? raw.slice(raw.length / 3, raw.length / 3 + 900) : raw.repeat(Math.ceil(120 * n / Math.max(raw.length, 1)));
  return `<span class="cipher" aria-hidden="true">${esc(text.slice(0, 120 * n * 3))}</span>`;
}

function dossier(R: Round, cIdx: number) {
  const w = WORDS[R.mode];
  const c = R.candidates[cIdx];
  const me = roleOf(R, S.viewer);
  const work = readWork(R, c.n, S.viewer);
  const who = readWho(R, c.n, S.viewer);
  const wi = envelopeInfo(c.doc.work), hi = envelopeInfo(c.doc.who);
  const t = totals(R).find((x) => x.n === c.n)!;
  const ranked = scoresFinal(R) ? [...totals(R)].sort((a, b) => (b.total ?? 0) - (a.total ?? 0)).findIndex((x) => x.n === c.n) + 1 : 0;
  const revealKey = `${R.id}:${c.n}:${S.viewer}`;
  const fresh = who && who.via === "unveil" && !S.seen.has(revealKey);
  if (who) S.seen.add(revealKey);

  const workHtml = work
    ? `<dl class="plain answers">${R.questions.map((q, i) => `<dt><span class="qn">${i + 1}</span>${esc(q.prompt)}</dt><dd>${esc(work[q.id] || "—")}${q.limit && words(work[q.id] ?? "") > q.limit ? ` <small class="wc over">${words(work[q.id] ?? "")} / ${q.limit} words</small>` : ""}</dd>`).join("")}</dl>`
    : `<div class="sealed">${bars(c.doc.work, 3)}<p class="sealed-k">Sealed to ${wi.recipients} panel key${wi.recipients > 1 ? "s" : ""} · ${(wi.bytes / 1024).toFixed(1)} KB · ML-KEM-1024</p></div>`;
  const whoHtml = who
    ? `<dl class="plain ${fresh ? "peel" : ""}">${w.whoFields.map(([k, l]) => `<dt>${esc(l)}</dt><dd><span class="ink-line">${esc(who.who[k])}</span></dd>`).join("")}</dl>
       <p class="check ${who.matches ? "ok" : "bad"}">${who.matches ? "✓ Matches the commitment sealed at application" : "✕ Doesn't match the commitment"}${who.via === "unveil" ? ` · opened at block ${c.unveil!.entry.height}, after ${R.results ? `the results at ${R.results.height}` : `the lock at ${R.lock!.height}`}` : ` · only you can read this until ${R.sealedScores ? "the results" : "the lock"}`}</p>`
    : `<div class="sealed who">${bars(c.doc.commit, 3)}<p class="sealed-k">${c.unveil ? `Unveiled to the panel at block ${c.unveil.entry.height}` : `Sealed to the ${w.applicant.toLowerCase()} · ${(hi.bytes / 1024).toFixed(1)} KB · opens after ${R.sealedScores ? "the results" : "the lock"}`}</p></div>`;

  const revs = R.panel;
  const scoreRows = revs.map((r, ri) => {
    const s = c.scores.get(r), rec = c.recused.get(r);
    if (rec) return `<tr class="recused"><th scope="row">${esc(roleOf(R, r).label)}</th><td colspan="${R.criteria.length + 1}">Stepped aside: recognised the ${esc(w.applicant.toLowerCase())}</td><td>${rec.pq ? `<span class="pq" title="Hybrid ML-DSA-87 signature">ML-DSA</span>` : ""}${txLink(rec.hash, `#${rec.height}`)}</td></tr>`;
    const pq = (e: Entry) => `${e.pq ? `<span class="pq" title="Hybrid ML-DSA-87 signature">ML-DSA</span>` : ""}${txLink(e.hash, `#${e.height}`)}`;
    const sl = c.sealed.get(r);
    if (sl && !s) {
      const own = r === S.viewer ? readMySeal(R, c.n, r) : null;
      if (own) return `<tr class="sealed-row own"><th scope="row">${esc(roleOf(R, r).label)}</th>${R.criteria.map((_, i) => `<td>${own.values[i]}</td>`).join("")}<td class="tot">${weighted(R.criteria, own.values).toFixed(0)}</td><td title="Sealed: only you can see this until you reveal it after the lock">sealed · ${pq(sl.entry)}</td></tr>`;
      return `<tr class="sealed-row"><th scope="row">${esc(roleOf(R, r).label)}</th><td colspan="${R.criteria.length + 1}"><span class="mini-bars" aria-hidden="true">${bars(sl.commit, 1)}</span>Sealed score${R.lock ? ", not revealed yet" : ""}</td><td>${pq(sl.entry)}</td></tr>`;
    }
    return `<tr><th scope="row">${esc(roleOf(R, r).label)}</th>${R.criteria.map((_, i) => `<td>${s ? s.values[i] : "·"}</td>`).join("")}<td class="tot">${s ? weighted(R.criteria, s.values).toFixed(0) : "—"}</td><td>${s ? `${s.entry.pq ? `<span class="pq" title="Hybrid ML-DSA-87 signature">ML-DSA</span>` : ""}${txLink(s.entry.hash, `#${s.entry.height}`)}` : ""}</td></tr>`;
  }).join("");

  const name = who && who.via === "unveil" ? who.who.name : `${w.applicant} #${c.n}`;
  const canScore = me.kind === "reviewer" && !R.lock && !!work && !!actorFor(S.viewer) && !c.recused.has(S.viewer);
  const mine = R.sealedScores ? readMySeal(R, c.n, S.viewer) : c.scores.get(S.viewer);
  const recuseBox = !canScore ? "" : `<div class="recuse"><button class="link-btn" data-act="recuse" data-n="${c.n}" ${S.busy ? "disabled" : ""}>I think I know who this is</button></div>`;
  const scoreForm = canScore ? `<div class="score-form">
    ${R.criteria.map((cr, i) => {
      const k = `sc-${c.n}-${i}`, v = draft(k, String(mine?.values[i] ?? 7));
      return `<label class="slider"><span>${esc(cr.name)} <small>${cr.weight}%</small></span><input type="range" min="1" max="10" step="1" data-w="${cr.weight}" data-draft="${k}" value="${esc(v)}" style="--fill:${fillPct(v)}" aria-valuetext="${esc(v)} out of 10"><output>${esc(v)}</output></label>`;
    }).join("")}
    <div class="wrow"><span>Weighted</span><span><output class="wtotal" data-wtotal>${weighted(R.criteria, R.criteria.map((_, i) => Number(draft(`sc-${c.n}-${i}`, String(mine?.values[i] ?? 7))))).toFixed(0)}</output> <small>/ 100</small></span></div>
    <button class="btn ink lg" data-act="score" data-n="${c.n}" ${S.busy ? "disabled" : ""}>${S.busy ? `<span class="spin"></span>` : ""}${R.sealedScores ? (mine ? "Seal a new score" : "Seal score") : mine ? "Sign a new score" : "Sign and send score"}</button>
  </div>${recuseBox}` : "";

  const others = R.candidates.filter((x) => x.n !== c.n);
  const next = R.candidates.find((x) => x.n > c.n) ?? others[0];
  const isRev = me.kind === "reviewer";
  const mySeal = c.sealed.get(S.viewer), myRec = c.recused.get(S.viewer);
  let state = "";
  if (isRev && myRec) state = `<div class="pstate"><p class="ps-t">You stepped aside</p><p>Recorded at block <span class="mono">${myRec.height}</span>. Your score for ${esc(name)} doesn't count, and the recusal is part of the public record.</p></div>`;
  else if (isRev && R.sealedScores && mySeal && (!S.rescore.has(c.n) || R.lock)) {
    const own = readMySeal(R, c.n, S.viewer);
    state = `<div class="pstate done">
      <div class="ps-head"><span class="ok-dot" aria-hidden="true"></span><div><p class="ps-t">${mySeal.reveal ? `Revealed at block <span class="mono">${mySeal.reveal.height}</span>` : `Sealed at block <span class="mono">${mySeal.entry.height}</span>`}</p><p>${mySeal.reveal ? "It matched the commitment you sealed before the lock." : "The chain holds a commitment, not your score. It must match when you reveal after the lock."}</p></div></div>
      <div class="commit"><span><small>Commitment</small><span class="mono">${mySeal.commit.slice(0, 4)}…${mySeal.commit.slice(-4)}</span></span></div>
      ${own ? `<dl class="own-rows">${R.criteria.map((cr, i) => `<dt>${esc(cr.name)}</dt><dd class="mono">${own.values[i]}</dd>`).join("")}<dt class="sum">Weighted</dt><dd class="mono sum">${weighted(R.criteria, own.values).toFixed(0)}</dd></dl>` : ""}
      <div class="ps-actions">${!R.lock && work ? `<button class="btn ghost" data-act="rescore" data-n="${c.n}">Change score before the lock</button>` : ""}${next ? `<button class="btn quiet sm" data-act="pick" data-n="${next.n}">Next ${esc(w.applicant.toLowerCase())} <span class="kbd">J</span></button>` : ""}</div>
    </div>`;
  } else if (canScore) state = scoreForm + recuseBox;

  const panelTitle = isRev ? "Your score" : "Scores";
  const panelSub = R.sealedScores
    ? isRev ? (R.lock ? "Revealed after the lock, checked against your commitment." : "Private until you reveal it, after the lock.") : (R.lock ? "Revealed after the lock, each checked against its commitment." : "Sealed until the lock. Nobody sees them, the organizer included.")
    : "Each score is a signed transaction.";
  const rank = scoresFinal(R) && t.total != null ? `<div class="rank"><span>${ranked === 1 ? "1st" : ranked === 2 ? "2nd" : ranked === 3 ? "3rd" : `${ranked}th`}</span><b>${t.total.toFixed(1)}</b><small>of 100</small></div>` : t.count ? `<div class="rank pending"><b>${t.total!.toFixed(1)}</b><small>${t.count}/${revs.length - c.recused.size} scores</small></div>` : "";

  const article = `<article class="dossier ${who ? "revealed" : ""}" style="--hue:${hueOf(c)}" aria-label="${esc(w.applicant)} ${c.n}">
    <header class="d-head">
      <div><h2 class="d-n">${who && who.via === "unveil" ? `<span class="hue-dot" aria-hidden="true"></span>${esc(name)}` : `${esc(w.applicant)} <b>#${c.n}</b>`}</h2><p class="d-meta">applied at ${txLink(c.entry.hash, `block ${c.entry.height}`)}${c.entry.pq ? ` · <span class="verified">✓ signature verified</span>` : ""}</p></div>
      ${rank}
    </header>
    <section class="env work"><p class="env-k">Envelope 1 · ${esc(w.work)}</p>${workHtml}${work ? `<p class="same-q">Every ${esc(w.applicant.toLowerCase())} answered the same questions, in the same order, under the same limits.</p>` : ""}</section>
    <section class="env who"><p class="env-k">Envelope 2 · ${esc(w.who)}</p>${whoHtml}</section>
  </article>`;
  const panel = `<section class="spanel" aria-label="${panelTitle}">
    <div class="sp-head"><h2>${panelTitle}</h2><p>${panelSub}</p></div>
    <div class="sp-body">${state}
      <table class="sp-table"><caption>Panel · ${esc(w.applicant)} #${c.n}</caption><thead><tr><th></th>${R.criteria.map((cr) => `<th scope="col" title="${esc(cr.name)}">${esc(cr.name.split(" ")[0])}</th>`).join("")}<th>/100</th><th></th></tr></thead><tbody>${scoreRows}</tbody></table>
    </div>
  </section>`;
  return { article, panel };
}

const hueOf = (c: { doc: any }) => parseInt(String(c.doc.commit).slice(0, 4), 16) % 360;

/** Which applicant the booth has open: the chosen one, else your own application, else the first. */
function selected(R: Round) {
  if (!R.candidates.length) return null;
  const own = R.candidates.find((c) => c.address === S.viewer);
  return R.candidates.find((c) => c.n === S.sel) ?? own ?? R.candidates[0];
}

function queueList(R: Round) {
  const w = WORDS[R.mode], me = roleOf(R, S.viewer), cur = selected(R);
  if (!R.candidates.length) return `<div class="q-empty"><b>No ${esc(w.applicants.toLowerCase())} yet</b><span>They arrive here as each one is sealed.</span></div>`;
  return `<ol class="qlist">${R.candidates.map((c) => {
    const who = readWho(R, c.n, S.viewer), open = who && who.via === "unveil";
    const name = open ? who!.who.name : `${w.applicant} #${c.n}`;
    let sub = "", todo = false, done = false;
    if (me.kind === "reviewer") {
      const sl = c.sealed.get(S.viewer), sc = c.scores.get(S.viewer);
      if (c.recused.has(S.viewer)) sub = "Stepped aside";
      else if (sl?.reveal || (!R.sealedScores && sc)) { sub = R.sealedScores ? "Revealed" : "Scored"; done = true; }
      else if (sl) { sub = R.lock ? "Sealed · reveal it" : "Sealed"; done = true; }
      else if (R.lock) sub = "Not scored";
      else { sub = "To score"; todo = true; }
    } else if (c.address === S.viewer) sub = c.unveil ? "You · unveiled" : "You";
    else sub = c.unveil ? (open ? `Unveiled · #${c.n}` : "Unveiled to the panel") : `Sealed · block ${c.entry.height}`;
    return `<li><button class="qi" data-act="pick" data-n="${c.n}" ${cur?.n === c.n ? 'aria-current="true"' : ""} style="--hue:${hueOf(c)}">
      <span class="q-av ${open ? "lit" : ""}" aria-hidden="true">${open ? esc(String(name).trim().charAt(0)) : ""}</span>
      <span class="q-tx"><span class="q-name">${esc(name)}</span><span class="q-sub ${todo ? "todo" : ""}">${esc(sub)}</span></span>
      ${todo ? `<span class="q-ic todo" role="img" aria-label="To score"></span>` : done ? `<span class="q-ic sealed" role="img" aria-label="Sealed"></span>` : ""}
    </button></li>`;
  }).join("")}</ol>`;
}

function recuseModal(R: Round) {
  if (!S.confirmRecuse) return "";
  const w = WORDS[R.mode], c = R.candidates.find((x) => x.n === S.confirmRecuse);
  if (!c) return "";
  const sealed = c.sealed.has(S.viewer) || c.scores.has(S.viewer);
  return `<div class="scrim" data-act="recuse-no"></div>
  <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="rc-t" aria-describedby="rc-b">
    <h2 id="rc-t">Step aside from ${esc(w.applicant)} #${c.n}?</h2>
    <p id="rc-b">This goes on the public record at the next block. ${sealed ? "The score you sealed for them is withdrawn, and you" : "You"} won't score them again. Nobody learns who you think they are.</p>
    <div class="row end"><button class="btn ghost" data-act="recuse-no" data-autofocus ${S.busy ? "disabled" : ""}>Keep scoring</button><button class="btn danger" data-act="recuse-yes" data-n="${c.n}" ${S.busy ? "disabled" : ""}>Step aside</button></div>
  </div>`;
}

function docket(R: Round) {
  const w = WORDS[R.mode];
  const what = (e: Entry) => {
    const who = esc(roleOf(R, e.sender).label);
    switch (e.kind) {
      case "open": return `${who} opened the round`;
      case "key": return `${who} bound a sealing key`;
      case "apply": return `${who} sealed an application`;
      case "score": return `${who} scored #${esc(e.args[0])}`;
      case "seal": return `${who} sealed a score for #${esc(e.args[0])}`;
      case "reveal": return `${who} revealed their score for #${esc(e.args[0])}`;
      case "results": return `${who} published the results`;
      case "lock": return `${who} locked the scores`;
      case "recuse": return `${who} recognised #${esc(e.args[0])} and stepped aside`;
      case "unveil": return `${who} unveiled to the panel`;
      default: return `${who}: ${esc(e.kind)}`;
    }
  };
  const checks = orderChecks(R);
  const keyRows = R.panel.map((p, i) => {
    const k = S.keyChecks.get(`${R.id}:${p}`);
    const label = esc(roleOf(R, p).label);
    if (!R.keys.has(p)) return `<li class="wait">○ ${label}: no key yet</li>`;
    if (!k) return `<li class="wait">◌ ${label}: checking the ML-DSA binding…</li>`;
    return `<li class="${k.ok ? "ok" : "bad"}">${k.ok ? "✓" : "✕"} ${label}: ${k.ok ? `binding verified on chain${k.type ? ` (${esc(k.type)})` : ""}${k.registry ? " · same key in the chain's KEM registry" : ""}` : esc(k.why)}</li>`;
  }).join("");
  const proof = `<div class="proof">
      <p class="eyebrow">What the chain proves</p>
      <ul class="checks">${checks.map((c) => `<li class="${c.ok ? "ok" : c.wait ? "wait" : "bad"}">${c.ok ? "✓" : c.wait ? "○" : "✕"} ${esc(c.text)}</li>`).join("")}${keyRows}</ul>
    </div>`;
  const ledger = `<div class="scrim light ${S.drawer ? "" : "gone"}" data-act="ledger-close"></div>
  <aside class="drawer ${S.drawer ? "open" : ""}" role="dialog" aria-modal="true" aria-label="Round ledger" ${S.drawer ? "" : "aria-hidden=\"true\" inert"}>
    <div class="dr-head"><div><p class="dr-t">Ledger</p><p class="dr-s">Every step of round ${esc(R.id)}, newest first · ${R.entries.length} transaction${R.entries.length === 1 ? "" : "s"} to <span class="mono" title="${R.mailbox}">${short(R.mailbox)}</span></p></div><button class="btn quiet sm" data-act="ledger-close" aria-label="Close ledger" data-autofocus>✕</button></div>
    <ol class="entries">${[...R.entries].reverse().map((e) => `<li class="e-${e.kind} ${e.ok ? "" : "ignored"}">
      <span class="e-k">${esc(e.kind)}</span>
      <div class="e-body"><p>${what(e)}</p><p class="e-meta">block ${e.height} · ${clock(e.time)} ${e.pq ? `<span class="pq">ML-DSA</span>` : ""} ${txLink(e.hash)}</p>${!e.ok ? `<p class="e-why">Ignored: ${esc(e.why)}</p>` : e.note ? `<p class="e-why soft">${esc(e.note)}</p>` : ""}</div>
    </li>`).join("")}</ol>
    <p class="fine dr-foot">${esc(w.round)} ${R.id} · every step is a 1 uqor send to the mailbox with a memo; documents are stored by SHA-256 and re-checked on read. Anyone can check this order.</p>
  </aside>`;
  return { proof, ledger };
}

function roundPage() {
  const R = S.round;
  if (!R) return `<main class="narrow"><p class="eyebrow">Round ${esc(S.route.id)}</p>${S.roundErr ? `<p class="lede">${esc(S.roundErr)}</p>` : `<p class="lede"><span class="spin"></span> Reading the ledger…</p>`}</main>`;
  if (!R.open) return `<main class="narrow"><p class="eyebrow">Round ${esc(R.id)}</p><p class="lede">${esc(S.roundErr)}</p></main>`;
  const w = WORDS[R.mode];
  const cur = selected(R), d = cur ? dossier(R, R.candidates.indexOf(cur)) : null, dk = docket(R);
  return `<main class="round">
    <section class="round-head">
      <p class="eyebrow">${esc(w.round)} · ${esc(R.id)} · opened at ${txLink(R.open.hash, `block ${R.open.height}`)}</p>
      <h1 class="h-page">${esc(R.doc.title)}</h1>
      <p class="lede">${esc(R.doc.brief)}</p>
      <div class="crit-chips">${R.criteria.map((c) => `<span>${esc(c.name)} <b>${c.weight}</b></span>`).join("")}</div>
      ${R.closesAt ? countdown(R) : ""}
    </section>
    ${rehearsalBar(R)}
    <div class="booth">
      <nav class="queue" aria-label="${esc(w.applicants)} and round">
        ${viewerBar(R)}
        <div class="q-block"><p class="q-k"><span>${esc(w.applicants)}</span><span class="mono">${R.candidates.length}</span></p>${queueList(R)}</div>
        <div class="q-block"><p class="q-k"><span>Round</span></p>${stages(R)}</div>
        <p class="q-keys"><span class="kbd">J</span><span class="kbd">K</span> move <span class="kbd">L</span> ledger</p>
      </nav>
      <section class="reading" aria-label="${esc(w.applicant)}">
        ${cuePanel(R)}
        ${d ? d.article : `<div class="r-empty"><span class="r-ic" aria-hidden="true"></span><h2>Nothing to read yet</h2><p>${R.keysReadyAt ? `${esc(w.applicants)} appear on the left as they seal.` : `Applications open once the panel has bound its keys: ${R.panel.filter((p) => R.keys.has(p)).length} of ${R.panel.length} so far.`}</p></div>`}
      </section>
      <aside class="side" aria-label="Scores and proof">
        ${d ? d.panel : ""}
        ${dk.proof}
        <button class="btn ghost ledger-btn" data-act="ledger">Open the ledger · ${R.entries.length} transaction${R.entries.length === 1 ? "" : "s"}</button>
      </aside>
    </div>
    ${dk.ledger}
    ${recuseModal(R)}
    <div class="toast-dock" aria-live="polite">${toast()}</div>
  </main>`;
}

function render() {
  const app = $("#app")!;
  const body = S.route.name === "round" ? roundPage() : S.route.name === "rehearse" ? rehearsePage(asMode(S.route.id)) : S.route.name === "new" ? newPage() : home();
  const had = document.querySelector(".modal, .drawer.open");
  app.innerHTML = `${header()}${body}<footer class="foot">Testnet only (qorechain-diana) · ML-KEM-1024 via QoreSeal · ML-DSA-87 via QoreSign · <a href="https://github.com/emer-eth/blind-panel" target="_blank" rel="noreferrer">source</a></footer>`;
  if (!had) (document.querySelector('.modal [data-autofocus], .drawer.open [data-autofocus]') as HTMLElement | null)?.focus({ preventScroll: true });
}

// ---------- events ----------
document.addEventListener("input", (ev) => {
  const t = ev.target as HTMLInputElement;
  if (t.dataset.q && t.dataset.field && S.questions) {
    const q = S.questions[Number(t.dataset.q)], f = t.dataset.field;
    if (f === "prompt") q.prompt = t.value;
    if (f === "limit") q.limit = Number(t.value) || 150;
    if (f === "options") q.options = t.value.split(",");
    return;
  }
  const k = t.dataset.draft;
  if (!k) return;
  S.drafts[k] = t.value;
  if (t.type === "range") { const o = t.parentElement?.querySelector("output"); if (o) o.textContent = t.value; t.style.setProperty("--fill", fillPct(t.value)); }
  if (k.startsWith("ap-")) {
    if (S.leakAck) { S.leakAck = false; const b = document.querySelector<HTMLElement>('[data-act="apply"]'); if (b) b.textContent = "Seal both and apply"; }
    refreshApply();
  }
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.target as HTMLElement).id === "audit-id") { ev.preventDefault(); goAudit(); }
});
document.addEventListener("change", async (ev) => {
  const t = ev.target as HTMLInputElement;
  if (t.dataset.field === "kind" && S.questions) {
    const q = S.questions[Number(t.dataset.q)];
    q.kind = t.value === "choice" ? "choice" : "text";
    if (q.kind === "choice" && !q.options?.length) q.options = ["Yes", "No"];
    if (q.kind === "text") q.limit ??= 150;
    render(); return;
  }
  if (t.dataset.act === "restore" && t.files?.[0]) {
    try { const acct = await restoreFile(t.files[0]); S.toast = { kind: "ok", text: `Loaded a backup for ${short(acct)}.` }; }
    catch (e) { S.toast = { kind: "bad", text: friendly(e) }; }
    render();
  }
});
function goAudit() {
  const id = (S.drafts.audit ?? "").trim().toLowerCase().replace(/^.*#\/r\//, "");
  if (/^[0-9a-f]{8}$/.test(id)) location.hash = `#/r/${id}`;
  else { S.toast = { kind: "bad", text: "A round id is 8 characters, 0–9 and a–f." }; render(); }
}

document.addEventListener("click", async (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || el.tagName === "INPUT") return;
  const act = el.dataset.act!;
  const R = S.round;
  if (el.tagName === "BUTTON") ev.preventDefault();
  switch (act) {
    case "qorex":
      try { S.qorex = await connectQorex(); if (S.route.name === "round") setViewer(S.qorex); }
      catch (e) { S.toast = { kind: "bad", text: friendly(e) }; }
      render(); break;
    case "audit": goAudit(); break;
    case "to-audit": document.getElementById("audit")?.scrollIntoView({ behavior: "smooth", block: "center" }); (document.getElementById("audit-id") as HTMLInputElement | null)?.focus({ preventScroll: true }); break;
    case "rehearse": rehearse(asMode(el.dataset.mode)); break;
    case "new-mode": S.drafts["new-mode"] = el.dataset.mode!; S.questions = null; for (const k of Object.keys(S.drafts)) if (/^new-(title|brief|c\d|w\d)$/.test(k)) delete S.drafts[k]; render(); break;
    case "open-round": {
      const mode = (draft("new-mode", "hackathon") as Mode), p = TEMPLATE[mode];
      const panel = draft("new-panel", S.qorex).split(/[\s,]+/).filter(Boolean);
      const criteria = p.criteria.map((c, i) => ({ name: draft(`new-c${i}`, c.name).trim() || c.name, weight: Math.max(0, Math.min(100, Number(draft(`new-w${i}`, String(c.weight))) || 0)) }));
      if (!panel.length || panel.some((x) => !/^qor1[0-9a-z]{38,58}$/.test(x))) { S.toast = { kind: "bad", text: "Each panel line must be a qor1 address." }; render(); break; }
      if (criteria.reduce((s, c) => s + c.weight, 0) !== 100) { S.toast = { kind: "bad", text: "The weights must add up to 100." }; render(); break; }
      const questions = questionsDraft(mode).map((q, i) => ({ ...q, id: `q${i + 1}`, prompt: q.prompt.trim(), options: q.kind === "choice" ? (q.options ?? []).map((o) => o.trim()).filter(Boolean) : undefined, limit: q.kind === "text" ? Math.max(10, Math.min(1000, Math.round(q.limit ?? 150))) : undefined }));
      if (questions.some((q) => !q.prompt)) { S.toast = { kind: "bad", text: "Every question needs some text." }; render(); break; }
      if (questions.some((q) => q.kind === "choice" && q.options!.length < 2)) { S.toast = { kind: "bad", text: "A pick-one question needs at least two choices." }; render(); break; }
      const close = new Date(draft("new-close", localInput(Date.now() + 3 * 86_400_000))).getTime();
      if (!Number.isFinite(close) || close < Date.now() + 5 * 60_000) { S.toast = { kind: "bad", text: "Set the closing time at least 5 minutes from now." }; render(); break; }
      let id = "";
      await run("Opening the round in QoreX", async () => { const r = await openRound(qorexActor(S.qorex), { mode, title: draft("new-title", p.title).trim(), brief: draft("new-brief", p.brief).trim(), criteria, questions, panel, closesAt: new Date(close).toISOString() }); id = r.id; return r; }, "Round opened");
      if (id) { local.set(`bus:viewer:${id}`, S.qorex); location.hash = `#/r/${id}`; }
      break;
    }
    case "q-add": S.questions?.push({ id: `q${Date.now()}`, prompt: "", kind: "text", limit: 100 }); render(); break;
    case "q-remove": S.questions?.splice(Number(el.dataset.i), 1); render(); break;
    case "view": setViewer(el.dataset.addr ?? ""); break;
    case "pick": S.sel = Number(el.dataset.n); S.toast = null; render(); document.querySelector(".reading")?.scrollIntoView({ block: "start", behavior: "smooth" }); break;
    case "ledger": S.drawer = true; render(); break;
    case "ledger-close": S.drawer = false; render(); (document.querySelector('[data-act="ledger"]') as HTMLElement | null)?.focus(); break;
    case "rescore": S.rescore.add(Number(el.dataset.n)); render(); break;
    case "play": playCue(); break;
    case "play-all": playAll(); break;
    case "copy-link": navigator.clipboard?.writeText(location.href).then(() => { S.toast = { kind: "ok", text: "Invite link copied." }; render(); }); break;
    case "backup": backupFile(S.viewer).then((r) => { if (r !== "none") { S.toast = { kind: "ok", text: r === "shared" ? "Backup shared. Keep that file private." : "If no file appeared (some wallet browsers block downloads), use Copy backup instead." }; render(); } }); break;
    case "backup-copy": {
      const text = backupText(S.viewer);
      if (!text) break;
      navigator.clipboard?.writeText(text)
        .then(() => { S.toast = { kind: "ok", text: "Backup copied. Paste it somewhere private, like a password manager or a note only you can see. Never paste it into a chat: anyone with it can read what's sealed to you." }; })
        .catch(() => { S.toast = { kind: "bad", text: "This browser wouldn't copy. Try Download key backup." }; })
        .finally(render);
      break;
    }
    case "restore-text":
      try { const acct = restoreText(S.drafts["restore-text"] ?? ""); S.drafts["restore-text"] = ""; S.toast = { kind: "ok", text: `Loaded a backup for ${short(acct)}.` }; }
      catch (e) { S.toast = { kind: "bad", text: friendly(e) }; }
      render(); break;
  }
  if (!R) return;
  const a = actorFor(S.viewer);
  if (!a) return;
  switch (act) {
    case "publish-key": run("Binding your sealing key", () => publishKey(a, R), "Key bound and published"); break;
    case "apply": {
      const answers = answersNow(R), who = whoNow(R);
      const bad = (text: string) => { S.toast = { kind: "bad", text }; render(); };
      const missing = R.questions.findIndex((q) => !answers[q.id]?.trim());
      if (missing >= 0) { bad(`Answer question ${missing + 1} first.`); break; }
      const over = R.questions.findIndex((q) => q.limit && words(answers[q.id]) > q.limit);
      if (over >= 0) { bad(`Answer ${over + 1} is over its ${R.questions[over].limit}-word limit.`); break; }
      if (!who.name?.trim()) { bad(`Fill in ${WORDS[R.mode].whoFields[0][1].toLowerCase()} in envelope 2. Only you can read it until the lock.`); break; }
      const leaks = leaksNow(R);
      if (leaks.length && !S.leakAck) { S.leakAck = true; bad(`${leaks.length} possible giveaway${leaks.length > 1 ? "s" : ""} in your answers. Remove ${leaks.length > 1 ? "them" : "it"}, or press "Seal anyway".`); break; }
      S.leakAck = false;
      const trim = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.trim()]));
      run("Sealing both envelopes", () => apply(a, R, trim(answers), trim(who)), "Sealed and applied");
      break;
    }
    case "redact": {
      const l = leaksNow(R)[Number(el.dataset.i)];
      if (l) { S.drafts[`ap-q-${l.q}`] = redact(answersNow(R)[l.q], l); S.leakAck = false; S.toast = null; render(); }
      break;
    }
    case "recuse": S.confirmRecuse = Number(el.dataset.n); render(); break;
    case "recuse-no": { const n = S.confirmRecuse; S.confirmRecuse = 0; render(); (document.querySelector(`[data-act="recuse"][data-n="${n}"]`) as HTMLElement | null)?.focus(); break; }
    case "recuse-yes": { const n = Number(el.dataset.n); S.confirmRecuse = 0; run(`Stepping aside for #${n}`, () => recuse(a, R, n), "Stepped aside, on the record"); break; }
    case "score": {
      const n = Number(el.dataset.n);
      const prev = R.sealedScores ? readMySeal(R, n, a.address) : R.candidates.find((c) => c.n === n)?.scores.get(a.address);
      const values = R.criteria.map((_, i) => Number(draft(`sc-${n}-${i}`, String(prev?.values[i] ?? 7))));
      run(R.sealedScores ? `Sealing your score for #${n}` : `Signing your score for #${n}`, () => score(a, R, n, values).then((r) => { S.rescore.delete(n); return r; }), R.sealedScores ? "Score sealed" : "Score signed");
      break;
    }
    case "lock": run("Locking the scores", () => lock(a, R), "Scores locked"); break;
    case "reveal": run("Revealing your sealed scores", () => reveal(a, R), "Scores revealed"); break;
    case "results-ask": S.confirmResults = true; render(); break;
    case "results-no": S.confirmResults = false; render(); break;
    case "results": S.confirmResults = false; run("Publishing the results", () => publishResults(a, R), "Results published"); break;
    case "unveil": run("Unveiling to the panel", () => unveil(a, R, Number(el.dataset.n)), "Unveiled"); break;
  }
});

window.addEventListener("hashchange", parseRoute);
parseRoute();

// ---------- booth keys, hold-to-lock, live total ----------
document.addEventListener("keydown", (ev) => {
  const t = ev.target as HTMLElement;
  if (ev.key === "Escape" && (S.confirmRecuse || S.drawer)) { if (!S.busy) { S.confirmRecuse = 0; S.drawer = false; render(); } return; }
  if (ev.metaKey || ev.ctrlKey || ev.altKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || S.route.name !== "round" || !S.round || S.confirmRecuse) return;
  const R = S.round, cur = selected(R);
  if ((ev.key === "j" || ev.key === "k") && cur) {
    const i = R.candidates.indexOf(cur) + (ev.key === "j" ? 1 : -1);
    if (R.candidates[i]) { S.sel = R.candidates[i].n; render(); }
  }
  if (ev.key === "l") { S.drawer = !S.drawer; render(); }
});

let holdTimer = 0;
function holdStart(el: HTMLElement) {
  if ((el as HTMLButtonElement).disabled || S.holding) return;
  S.holding = true; el.classList.add("holding");
  el.querySelector(".hold-l")!.textContent = "Keep holding…";
  holdTimer = window.setTimeout(() => {
    S.holding = false; el.classList.remove("holding");
    const R = S.round, a = actorFor(S.viewer);
    if (R && a && el.dataset.hold === "lock") run("Locking the scores", () => lock(a, R), "Scores locked. Scoring has ended for good");
  }, 1200);
}
function holdEnd() {
  if (!S.holding) return;
  clearTimeout(holdTimer); S.holding = false;
  const el = document.querySelector<HTMLElement>("[data-hold].holding");
  if (el) { el.classList.remove("holding"); el.querySelector(".hold-l")!.textContent = "Hold to lock the scores"; }
}
document.addEventListener("pointerdown", (ev) => { const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-hold]"); if (el) { ev.preventDefault(); holdStart(el); } });
for (const e of ["pointerup", "pointercancel", "pointerleave", "blur"]) document.addEventListener(e, holdEnd, true);
document.addEventListener("keydown", (ev) => { const el = (ev.target as HTMLElement).closest?.<HTMLElement>("[data-hold]"); if (el && (ev.key === " " || ev.key === "Enter")) { ev.preventDefault(); if (!ev.repeat) holdStart(el); } });
document.addEventListener("keyup", (ev) => { if (ev.key === " " || ev.key === "Enter") holdEnd(); });

document.addEventListener("input", (ev) => {
  const t = ev.target as HTMLInputElement;
  if (t.type !== "range" || !t.dataset.w) return;
  const form = t.closest(".score-form"), out = form?.querySelector<HTMLElement>("[data-wtotal]");
  if (!form || !out) return;
  const total = Array.from(form.querySelectorAll<HTMLInputElement>("input[type=range][data-w]")).reduce((s, x) => s + (Number(x.value) / 10) * Number(x.dataset.w), 0);
  out.textContent = total.toFixed(0);
});
