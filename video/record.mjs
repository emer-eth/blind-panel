// Records the demo video: a real rehearsal round on testnet, driven in a browser, with captions, a cursor
// and title cards drawn into the page. Long waits for blocks are cut out (a chip says so). Then ffmpeg encodes it.
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node video/record.mjs
// With ELEVENLABS_API_KEY set, every caption and card is also narrated (voice VOICE, default Brian) and mixed in.
// Clips are cached in video/vo/ by their text, so a re-take only pays for lines that changed.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const URL = process.env.URL ?? "https://blind-until-scored.vercel.app/";
const OUT = new globalThis.URL("./", import.meta.url).pathname;
// Frames are big and disposable, so they live in the system temp folder, never in the project (or a deploy).
const FR = `${(await import("node:os")).tmpdir()}/blind-panel-frames/`;
rmSync(FR, { recursive: true, force: true }); mkdirSync(FR, { recursive: true });

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--force-color-profile=srgb"] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.2, colorScheme: "dark" });
const page = await ctx.newPage();
await page.addInitScript({ content: OVERLAY() });

// ---- capture: CDP screencast, frames timed on receipt, paused stretches removed from the timeline
const cdp = await ctx.newCDPSession(page);
const frames = []; let paused = false, offset = 0, pausedAt = 0, n = 0;
const now = () => Date.now() / 1000;
cdp.on("Page.screencastFrame", async (f) => {
  cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  if (paused) return;
  const file = `${FR}${String(n++).padStart(6, "0")}.jpg`;
  writeFileSync(file, Buffer.from(f.data, "base64"));
  frames.push({ file, t: now() - offset });
});
const pause = () => { if (!paused) { paused = true; pausedAt = now(); } };
const resume = () => { if (paused) { offset += now() - pausedAt; paused = false; } };

// ---- helpers
const wait = (ms) => page.waitForTimeout(ms);
const ov = (fn, ...a) => page.evaluate(([fn, a]) => window.__v[fn](...a), [fn, a]);
// ---- narration: one clip per caption, never overlapping; fetching a clip is cut from the timeline
const KEY = process.env.ELEVENLABS_API_KEY, VO = `${OUT}vo/`, voices = [];
let voiceEnd = 0, voiceId = process.env.VOICE_ID ?? null;
mkdirSync(VO, { recursive: true });
const spoken = (t) => t.replace(/ML-KEM-1024/g, "ML-KEM ten twenty-four").replace(/ML-DSA-87/g, "ML-DSA eighty-seven").replace(/SHA-256/g, "SHA two fifty-six")
  .replace(/secp256k1/g, "sec-p two five six k one").replace(/1 uqor/g, "one micro-QOR").replace(/#(\d)/g, "number $1").replace(/ · /g, ", ");
const probe = (f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
async function tts(text) {
  const f = `${VO}${createHash("sha1").update(text).digest("hex").slice(0, 16)}.mp3`;
  if (!existsSync(f)) {
    const H = { "xi-api-key": KEY, "content-type": "application/json" };
    if (!voiceId) {
      const want = (process.env.VOICE ?? "Brian").toLowerCase();
      const { voices: vs } = await (await fetch("https://api.elevenlabs.io/v1/voices", { headers: H })).json();
      voiceId = (vs.find((v) => v.name.toLowerCase() === want) ?? vs.find((v) => v.name.toLowerCase().startsWith(want)))?.voice_id;
      if (!voiceId) throw new Error(`no voice ${want} on the ElevenLabs account`);
    }
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, { method: "POST", headers: H,
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true, speed: 1.05 } }) });
    if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${await r.text()}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  return { f, dur: probe(f) };
}
async function voice(say) {
  if (!KEY || !say) return null;
  const gap = voiceEnd + 0.3 - (now() - offset);
  if (gap > 0) await wait(gap * 1000);
  pause(); const v = await tts(spoken(say)); resume();
  return v;
}
function start(v) { if (!v) return; const at = now() - offset; voices.push({ file: v.f, at }); voiceEnd = at + v.dur; }
/** Let the line being spoken finish, so the picture never moves on ahead of the voice. */
const quiet = async (pad = 0.25) => { const gap = voiceEnd + pad - (now() - offset); if (gap > 0) await wait(gap * 1000); };
const cap = async (kicker, text, hold = 0, say = text) => { const v = text ? await voice(say) : null; await ov("caption", kicker, text); start(v); if (hold) await wait(hold); };
const card = async (html, ms, stay = false, say) => {
  const v = await voice(say); await ov("card", html); start(v);
  await wait(Math.max(ms, v ? (v.dur + 0.9) * 1000 : 0));
  if (!stay) { await ov("card", null); await wait(500); }
};
async function aim(loc, ms = 700) {
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  const b = await loc.boundingBox();
  if (!b) return null;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await ov("cursor", x, y, ms); await wait(ms + 80);
  return { x, y };
}
async function click(loc, ms) { const p = await aim(loc, ms); await ov("ripple"); if (p) await page.mouse.click(p.x, p.y); else await loc.click(); await wait(250); }
/** Wait for something slow (a block), keeping the first moment and cutting the rest. */
async function compressed(promise, keep = 1200) {
  await wait(keep); await ov("chip", true); await wait(500); pause();
  await promise; await wait(600); resume(); await wait(350); await ov("chip", false);
}
const nextText = () => page.locator(".playbar .next").innerText();
const cueDone = (prev) => page.waitForFunction((prev) => {
  const n = document.querySelector(".playbar .next"), b = [...document.querySelectorAll(".playbar button")].find((x) => x.textContent.includes("Play this cue"));
  return n && n.textContent !== prev && ((b && !b.disabled) || /complete/.test(n.textContent));
}, prev, { timeout: 180000 });
async function playCue(kicker, text, keep) {
  const prev = await nextText();
  await cap(kicker, text);
  await click(page.getByRole("button", { name: "Play this cue" }));
  await compressed(cueDone(prev), keep);
}
const view = (label) => click(page.locator(".viewer .chip").filter({ hasText: new RegExp(`^\\s*${label}`) }).first(), 500);
const pick = (i) => click(page.locator(".qlist .qi").nth(i), 500);

