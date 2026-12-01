// Makes the spike's testnet wallets (git-ignored .keys/<name>.json, mode 600) and prints only their addresses.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { addressFromPublicKey, deriveClassicalKey } from "@qorechain/qoresign";

export const NAMES = ["dev", "reviewer-a", "reviewer-b", "faucet"];
export function wallet(name) {
  const file = `.keys/${name}.json`;
  if (!existsSync(file)) writeFileSync(file, JSON.stringify({ mnemonic: generateMnemonic(wordlist, 256) }), { mode: 0o600 });
  const { mnemonic } = JSON.parse(readFileSync(file, "utf8"));
  const classical = deriveClassicalKey({ mnemonic });
  return { name, mnemonic, classical, address: addressFromPublicKey(classical.publicKey, "secp256k1").bech32 };
}
if (import.meta.url === `file://${process.argv[1]}`) for (const n of NAMES) console.log(n.padEnd(11), wallet(n).address);
