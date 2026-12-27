/**
 * The release gate's check on the core bundle: each entry, minified and
 * gzipped as a browser downloads it on its own, stays within its release
 * total (packages/core/src/bundle-total.ts). The schemas are taken as the
 * console's own build takes them, without their descriptions.
 */
import { join } from "node:path";
import { bunSchemaDescriptions } from "../../apps/web/scripts/schema-descriptions.ts";
import {
  overTotal,
  TOTAL_BYTES,
} from "../../packages/core/src/bundle-total.ts";

async function gzipBytes(dir: string, file: string): Promise<number> {
  const { outputs } = await Bun.build({
    entrypoints: [join(dir, file)],
    target: "browser",
    minify: true,
    plugins: [bunSchemaDescriptions],
  });
  const [bundle, ...more] = outputs;
  if (bundle === undefined || more.length > 0) {
    throw new Error(`${file} built ${outputs.length} files, not one`);
  }
  return Bun.gzipSync(await bundle.text()).length;
}

// The release gate passes no argument. bundle-budget.test.ts passes a JSON
// object of totals that replaces TOTAL_BYTES, to run this script over and
// within them, and reads the sizes it prints, main's from main's own copy.
const total: Record<string, number> = process.argv[2]
  ? JSON.parse(process.argv[2])
  : TOTAL_BYTES;
const core = join(import.meta.dir, "..", "..", "packages", "core");
const { exports } = (await Bun.file(join(core, "package.json")).json()) as {
  exports: Record<string, string>;
};
const sizes: Record<string, number> = {};
for (const [entry, file] of Object.entries(exports)) {
  sizes[entry] = await gzipBytes(core, file);
  console.log(
    `bundle total ${entry}: ${sizes[entry]} bytes gzip, total ${total[entry] ?? 0}`,
  );
}
const over = overTotal(sizes, total);
if (over.length > 0) {
  console.error(
    `::error::core bundle over its release total: ${over.map((entry) => `${entry} ${sizes[entry]} > ${total[entry] ?? 0}`).join(", ")}`,
  );
  process.exit(1);
}
