import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Go server embeds the build and serves it at /board/; /live, /replay and /company/X all load it.
export default defineConfig({
  plugins: [react()],
  base: "/board/",
  build: { outDir: "../ingest/cmd/api/web/board", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8080", "/style.css": "http://127.0.0.1:8080" } },
});
