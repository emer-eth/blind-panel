// Tops up the rehearsal faucet wallet from the dev wallet and registers its ML-DSA-87 key.
//   node spike/faucet.mjs [QOR]   (default 40)
import { wallet } from "./wallets.mjs";
import { balance, ensurePq, msgSend, submit, walletFromMnemonic } from "../lib/tx.mjs";

const want = BigInt(Math.round(Number(process.argv[2] ?? 40) * 1e6));
const dev = walletFromMnemonic(wallet("dev").mnemonic), faucet = walletFromMnemonic(wallet("faucet").mnemonic);
const have = await balance(faucet.address);
console.log(`faucet ${faucet.address}: ${Number(have) / 1e6} QOR`);
if (have < want) console.log(`dev -> faucet ${Number(want - have) / 1e6} QOR:`, (await submit(dev, [msgSend(dev.address, faucet.address, want - have)])).txHash);
console.log("faucet ML-DSA-87 key:", (await ensurePq(faucet))?.txHash ?? "already registered");
console.log(`faucet ${Number(await balance(faucet.address)) / 1e6} QOR, dev ${Number(await balance(dev.address)) / 1e6} QOR`);
