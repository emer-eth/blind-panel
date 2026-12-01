// Soundcheck: can a QoreX wallet carry a post-quantum sealing key for Blind Until Scored?
//
// QoreX signs and sends, but it does not decrypt for websites. So the sealing key (ML-KEM-1024) is made and
// kept in this browser, bound to the wallet with a hybrid ML-DSA-87 message signature, and, if QoreX allows
// it, published in the chain's KEM key registry. Each cue below checks one of those, and the report at the
// end says exactly what worked. Nothing secret leaves the page: only public keys, signatures and transactions.
import "./soundcheck.css";
import { generateSealKeys, open, seal, sealKeysFromSeed, buildRegisterKemKeyMessage, toHex, fromHex, type SealKeyPair } from "@qorechain/qoreseal";
import { fetchKemKey, sealToAddresses } from "@qorechain/qoreseal/network";
import { fetchPqKeyStatus, verifyMessageWithChain } from "@qorechain/qoresign/network";

const REST = "https://api-testnet.qore.host";
const CHAIN_ID = "qorechain-diana";
const PURPOSE = "bus/skills";
const EXPLORER = "https://explore.qore.network";

type Status = "idle" | "busy" | "pass" | "warn" | "fail";
type Qorex = {
  native?: {
    enable(chainId: string): Promise<unknown>;
    getKey(chainId: string): Promise<{ bech32Address: string; algo: string }>;
    signArbitrary(chainId: string, signer: string, data: string): Promise<any>;
    signAndBroadcast(req: { chainId: string; messages: { typeUrl: string; value: Uint8Array | string }[]; memo?: string; gasLimit?: number }): Promise<{ txHash: string; code: number; height?: number; shield?: string }>;
    capabilities?: string[];
  };
};
declare global { interface Window { qorex?: Qorex } }

// ---------- state ----------
const S = {
  address: "" as string,
  balance: "" as string,
  pqRegistered: null as boolean | null,
  keys: null as SealKeyPair | null,
  keyIsNew: false,
  binding: null as null | { message: string; verified: boolean; possessionProven: boolean; signatureType: string },
  registry: null as null | { ok: boolean; code?: number; txHash?: string; shield?: string; reason?: string; matches?: boolean },
  seal: null as null | { bytes: number; route: string; opened: boolean; strangerRefused: boolean },
  status: { connect: "idle", key: "idle", bind: "idle", register: "idle", seal: "idle" } as Record<string, Status>,
  notes: {} as Record<string, string>,
};

// ---------- helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode: key lives for this visit only */ } },
};
const short = (a: string) => (a.length > 20 ? `${a.slice(0, 10)}…${a.slice(-6)}` : a);
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => String((e as any)?.message ?? e).replace(/\s+/g, " ").slice(0, 220);
/** QoreX refuses a request for a network other than the one it is on. Say how to switch, not what failed. */
const wrongNetwork = (t: string) => /does not match the active network|qorechain-vladi/i.test(t);
const SWITCH = "QoreX is on mainnet. Open QoreX → Settings → turn on developer mode → pick Testnet (diana), then press the button again. Nothing was signed.";

async function waitForQorex(ms = 2500): Promise<Qorex | undefined> {
  const t = Date.now();
  while (Date.now() - t < ms) { if (window.qorex?.native) return window.qorex; await sleep(150); }
  return window.qorex?.native ? window.qorex : undefined;
}

/** A key's fingerprint drawn as an 8 × 8 brass seal, so two keys are easy to tell apart at a glance. */
async function glyph(pub: Uint8Array) {
  const h = await sha256(pub);
  let dots = "";
  for (let i = 0; i < 64; i++) {
    const on = (h[i >> 3] >> (i & 7)) & 1;
    const x = 6 + (i % 8) * 11, y = 6 + Math.floor(i / 8) * 11;
    dots += on ? `<circle cx="${x}" cy="${y}" r="3.6"/>` : `<circle cx="${x}" cy="${y}" r="1.3" class="off"/>`;
  }
  return { svg: `<svg viewBox="0 0 89 89" class="glyph" aria-hidden="true">${dots}</svg>`, hex: toHex(h).slice(0, 16) };
}

