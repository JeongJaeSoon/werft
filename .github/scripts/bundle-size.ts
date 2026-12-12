/**
 * The release gate's check on the core bundle: each entry, minified and
 * gzipped as a browser downloads it on its own, stays within its release
 * total (packages/core/src/bundle-total.ts).
 */
import { join } from "node:path";
import {
  overTotal,
  TOTAL_BYTES,
} from "../../packages/core/src/bundle-total.ts";

async function gzipBytes(dir: string, file: string): Promise<number> {
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      join(dir, file),
      "--target=browser",
      "--minify",
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const code = await new Response(build.stdout).text();
  const exit = await build.exited;
  if (exit !== 0) throw new Error(`bun build ${file} exited ${exit}`);
  return Bun.gzipSync(code).length;
}

const core = join(import.meta.dir, "..", "..", "packages", "core");
const { exports } = (await Bun.file(join(core, "package.json")).json()) as {
  exports: Record<string, string>;
};
const sizes: Record<string, number> = {};
for (const [entry, file] of Object.entries(exports)) {
  sizes[entry] = await gzipBytes(core, file);
  console.log(
    `bundle total ${entry}: ${sizes[entry]} bytes gzip, total ${TOTAL_BYTES[entry] ?? 0}`,
  );
}
const over = overTotal(sizes);
if (over.length > 0) {
  console.error(
    `::error::core bundle over its release total: ${over.map((entry) => `${entry} ${sizes[entry]} > ${TOTAL_BYTES[entry] ?? 0}`).join(", ")}`,
  );
  process.exit(1);
}
