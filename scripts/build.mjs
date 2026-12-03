// Bundles the frame page into ui/app.js and ui/app.css; Noyau inlines both into a self-contained document.
import { build } from "esbuild";

await build({
  entryPoints: { app: "ui-src/main.jsx" },
  outdir: "ui",
  bundle: true,
  format: "iife",
  minify: false,
  // Readable output: the catalogue refuses minified code, and reviewers read what runs.
  target: ["es2020", "safari15"],
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "inline",
  logLevel: "info",
});
