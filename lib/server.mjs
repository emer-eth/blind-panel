// The two small server jobs, written once and used by both the Vercel functions and the Vite dev server.
//
// 1. Documents. Sealed envelopes are a few KB and a chain memo holds 256 characters, so envelopes live in a
//    content-addressed store and only their SHA-256 goes on chain. The store is untrusted: every reader
//    re-hashes what it gets back and drops anything that doesn't match.
// 2. Test faucet. Rehearsal wallets are made in the visitor's browser and start empty; this sends each a
//    little testnet QOR so a judge can run a whole round without a wallet. Testnet only, small amounts.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { bech32 } from "@scure/base";
import { balance, msgSend, submit, walletFromMnemonic } from "./tx.mjs";

const MAX_DOC = 96 * 1024;
export const shaHex = (text) => bytesToHex(sha256(utf8ToBytes(text)));

/** store: { get(sha) -> text|null, put(sha, text) } */
export async function handleDoc({ method, sha, body }, store) {
  if (method === "GET") {
    if (!/^[0-9a-f]{64}$/.test(sha ?? "")) return { status: 400, body: "bad sha" };
    const text = await store.get(sha);
    if (text == null) return { status: 404, body: "not found" };
    return { status: 200, body: text, headers: { "content-type": "application/json", "cache-control": "public, max-age=31536000, immutable" } };
  }
  if (method === "POST") {
    if (typeof body !== "string" || !body.length || body.length > MAX_DOC) return { status: 413, body: "a document is 1 byte to 96 KB" };
    let doc;
    try { doc = JSON.parse(body); } catch { return { status: 400, body: "not JSON" }; }
    if (doc?.app !== "blind-until-scored") return { status: 400, body: "not a Blind Until Scored document" };
    const h = shaHex(body);
    if ((await store.get(h)) == null) await store.put(h, body);
    return { status: 200, body: JSON.stringify({ sha: h }), headers: { "content-type": "application/json" } };
  }
  return { status: 405, body: "GET or POST" };
}

const DRIP = 300_000n;   // 0.3 QOR: enough for a role's key registration and its handful of round transactions
const FLOOR = 150_000n;
const recent = new Map(); // ip -> timestamps (per instance; the faucet's own balance is the real cap)

export async function handleFund({ ip, body }, mnemonic) {
  if (!mnemonic) return { status: 503, body: "the test faucet isn't set up here" };
  let addresses;
  try { addresses = JSON.parse(body || "{}").addresses; } catch { return { status: 400, body: "not JSON" }; }
  if (!Array.isArray(addresses) || !addresses.length || addresses.length > 6) return { status: 400, body: "send 1 to 6 addresses" };
  for (const a of addresses) {
    try { if (bech32.decode(a).prefix !== "qor") throw 0; } catch { return { status: 400, body: `not a qor address: ${String(a).slice(0, 60)}` }; }
  }
  const now = Date.now(), hits = (recent.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (hits.length >= 8) return { status: 429, body: "the test faucet allows 8 requests an hour" };
  recent.set(ip, [...hits, now]);

  const faucet = walletFromMnemonic(mnemonic);
  const need = [];
  for (const a of addresses) if ((await balance(a)) < FLOOR) need.push(a);
  if (!need.length) return { status: 200, body: JSON.stringify({ funded: [], note: "already funded" }), headers: { "content-type": "application/json" } };
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { txHash, height } = await submit(faucet, need.map((a) => msgSend(faucet.address, a, DRIP)), { memo: "blind-until-scored rehearsal" });
      return { status: 200, body: JSON.stringify({ funded: need, txHash, height }), headers: { "content-type": "application/json" } };
    } catch (e) {
      lastErr = e; // usually a sequence clash with another request; try again
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return { status: 502, body: `faucet send failed: ${String(lastErr?.message ?? lastErr).slice(0, 200)}` };
}