// ---------- cues ----------
async function connect() {
  setStatus("connect", "busy", "Looking for QoreX…");
  const q = await waitForQorex();
  if (!q?.native) return setStatus("connect", "fail", "QoreX isn't in this browser. Install the extension, reload, and try again.");
  try {
    await q.native.enable(CHAIN_ID);
    const key = await q.native.getKey(CHAIN_ID);
    S.address = key.bech32Address;
  } catch (e) {
    return setStatus("connect", "fail", wrongNetwork(errText(e)) ? SWITCH : /4001|reject/i.test(errText(e)) ? "You declined the connection." : `QoreX said: ${errText(e)}. Is it on testnet (developer mode → testnet)?`);
  }
  try {
    const [pq, bal] = await Promise.all([
      fetchPqKeyStatus({ rest: REST, address: S.address }),
      fetch(`${REST}/cosmos/bank/v1beta1/balances/${S.address}/by_denom?denom=uqor`).then((r) => r.json()),
    ]);
    S.pqRegistered = pq.registered;
    S.balance = (Number(bal?.balance?.amount ?? 0) / 1e6).toFixed(2);
  } catch { /* the reads are informative only */ }
  const seed = store.get(`bus:seed:${S.address}`);
  if (seed) { S.keys = sealKeysFromSeed(fromHex(seed)); S.keyIsNew = false; }
  setStatus("connect", "pass", "");
  if (S.keys) await showKey();
  render();
}

async function makeKey() {
  if (!S.address) return;
  S.keys = generateSealKeys();
  S.keyIsNew = true;
  store.set(`bus:seed:${S.address}`, toHex(S.keys.seed));
  S.binding = null; S.registry = null; S.seal = null;
  for (const k of ["bind", "register", "seal"]) S.status[k] = "idle";
  await showKey();
  render();
}

async function showKey() {
  if (!S.keys) return;
  const g = await glyph(S.keys.mlkemPublicKey);
  S.notes.glyph = g.svg; S.notes.fingerprint = g.hex;
  S.status.key = "pass";
}