// ---- the film
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
await page.goto(URL); await page.waitForSelector("h1"); await wait(600);

await ov("card", "<div></div>"); await wait(700); const startT = now() - offset;
await card(`<div class="logo"></div><h1>Blind Panel</h1><p class="lead">Judge the work. Meet the person after.</p><p class="meta">Post-quantum blind review on QoreChain · ML-KEM-1024 · ML-DSA-87</p>`, 5200, true, "Blind Panel. Judge the work, and meet the person after.");
await card(`<p class="k">The problem</p><h2>Judging runs on a promise.</h2><ul><li>Someone holds the names and says they won't look.</li><li>Judges see each other's scores and follow them.</li><li>Famous names get a head start.</li></ul><p class="lead s">Hackathons, grants, tenders, hiring, exams: the same promise, and nobody can check it.</p>`, 7800, false, "Judging runs on a promise. Someone holds the names and says they won't look. Judges see each other's scores, and follow them. Famous names get a head start. Hackathons, grants, tenders, hiring: it's the same promise everywhere, and nobody can check it.");

// landing
await cap("The idea", "Blind Panel seals every submission in two envelopes. The panel opens the work. Names open only after every score is final, and the chain proves the order.", 4200);
for (const [sel, kicker, text, ms] of [
  [".evidence", "The bias is documented", "Knowing who made something changes how it's judged, and the first visible score anchors the rest. Both are documented.", 4200],
  [".order-list", "The order is the proof", "Seven steps, each a transaction. Their block order shows nobody could peek early.", 4200],
  [".env-cards", "Two envelopes", "Envelope 1 is sealed to every panel key. Envelope 2 is sealed to the applicant alone.", 4000],
  [".why-admin", "Why not trust an admin?", "An admin can peek at names, quietly edit a score, or let judges follow each other. Here, each of those leaves public evidence in block order.", 4400],
  [".why-now", "Why now", "The post-quantum standards are final, and a public ledger keeps everything. So the envelopes are post-quantum from day one.", 4000],
  [".use-table", "Any panel, any submission", "Hackathons, grants, tenders, hiring, exams, or your own questions. The protocol never changes.", 3600],
]) {
  await quiet();
  await page.locator(sel).first().scrollIntoViewIfNeeded().catch(() => {});
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ behavior: "smooth", block: "center" }), sel);
  await cap(kicker, text, ms);
}
await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" })); await wait(900);
await ov("caption", null);

