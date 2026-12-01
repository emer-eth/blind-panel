// Runs a whole rehearsal round on the real testnet in a headless browser and checks what each role can read.
//   npm run dev   then   node e2e/rehearsal.mjs [hiring|tender]
import { chromium } from "playwright";

const URL = process.env.URL ?? "http://localhost:5199/";
const mode = process.argv[2] ?? "hiring";
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (n) => page.screenshot({ path: `e2e/shots/r-${mode}-${n}.png`, fullPage: true });
const t0 = Date.now(), lap = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  ${s}`);

await page.goto(URL); await page.waitForSelector("h1"); await shot("0-home"); lap("home");
await page.goto(`${URL}#/rehearse/${mode}`);
await page.getByRole("button", { name: /Set the stage|Open a new round/ }).click();
await page.waitForURL(/#\/r\/[0-9a-f]{8}/, { timeout: 240000 }).catch(async (e) => { console.log(await page.locator(".setup").innerText()); throw e; });
const id = page.url().split("/r/")[1]; lap(`round ${id} opened`);
await page.waitForSelector(".playbar"); await shot("1-opened");
await page.getByRole("button", { name: "Play to the end" }).click();
await page.locator(".playbar").filter({ hasText: "The round is complete" }).waitFor({ timeout: 400000 }).catch(async (e) => { console.log(await page.locator(".toast").allInnerTexts()); await shot("x-stuck"); throw e; });
lap("round complete");
await page.waitForSelector(".checks li.ok"); await page.waitForTimeout(4000);
console.log("checks:\n " + (await page.locator(".proof .checks li").allInnerTexts()).join("\n "));
await shot("2-reviewer-view");
for (const label of ["Public", "Applicant A", "Organizer"]) {
  await page.getByRole("button", { name: new RegExp(`^${label}`) }).first().click(); await page.waitForTimeout(500);
  const plain = await page.locator(".dossier .plain").count(), sealed = await page.locator(".dossier .sealed").count();
  console.log(`${label}: ${plain} readable sections, ${sealed} sealed`);
  await shot(`3-${label.replace(/\s/g, "")}`);
}
await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300); await shot("4-phone");
console.log(errors.length ? `page errors:\n${errors.join("\n")}` : "no page errors");
console.log(`round: ${URL}#/r/${id}`);
await browser.close();
