// Who is acting: a QoreX account, or one of this browser's rehearsal wallets.
//
// Either way the sealing key (ML-KEM-1024) is made and kept in this browser. QoreX signs and sends but does
// not decrypt for websites, and it keeps the chain's KEM registry to itself (the Soundcheck found that), so
// the key is bound to the account with a hybrid ML-DSA-87 signature that the chain verifies.
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { buildRegisterKemKeyMessage, fromHex, generateSealKeys, sealKeysFromSeed, toHex, type SealKeyPair } from "@qorechain/qoreseal";
import { fetchKemKey } from "@qorechain/qoreseal/network";
import { CHAIN_ID, REST, ensurePq, msgSend, signText, submit, waitForTx, walletFromMnemonic } from "../../../lib/tx.mjs";
import { mailbox } from "./round";

export const local = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode: lives for this visit */ } },
};

export type Actor = {
  address: string;
  via: "qorex" | "rehearsal";
  signText(data: string): Promise<any>;
  /** Send 1 uqor to the round's mailbox with this memo; resolves once it's in a block. */
  post(roundId: string, memo: string): Promise<{ txHash: string; height: number }>;
};

// ---------- sealing keys ----------
export function sealKeys(address: string): SealKeyPair | null {
  const seed = local.get(`bus:seed:${address}`);
  return seed ? sealKeysFromSeed(fromHex(seed)) : null;
}
export function sealKeysOrNew(address: string): SealKeyPair {
  const have = sealKeys(address);
  if (have) return have;
  const k = generateSealKeys();
  local.set(`bus:seed:${address}`, toHex(k.seed));
  return k;
}
export function backupText(address: string): string | null {
  const k = sealKeys(address);
  if (!k) return null;
  return JSON.stringify({ app: "blind-until-scored", network: CHAIN_ID, account: address, kind: "qoreseal-seed", seedHex: toHex(k.seed), note: "Anyone with this backup can open what is sealed to you. Keep it private; never paste it into a chat." }, null, 2);
}
/** Saves the backup as a file. In-app wallet browsers often ignore downloads, so try the share sheet first. */
export async function backupFile(address: string): Promise<"shared" | "downloaded" | "none"> {
  const text = backupText(address);
  if (!text) return "none";
  const name = `sealing-key-${address.slice(-6)}.json`;
  const file = new File([text], name, { type: "application/json" });
  const nav = navigator as any;
  if (nav.canShare?.({ files: [file] })) {
    try { await nav.share({ files: [file], title: "Sealing key backup" }); return "shared"; }
    catch (e: any) { if (e?.name === "AbortError") return "none"; }
  }
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return "downloaded";
}
export function restoreText(t: string): string {
  let j: any;
  try { j = JSON.parse(t.trim()); } catch { throw new Error("that isn't a sealing-key backup"); }
  if (j.kind !== "qoreseal-seed" || !/^[0-9a-f]{64}$/.test(j.seedHex ?? "") || !j.account) throw new Error("that isn't a sealing-key backup");
  local.set(`bus:seed:${j.account}`, j.seedHex);
  return j.account as string;
}
export function restoreFile(file: File): Promise<string> {
  return file.text().then(restoreText);
}

// ---------- QoreX ----------
type QorexNative = {
  enable(chainId: string): Promise<unknown>;
  getKey(chainId: string): Promise<{ bech32Address: string }>;
  signArbitrary(chainId: string, signer: string, data: string): Promise<any>;
  signAndBroadcast(req: { chainId: string; messages: { typeUrl: string; value: Uint8Array }[]; memo?: string; gasLimit?: number }): Promise<{ txHash: string; code: number }>;
};
const qx = (): QorexNative | undefined => (window as any).qorex?.native;

export const wrongNetwork = (t: string) => /does not match the active network|qorechain-vladi/i.test(t);
export const SWITCH = "QoreX is on mainnet. In QoreX: Settings → developer mode → Testnet (diana), then try again. Nothing was signed.";
export const friendly = (e: unknown) => {
  const t = String((e as any)?.message ?? e).replace(/\s+/g, " ").slice(0, 240);
  if (wrongNetwork(t)) return SWITCH;
  if (/4001|reject|denied|declin/i.test(t)) return "You declined it in the wallet. Nothing was sent.";
  return t;
};

