/**
 * Post-build step for the CommonJS entry point.
 *
 * `tsc --project tsconfig.cjs.json` emits the CJS files into `dist/cjs`. This
 * script only marks that directory as CommonJS (the package itself is
 * `"type": "module"`, so without the marker Node would read those `.js` files
 * as ESM) and clears the legacy `dist/index.cjs` shim from earlier builds.
 */

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const distDir = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const cjsDir = resolve(distDir, "cjs");

if (!existsSync(resolve(cjsDir, "index.js"))) {
  console.error("✗ dist/cjs/index.js is missing — run tsc --project tsconfig.cjs.json first");
  process.exit(1);
}

writeFileSync(
  resolve(cjsDir, "package.json"),
  `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`,
  "utf8",
);

// Earlier releases shipped a lazy ESM proxy here; it could not be constructed.
// The incremental build cache also used to live in dist/ and must not ship.
for (const legacy of ["index.cjs", "index.d.cts", ".tsbuildinfo"]) {
  const file = resolve(distDir, legacy);
  if (existsSync(file)) rmSync(file);
}

console.log("✓ CommonJS build ready at dist/cjs (marked as commonjs)");
