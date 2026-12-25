/**
 * Puts tar 8 where npm keeps its own tar, with tar.cjs as the entry:
 *
 *   bun replace-tar.ts <npm directory> <unpacked tar 8 package>
 *
 * Run by the worker Dockerfile's node stage. tar.cjs answers the calls this
 * npm makes, so another npm, or one that bundles another tar, fails the build
 * until tar.cjs has been read against it and WRITTEN_FOR moved. Once npm
 * bundles a tar the image scan passes, delete this directory.
 */
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WRITTEN_FOR = { npm: "11.21.3", tar: "7.5.22" };

const [npm, replacement] = process.argv.slice(2);
if (!npm || !replacement) {
  console.error("usage: bun replace-tar.ts <npm directory> <tar 8 package>");
  process.exit(2);
}

const manifest = (directory: string) =>
  JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));

const bundled = join(npm, "node_modules", "tar");
const found = {
  npm: manifest(npm).version,
  tar: manifest(bundled).version,
};
if (found.npm !== WRITTEN_FOR.npm || found.tar !== WRITTEN_FOR.tar) {
  console.error(
    `apps/worker/npm/tar.cjs is written for npm ${WRITTEN_FOR.npm} with tar ${WRITTEN_FOR.tar}; this is npm ${found.npm} with tar ${found.tar}`,
  );
  process.exit(1);
}

rmSync(bundled, { recursive: true });
for (const kept of ["LICENSE.md", "dist/commonjs/index.min.js"]) {
  cpSync(join(replacement, kept), join(bundled, kept));
}
cpSync(join(import.meta.dir, "tar.cjs"), join(bundled, "tar.cjs"));
const { name, version, license, engines } = manifest(replacement);
writeFileSync(
  join(bundled, "package.json"),
  `${JSON.stringify({ name, version, license, engines, main: "tar.cjs" }, null, 2)}\n`,
);
