import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { defineConfig } from "vite";
import { SUPABASE, accountsOn } from "./src/account.config.js";

/** Tells the browser to run only this site's own code and to talk only to this site and the login service. So even
 *  text that slipped through as code could not run, or send anything anywhere else. */
const lockdown = {
  name: "lockdown", apply: "build",
  transformIndexHtml: { order: "post", handler(html) {
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`);
    const policy = ["default-src 'none'", `script-src 'self' ${inline.join(" ")}`, "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "img-src 'self' data: blob:",
      `connect-src 'self' ${accountsOn(SUPABASE) ? SUPABASE.url : ""}`.trim(), "base-uri 'none'", "form-action 'self'"].join("; ");
    return html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">`);
  } },
};

// The Go server embeds the build and serves it at /board/; /, /terminal and /company/X all load it.
// `--mode demo` builds the public site instead: a plain folder of files that works at any address.
export default defineConfig(({ mode }) => ({
  plugins: [react(), lockdown],
  base: mode === "demo" ? "./" : "/board/",
  publicDir: mode === "demo" ? "demo" : false,
  build: { outDir: mode === "demo" ? "dist" : "../ingest/cmd/api/web/board", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8080" } },
}));