await card(`<p class="k">Live demo</p><h2>Hackathon judging on QoreChain testnet.</h2><p class="lead s">Five test wallets: an organizer, two judges, two teams.<br>Every step below is a real hybrid-signed transaction.</p>`, 5000, false, "Here's a full hackathon judging round on QoreChain testnet. Five test wallets: an organizer, two judges and two teams. Every step is a real transaction.");

// set the stage
await click(page.getByRole("link", { name: /Rehearse a round/ }).first());
await page.waitForURL(/rehearse\/hackathon/);
await page.waitForURL(/rehearse/); await wait(700);
await cap("Rehearsal", "The page makes five wallets, funds them from a test faucet and registers their post-quantum keys.");
await click(page.getByRole("button", { name: /Set the stage|Open a new round/ }));
await compressed(page.waitForURL(/#\/r\/[0-9a-f]{8}/, { timeout: 300000 }).then(() => page.waitForSelector(".playbar")), 1800);
const id = page.url().split("/r/")[1];
await cap("Round opened", "Questions, criteria, weights and the panel are in a document; a transaction carries its hash.", 3800);
await aim(page.locator(".stages, .queue").first(), 800);
await cap("The booth", "Left: who you're seeing the round as, the teams and the round's phases. Middle: one entry. Right: scores and proof.", 4600);

// keys
await playCue("Step 1 · Panel keys", "Judge 1 makes an ML-KEM-1024 key in the browser and binds it with an ML-DSA-87 signature the chain verifies.", 1600);
await playCue("Step 1 · Panel keys", "Judge 2 does the same. The key also goes in QoreChain's KEM registry, and the app checks the two match.", 1200);

// applicant A with the leak check
await cap("Step 2 · Enter", "Team A answers the organizer's questions about the build. Who they are goes in a second envelope.");
await view("Team A"); await page.waitForSelector("#leaks"); await wait(500);
await aim(page.locator("#leaks"), 900);
await cap("Leak check", "Before anything is sealed, the page checks the answers against the team's own identity: its name, links, handles.", 4600);
await click(page.getByRole("button", { name: "Seal both and apply" }));
await cap("Leak check", "Sealing with a giveaway needs a second press. Remove it instead. All of this runs in the browser; nothing has been sent.", 2600);
while (await page.locator(".leak-list li").count()) { await click(page.getByRole("button", { name: "Remove it" }).first(), 500); await wait(500); }
await aim(page.locator(".leak-ok"), 600); await wait(1600);
await cap("Step 2 · Enter", "Envelope 1, the build, is sealed to both judges' keys. Envelope 2 is sealed to the team, with a SHA-256 commitment on chain.");
const prevA = await nextText();
await click(page.getByRole("button", { name: "Seal both and apply" }));
await compressed(cueDone(prevA), 1400);
await playCue("Step 2 · Enter", "Team B enters the same way.", 1000);

// reviewers read and seal
await view("Judge 1"); await pick(0); await wait(400);
await aim(page.locator(".env.work, .dossier .plain").first(), 900);
await cap("Step 3 · Score, sealed", "Judge 1 can read the build. The team underneath is the real ciphertext, blurred: there's something here, and nobody can open it.", 4800);
await aim(page.locator(".dossier .sealed").first(), 800); await wait(1600);
await playCue("Step 3 · Score, sealed", "The score goes on chain only as a commitment. It's also sealed to the judge's own key, so nobody else can see it, not even the organizer.", 1800);
await aim(page.locator(".spanel").first(), 700); await wait(2200);
for (let i = 0; i < 6; i++) {
  const t = await nextText();
  if (/locks the scores/.test(t)) break;
  const recuse = /steps aside/.test(t);
  await playCue(recuse ? "Recognised the applicant" : "Step 3 · Score, sealed", recuse ? `Judge 2 recognises team ${t.match(/#\d+/)?.[0] ?? ""} as a well-known team, and steps aside. The recusal is public, and that score won't count.` : t.replace(/^Next:\s*/, "") + ".", recuse ? 2200 : 900);
  if (recuse) await wait(1600);
}

// who can see what before the lock
await view("Public"); await pick(0); await aim(page.locator(".spanel").first(), 700);
await cap("Before the lock", "Seen from outside: three scores are sealed on chain, and none can be read.", 3600);
await view("Organizer"); await aim(page.locator(".spanel").first(), 600);
await cap("Before the lock", "The organizer sees the same. No judge can follow another.", 3200);
await view("Judge 1"); await aim(page.locator(".spanel").first(), 600);
await cap("Before the lock", "Each judge sees only their own.", 2800);

// hold to lock
await view("Organizer"); await wait(500);
await cap("Step 4 · Lock", "Locking is one-way, so it's a press and hold. The lock freezes the table of commitments.");
const hold = page.locator('[data-hold="lock"]').first();
const prevL = await nextText();
if (await hold.count()) {
  const p = await aim(hold, 800);
  await page.mouse.move(p.x, p.y); await ov("press", true); await page.mouse.down(); await wait(1500); await page.mouse.up(); await ov("press", false);
  await compressed(cueDone(prevL), 1200);
} else await playCue("Step 4 · Lock", "The organizer locks the scores.", 1200);

await playCue("Step 5 · Reveal", "Now each judge reveals their scores and salt. Every reader checks them against the sealed commitment.", 1200);
await playCue("Step 5 · Reveal", "A score can be revealed or withheld after the lock, never changed.", 1000);
await playCue("Step 6 · Results", "The organizer publishes the results. The ranking is final and public, and no team name has opened yet.", 1400);
await aim(page.locator(".spanel").first(), 700); await wait(2400);

// unveil
await playCue("Step 7 · Unveil", "Only now does Team A open its identity envelope to the judges.", 1200);
await playCue("Step 7 · Unveil", "And Team B.", 1000);
await view("Judge 1"); await pick(0); await wait(600);
await aim(page.locator(".dossier dl.plain").last(), 900);
await cap("Meet the team", "The judges meet the team after the scores. The identity matches the commitment sealed when they entered.", 4600);
await pick(1); await wait(2400);

// proof and ledger
await page.waitForSelector(".checks li.ok"); await wait(1200);
await aim(page.locator(".proof").first(), 900);
await cap("What the chain proves", "Keys before applications. Scores sealed before the lock. Results before any name. Every reader rebuilds this from the chain.", 6000);
await page.keyboard.press("l"); await wait(600);
await cap("The ledger", "Every step is a 1 uqor transfer to the round's mailbox, hybrid-signed with ML-DSA-87. Anyone can rebuild the round from the explorer.", 5200);
await page.keyboard.press("Escape"); await wait(400);

// same protocol, any panel: click through the templates in the app
await cap("Any panel", "That was a hackathon. The protocol is the same for any panel; a template only sets the questions and the words.");
await page.evaluate(() => { location.hash = "#/rehearse/hackathon"; }); await page.waitForSelector(".tpl-peek"); await wait(1400);
for (const m of ["grant", "tender", "hiring", "exam"]) {
  await click(page.locator(`.switch-mode a[href="#/rehearse/${m}"]`), 450);
  await page.waitForSelector(".tpl-peek"); await wait(1900);
}
await cap("Any panel", "Grants, tenders, hiring, exams, or your own questions. Every one runs a full rehearsal on testnet.", 2400);
await ov("caption", null);

await card(`<p class="k">Post-quantum, end to end</p><table><tr><td>Sealed envelopes</td><td>ML-KEM-1024 · QoreSeal</td></tr><tr><td>Key binding</td><td>ML-DSA-87 hybrid signature, verified by the chain</td></tr><tr><td>Every transaction</td><td>secp256k1 + ML-DSA-87 hybrid</td></tr><tr><td>Recipient keys</td><td>QoreChain KEM registry</td></tr></table>`, 6500, true, "Post-quantum end to end. Envelopes sealed with ML-KEM-1024. Keys bound with ML-DSA-87 signatures the chain verifies. Every transaction hybrid-signed. And recipient keys in QoreChain's KEM registry.");
await card(`<div class="logo"></div><h1>Blind Panel</h1><p class="lead">Judge the work. Meet the person after.</p><p class="meta">blind-until-scored.vercel.app · press Rehearse a round</p>`, 5000, true, "Blind Panel. Judge the work. Meet the person after. Rehearse a round yourself at blind until scored dot vercel dot app.");

{ const left = voiceEnd + 0.8 - (now() - offset); if (left > 0) await wait(left * 1000); }
const stopT = now() - offset;
await cdp.send("Page.stopScreencast");
await wait(300);
console.log(`round ${URL}#/r/${id}, ${frames.length} frames`);
await browser.close();

// ---- encode
while (frames.length > 1 && frames[1].t <= startT) frames.shift();
frames[0].t = startT;
const end = stopT;
const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.t ?? end) - f.t).toFixed(4)}`).join("\n") + `\nfile '${frames.at(-1).file}'\n`;
writeFileSync(`${OUT}frames.txt`, "ffconcat version 1.0\n" + list);
const total = end - startT;
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", `${OUT}frames.txt`,
  "-vf", `scale=1920:1080:flags=lanczos,fps=30,fade=t=in:st=0:d=0.6,fade=t=out:st=${(total - 0.8).toFixed(2)}:d=0.8,format=yuv420p`,
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-movflags", "+faststart", `${OUT}blind-panel-demo.mp4`], { stdio: "inherit" });
writeFileSync(`${OUT}voices.json`, JSON.stringify(voices.map((v) => ({ file: v.file, at: +(v.at - startT).toFixed(3) })), null, 1));
if (voices.length) {
  const silent = `${OUT}silent.mp4`;
  execFileSync("mv", [`${OUT}blind-panel-demo.mp4`, silent]);
  const ins = voices.flatMap((v) => ["-i", v.file]);
  const f = voices.map((v, i) => `[${i + 1}:a]adelay=${Math.max(0, Math.round((v.at - startT) * 1000))}:all=1[a${i}]`).join(";")
    + `;${voices.map((_, i) => `[a${i}]`).join("")}amix=inputs=${voices.length}:normalize=0:duration=longest,loudnorm=I=-16:TP=-1.5,apad[aout]`;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, ...ins, "-filter_complex", f, "-map", "0:v", "-map", "[aout]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", total.toFixed(2), "-movflags", "+faststart", `${OUT}blind-panel-demo.mp4`], { stdio: "inherit" });
  rmSync(silent);
}
console.log(`wrote ${OUT}blind-panel-demo.mp4 (${total.toFixed(1)} s, ${voices.length} voice lines)`);

// ---- the overlay: captions, cursor, title cards, the "sped up" chip
function OVERLAY() {
  return `(() => {
  const css = \`
  body .toast-dock{display:none!important}
  #__v{position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:Geist,ui-sans-serif,system-ui,sans-serif;color:#EDEDEF}
  #__v .cap{position:absolute;left:50%;bottom:28px;transform:translate(-50%,16px);max-width:980px;width:max-content;padding:14px 22px 16px;border-radius:14px;
    background:rgba(17,17,20,.86);backdrop-filter:blur(14px) saturate(1.2);border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 50px rgba(0,0,0,.5);
    opacity:0;transition:opacity .35s ease,transform .45s cubic-bezier(.2,.8,.2,1)}
  #__v .cap.on{opacity:1;transform:translate(-50%,0)}
  #__v .cap b{display:block;font:500 12px/1 'Geist Mono',ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:#3DD68C;margin-bottom:8px}
  #__v .cap span{font-size:21px;line-height:1.4;letter-spacing:-.005em}
  #__v .cur{position:absolute;left:0;top:0;width:22px;height:22px;transform:translate(800px,450px);transition-property:transform;transition-timing-function:cubic-bezier(.45,.05,.2,1);opacity:0}
  #__v .cur.on{opacity:1}
  #__v .cur svg{filter:drop-shadow(0 2px 6px rgba(0,0,0,.6))}
  #__v .cur.press svg{transform:scale(.85);transition:transform .2s}
  #__v .rip{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2px solid #EDEDEF;animation:rip .55s ease-out forwards}
  @keyframes rip{from{transform:scale(.3);opacity:.9}to{transform:scale(1.4);opacity:0}}
  #__v .chip{position:absolute;right:24px;top:72px;padding:8px 14px;border-radius:999px;background:rgba(23,23,27,.92);border:1px solid rgba(255,255,255,.1);
    font:500 13px/1 'Geist Mono',ui-monospace,monospace;color:#A1A1AA;opacity:0;transition:opacity .3s}
  #__v .chip.on{opacity:1}
  #__v .chip i{display:inline-block;width:7px;height:7px;border-radius:50%;background:#7AB4FF;margin-right:8px;animation:pulse 1s infinite}
  @keyframes pulse{50%{opacity:.25}}
  #__v .card{position:absolute;inset:0;display:grid;place-items:center;background:radial-gradient(1200px 600px at 50% 40%,#17171B,#0B0B0D 70%);opacity:0;transition:opacity .5s}
  #__v .card.on{opacity:1}
  #__v .card .in{max-width:1000px;text-align:left}
  #__v .card .in>*{opacity:0;transform:translateY(14px);filter:blur(6px);animation:rise .8s cubic-bezier(.2,.8,.2,1) forwards}
  #__v .card .in>*:nth-child(2){animation-delay:.15s}#__v .card .in>*:nth-child(3){animation-delay:.35s}#__v .card .in>*:nth-child(4){animation-delay:.6s}#__v .card .in>*:nth-child(5){animation-delay:.9s}
  @keyframes rise{to{opacity:1;transform:none;filter:none}}
  #__v .card h1{font-size:96px;font-weight:600;letter-spacing:-.04em;margin:18px 0 8px}
  #__v .card h2{font-size:56px;font-weight:600;letter-spacing:-.03em;line-height:1.08;margin:12px 0 26px}
  #__v .card .lead{font-size:32px;color:#EDEDEF;margin:0 0 22px;line-height:1.35}
  #__v .card .lead.s{font-size:26px;color:#A1A1AA}
  #__v .card .meta,#__v .card .k{font:500 16px/1.4 'Geist Mono',ui-monospace,monospace;color:#8B8B94;letter-spacing:.04em}
  #__v .card .k{color:#3DD68C;text-transform:uppercase;letter-spacing:.1em;margin:0}
  #__v .card ul{list-style:none;padding:0;margin:0 0 30px;font-size:28px;line-height:1.7;color:#A1A1AA}
  #__v .card ul li::before{content:"—  ";color:#FF8A8A}
  #__v .card table{border-collapse:collapse;font-size:26px;margin-top:22px}
  #__v .card td{padding:16px 36px 16px 0;border-bottom:1px solid #28282E}
  #__v .card td:first-child{color:#8B8B94}
  #__v .card td:last-child{font-family:'Geist Mono',ui-monospace,monospace;font-size:22px}
  #__v .card .logo{width:72px;height:72px;border-radius:50%;border:3px solid #EDEDEF;background:linear-gradient(90deg,transparent 50%,#EDEDEF 50%);
    animation:spin 1.4s cubic-bezier(.2,.8,.2,1) forwards!important;filter:none!important}
  @keyframes spin{from{opacity:0;transform:rotate(-180deg) scale(.6)}to{opacity:1;transform:none}}
  \`;
  const boot = () => {
    if (document.getElementById("__v")) return;
    const s = document.createElement("style"); s.textContent = css; document.head.appendChild(s);
    const r = document.createElement("div"); r.id = "__v";
    r.innerHTML = '<div class="card"></div><div class="cap"><b></b><span></span></div><div class="chip"><i></i>Waiting for testnet blocks · cut for time</div><div class="cur"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#EDEDEF" stroke="#0B0B0D" stroke-width="1.4" stroke-linejoin="round"/></svg></div>';
    document.body.appendChild(r);
  };
  let cx = 800, cy = 450;
  const $ = (q) => (boot(), document.querySelector("#__v " + q));
  window.__v = {
    caption(k, t) {
      const c = $(".cap");
      if (!t) { c.classList.remove("on"); return; }
      const swap = () => { c.querySelector("b").textContent = k; c.querySelector("span").textContent = t; c.classList.add("on"); };
      if (c.classList.contains("on")) { c.classList.remove("on"); setTimeout(swap, 300); } else swap();
    },
    cursor(x, y, ms) { const c = $(".cur"); c.classList.add("on"); c.style.transitionDuration = ms + "ms"; c.style.transform = "translate(" + (x - 4) + "px," + (y - 2) + "px)"; cx = x; cy = y; },
    ripple() { const d = document.createElement("div"); d.className = "rip"; d.style.left = cx + "px"; d.style.top = cy + "px"; $("").appendChild(d); setTimeout(() => d.remove(), 700); },
    press(on) { $(".cur").classList.toggle("press", on); },
    chip(on) { $(".chip").classList.toggle("on", on); },
    card(html) {
      const c = $(".card");
      if (!html) { c.classList.remove("on"); return; }
      const put = () => { c.innerHTML = '<div class="in">' + html + '</div>'; c.classList.add("on"); };
      if (c.classList.contains("on")) { c.querySelector(".in").style.transition = "opacity .35s"; c.querySelector(".in").style.opacity = 0; setTimeout(put, 380); } else put();
    },
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();`;
}
