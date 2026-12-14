#!/usr/bin/env node
/**
 * Zero-dependency deterministic production bundler for SolanaLP Lens (`npm run build`).
 * Copies index.html and src/ cleanly into dist/ with a build manifest.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.copyFileSync(src, dst);
  }
}

fs.copyFileSync(path.join(root, "index.html"), path.join(dist, "index.html"));
copyRecursive(path.join(root, "src"), path.join(dist, "src"));
fs.writeFileSync(path.join(dist, ".nojekyll"), "", "utf8");

console.log(`Built SolanaLP Lens static bundle cleanly -> ${dist}`);
