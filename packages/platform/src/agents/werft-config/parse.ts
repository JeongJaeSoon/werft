import { WERFT_CONFIG_MOMENTS, type WerftConfig } from "@werft-ai/contracts";
import { type Document, isNode, LineCounter, parseDocument } from "yaml";
import { z } from "zod";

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
      /**
       * The setup lines that name no `when`, in order: those the repository's
       * environment is prepared with. `config` fills in both moments for
       * them, so it no longer tells them from lines that name both.
       */
      readonly prepared: readonly string[];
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

const KNOWN_FIELDS = ["version", "tools", "docker", "env", "setup", "start"];
// `preview` is read and dropped: its meaning is not decided yet.
const READ_AND_DROPPED = ["preview"];
// Control, format (bidirectional marks among them) and line or paragraph
// separator characters, other than a line break.
const CONTROL = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const text = (maxBytes: number) =>
  z.string().refine((value) => Buffer.byteLength(value) <= maxBytes);

const textMap = (maxEntries: number) =>
  z
    .record(z.string(), text(WERFT_CONFIG_LIMITS.valueBytes))
    .refine((map) => Object.keys(map).length <= maxEntries)
    .default({});

const when = z
  .union([
    z.literal("on_request"),
    z
      .array(z.enum(WERFT_CONFIG_MOMENTS))
      .min(1)
      .transform((moments) =>
        WERFT_CONFIG_MOMENTS.filter((moment) => moments.includes(moment)),
      ),
  ])
  .default(() => [...WERFT_CONFIG_MOMENTS]);

// A bare string is a line with no `when`.
const command = z.preprocess(
  (item) => (typeof item === "string" ? { run: item } : item),
  z.strictObject({
    run: text(WERFT_CONFIG_LIMITS.commandBytes)
      .transform((run) => run.trim())
      .refine((run) => run !== "" && !CONTROL.test(run)),
    when,
  }),
);

const commands = z
  .array(command)
  .max(WERFT_CONFIG_LIMITS.commandsPerList)
  .default([]);

const fields = z.object({
  tools: textMap(WERFT_CONFIG_LIMITS.tools),
  docker: z.boolean().default(false),
  env: textMap(WERFT_CONFIG_LIMITS.envEntries),
  setup: commands,
  start: commands,
});

// A number where a quoted word was meant: `node: 22`, and `3.10` read as 3.1.
const QUOTE_HINTS: Record<string, string> = {
  tools: '판은 따옴표로 적는다 (예: node: "22")',
  env: "값은 따옴표로 적는다",
};

function lineAt(
  doc: Document.Parsed,
  lines: LineCounter,
  path: readonly PropertyKey[],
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
 * A config this install stored earlier, checked again: the Werft that wrote
 * it may have known other fields. Null when it no longer passes.
 */
export function parseStoredWerftConfig(stored: unknown): WerftConfig | null {
  if (
    !stored ||
    typeof stored !== "object" ||
    !("version" in stored) ||
    stored.version !== 1
  )
    return null;
  // Stored configs are normalized. Defaults must not make a partial row a cache hit.
  if (!KNOWN_FIELDS.every((name) => Object.hasOwn(stored, name))) return null;
  const parsed = fields.safeParse(stored);
  return parsed.success ? { version: 1, ...parsed.data } : null;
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
  const given = root as Record<string, unknown>;
  if (!Object.hasOwn(given, "version")) return invalid("version_missing");
  const fieldShape = (path: readonly PropertyKey[]): WerftConfigParse => {
    const field = String(path[0]);
    const hint = path.length > 1 ? QUOTE_HINTS[field] : undefined;
    return {
      kind: "invalid",
      reason: "field_shape",
      line: lineAt(doc, lines, path),
      field,
      ...(hint === undefined ? {} : { hint }),
    };
  };
  const { version } = given;
  if (typeof version !== "number" || !Number.isInteger(version)) {
    return fieldShape(["version"]);
  }
  // Checked before the other fields: a later version may shape them differently.
  if (version !== 1) return { kind: "unknown_version", version };
  const parsed = fields.safeParse(given);
  if (!parsed.success) return fieldShape(parsed.error.issues[0]?.path ?? []);
  const ignored = Object.keys(given)
    .filter(
      (name) =>
        !KNOWN_FIELDS.includes(name) && !READ_AND_DROPPED.includes(name),
    )
    .slice(0, WERFT_CONFIG_LIMITS.ignoredNames)
    .map((name) => name.slice(0, WERFT_CONFIG_LIMITS.ignoredNameLength));
  const written = given.setup as readonly unknown[] | undefined;
  const prepared = parsed.data.setup
    .filter((_, at) => !Object.hasOwn(Object(written?.[at]), "when"))
    .map(({ run }) => run);
  return {
    kind: "ok",
    config: { version: 1, ...parsed.data },
    prepared,
    ignored,
  };
}
