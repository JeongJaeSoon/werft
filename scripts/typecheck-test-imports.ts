// `tsc -p .` leaves tests/ out because those files carry type errors that
// predate it. A test whose import broke (a moved file, a renamed export) is
// the failure that must not hide there, so any of those fails. Every other
// error is counted per file against tests/typecheck.baseline.ts: a file with
// more fails, and a file with fewer fails until its count there is lowered
// (`--update` rewrites it), so the counts only shrink.
// .github/scripts/baseline-ratchet.ts fails a PR whose total grew.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const IMPORT_ERRORS = [
  "TS2305", // module has no exported member
  "TS2307", // cannot find module
  "TS2459", // declared locally, not exported
  "TS2460", // declared locally, not exported under that name
  "TS1192", // module has no default export
  "TS2613", // module has no default export, did you mean a named import
  "TS2614", // no exported member, did you mean the default
  "TS2724", // no exported member, did you mean another name
];

export const BASELINE_FILE = "tests/typecheck.baseline.ts";

export type Counts = Record<string, number>;

// `--pretty false` prints one `path(line,col): error TSxxxx: …` line per
// error; continuation lines of a long message start with spaces.
const ERROR_LINE = /^(\S[^(]*)\(\d+,\d+\): error (TS\d+):/;

export function readErrors(output: string) {
  const broken: string[] = [];
  const counts: Counts = {};
  for (const line of output.split("\n")) {
    // An error of no file (a bad tsconfig, a missing type root) counts
    // against nothing, so it fails like a broken import.
    if (line.startsWith("error TS")) broken.push(line);
    const match = ERROR_LINE.exec(line);
    if (!match) continue;
    const [, file = "", code = ""] = match;
    if (IMPORT_ERRORS.includes(code)) broken.push(line);
    else counts[file] = (counts[file] ?? 0) + 1;
  }
  return { broken, counts };
}

// What fails against the baseline: files with more errors, then files with
// fewer whose baseline entry must come down.
export function compare(counts: Counts, baseline: Counts) {
  const files = [...new Set([...Object.keys(counts), ...Object.keys(baseline)])]
    .sort()
    .map((file) => ({
      file,
      now: counts[file] ?? 0,
      was: baseline[file] ?? 0,
    }));
  return {
    grew: files
      .filter(({ now, was }) => now > was)
      .map(({ file, now, was }) => `${file}: ${was} -> ${now} type errors`),
    shrank: files
      .filter(({ now, was }) => now < was)
      .map(({ file, now, was }) => `${file}: ${was} -> ${now} type errors`),
  };
}

export function baselineSource(counts: Counts) {
  const lines = Object.keys(counts)
    .sort()
    .map((file) => `  ${JSON.stringify(file)}: ${counts[file]},`);
  return `/**
 * Type errors per file in tests/ that predate their typecheck. The counts only
 * shrink: scripts/typecheck-test-imports.ts fails on a file with more errors
 * than here, and on a file with fewer until its entry comes down
 * (\`bun scripts/typecheck-test-imports.ts --update\` rewrites this file).
 * .github/scripts/baseline-ratchet.ts fails a PR whose total grew unless it
 * carries the \`baseline-grows\` label.
 */
export const testTypeErrors: Readonly<Record<string, number>> = {
${lines.join("\n")}
};
`;
}

async function main(update: boolean) {
  const root = join(import.meta.dir, "..");
  const tsc = Bun.spawnSync(
    ["node_modules/.bin/tsc", "-p", "tests/tsconfig.json", "--pretty", "false"],
    {
      cwd: root,
      // It needs 3.9 GB, and Node stops at 4 unless told otherwise. No more
      // than this: three others as large may run beside it on a 16 GB runner.
      env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=5120" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const output = tsc.stdout.toString() + tsc.stderr.toString();
  if (tsc.exitCode !== 0 && !output.includes("error TS")) {
    console.error(output);
    return 1;
  }
  const { broken, counts } = readErrors(output);
  if (broken.length > 0) {
    console.error(broken.join("\n"));
    console.error(`${broken.length} broken import(s) in tests/`);
    return 1;
  }
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (update) {
    writeFileSync(join(root, BASELINE_FILE), baselineSource(counts));
    console.log(`${BASELINE_FILE}: ${total} type errors`);
    return 0;
  }
  const { testTypeErrors } = (await import(join(root, BASELINE_FILE))) as {
    testTypeErrors: Counts;
  };
  const { grew, shrank } = compare(counts, testTypeErrors);
  if (grew.length > 0) {
    // The new errors themselves, so the log shows what to fix.
    const files = new Set(grew.map((line) => line.split(":")[0]));
    console.error(
      output
        .split("\n")
        .filter((line) => files.has(ERROR_LINE.exec(line)?.[1] ?? ""))
        .join("\n"),
    );
    console.error(`more type errors than ${BASELINE_FILE} allows:`);
    console.error(grew.join("\n"));
    return 1;
  }
  if (shrank.length > 0) {
    console.error(
      `fewer type errors than ${BASELINE_FILE} holds; lower it (bun scripts/typecheck-test-imports.ts --update):`,
    );
    console.error(shrank.join("\n"));
    return 1;
  }
  console.log(
    `tests/: ${total} type errors in ${Object.keys(counts).length} files, as ${BASELINE_FILE} holds`,
  );
  return 0;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--update")) {
    console.error("usage: bun scripts/typecheck-test-imports.ts [--update]");
    process.exit(2);
  }
  process.exit(await main(args.includes("--update")));
}
