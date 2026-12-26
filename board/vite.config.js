import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Go server embeds the build and serves it at /board/; /live, /replay and /company/X all load it.
// `--mode demo` builds the public replay instead: a plain folder of files that works at any address.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: mode === "demo" ? "./" : "/board/",
  publicDir: mode === "demo" ? "demo" : false,
  build: { outDir: mode === "demo" ? "dist" : "../ingest/cmd/api/web/board", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8080" } },
}));
