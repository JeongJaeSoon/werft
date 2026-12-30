import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  bunSchemaDescriptions,
  withoutDescriptions,
} from "../apps/web/scripts/schema-descriptions.ts";

/**
 * The console's bundle leaves out what the contracts' schemas say of
 * themselves for the API document. Everything that runs on the source as it
 * is (the server, the tests) checks the same values as what the console runs.
 */

const root = join(import.meta.dir, "..");
const contracts = join(root, "packages", "contracts");

let scratch = "";
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "schema-descriptions-"));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("the calls taken out of a source", () => {
  test.each([
    ['z.string().meta({ description: "a" })', "z.string()"],
    ['z.string().describe("a").optional()', "z.string().optional()"],
    [
      'z.string().min(1).meta({ deprecated: true, description: "a" }).max(9)',
      "z.string().min(1).max(9)",
    ],
    [`z.string().meta({ description: \`a \${LIMIT(1)} b\` })`, "z.string()"],
    ["z.string().meta({ description: WORDS })", "z.string()"],
    [
      'z.object({ a: z.string().meta({ description: "a" }) }).meta({ description: "b" })',
      "z.object({ a: z.string() })",
    ],
    [
      'z.string() // why\n  .meta({ description: "a" })\n  .trim()',
      "z.string().trim()",
    ],
  ])("%s", (source, left) => {
    const out = withoutDescriptions(source);
    expect(out.replace(/\s+/g, "")).toBe(left.replace(/\s+/g, ""));
    // Nothing else moves: the build has no source map to follow it by.
    expect(out).toHaveLength(source.length);
    expect(out.split("\n")).toHaveLength(source.split("\n").length);
  });

  test.each([
    // Read, not written.
    "schema.meta()",
    "schema.description",
    // More than words for the document.
    'z.string().meta({ id: "a", description: "b" })',
    "z.string().meta({ ...words })",
    "z.string().meta({ description })",
    "z.string().meta(words)",
    "z.string().describe(words)",
    // Words a person reads.
    'z.string().min(1, "description: a")',
    'z.string().refine(ok, { message: "a" })',
    // Not a schema's method.
    'describe("a")',
    'meta({ description: "a" })',
    // Only text.
    '"z.string().meta({ description: 1 })"',
    '// z.string().describe("a")\nz.string()',
  ])("stay in %s", (source) => {
    expect(withoutDescriptions(source)).toBe(source);
  });
});

type Schema = {
  _zod: { def: Record<string, unknown> };
  meta?: () => Record<string, unknown> | undefined;
};
const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" &&
  value !== null &&
  "_zod" in value &&
  "meta" in value;

/**
 * What a schema checks, down to every part of it, as a digest, and the words
 * found on the way. A function reads as its own source.
 */
function reader() {
  const digests = new Map<object, string>();
  const words = new Set<string>();
  const read = (value: unknown): unknown => {
    // A bundler numbers a name two modules share (`utf8`, `utf82`), and which
    // one gets the number depends on what it dropped.
    if (typeof value === "function") {
      return `function ${value}`.replace(/\b([A-Za-z_$][\w$]*?)\d+\b/g, "$1");
    }
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value !== "object" || value === null) return value ?? null;
    if (value instanceof RegExp) return `${value}`;
    const known = digests.get(value);
    if (known !== undefined) return known;
    digests.set(value, "itself");
    if (isSchema(value)) {
      const said = value.meta?.()?.description;
      if (typeof said === "string") words.add(said);
    }
    const parts =
      value instanceof Map || value instanceof Set
        ? [...value]
        : "_zod" in value
          ? (value as Schema)._zod.def
          : value;
    const inside = Array.isArray(parts)
      ? parts.map(read)
      : Object.entries(parts).map(([key, part]) => [key, read(part)]);
    const digest = Bun.hash(JSON.stringify(inside)).toString(36);
    digests.set(value, digest);
    return digest;
  };
  return { read, words };
}

/** Every module of the contracts a package can name, built and loaded. */
async function contractsAs(name: string, plugins: Bun.BunPlugin[]) {
  const { exports } = (await Bun.file(
    join(contracts, "package.json"),
  ).json()) as { exports: Record<string, string> };
  const { outputs } = await Bun.build({
    entrypoints: Object.values(exports).map((file) => join(contracts, file)),
    root: contracts,
    outdir: join(scratch, name),
    target: "bun",
    plugins,
  });
  const { read, words } = reader();
  const schemas: Record<string, unknown> = {};
  for (const { path } of outputs) {
    const module = (await import(path)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(module)) {
      if (isSchema(value)) schemas[`${basename(path)} ${key}`] = read(value);
    }
  }
  return { schemas, words: [...words] };
}

let written: ReturnType<typeof contractsAs> | undefined;
const asWritten = () => {
  written ??= contractsAs("written", []);
  return written;
};

test("every schema of the contracts checks the same without its descriptions", async () => {
  const before = await asWritten();
  const after = await contractsAs("built", [bunSchemaDescriptions]);
  expect(Object.keys(before.schemas).length).toBeGreaterThan(500);
  expect(before.words.length).toBeGreaterThan(200);
  expect(after.words).toEqual([]);
  expect(after.schemas).toEqual(before.schemas);
}, 60_000);

// Loading every entry module keeps every export, so it shows nothing of what a
// bundle drops. The console's client reaches the schemas through this one.
test("every response check keeps all its parts in a bundle that drops the unread", async () => {
  const responses = async (name: string, plugins: Bun.BunPlugin[]) => {
    const { outputs } = await Bun.build({
      entrypoints: [
        join(root, "packages", "core", "src", "schemas", "responses.gen.ts"),
      ],
      outdir: join(scratch, name),
      target: "bun",
      plugins,
    });
    const { responseSchemas } = await import(outputs[0]?.path ?? "");
    const { read } = reader();
    return Object.fromEntries(
      Object.entries(responseSchemas).map(([key, value]) => [key, read(value)]),
    );
  };
  const before = await responses("responses-written", []);
  expect(Object.keys(before).length).toBeGreaterThan(300);
  expect(await responses("responses-built", [bunSchemaDescriptions])).toEqual(
    before,
  );
}, 60_000);

test("the console's own build carries no description", async () => {
  const dist = join(scratch, "dist");
  const build = Bun.spawn(
    [process.execPath, "run", "build", "--outDir", dist, "--logLevel", "error"],
    { cwd: join(root, "apps", "web"), stdout: "pipe", stderr: "pipe" },
  );
  const said = await new Response(build.stderr).text();
  expect({ exit: await build.exited, said }).toMatchObject({ exit: 0 });
  const scripts = (await readdir(join(dist, "assets"))).filter((file) =>
    file.endsWith(".js"),
  );
  const code = (
    await Promise.all(
      scripts.map((file) => Bun.file(join(dist, "assets", file)).text()),
    )
  ).join("\n");
  // Words only, so no way of quoting them hides one.
  const phrases = (await asWritten()).words.flatMap(
    (text) => text.match(/[A-Za-z][A-Za-z ,]{30,}/)?.[0] ?? [],
  );
  expect(phrases.length).toBeGreaterThan(200);
  expect(phrases.filter((phrase) => code.includes(phrase))).toEqual([]);
}, 120_000);
