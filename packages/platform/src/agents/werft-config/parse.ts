import {
  WERFT_CONFIG_MOMENTS,
  type WerftConfig,
  type WerftConfigCommand,
  type WerftConfigMoment,
} from "@werft-ai/contracts";
import { type Document, isNode, LineCounter, parseDocument } from "yaml";

export const WERFT_CONFIG_LIMITS = {
  fileBytes: 64 * 1024,
  commandsPerList: 50,
  commandBytes: 4 * 1024,
  envEntries: 100,
  valueBytes: 4 * 1024,
  tools: 20,
  ignoredNames: 20,
  ignoredNameLength: 64,
} as const;

export type WerftConfigInvalidReason =
  | "not_utf8"
  | "too_large"
  | "yaml_syntax"
  | "not_a_mapping"
  | "version_missing"
  | "field_shape";

/**
 * What a file came to. Nothing of the file's content is in a result except the
 * names of fields: a value may be a secret.
 */
export type WerftConfigParse =
  | {
      readonly kind: "ok";
      readonly config: WerftConfig;
      /** Names of fields this version does not know, cut in number and length. */
      readonly ignored: readonly string[];
    }
  | {
      readonly kind: "invalid";
      readonly reason: WerftConfigInvalidReason;
      /** 1-based, or null when the file does not say where. */
      readonly line: number | null;
      /** The top-level field that is wrong, for `field_shape`. */
      readonly field?: string;
      readonly hint?: string;
    }
  | { readonly kind: "unknown_version"; readonly version: number };

// Fields this version reads. `preview` is read and dropped.
const FIELDS = [
  "version",
  "tools",
  "docker",
  "env",
  "setup",
  "start",
  "preview",
];
const DEFAULT_WHEN: readonly WerftConfigMoment[] = WERFT_CONFIG_MOMENTS;
// Control characters other than a line break.
const CONTROL = /(?!\n)\p{Cc}/u;
const QUOTE_HINT = '판은 따옴표로 적는다 (예: node: "22")';

type Path = (string | number)[];

class FieldShape extends Error {
  constructor(
    readonly path: Path,
    readonly hint?: string,
  ) {
    super("field_shape");
  }
}

function shape(path: Path, hint?: string): never {
  throw new FieldShape(path, hint);
}

function record(value: unknown, path: Path): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return shape(path);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, path: Path, maxBytes: number): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > maxBytes) {
    return shape(path);
  }
  return value;
}

function stringMap(
  value: unknown,
  path: Path,
  maxEntries: number,
  maxBytes: number,
  hint?: string,
): Record<string, string> {
  if (value === undefined) return {};
  const entries = Object.entries(record(value, path));
  if (entries.length > maxEntries) return shape(path);
  return Object.fromEntries(
    entries.map(([name, item]) => {
      if (typeof item !== "string") return shape([...path, name], hint);
      return [name, text(item, [...path, name], maxBytes)];
    }),
  );
}

function when(value: unknown, path: Path): WerftConfigCommand["when"] {
  if (value === undefined) return DEFAULT_WHEN;
  if (value === "on_request") return value;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((moment) => WERFT_CONFIG_MOMENTS.some((m) => m === moment))
  ) {
    return shape(path);
  }
  return WERFT_CONFIG_MOMENTS.filter((moment) => value.includes(moment));
}

function command(item: unknown, path: Path): WerftConfigCommand {
  const entry = typeof item === "string" ? { run: item } : record(item, path);
  for (const key of Object.keys(entry)) {
    if (key !== "run" && key !== "when") return shape([...path, key]);
  }
  const runPath = typeof item === "string" ? path : [...path, "run"];
  const run = text(entry.run, runPath, WERFT_CONFIG_LIMITS.commandBytes).trim();
  if (run === "" || CONTROL.test(run)) return shape(runPath);
  return { run, when: when(entry.when, [...path, "when"]) };
}

function commands(value: unknown, field: string): WerftConfigCommand[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > WERFT_CONFIG_LIMITS.commandsPerList
  ) {
    return shape([field]);
  }
  return value.map((item, index) => command(item, [field, index]));
}

function configOf(root: Record<string, unknown>): WerftConfig {
  return {
    version: 1,
    tools: stringMap(
      root.tools,
      ["tools"],
      WERFT_CONFIG_LIMITS.tools,
      WERFT_CONFIG_LIMITS.valueBytes,
      QUOTE_HINT,
    ),
    docker: root.docker === undefined ? false : boolean(root.docker),
    env: stringMap(
      root.env,
      ["env"],
      WERFT_CONFIG_LIMITS.envEntries,
      WERFT_CONFIG_LIMITS.valueBytes,
      "값은 따옴표로 적는다",
    ),
    setup: commands(root.setup, "setup"),
    start: commands(root.start, "start"),
  };
}

function boolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : shape(["docker"]);
}

function lineAt(
  doc: Document.Parsed,
  lines: LineCounter,
  path: Path,
): number | null {
  // A field that is missing has no node: say where its parent is.
  for (let end = path.length; end > 0; end--) {
    const node = doc.getIn(path.slice(0, end), true);
    const offset = isNode(node) ? node.range?.[0] : undefined;
    if (offset !== undefined) return lines.linePos(offset).line;
  }
  return null;
}

/**
 * Reads the bytes of a `.werft/config.yaml`. One wrong known field makes the
 * whole file invalid: `docker: ture` must not quietly become `false`. A field
 * this version does not know is skipped and only its name is kept.
 */
export function parseWerftConfig(bytes: Uint8Array): WerftConfigParse {
  const invalid = (
    reason: WerftConfigInvalidReason,
    line: number | null = null,
  ): WerftConfigParse => ({ kind: "invalid", reason, line });
  if (bytes.length > WERFT_CONFIG_LIMITS.fileBytes) return invalid("too_large");
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return invalid("not_utf8");
  }
  const lines = new LineCounter();
  let doc: Document.Parsed;
  let root: unknown;
  try {
    doc = parseDocument(source, { lineCounter: lines, uniqueKeys: true });
    const first = doc.errors[0];
    if (first) return invalid("yaml_syntax", lines.linePos(first.pos[0]).line);
    // No aliases: a small file must not grow into a large value.
    root = doc.toJS({ maxAliasCount: 0 });
  } catch {
    return invalid("yaml_syntax");
  }
  if (root === null || typeof root !== "object" || Array.isArray(root)) {
    return invalid("not_a_mapping");
  }
  const fields = root as Record<string, unknown>;
  if (!Object.hasOwn(fields, "version")) return invalid("version_missing");
  try {
    const version = fields.version;
    if (typeof version !== "number" || !Number.isInteger(version)) {
      shape(["version"]);
    }
    if (version !== 1) return { kind: "unknown_version", version };
    const config = configOf(fields);
    const ignored = Object.keys(fields)
      .filter((name) => !FIELDS.includes(name))
      .slice(0, WERFT_CONFIG_LIMITS.ignoredNames)
      .map((name) => name.slice(0, WERFT_CONFIG_LIMITS.ignoredNameLength));
    return { kind: "ok", config, ignored };
  } catch (error) {
    if (!(error instanceof FieldShape)) throw error;
    return {
      kind: "invalid",
      reason: "field_shape",
      line: lineAt(doc, lines, error.path),
      field: String(error.path[0]),
      ...(error.hint === undefined ? {} : { hint: error.hint }),
    };
  }
}
