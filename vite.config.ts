// Vite build of the SERP Whale UI (ADR-002). Pages stay in src/app; ui/ holds the SPA entry and Next.js shims.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const r = (p: string) => path.resolve(__dirname, p);

export default defineConfig({
  root: r("ui"),
  publicDir: r("public"),
  plugins: [react(), tailwindcss()],
  css: { postcss: { plugins: [] } },
  resolve: {
    alias: [
      { find: /^next\/link$/, replacement: r("ui/shims/link.tsx") },
      { find: /^next\/navigation$/, replacement: r("ui/shims/navigation.ts") },
      { find: /^next\/dynamic$/, replacement: r("ui/shims/dynamic.tsx") },
      { find: /^@\//, replacement: r("src") + "/" },
    ],
  },
  build: { outDir: r("ui/dist"), emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:3100" } },
});
