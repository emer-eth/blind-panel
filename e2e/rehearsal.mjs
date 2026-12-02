// Runs a whole rehearsal round on the real testnet in a headless browser and checks what each role can read.
//   npm run dev   then   node e2e/rehearsal.mjs [hackathon|grant|tender|hiring|exam]
import { chromium } from "playwright";

const URL = process.env.URL ?? "http://localhost:5199/";
const mode = process.argv[2] ?? "hackathon";
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (n) => page.screenshot({ path: `e2e/shots/r-${mode}-${n}.png`, fullPage: true });
// The booth shows one applicant at a time: visit each from the queue.
async function eachApplicant(fn) {
  const n = await page.locator(".qlist .qi").count();
  const out = [];
  for (let i = 0; i < n; i++) { await page.locator(".qlist .qi").nth(i).click(); await page.waitForTimeout(250); out.push(await fn(i)); }
  return out;
}
const t0 = Date.now(), lap = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  ${s}`);

await page.goto(URL); await page.waitForSelector("h1"); await shot("0-home"); lap("home");
await page.goto(`${URL}#/rehearse/${mode}`);
await page.getByRole("button", { name: /Set the stage|Open a new round/ }).click();
await page.waitForURL(/#\/r\/[0-9a-f]{8}/, { timeout: 240000 }).catch(async (e) => { console.log(await page.locator(".setup").innerText()); throw e; });
const id = page.url().split("/r/")[1]; lap(`round ${id} opened`);
await page.waitForSelector(".playbar"); await shot("1-opened");
// bind both reviewer keys, then look at the leak check on Applicant A's pre-filled form
for (let i = 0; i < 2; i++) {
  await page.getByRole("button", { name: "Play this cue" }).click();
  await page.waitForFunction((n) => document.querySelectorAll(".entries li.e-key").length >= n, i + 1, { timeout: 90000 });
}
await page.locator(".playbar .next").filter({ hasText: /answers the questions/ }).waitFor({ timeout: 30000 });
await page.getByRole("button", { name: /^.*(Applicant|Bidder|Team|Proposal|Script) A$/ }).click();
await page.waitForSelector("#leaks");
const found = await page.locator(".leak-list li").count();
console.log(`leak check found ${found}: ${(await page.locator(".leak-list mark").allInnerTexts()).join(" | ")}`);
await shot("1b-leaks");
await page.getByRole("button", { name: "Seal both and apply" }).click();
console.log("first press:", await page.locator(".toast").innerText());
while (await page.locator(".leak-list li").count()) await page.getByRole("button", { name: "Remove it" }).first().click();
console.log("after removing:", await page.locator(".leak-ok").innerText());
await shot("1c-clean");
// play cue by cue up to the lock, then check that nobody can see anyone else's score yet
for (;;) {
  const t = await page.locator(".playbar .next").innerText();
  if (/locks the scores/.test(t)) break;
  await page.getByRole("button", { name: "Play this cue" }).click();
  await page.waitForFunction((prev) => {
    const n = document.querySelector(".playbar .next"), b = [...document.querySelectorAll(".playbar button")].find((x) => x.textContent.includes("Play this cue"));
    return n && n.textContent !== prev && b && !b.disabled;
  }, t, { timeout: 120000 });
}
lap("all scores in, before the lock");
const memos = await page.locator(".entries li.e-seal").count();
for (const label of ["Public", "Organizer", "(?:Reviewer|Judge|Evaluator|Marker) 1", "(?:Reviewer|Judge|Evaluator|Marker) 2"]) {
  await page.getByRole("button", { name: new RegExp(`^${label}`) }).first().click(); await page.waitForTimeout(500);
  const rows = (await eachApplicant(() => page.locator(".spanel tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll("td")].some((td) => /^\d+$/.test(td.textContent.trim())) ? (tr.classList.contains("own") ? "own" : "plain") : "hidden")))).flat();
  console.log(`before lock, ${label}: ${rows.filter((r) => r === "own").length} own score rows visible, ${rows.filter((r) => r === "plain").length} other scores visible, ${rows.filter((r) => r === "hidden").length} hidden`);
}
console.log(`${memos} seal transactions on the ledger`);
await shot("1d-sealed");
await page.getByRole("button", { name: "Play to the end" }).click();
await page.locator(".playbar").filter({ hasText: "The round is complete" }).waitFor({ timeout: 400000 }).catch(async (e) => { console.log(await page.locator(".toast").allInnerTexts()); await shot("x-stuck"); throw e; });
lap("round complete");
await page.waitForSelector(".checks li.ok"); await page.waitForTimeout(4000);
console.log("checks:\n " + (await page.locator(".proof .checks li").allInnerTexts()).join("\n "));
console.log("recusals:", (await eachApplicant(() => page.locator("tr.recused").allInnerTexts())).flat().map((t) => t.replace(/\s+/g, " ")).join(" | ") || "none");
await shot("2-reviewer-view");
for (const label of ["Public", "(?:Applicant|Bidder|Team|Proposal|Script) A", "Organizer"]) {
  await page.getByRole("button", { name: new RegExp(`^${label}`) }).first().click(); await page.waitForTimeout(500);
  const per = await eachApplicant(async () => [await page.locator(".dossier .plain").count(), await page.locator(".dossier .sealed").count()]);
  const plain = per.reduce((s, x) => s + x[0], 0), sealed = per.reduce((s, x) => s + x[1], 0);
  console.log(`${label}: ${plain} readable sections, ${sealed} sealed`);
  await shot(`3-${label.replace(/\W/g, "")}`);
}
await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300); await shot("4-phone");
console.log(errors.length ? `page errors:\n${errors.join("\n")}` : "no page errors");
console.log(`round: ${URL}#/r/${id}`);
await browser.close();
