// What a pull request changes in the API, as the OpenAPI documents of its base
// and its head tell it: which operations it adds, changes and removes, and
// which of those can break a caller written for the base. A change fails
// nothing: the run's summary holds the table and an annotation the result.
//
//   bun .github/scripts/api-changes.ts HEAD^1
//
// The head's document is the checkout's. The base's is made in a worktree of
// its own, with an install, and only when a file it is made from changed.
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { generateApi, generatedFrom } from "../../scripts/generate-api.ts";
import {
  type JsonSchema,
  subsetProblems,
} from "../../scripts/lib/schema-subset.ts";

type Node = { [key: string]: unknown };
type Content = Record<string, { schema?: JsonSchema }>;
type Parameter = {
  name: string;
  in: string;
  required?: boolean;
  schema?: JsonSchema;
};
type Operation = {
  parameters?: Parameter[];
  requestBody?: { content?: Content };
  responses?: Record<string, { content?: Content }>;
  security?: unknown;
};
export type ApiDocument = {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> };
};

export type ApiChange = {
  /** `GET /v1/teams` */
  api: string;
  kind: "added" | "changed" | "removed";
  /** What a caller written for the base may not survive. */
  breaking: string[];
};

const COMPONENT = "#/components/schemas/";

/** Each operation with every component written out in its place. */
function operations({ paths, components }: ApiDocument) {
  const inline = (value: unknown, inside: readonly string[]): unknown => {
    if (Array.isArray(value)) return value.map((item) => inline(item, inside));
    if (typeof value !== "object" || value === null) return value;
    const { $ref: ref, ...beside } = value as Node;
    if (typeof ref !== "string" || !ref.startsWith(COMPONENT))
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, inline(item, inside)]),
      );
    const name = ref.slice(COMPONENT.length);
    // A schema inside itself: its first writing out is the one compared.
    if (inside.includes(name)) return { description: name };
    return {
      ...(inline(components.schemas[name], [...inside, name]) as Node),
      ...beside,
    };
  };
  return new Map(
    Object.entries(paths).flatMap(([path, item]) =>
      Object.entries(item).map(
        ([method, operation]) =>
          [
            `${method.toUpperCase()} ${path}`,
            inline(operation, []) as Operation,
          ] as const,
      ),
    ),
  );
}

/** `schema` with every object closed (only what it declares), or opened. */
function withObjects(schema: unknown, how: "closed" | "open"): JsonSchema {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    const node: Node = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, walk(item)]),
    );
    if (node.type !== "object") return node;
    if (how === "closed") return { additionalProperties: false, ...node };
    if (node.additionalProperties !== false) return node;
    const { additionalProperties: _, ...open } = node;
    return open;
  };
  return walk(schema) as JsonSchema;
}

function breaks(before: Operation, after: Operation): string[] {
  const found: string[] = [];
  // A caller sends what the base declares and nothing else.
  const sent = (what: string, old: unknown, now: JsonSchema = true) => {
    if (!isDeepStrictEqual(old, now))
      found.push(...subsetProblems(withObjects(old, "closed"), now, what));
  };

  const byName = ({ parameters = [] }: Operation) =>
    new Map(parameters.map((one) => [`${one.in} ${one.name}`, one]));
  const [was, is] = [byName(before), byName(after)];
  for (const [name, old] of was) {
    const now = is.get(name);
    if (!now) {
      found.push(`${name}: no longer taken`);
      continue;
    }
    if (now.required && !old.required) found.push(`${name}: now required`);
    sent(name, old.schema ?? true, now.schema);
  }
  for (const [name, now] of is)
    if (!was.has(name) && now.required) found.push(`${name}: new and required`);

  const taken = after.requestBody?.content ?? {};
  for (const [type, { schema }] of Object.entries(
    before.requestBody?.content ?? {},
  ))
    if (taken[type]) sent("body", schema, taken[type].schema);
    else found.push(`body: ${type} is no longer taken`);
  if (!before.requestBody && after.requestBody)
    found.push("body: now required");

  for (const [status, { content = {} }] of Object.entries(
    before.responses ?? {},
  )) {
    if (!status.startsWith("2")) continue;
    const now = after.responses?.[status];
    if (!now) {
      found.push(`answer: ${status} is no longer given`);
      continue;
    }
    for (const [type, { schema }] of Object.entries(content)) {
      const given = now.content?.[type]?.schema;
      if (given === undefined) found.push(`answer: no longer ${type}`);
      // A caller leaves a field it does not know aside.
      else if (!isDeepStrictEqual(schema, given))
        found.push(
          ...subsetProblems(given, withObjects(schema, "open"), "answer"),
        );
    }
  }

  if (!isDeepStrictEqual(before.security, after.security))
    found.push("credentials: another credential or scope is asked for");
  return found;
}

