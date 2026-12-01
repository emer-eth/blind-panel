// GET /api/doc?sha=<hex>  → the document whose SHA-256 is <hex>
// POST /api/doc (text/plain JSON) → { sha }
import { put } from "@vercel/blob";
import { handleDoc } from "../lib/server.mjs";

// Public blobs live at https://<store id>.public.blob.vercel-storage.com/<path>; the store id is part of the token.
const base = () => process.env.BLOB_PUBLIC_BASE
  ?? `https://${(process.env.BLOB_READ_WRITE_TOKEN ?? "").split("_")[3]?.toLowerCase()}.public.blob.vercel-storage.com`;

const store = {
  async get(sha) {
    const r = await fetch(`${base()}/bus/${sha}.json`);
    return r.ok ? r.text() : null;
  },
  async put(sha, text) {
    await put(`bus/${sha}.json`, text, { access: "public", addRandomSuffix: false, contentType: "application/json", cacheControlMaxAge: 31536000 });
  },
};

export default async function handler(req, res) {
  const body = typeof req.body === "string" ? req.body : undefined;
  const out = await handleDoc({ method: req.method, sha: req.query?.sha, body }, store);
  for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
  res.status(out.status).send(out.body);
}
