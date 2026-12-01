// POST /api/fund { addresses: [...] } → sends each empty rehearsal wallet 0.3 testnet QOR.
import { handleFund } from "../lib/server.mjs";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("POST");
  const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
  const ip = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || "?";
  const out = await handleFund({ ip, body }, process.env.FAUCET_MNEMONIC);
  for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
  res.status(out.status).send(out.body);
}
