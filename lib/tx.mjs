// Shared by the browser (rehearsal wallets), the Vercel functions (test faucet) and the scripts.
// Every transaction here is hybrid-signed: secp256k1 plus an ML-DSA-87 layer the chain checks against the
// account's registered post-quantum key. The one exception is registering that key, which can't be
// PQ-signed yet because the chain doesn't know the key.
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { AuthInfo, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { addressFromPublicKey, buildRegisterPqKeyMessage, deriveCanonicalPqKey, deriveClassicalKey, signHybrid, signMessage, toHex } from "@qorechain/qoresign";
import { broadcastTx, fetchPqKeyStatus, simulateTx, submitWithSignBytesFallback } from "@qorechain/qoresign/network";

export const REST = "https://api-testnet.qore.host";
export const CHAIN_ID = "qorechain-diana";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Direct-mode AuthInfo for one secp256k1 signer, encoded straight from the protobuf types (no @cosmjs/crypto,
// whose CommonJS build can't load the ESM-only hashing library in serverless runtimes).
function authInfoBytes(publicKey, sequence, gas) {
  return AuthInfo.encode(AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: { typeUrl: "/cosmos.crypto.secp256k1.PubKey", value: PubKey.encode({ key: publicKey }).finish() },
      modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } },
      sequence,
    }],
    fee: { amount: [{ denom: "uqor", amount: ((gas + 9n) / 10n).toString() }], gasLimit: gas },
  })).finish();
}

export function walletFromMnemonic(mnemonic) {
  const classical = deriveClassicalKey({ mnemonic });
  const address = addressFromPublicKey(classical.publicKey, "secp256k1").bech32;
  return { mnemonic, classical, address, pq: deriveCanonicalPqKey({ mnemonic, address }) };
}

export const msgSend = (from, to, uqor) => ({
  typeUrl: "/cosmos.bank.v1beta1.MsgSend",
  value: MsgSend.encode({ fromAddress: from, toAddress: to, amount: [{ denom: "uqor", amount: String(uqor) }] }).finish(),
});

export async function balance(address) {
  const j = await (await fetch(`${REST}/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`)).json();
  return BigInt(j?.balance?.amount ?? "0");
}

/** Wait until a transaction is in a block; returns its height. */
export async function waitForTx(hash, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(`${REST}/cosmos/tx/v1beta1/txs/${hash}`);
    if (r.ok) {
      const j = await r.json();
      if (j?.tx_response?.code) throw new Error(`the chain refused it: ${j.tx_response.raw_log?.slice(0, 160)}`);
      return Number(j?.tx_response?.height ?? 0);
    }
    await sleep(1200);
  }
  throw new Error(`${hash} wasn't committed in time`);
}

/** Sign (hybrid unless told otherwise), simulate for gas, broadcast and wait for the block. */
export async function submit(w, messages, { memo = "", mode = "hybrid" } = {}) {
  const { info } = await (await fetch(`${REST}/cosmos/auth/v1beta1/account_info/${w.address}`)).json();
  if (!info) throw new Error("this account has no QOR yet");
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: messages.map((m) => ({ typeUrl: m.typeUrl, value: m.value })), memo })).finish();
  const sign = (gas) => signHybrid({
    chainId: CHAIN_ID, accountNumber: BigInt(info.account_number), bodyBytes, mode,
    authInfoBytes: authInfoBytes(w.classical.publicKey, BigInt(info.sequence ?? "0"), gas),
    classicalKey: w.classical, pqKey: w.pq,
  }).txBytes;
  const sim = await simulateTx({ rest: REST, txBytes: sign(800_000n) });
  const res = mode === "hybrid"
    ? await submitWithSignBytesFallback({ rest: REST, chainId: CHAIN_ID, sign: () => sign(sim.suggestedGasLimit) })
    : await broadcastTx({ rest: REST, txBytes: sign(sim.suggestedGasLimit) });
  if (res.code !== 0) throw new Error(`the chain refused it (${res.codespace} ${res.code}): ${String(res.log).slice(0, 160)}`);
  return { txHash: res.txhash, height: await waitForTx(res.txhash) };
}

/** Register the account's ML-DSA-87 key once, so its later transactions can carry the PQ layer. */
export async function ensurePq(w) {
  const s = await fetchPqKeyStatus({ rest: REST, address: w.address });
  if (s.registered) {
    if (toHex(s.publicKey) !== toHex(w.pq.publicKey)) throw new Error("a different ML-DSA key is registered for this account");
    return null;
  }
  return submit(w, [buildRegisterPqKeyMessage({ chainId: CHAIN_ID, account: w.address, pqKey: w.pq, classicalPublicKey: w.classical.publicKey })], { mode: "classicalOnly" });
}

/** Hybrid (secp256k1 + ML-DSA-87) message signature, checkable with verifyMessageWithChain. */
export const signText = (w, data) => signMessage({ chainId: CHAIN_ID, signer: w.address, data, classicalKey: w.classical, pqKey: w.pq });