export async function connectQorex(): Promise<string> {
  for (let i = 0; i < 16 && !qx(); i++) await new Promise((r) => setTimeout(r, 150));
  const q = qx();
  if (!q) throw new Error("QoreX isn't in this browser. Open this page in the QoreX app's browser (testnet), or rehearse with test wallets instead.");
  await q.enable(CHAIN_ID);
  return (await q.getKey(CHAIN_ID)).bech32Address;
}
/** The wallet lifecycle of the action in flight, so the page can say "Confirm in QoreX", then "Submitted". */
type Phase = "wallet" | "pending";
let phaseCb: ((p: Phase) => void) | null = null;
export const onPhase = (f: (p: Phase) => void) => { phaseCb = f; };
const phase = (p: Phase) => phaseCb?.(p);

export function qorexActor(address: string): Actor {
  const q = () => { const n = qx(); if (!n) throw new Error("QoreX went away. Reload the page."); return n; };
  return {
    address, via: "qorex",
    signText: (data) => { phase("wallet"); return q().signArbitrary(CHAIN_ID, address, data); },
    async post(roundId, memo) {
      phase("wallet");
      const res = await q().signAndBroadcast({ chainId: CHAIN_ID, messages: [msgSend(address, mailbox(roundId), 1)], memo, gasLimit: 400_000 });
      if (res.code !== 0) throw new Error(`the chain refused it (code ${res.code})`);
      phase("pending");
      return { txHash: res.txHash, height: await waitForTx(res.txHash) };
    },
  };
}

// ---------- rehearsal cast ----------
export type Role = "organizer" | "reviewer" | "candidate";
export type CastMember = { role: Role; label: string; mnemonic: string; address: string; preset?: string };
const CAST_KEY = "bus:cast:v1";
const CAST_PLAN: { role: Role; label: string; preset?: string }[] = [
  { role: "organizer", label: "Organizer" },
  { role: "reviewer", label: "Reviewer 1" },
  { role: "reviewer", label: "Reviewer 2" },
  { role: "candidate", label: "Applicant A", preset: "A" },
  { role: "candidate", label: "Applicant B", preset: "B" },
];
export function cast(): CastMember[] {
  try {
    const saved = JSON.parse(local.get(CAST_KEY) ?? "null");
    if (Array.isArray(saved) && saved.length === CAST_PLAN.length) return saved;
  } catch { /* make a new one */ }
  return [];
}
export function castOrNew(): CastMember[] {
  const have = cast();
  if (have.length) return have;
  const made = CAST_PLAN.map((p) => {
    const mnemonic = generateMnemonic(wordlist, 256);
    return { ...p, mnemonic, address: walletFromMnemonic(mnemonic).address };
  });
  local.set(CAST_KEY, JSON.stringify(made));
  return made;
}
export const castMember = (address: string) => cast().find((c) => c.address === address);

export function rehearsalActor(m: CastMember): Actor {
  const w = walletFromMnemonic(m.mnemonic);
  return {
    address: w.address, via: "rehearsal",
    signText: async (data) => signText(w, data),
    post: (roundId, memo) => submit(w, [msgSend(w.address, mailbox(roundId), 1)], { memo }),
  };
}

/** Rehearsal setup for one cast member: ML-DSA-87 key on chain, and reviewers' ML-KEM keys in the registry. */
export async function prepareCastMember(m: CastMember): Promise<string[]> {
  const w = walletFromMnemonic(m.mnemonic);
  const done: string[] = [];
  const pq = await ensurePq(w);
  if (pq) done.push(pq.txHash);
  if (m.role === "reviewer") {
    const keys = sealKeysOrNew(w.address);
    const reg = await fetchKemKey({ rest: REST, address: w.address }).catch(() => null);
    if (!(reg?.registered && toHex(reg.publicKey!) === toHex(keys.mlkemPublicKey))) {
      done.push((await submit(w, [buildRegisterKemKeyMessage({ sender: w.address, mlkemPublicKey: keys.mlkemPublicKey })])).txHash);
    }
  }
  return done;
}
