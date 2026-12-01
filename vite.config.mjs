import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { handleDoc, handleFund } from "./lib/server.mjs";

// In development the two API routes run inside Vite: documents in .local/docs, the faucet from .keys/faucet.json.
function devApi() {
  const dir = resolve(".local/docs");
  const store = {
    async get(sha) { const f = `${dir}/${sha}.json`; return existsSync(f) ? readFileSync(f, "utf8") : null; },
    async put(sha, text) { mkdirSync(dir, { recursive: true }); writeFileSync(`${dir}/${sha}.json`, text); },
  };
  const readBody = (req) => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); });
  return {
    name: "bus-dev-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, "http://x");
        let out;
        if (url.pathname === "/api/doc") out = await handleDoc({ method: req.method, sha: url.searchParams.get("sha"), body: await readBody(req) }, store);
        else if (url.pathname === "/api/fund") {
          const f = ".keys/faucet.json";
          out = await handleFund({ ip: "dev", body: await readBody(req) }, existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).mnemonic : undefined);
        } else return next();
        res.statusCode = out.status;
        for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
        res.end(out.body);
      });
    },
  };
}

export default defineConfig({
  root: "web",
  plugins: [devApi()],
  server: { port: 5199, strictPort: true },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: { input: { main: resolve("web/index.html"), soundcheck: resolve("web/soundcheck.html") } },
  },
});
