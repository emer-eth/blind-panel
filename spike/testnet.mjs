// Spike 2, testnet (qorechain-diana): two reviewers register their ML-DSA-87 and ML-KEM-1024 keys on chain,
// then the candidate's side seals one section to both reviewers' ADDRESSES (keys read from the chain, cards
// verified against them), and each reviewer opens it. The dev wallet pays: it sends each reviewer a little QOR.
import { encodeSecp256k1Pubkey } from "@cosmjs/amino";
import { encodePubkey, makeAuthInfoBytes } from "@cosmjs/proto-signing";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { buildRegisterPqKeyMessage, deriveCanonicalPqKey, signHybrid, toHex } from "@qorechain/qoresign";
import { fetchPqKeyStatus, simulateTx, submitWithSignBytesFallback, broadcastTx } from "@qorechain/qoresign/network";
import { buildRegisterKemKeyMessage, deriveSealKeys, describeKemRegistryError, open, signRecipientCard } from "@qorechain/qoreseal";
import { fetchKemKey, sealToAddresses } from "@qorechain/qoreseal/network";
import { wallet } from "./wallets.mjs";

const REST = "https://api-testnet.qore.host", CHAIN_ID = "qorechain-diana";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const balance = async (a) => BigInt((await (await fetch(`${REST}/cosmos/bank/v1beta1/balances/${a}/by_denom?denom=uqor`)).json()).balance?.amount ?? "0");
const qor = (u) => (Number(u) / 1e6).toFixed(3);

function full(w) {
  return { ...w, pq: deriveCanonicalPqKey({ mnemonic: w.mnemonic, address: w.address }), seal: deriveSealKeys({ mnemonic: w.mnemonic }) };
}
async function send(w, msg, mode) {
  const { info } = await (await fetch(`${REST}/cosmos/auth/v1beta1/account_info/${w.address}`)).json();
  if (!info) throw new Error(`${w.name} has no account yet (no QOR)`);
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: [msg] })).finish();
  const sign = (gas) => signHybrid({
    chainId: CHAIN_ID, accountNumber: BigInt(info.account_number), bodyBytes, mode,
    authInfoBytes: makeAuthInfoBytes([{ pubkey: encodePubkey(encodeSecp256k1Pubkey(w.classical.publicKey)), sequence: BigInt(info.sequence ?? "0") }],
      [{ denom: "uqor", amount: ((gas + 9n) / 10n).toString() }], Number(gas), undefined, undefined, 1),
    classicalKey: w.classical, pqKey: w.pq,
  }).txBytes;
  const sim = await simulateTx({ rest: REST, txBytes: sign(600_000n) });
  const res = mode === "hybrid"
    ? await submitWithSignBytesFallback({ rest: REST, chainId: CHAIN_ID, sign: () => sign(sim.suggestedGasLimit) })
    : await broadcastTx({ rest: REST, txBytes: sign(sim.suggestedGasLimit) });
  if (res.code !== 0) throw new Error(`refused: ${describeKemRegistryError(res.codespace, res.code) ?? `${res.codespace} ${res.code} ${res.log}`}`);
  for (let i = 0; i < 40; i++) { if ((await fetch(`${REST}/cosmos/tx/v1beta1/txs/${res.txhash}`)).ok) return res.txhash; await sleep(1500); }
  throw new Error(`${res.txhash} not committed`);
}
async function ensurePq(w) {
  const s = await fetchPqKeyStatus({ rest: REST, address: w.address });
  if (s.registered) { if (toHex(s.publicKey) !== toHex(w.pq.publicKey)) throw new Error(`${w.name}: other ML-DSA key registered`); return "already"; }
  return send(w, buildRegisterPqKeyMessage({ chainId: CHAIN_ID, account: w.address, pqKey: w.pq, classicalPublicKey: w.classical.publicKey }), "classicalOnly");
}
async function ensureKem(w) {
  const k = await fetchKemKey({ rest: REST, address: w.address });
  if (k.registered && toHex(k.publicKey) === toHex(w.seal.mlkemPublicKey)) return "already";
  return send(w, buildRegisterKemKeyMessage({ sender: w.address, mlkemPublicKey: w.seal.mlkemPublicKey }), "hybrid");
}

const dev = full(wallet("dev")), revs = [full(wallet("reviewer-a")), full(wallet("reviewer-b"))];
console.log(`dev ${dev.address}: ${qor(await balance(dev.address))} QOR`);
if ((await balance(dev.address)) < 10_000_000n) throw new Error("fund the dev wallet from the faucet first (needs ≥ 10 QOR)");
console.log(`dev ML-DSA-87 key: ${await ensurePq(dev)}`);
for (const r of revs) {
  if ((await balance(r.address)) < 2_000_000n) {
    const msg = { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: MsgSend.encode({ fromAddress: dev.address, toAddress: r.address, amount: [{ denom: "uqor", amount: "3000000" }] }).finish() };
    console.log(`dev -> ${r.name}: 3 QOR, hybrid-signed tx ${await send(dev, msg, "hybrid")}`);
  }
  console.log(`${r.name} ML-DSA-87 key: ${await ensurePq(r)}`);
  console.log(`${r.name} ML-KEM-1024 key: ${await ensureKem(r)}`);
}
// Cards carry the X25519 half of the hybrid mode; each is signed by its owner's classical + ML-DSA keys.
const cards = revs.map((r) => signRecipientCard({ chainId: CHAIN_ID, address: r.address, keys: r.seal, classicalKey: r.classical, pqKey: r.pq }));
const text = "Candidate #7 — skills section: payments API at 2M req/day; take-home 18/20.";
const envelope = await sealToAddresses({ rest: REST, chainId: CHAIN_ID, purpose: "bus/skills", recipients: revs.map((r, i) => ({ address: r.address, card: cards[i] })), plaintext: new TextEncoder().encode(text) });
console.log(`sealed to both reviewers by address, keys read from chain: ${envelope.length} bytes`);
for (const r of revs) console.log(`${r.name} opens it: ${new TextDecoder().decode(open({ chainId: CHAIN_ID, purpose: "bus/skills", envelope, keys: r.seal })) === text ? "✅" : "❌"}`);
try { open({ chainId: CHAIN_ID, purpose: "bus/skills", envelope, keys: dev.seal }); console.log("dev opened it ❌"); } catch { console.log("dev (not a reviewer) is refused ✅"); }
console.log(`dev left: ${qor(await balance(dev.address))} QOR`);