function downloadBackup() {
  if (!S.keys) return;
  const blob = new Blob([JSON.stringify({ app: "blind-until-scored", network: CHAIN_ID, account: S.address, kind: "qoreseal-seed", seedHex: toHex(S.keys.seed), note: "Anyone with this file can open what is sealed to you. Keep it offline." }, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `sealing-key-${S.address.slice(-6)}.json` });
  a.click(); URL.revokeObjectURL(a.href);
}

async function bind() {
  const q = window.qorex?.native;
  if (!q || !S.keys) return;
  setStatus("bind", "busy", "Approve the message in QoreX…");
  const fp = toHex(await sha256(S.keys.mlkemPublicKey));
  const message = `Blind Until Scored: my sealing key\naccount ${S.address}\nML-KEM-1024 key sha256 ${fp}\nsigned ${new Date().toISOString()}`;
  try {
    const sig = await q.signArbitrary(CHAIN_ID, S.address, message);
    const v = await verifyMessageWithChain({ rest: REST, chainId: CHAIN_ID, signer: S.address, data: message, signature: sig, requirePq: true });
    S.binding = { message, verified: true, possessionProven: v.possessionProven, signatureType: sig?.signatureType ?? "?" };
    setStatus("bind", "pass", "");
  } catch (e) {
    const t = errText(e);
    S.binding = { message, verified: false, possessionProven: false, signatureType: "" };
    setStatus("bind", "fail", wrongNetwork(t) ? SWITCH : /4001|reject/i.test(t) ? "You declined the signature." : `Not verified: ${t}`);
  }
  render();
}

async function register() {
  const q = window.qorex?.native;
  if (!q || !S.keys) return;
  setStatus("register", "busy", "Approve the transaction in QoreX…");
  const msg = buildRegisterKemKeyMessage({ sender: S.address, mlkemPublicKey: S.keys.mlkemPublicKey });
  try {
    const res = await q.signAndBroadcast({ chainId: CHAIN_ID, messages: [{ typeUrl: msg.typeUrl, value: msg.value }], memo: "blind-until-scored soundcheck", gasLimit: 600_000 });
    if (res.code !== 0) {
      S.registry = { ok: false, code: res.code, txHash: res.txHash, reason: `the chain refused it (code ${res.code})` };
      setStatus("register", "fail", `The chain refused it (code ${res.code}).`);
    } else {
      let matches = false;
      for (let i = 0; i < 12 && !matches; i++) {
        const k = await fetchKemKey({ rest: REST, address: S.address }).catch(() => null);
        matches = !!k?.registered && toHex(k.publicKey!) === toHex(S.keys.mlkemPublicKey);
        if (!matches) await sleep(1500);
      }
      S.registry = { ok: true, code: 0, txHash: res.txHash, shield: res.shield, matches };
      setStatus("register", matches ? "pass" : "warn", matches ? "" : "Sent, but the registry doesn't show the key yet.");
    }
  } catch (e) {
    const t = errText(e);
    const declined = /4001|signature rejected/i.test(t);
    S.registry = { ok: false, reason: declined ? "you declined" : t };
    // A refusal by the wallet is a real answer, not a crash: the binding in cue 3 is the fallback.
    if (wrongNetwork(t)) { S.registry = null; return setStatus("register", "fail", SWITCH); }
    setStatus("register", declined ? "fail" : "warn", declined ? "You declined the transaction." : `QoreX wouldn't send it: ${t}`);
  }
  render();
}

async function sealAndOpen() {
  if (!S.keys) return;
  setStatus("seal", "busy", "Sealing…");
  const text = ($<HTMLTextAreaElement>("#sample")?.value || "").trim() || "Candidate #7. Skills: rebuilt a payments API to serve 2M requests a day. Take-home: 18 / 20.";
  const plaintext = new TextEncoder().encode(text);
  try {
    let envelope: Uint8Array, route: string;
    if (S.registry?.matches) {
      envelope = await sealToAddresses({ rest: REST, chainId: CHAIN_ID, purpose: PURPOSE, mode: "mlkem", recipients: [{ address: S.address }], plaintext });
      route = "to your address, key read from the chain's registry";
    } else {
      envelope = seal({ chainId: CHAIN_ID, purpose: PURPOSE, mode: "mlkem", recipients: [{ mlkemPublicKey: S.keys.mlkemPublicKey }], plaintext });
      route = "to the key you bound in cue 3";
    }
    S.notes.cipher = toHex(envelope.slice(56, 56 + 420));
    S.notes.plain = text;
    S.seal = { bytes: envelope.length, route, opened: false, strangerRefused: false };
    (S as any).envelope = envelope;
    setStatus("seal", "busy", "");
  } catch (e) {
    setStatus("seal", "fail", `Sealing failed: ${errText(e)}`);
  }
  render();
}

function openAs(who: "you" | "stranger") {
  const envelope: Uint8Array | undefined = (S as any).envelope;
  if (!envelope || !S.keys || !S.seal) return;
  const keys = who === "you" ? S.keys : generateSealKeys();
  try {
    const out = new TextDecoder().decode(open({ chainId: CHAIN_ID, purpose: PURPOSE, envelope, keys }));
    if (who === "you") S.seal.opened = out === S.notes.plain;
    else S.seal.strangerRefused = false;
  } catch {
    if (who === "you") S.notes.seal = "Your key couldn't open it. That's a real failure: it's in the report.";
    if (who === "stranger") { S.seal.strangerRefused = true; const scr = $("#screen"); scr?.classList.remove("shake"); void scr?.offsetWidth; scr?.classList.add("shake"); }
  }
  if (S.seal.opened && S.seal.strangerRefused) S.status.seal = "pass";
  else if (S.seal.opened) S.status.seal = "busy";
  render();
}

// ---------- report ----------
function report() {
  return {
    soundcheck: "blind-until-scored",
    at: new Date().toISOString(),
    network: CHAIN_ID,
    account: S.address || null,
    qorex: { present: !!window.qorex?.native, capabilities: window.qorex?.native?.capabilities ?? null },
    mlDsaKeyRegistered: S.pqRegistered,
    sealingKey: S.keys ? { fingerprint: S.notes.fingerprint, madeThisVisit: S.keyIsNew } : null,
    binding: S.binding ? { verifiedOnChain: S.binding.verified, possessionProven: S.binding.possessionProven, signatureType: S.binding.signatureType } : null,
    registryThroughQorex: S.registry,
    sealAndOpen: S.seal,
    browser: navigator.userAgent.replace(/\(.*?\)/, "").trim().slice(0, 120),
  };
}

// ---------- view ----------
function setStatus(cue: string, st: Status, note: string) { S.status[cue] = st; S.notes[cue] = note; render(); }

const pill: Record<Status, string> = { idle: "", busy: "In progress", pass: "Passed", warn: "Answered", fail: "Stopped" };

function cue(id: string, n: number, title: string, why: string, body: string, enabled: boolean) {
  const st = S.status[id];
  return `
  <li class="cue ${st} ${enabled ? "" : "locked"}" aria-labelledby="cue-${id}">
    <div class="cue-n" aria-hidden="true">${st === "pass" ? "✓" : n}</div>
    <div class="cue-main">
      <div class="cue-head">
        <h3 id="cue-${id}">${title}</h3>
        ${pill[st] ? `<span class="pill ${st}">${pill[st]}</span>` : ""}
      </div>
      <p class="why">${why}</p>
      ${S.notes[id] ? `<p class="note ${st}" role="status">${S.notes[id]}</p>` : ""}
      ${body}
    </div>
  </li>`;
}

function render() {
  const has = !!window.qorex?.native;
  const r = report();
  const sealPanel = S.seal ? `
      <div class="stage">
        <div class="behind">
          <p class="behind-label">What the reviewer reads</p>
          <p class="plain">${escapeHtml(S.notes.plain ?? "")}</p>
        </div>
        <div id="screen" class="screen ${S.seal.opened ? "up" : ""}" aria-hidden="${S.seal.opened}">
          <div class="slats"></div>
          <p class="cipher">${S.notes.cipher ?? ""}</p>
          <p class="screen-label">Sealed · ${S.seal.bytes.toLocaleString()} bytes · ML-KEM-1024</p>
        </div>
      </div>
      <p class="fine">Sealed ${S.seal.route}.</p>
      <div class="row">
        <button class="btn brass" data-act="open-you" ${S.seal.opened ? "disabled" : ""}>Open with my key</button>
        <button class="btn ghost" data-act="open-stranger">Try with a stranger's key</button>
      </div>
      <ul class="checks">
        <li class="${S.seal.opened ? "ok" : ""}">${S.seal.opened ? "✓" : "○"} Your key opens it</li>
        <li class="${S.seal.strangerRefused ? "ok" : ""}">${S.seal.strangerRefused ? "✓" : "○"} A stranger's key is turned away</li>
      </ul>` : "";

  $("#app").innerHTML = `
  <header class="top">
    <div class="mark">
      <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7 6h18v13c0 4-4 7-9 7s-9-3-9-7z" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M11 11v9M16 11v11M21 11v9" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
      <span>Blind Until Scored</span>
    </div>
    <span class="net"><i></i>QoreChain testnet · diana</span>
  </header>

  <main>
    <section class="hero">
      <p class="eyebrow">Soundcheck</p>
      <h1>Before anyone is judged, <em>the screen goes up.</em></h1>
      <p class="lede">Reviewers score the work first and learn whose it is after. That only works if each reviewer can hold a sealing key that a quantum computer can't break. Five cues check that your QoreX wallet can carry one.</p>
      <p class="privacy">Your sealing key is made in this browser and never leaves it. QoreX only signs.</p>
    </section>

    <ol class="cues">
      ${cue("connect", 1, "Connect QoreX", "Testnet only. The page reads your address and whether your post-quantum signing key is registered.",
        S.address ? `<dl class="facts"><div><dt>Account</dt><dd class="mono">${short(S.address)}</dd></div><div><dt>Balance</dt><dd class="mono">${S.balance || "?"} QOR</dd></div><div><dt>ML-DSA-87 key</dt><dd>${S.pqRegistered ? "Registered" : S.pqRegistered === false ? "Not registered" : "?"}</dd></div></dl>${S.pqRegistered === false ? `<p class="fine warn-text">Register your post-quantum key from QoreX's own screens first, or cue 3 can't be checked.</p>` : ""}`
        : `<div class="row"><button class="btn brass" data-act="connect">${has ? "Connect QoreX" : "Look for QoreX"}</button>${has ? "" : `<a class="link" href="https://docs.qorechain.io/qorex/dapp-integration" target="_blank" rel="noreferrer">Get QoreX</a>`}</div>`, true)}

      ${cue("key", 2, "Make your sealing key", "An ML-KEM-1024 key pair, made here. Anything sealed to it opens only with it.",
        S.keys ? `<div class="keyrow">${S.notes.glyph ?? ""}<div><p class="mono fp">${S.notes.fingerprint}</p><p class="fine">${S.keyIsNew ? "New key, saved in this browser." : "Your key from a previous visit, found in this browser."}</p><div class="row"><button class="btn ghost sm" data-act="backup">Download backup</button><button class="btn ghost sm" data-act="key">Make a new one</button></div></div></div>`
        : `<div class="row"><button class="btn brass" data-act="key" ${S.address ? "" : "disabled"}>Make my key</button></div>`, !!S.address)}

      ${cue("bind", 3, "Bind it with your post-quantum signature", "QoreX signs one line saying this key is yours. The page checks both signatures against the keys the chain holds for your account.",
        S.binding?.verified ? `<p class="proof">✓ ${S.binding.signatureType === "ml-dsa-87-hybrid" ? "Hybrid signature: secp256k1 and ML-DSA-87" : S.binding.signatureType}, checked against the chain${S.binding.possessionProven ? ", key registered with proof of possession" : ""}.</p><pre class="msg">${escapeHtml(S.binding.message)}</pre>`
        : `<div class="row"><button class="btn brass" data-act="bind" ${S.keys ? "" : "disabled"}>Sign the binding</button></div>`, !!S.keys)}

      ${cue("register", 4, "Publish it in the chain's key registry", "Lets anyone seal to your address without asking you for a key. QoreX may keep key registration to its own screens; if it does, that's an answer, and cue 3 covers it.",
        S.registry ? (S.registry.ok ? `<p class="proof">✓ Registered${S.registry.matches ? " and confirmed in the registry" : ""}. Shield: <b>${S.registry.shield ?? "?"}</b>. <a class="link" href="${EXPLORER}/tx/${S.registry.txHash}" target="_blank" rel="noreferrer">Transaction</a></p>` : `<p class="fine">${S.registry.reason === "you declined" ? "" : "Recorded in the report. We'll use the binding instead."}</p><div class="row"><button class="btn ghost sm" data-act="register">Try again</button></div>`)
        : `<div class="row"><button class="btn brass" data-act="register" ${S.keys ? "" : "disabled"}>Publish my key</button></div>`, !!S.keys)}

      ${cue("seal", 5, "Seal a work sample behind the screen", "Seal a skills section the way a candidate would, then open it as the reviewer, and as someone who isn't.",
        S.seal ? sealPanel : `<label class="sr" for="sample">Work sample</label><textarea id="sample" rows="3" ${S.keys ? "" : "disabled"}>Candidate #7. Skills: rebuilt a payments API to serve 2M requests a day. Take-home: 18 / 20.</textarea><div class="row"><button class="btn brass" data-act="seal" ${S.keys ? "" : "disabled"}>Seal it</button></div>`, !!S.keys)}
    </ol>

    <section class="report" aria-labelledby="report-h">
      <div class="report-head">
        <h2 id="report-h">Soundcheck report</h2>
        <button class="btn ghost sm" data-act="copy">Copy</button>
      </div>
      <p class="fine">Public facts only: no keys, no seed. Paste it back to Claude.</p>
      <pre id="report">${escapeHtml(JSON.stringify(r, null, 2))}</pre>
    </section>
  </main>
  <footer class="foot">Built for Build Before Q-Day · testnet only · no real funds</footer>`;
}

function escapeHtml(s: string) { return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!); }

document.addEventListener("click", async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === "connect") await connect();
  else if (act === "key") await makeKey();
  else if (act === "backup") downloadBackup();
  else if (act === "bind") await bind();
  else if (act === "register") await register();
  else if (act === "seal") await sealAndOpen();
  else if (act === "open-you") openAs("you");
  else if (act === "open-stranger") openAs("stranger");
  else if (act === "copy") { try { await navigator.clipboard.writeText(JSON.stringify(report(), null, 2)); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1400); } catch { /* the text is selectable */ } }
});

render();