export function apiChanges(
  before: ApiDocument,
  after: ApiDocument,
): ApiChange[] {
  const [was, is] = [operations(before), operations(after)];
  const changes: ApiChange[] = [];
  for (const api of [...new Set([...was.keys(), ...is.keys()])].sort()) {
    const [old, now] = [was.get(api), is.get(api)];
    if (!old) changes.push({ api, kind: "added", breaking: [] });
    else if (!now)
      changes.push({ api, kind: "removed", breaking: ["no longer there"] });
    else if (!isDeepStrictEqual(old, now))
      changes.push({ api, kind: "changed", breaking: breaks(old, now) });
  }
  return changes;
}

const escaped = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/** The annotation, whose title alone says whether anything breaks, and the summary. */
export function report(changes: readonly ApiChange[]) {
  if (changes.length === 0)
    return {
      annotation: "::notice title=API changes::No API changes",
      summary: "### API changes\n\nNo API changes.\n",
    };
  const breaking = changes.filter((change) => change.breaking.length > 0);
  const first = [...breaking, ...changes.filter((c) => !breaking.includes(c))];
  const counts = (["added", "changed", "removed"] as const)
    .map((kind) => `${changes.filter((c) => c.kind === kind).length} ${kind}`)
    .join(", ");
  const head =
    breaking.length === 0
      ? "API changes, none breaking"
      : `${breaking.length} breaking API change${breaking.length === 1 ? "" : "s"}`;
  const shown = first.slice(0, 20).map(({ api, kind }) => `${kind} ${api}`);
  if (first.length > shown.length)
    shown.push(`and ${first.length - shown.length} more in the run's summary`);
  return {
    // A comma would end the title.
    annotation: `::${breaking.length > 0 ? "warning" : "notice"} title=${head.replace(",", "%2C")}::${escaped([counts, ...shown].join("\n"))}`,
    summary: [
      `### ${head}`,
      "",
      `${counts}.`,
      "",
      "| | API | Breaks a caller |",
      "|---|---|---|",
      ...first.map(
        ({ api, kind, breaking }) =>
          `| ${kind} | \`${api}\` | ${breaking.map((line) => line.replaceAll("|", "\\|")).join("<br>")} |`,
      ),
      "",
    ].join("\n"),
  };
}

function run(cwd: string, ...command: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd });
  if (exitCode !== 0)
    throw new Error(`${command.join(" ")}: ${stderr.toString().trim()}`);
  return stdout.toString();
}

function documentIn(dir: string): ApiDocument {
  return JSON.parse(readFileSync(join(dir, "docs/openapi.json"), "utf8"));
}

function changesSince(base: string): ApiChange[] {
  const root = join(import.meta.dir, "../..");
  const files = run(root, "git", "diff", "--name-only", "--no-renames", base);
  if (generatedFrom(files.split("\n")).length === 0) return [];
  generateApi(root);
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "api-base-")));
  const dir = join(temporary, "repo");
  try {
    run(root, "git", "worktree", "add", "--detach", dir, base);
    run(dir, "scripts/bun-install.sh", "--frozen-lockfile");
    return apiChanges(documentIn(dir), documentIn(root));
  } finally {
    Bun.spawnSync(["git", "worktree", "remove", "--force", dir], { cwd: root });
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [base] = process.argv.slice(2);
  if (!base) throw new Error("usage: api-changes.ts <base commit>");
  const { annotation, summary } = report(changesSince(base));
  console.log(annotation);
  const file = Bun.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, summary);
  else console.log(summary);
}
