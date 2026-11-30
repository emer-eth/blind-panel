// End-to-end run of the Soundcheck page with a stand-in for QoreX, on the real testnet.
//
// The stand-in answers like QoreX does (enable, getKey, signArbitrary, signAndBroadcast) but signs with the
// project's dev test wallet, so the binding check and the key registration are real testnet calls. What it
// can't tell us is whether the real QoreX allows MsgRegisterKEMKey: only the wallet itself can answer that.
//
//   npm run dev   (in another terminal)   then   node e2e/soundcheck.mjs [--refuse-register]
import { chromium } from "playwright";
import { encodeSecp256k1Pubkey } from "@cosmjs/amino";
import { encodePubkey, makeAuthInfoBytes } from "@cosmjs/proto-signing";
import { TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { deriveCanonicalPqKey, signHybrid, signMessage } from "@qorechain/qoresign";
import { simulateTx, submitWithSignBytesFallback } from "@qorechain/qoresign/network";
import { wallet } from "../spike/wallets.mjs";

const URL = process.env.URL ?? "http://localhost:5199/";
const REST = "https://api-testnet.qore.host", CHAIN_ID = "qorechain-diana";
const refuseRegister = process.argv.includes("--refuse-register");
const w = wallet("dev");
const pq = deriveCanonicalPqKey({ mnemonic: w.mnemonic, address: w.address });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function broadcast(messages, memo, gasLimit) {
  const { info } = await (await fetch(`${REST}/cosmos/auth/v1beta1/account_info/${w.address}`)).json();
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: messages.map((m) => ({ typeUrl: m.typeUrl, value: Uint8Array.from(m.value) })), memo })).finish();
  const sign = (gas) => signHybrid({
    chainId: CHAIN_ID, accountNumber: BigInt(info.account_number), bodyBytes, mode: "hybrid",
    authInfoBytes: makeAuthInfoBytes([{ pubkey: encodePubkey(encodeSecp256k1Pubkey(w.classical.publicKey)), sequence: BigInt(info.sequence ?? "0") }],
      [{ denom: "uqor", amount: ((gas + 9n) / 10n).toString() }], Number(gas), undefined, undefined, 1),
    classicalKey: w.classical, pqKey: pq,
  }).txBytes;
  const sim = await simulateTx({ rest: REST, txBytes: sign(BigInt(gasLimit ?? 400000)) });
  const res = await submitWithSignBytesFallback({ rest: REST, chainId: CHAIN_ID, sign: () => sign(sim.suggestedGasLimit) });
  for (let i = 0; i < 30 && res.code === 0; i++) { if ((await fetch(`${REST}/cosmos/tx/v1beta1/txs/${res.txhash}`)).ok) break; await sleep(1500); }
  return { txHash: res.txhash, code: res.code, shield: res.code === 0 ? "shielded" : undefined };
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const logs = [];
page.on("console", (m) => m.type() === "error" && logs.push(m.text()));
page.on("pageerror", (e) => logs.push(String(e)));

await page.exposeFunction("__sign", (data) => {
  const sig = signMessage({ chainId: CHAIN_ID, signer: w.address, data, classicalKey: w.classical, pqKey: pq });
  return JSON.parse(JSON.stringify(sig));
});
await page.exposeFunction("__broadcast", async (req) => {
  if (refuseRegister) throw new Error("QoreX: this message type is managed in the wallet");
  return broadcast(req.messages.map((m) => ({ typeUrl: m.typeUrl, value: Object.values(m.value) })), req.memo, req.gasLimit);
});
await page.addInitScript((address) => {
  window.qorex = { native: {
    capabilities: ["signAndBroadcast", "signArbitrary", "(stand-in)"],
    enable: async () => {},
    getKey: async () => ({ bech32Address: address, algo: "secp256k1" }),
    signArbitrary: async (_c, _s, data) => window.__sign(data),
    signAndBroadcast: async (req) => window.__broadcast(req),
  } };
}, w.address);

const shot = async (name) => page.screenshot({ path: `e2e/shots/${name}.png`, fullPage: true });
const click = async (label) => { await page.getByRole("button", { name: label }).first().click(); };
const waitPill = async (cue, re, ms = 90000) => page.locator(`li.cue:has(#cue-${cue}) .pill`).filter({ hasText: re }).waitFor({ timeout: ms });

await page.goto(URL);
await page.evaluate(() => localStorage.clear());
await page.reload();
await shot("1-start");
await click("Connect QoreX"); await waitPill("connect", /Passed/);
await click("Make my key"); await waitPill("key", /Passed/);
await click("Sign the binding"); await waitPill("bind", /Passed|Stopped/);
await shot("2-bound");
await click("Publish my key"); await waitPill("register", /Passed|Answered|Stopped/, 120000);
await click("Seal it"); await page.locator("#screen").waitFor();
await shot("3-sealed");
await click("Try with a stranger's key"); await sleep(600);
await click("Open with my key"); await sleep(1400);
await shot("4-opened");
const report = JSON.parse(await page.locator("#report").innerText());
await page.setViewportSize({ width: 390, height: 844 }); await sleep(300);
await shot("5-phone");
console.log(JSON.stringify(report, null, 2));
console.log(logs.length ? `page errors:\n${logs.join("\n")}` : "no page errors");
await browser.close();
