import { defineConfig } from "vite";
export default defineConfig({ root: "web", server: { port: 5199, strictPort: true }, build: { outDir: "../dist", emptyOutDir: true, target: "es2022" } });
