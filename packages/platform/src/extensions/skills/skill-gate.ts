import { egressHostsOpening } from "@werft-ai/system";
import { INSTRUCTION_PATTERNS, nfkc } from "../../text-checks.ts";
import type { CanonicalBundleFile } from "../bundles/bundle-validator.ts";
import { unifiedLineDiff } from "./line-diff.ts";
import {
  codePoint,
  MANIFEST,
  MAX_SAMPLES,
  plainTextHosts,
  runsAsSkillScript,
  UNREADABLE,
} from "./skill-checks.ts";

// The automatic gate a repository skill's new version must pass before it is
// stored. Blocking rules read every file of the version: they decide whether
// it may exist at all. Warnings and notices read only what changed since the
// approved version before it, so an update shows what it brought; the module
// notices alone read every script, for they follow the image.

export type SkillGateRule =
  | "file_type"
  | "hidden_override"
  | "hidden_unicode"
  | "instruction_like"
  | "host_not_allowlisted"
  | "network_call"
  | "media_run"
  | "license_missing"
  | "license_unclassified"
  | "license_notice_missing"
  | "license_changed"
  | "binary_added"
  | "module_missing"
  | "modules_unjudged";

export type SkillGateFinding = {
  rule: SkillGateRule;
  paths: string[];
  samples: string[];
};

export type SkillGateVerdict = "block" | "warn" | "pass";

export type SkillGateResult = {
  verdict: SkillGateVerdict;
  blocks: SkillGateFinding[];
  warnings: SkillGateFinding[];
  notices: SkillGateFinding[];
};

export type SkillGateInput = {
  /** The approved version the diff starts from; null on the first enable. */
  before: readonly CanonicalBundleFile[] | null;
  /** The validator's tree: the bytes the engine reads. */
  after: readonly CanonicalBundleFile[];
  /** Hosts of the egress allowlist, compared as text: no DNS, no port. */
  allowedHosts: ReadonlySet<string>;
  /**
   * File names at the root of the source repository, outside the skill. Only
   * this version's: a root NOTICE that appears while the skill's license and
   * notice files stay the same raises no new license_notice_missing.
   */
  repositoryRootFiles: readonly string[];
  /**
   * The top-level names `import` finds in the Python of the worker image that
   * started last; null while no list of that image names them.
   */
  pythonModules: ReadonlySet<string> | null;
};

/** A sample is shown and stored: an ASCII host or a path can run to megabytes. */
export const MAX_SAMPLE_LENGTH = 200;

/** At most MAX_SAMPLE_LENGTH UTF-16 units, never half of a surrogate pair. */
function sampleOf(text: string): string {
  if (text.length <= MAX_SAMPLE_LENGTH) return text;
  const last = text.charCodeAt(MAX_SAMPLE_LENGTH - 1);
  return text.slice(
    0,
    last >= 0xd800 && last <= 0xdbff
      ? MAX_SAMPLE_LENGTH - 1
      : MAX_SAMPLE_LENGTH,
  );
}
const SKILL_FILE = /^skills\/([^/]+)\/SKILL\.md$/;
const LICENSE_FILE = /^(?:licen[cs]e|copying)/i;
const NOTICE_FILE = /^(?:notice|third_party_notices)/i;

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0) =>
  prefix.every((byte, index) => bytes[at + index] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/**
 * The media a skill may carry besides UTF-8 text, by extension and leading
 * bytes; both must agree. Passing proves the format, not that the file is
 * harmless: a reader's parser still reads it.
 */
const MEDIA: readonly {
  kind: string;
  extensions: readonly string[];
  matches: (bytes: Uint8Array) => boolean;
}[] = [
  {
    kind: "png",
    extensions: [".png"],
    matches: (b) =>
      startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  {
    kind: "jpeg",
    extensions: [".jpg", ".jpeg"],
    matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  },
  {
    kind: "gif",
    extensions: [".gif"],
    matches: (b) =>
      startsWith(b, ascii("GIF87a")) || startsWith(b, ascii("GIF89a")),
  },
  {
    kind: "webp",
    extensions: [".webp"],
    matches: (b) =>
      startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8),
  },
  {
    kind: "ttf",
    extensions: [".ttf"],
    matches: (b) =>
      startsWith(b, [0x00, 0x01, 0x00, 0x00]) || startsWith(b, ascii("true")),
  },
  {
    kind: "otf",
    extensions: [".otf"],
    matches: (b) => startsWith(b, ascii("OTTO")),
  },
  {
    kind: "woff",
    extensions: [".woff"],
    matches: (b) => startsWith(b, ascii("wOFF")),
  },
  {
    kind: "woff2",
    extensions: [".woff2"],
    matches: (b) => startsWith(b, ascii("wOF2")),
  },
  {
    kind: "pdf",
    extensions: [".pdf"],
    matches: (b) => startsWith(b, ascii("%PDF-")),
  },
];

/** Characters that make text read differently than it shows: always refused. */
const OVERRIDE = /[\u{202A}-\u{202E}\u{2066}-\u{2069}\u{E0000}-\u{E007F}]/gu;
/**
 * Invisible characters with honest uses (emoji joiners, right-to-left
 * scripts, form feeds in old sources): shown, not refused. A byte order mark
 * counts only past a file's start, which is stripped before reading.
 */
const INVISIBLE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  /[\u{0}-\u{8}\u{B}-\u{1F}\u{7F}-\u{9F}\u{61C}\u{200B}-\u{200F}\u{2060}-\u{2064}\u{FEFF}]/gu;

/** A comment line, often a usage example rather than a call the script makes. */
const COMMENT = /^\s*(?:#|\/\/|--)/;
/** Lines of a script that install a package or reach the network; comment lines are skipped. */
export const NETWORK_CALL_PATTERNS: readonly { id: string; pattern: RegExp }[] =
  [
    {
      id: "package_runner",
      pattern:
        /\b(?:npx|bunx|uvx|uv(?:\s+-\S+(?:\s+(?:"[^"]{0,200}"|'[^']{0,200}'|[^\s"'-]\S*))??){0,6}\s+tool\s+run|(?:pnpm|yarn)\s+dlx|npm(?:\s+-\S+(?:\s+(?:"[^"]{0,200}"|'[^']{0,200}'|[^\s"'-]\S*))??){0,6}\s+exec)\b/,
    },
    {
      id: "package_install",
      pattern:
        /\b(?:pip[3x]?|uv|npm|npx|pnpm|yarn|bun|bunx|gem|cargo|go|apt(?:-get)?|apk|brew|conda)(?:\s+-\S+(?:\s+(?:"[^"]{0,200}"|'[^']{0,200}'|[^\s"'-]\S*))??){0,6}(?:\s+(?:pip|tool)(?:\s+-\S+(?:\s+(?:"[^"]{0,200}"|'[^']{0,200}'|[^\s"'-]\S*))??){0,6})?\s+(?:install|add|get|i|ci|sync)\b/,
    },
    {
      id: "download",
      pattern:
        /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|git(?:\s+-\S+(?:\s+(?:"[^"]{0,200}"|'[^']{0,200}'|[^\s"'-]\S*))??){0,6}\s+(?:clone|fetch|pull|ls-remote|submodule\s+update))\b/,
    },
    {
      id: "http_call",
      pattern:
        /\b(?:fetch\s*\(|requests\.(?:get|post|put|patch|delete|head|request)\b|urllib\.request\b|urlopen\s*\(|http\.client\b|httpx\.|aiohttp\.|axios\b|net\/http\b|socket\.(?:socket|create_connection)\b)/,
    },
  ];

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The file as text, without a leading byte order mark; null when it is not text. */
function textOf(file: CanonicalBundleFile): string | null {
  if (file.bytes.includes(0)) return null;
  try {
    return strict.decode(file.bytes).replace(/^\u{FEFF}/u, "");
  } catch {
    return null;
  }
}

const extensionOf = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
};
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const skillOf = (path: string) => /^skills\/([^/]+)\//.exec(path)?.[1] ?? null;

function mediaOf(file: CanonicalBundleFile): string | null {
  const extension = extensionOf(file.path);
  const media = MEDIA.find((entry) => entry.extensions.includes(extension));
  return media?.matches(file.bytes) ? media.kind : null;
}

type Kind = { text: string } | { media: string } | { refused: string };

// Media first: an ASCII-only PDF is also valid UTF-8, and must still be
// held to the media rules (no execute bit).
function kindOf(file: CanonicalBundleFile): Kind {
  const media = mediaOf(file);
  if (media !== null) {
    return (file.mode & 0o111) !== 0
      ? { refused: "executable_media" }
      : { media };
  }
  const text = textOf(file);
  return text === null ? { refused: "not_text_or_allowed_media" } : { text };
}

/** Where a new text changed, by 0-based new line index. */
type Changes = { adds: Set<number>; cuts: Set<number> };

/**
 * What the new text changed: the lines it adds, the indexes of added lines,
 * and the index of the new line each removal sits before (null: every line,
 * when there is no old text or the two are too large to compare).
 */
function changesOf(
  earlier: string | null,
  text: string,
): { added: string[]; at: Changes | null } {
  const diff = earlier === null ? null : unifiedLineDiff(earlier, text);
  if (diff === null) return { added: text.split("\n"), at: null };
  const added: string[] = [];
  const at: Changes = { adds: new Set(), cuts: new Set() };
  let next = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+),(\d+) @@$/.exec(line);
    if (hunk !== null) {
      const start = Number(hunk[1]);
      next = Number(hunk[2]) === 0 ? start : start - 1;
    } else if (line.startsWith("+")) {
      added.push(line.slice(1));
      at.adds.add(next++);
    } else if (line.startsWith("-")) {
      const removed = line.slice(1);
      // A removed comment changes no command.
      if (!COMMENT.test(removed) && codeOf(removed).trim() !== "")
        at.cuts.add(next);
    } else {
      next++;
    }
  }
  return { added, at };
}

/** The `license` value of a canonical SKILL.md, whose values are JSON strings. */
function licenseOf(text: string | null): string | null {
  if (text === null) return null;
  const lines = text.split("\n");
  const end = lines.indexOf("---", 1);
  const line = lines
    .slice(1, end === -1 ? 1 : end)
    .find((l) => l.startsWith("license: "));
  if (line === undefined) return null;
  const raw = line.slice("license: ".length);
  try {
    const value = JSON.parse(raw);
    return typeof value === "string" ? value : raw;
  } catch {
    return raw;
  }
}

/**
 * An SPDX license expression by its grammar: license ids (`+` allowed),
 * LicenseRef and DocumentRef references, joined by AND and OR, with
 * parentheses; WITH ties one exception to one license. Ids are not looked up
 * in the SPDX list. Free text such as "Complete terms in LICENSE.txt" fails.
 */
const SPDX_LICENSE =
  /^(?:(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+|(?!LicenseRef-|DocumentRef-)[A-Za-z0-9.-]+\+?)$/;
const SPDX_EXCEPTION = /^[A-Za-z0-9.-]+$/;
const OPERATORS = new Set(["AND", "OR", "WITH", "(", ")"]);
export function isSpdxExpression(value: string): boolean {
  // SPDX expressions are ASCII, split by spaces; nesting past the validator's
  // 1,024-character field would only exhaust the parser's stack.
  if (value.length > 1024 || /[^ -~]/.test(value)) return false;
  // Operators are words: "MIT AND(Apache-2.0)" is not an expression.
  if (/(?:AND|OR|WITH)\(|\)(?:AND|OR|WITH)\b/.test(value)) return false;
  const tokens = value.replace(/[()]/g, " $& ").trim().split(/ +/);
  let at = 0;
  const term = (): boolean => {
    const token = tokens[at++];
    if (token === "(") return expression() && tokens[at++] === ")";
    if (token === undefined || OPERATORS.has(token)) return false;
    if (!SPDX_LICENSE.test(token)) return false;
    if (tokens[at] !== "WITH") return true;
    at++;
    const exception = tokens[at++];
    return (
      exception !== undefined &&
      !OPERATORS.has(exception) &&
      SPDX_EXCEPTION.test(exception) &&
      !/^(?:LicenseRef|DocumentRef)-/.test(exception)
    );
  };
  const expression = (): boolean => {
    if (!term()) return false;
    while (tokens[at] === "AND" || tokens[at] === "OR") {
      at++;
      if (!term()) return false;
    }
    return true;
  };
  return expression() && at === tokens.length;
}

const BLOCK_RULES: readonly SkillGateRule[] = ["file_type", "hidden_override"];
const WARN_RULES: readonly SkillGateRule[] = [
  "hidden_unicode",
  "instruction_like",
  "host_not_allowlisted",
  "network_call",
  "media_run",
  "license_missing",
  "license_unclassified",
  "license_notice_missing",
];
const NOTICE_RULES: readonly SkillGateRule[] = [
  "license_changed",
  "binary_added",
  "module_missing",
  "modules_unjudged",
];

const PYTHON_SCRIPT = /^skills\/[^/]+\/scripts\/.+\.py$/;
const MODULE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const IMPORT_LINE = /^import\s+(.+)$/;
const FROM_LINE = /^from\s+([A-Za-z_][A-Za-z0-9_]*)(?:\.[\w.]*)?\s+import\b/;
/**
 * A comment or a string of a Python script, whichever starts first; a group
 * holds a string's closing quotes. Every branch also ends without them, so an
 * unclosed string is one match and never a second scan.
 */
const PYTHON_TEXT =
  /#[^\n]*|"""(?:[^"\\]+|\\[\s\S]|"(?!""))*(""")?|'''(?:[^'\\]+|\\[\s\S]|'(?!''))*(''')?|"(?:[^"\\\n]+|\\[\s\S])*(")?|'(?:[^'\\\n]+|\\[\s\S])*(')?/g;

const F_STRING_PREFIX = /(?:^|\W)(?:f|fr|rf)$/i;

/**
 * An f-string's text, up to the first quote like its own, ends inside a
 * `{ }`: that quote may open a string of the code in there (Python 3.12), so
 * where the f-string ends cannot be told.
 */
function endsInField(body: string): boolean {
  let depth = 0;
  for (let at = 0; at < body.length; at += 1) {
    const char = body.charAt(at);
    if (depth > 0 && (char === '"' || char === "'")) {
      at = body.indexOf(char, at + 1);
      if (at === -1) return true;
    } else if (char === "{") {
      if (depth === 0 && body.charAt(at + 1) === "{") at += 1;
      else depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
    }
  }
  return depth > 0;
}

/**
 * The top-level modules a Python script imports, read by logical line:
 * `import a.b, c as d` and `from a.b import x`, wherever they are indented.
 * Relative imports, comments and strings are left out; an import built at run
 * time is not seen. Null when a string never closes, or an f-string holds a
 * quote like its own in a `{ }`: what is code cannot be told.
 */
function pythonImports(text: string): Set<string> | null {
  let unclear = false;
  const script = text.replace(/\r\n?/g, "\n");
  const source = script.replace(PYTHON_TEXT, (found, ...rest) => {
    if (found.startsWith("#")) return "";
    const close = rest.slice(0, 4).find((quote) => quote !== undefined);
    const at = Number(rest[4]);
    unclear ||=
      close === undefined ||
      (F_STRING_PREFIX.test(script.slice(Math.max(0, at - 3), at)) &&
        endsInField(found.slice(close.length, -close.length)));
    return '""';
  });
  if (unclear) return null;
  const names = new Set<string>();
  // Joined once comments are gone: a "\" that ends one continues nothing.
  for (const line of source.replaceAll("\\\n", " ").split("\n")) {
    for (const statement of line.split(";")) {
      const code = statement.trim();
      const from = FROM_LINE.exec(code)?.[1];
      if (from !== undefined) names.add(from);
      for (const part of IMPORT_LINE.exec(code)?.[1]?.split(",") ?? []) {
        const name = part.trim().split(/[\s.]/)[0] ?? "";
        if (MODULE_NAME.test(name)) names.add(name);
      }
    }
  }
  return names;
}

/** The names a skill's own files import as: each directory and `.py` file. */
function ownModules(files: readonly CanonicalBundleFile[], skill: string) {
  const own = new Set<string>();
  for (const file of files) {
    if (skillOf(file.path) !== skill) continue;
    const parts = file.path.split("/").slice(2);
    const last = parts.pop() ?? "";
    for (const dir of parts) own.add(dir);
    if (last.endsWith(".py")) own.add(last.slice(0, -3));
  }
  return own;
}

const URL_START = /https?:\/\//gi;
const URL_ONE = /https?:\/\//i;
const CLEAN_HOST = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/;

/** Linear: a line can be a megabyte, and the gate runs on the event loop. */
function userinfoCrossesCode(segment: string): boolean {
  const start = segment.search(URL_ONE);
  if (start === -1) return false;
  const rest = segment.slice(start).replace(URL_ONE, "");
  const space = rest.search(/\s/);
  const authority = space === -1 ? rest : rest.slice(0, space);
  const at = authority.indexOf("@");
  return at > 0 && /["`,]/.test(authority.slice(0, at));
}

/**
 * Hosts a line of code names. Each URL is read alone, up to the next one: as
 * written first (a quote may sit inside userinfo), and when that gives no
 * clean host, with the quotes, commas and brackets of code read as ends.
 */
function codeHosts(line: string): Set<string> {
  const starts = [...line.matchAll(URL_START)].map((match) => match.index);
  const hosts = new Set<string>();
  starts.forEach((start, index) => {
    // One character before the URL keeps an autolink's "<" in view.
    const segment = line.slice(Math.max(0, start - 1), starts[index + 1]);
    let unread = false;
    const clean = (text: string) => {
      const found = [...plainTextHosts(text)];
      unread ||= found.includes(UNREADABLE);
      return found.find((host) => host !== UNREADABLE && CLEAN_HOST.test(host));
    };
    // Userinfo reached across a quote or comma is another string of code.
    const crossed = userinfoCrossesCode(segment);
    const split = clean(segment.replace(/["'`,;(){}$|&<>]/g, " "));
    // What was too long to read in the line as code ends it is a URL's host.
    const long = unread;
    const host = crossed
      ? (split ?? clean(segment))
      : (clean(segment) ?? split);
    if (host !== undefined) hosts.add(host);
    if (long) hosts.add(UNREADABLE);
  });
  return hosts;
}

const normalized = (line: string) =>
  nfkc(line).replace(INVISIBLE, "").replace(OVERRIDE, "").toLowerCase();

/**
 * The commands of a script the update touched. A line ending in "\\" goes on
 * in the next ("npm \\" then "ci"), so the whole new text is read as logical
 * lines, and one counts when any of its lines was added or a removal sits
 * inside it. A removed line that went on into a kept one is not read back:
 * the command it frees goes unwarned rather than a kept one warned again. Comments are left out: a comment line (as written: a fullwidth
 * "＃" starts none), and a "#" or "//" after a space, outside quotes, up to
 * the line's end.
 */
function changedCalls(text: string, at: Changes | null): string[] {
  const calls: string[] = [];
  let parts: string[] = [];
  let touched = false;
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const commentLine = COMMENT.test(line);
    if (parts.length === 0 && commentLine) return;
    const comment = commentLine ? 0 : commentStart(line);
    const goesOn = comment === -1 && continues(line);
    const code = goesOn
      ? line.slice(0, -1)
      : comment === -1
        ? line
        : line.slice(0, comment);
    // An added line counts only for its code: a changed comment is no call.
    if (
      at === null ||
      (at.adds.has(index) && code.trim() !== "") ||
      (parts.length > 0 && at.cuts.has(index))
    )
      touched = true;
    parts.push(code);
    if (goesOn) return;
    if (touched)
      for (const command of commandsOf(parts.join(" "))) calls.push(command);
    parts = [];
    touched = false;
  });
  if (at?.cuts.has(lines.length)) touched = true;
  if (parts.length > 0 && touched)
    for (const command of commandsOf(parts.join(" "))) calls.push(command);
  return calls;
}

/**
 * The commands of a logical line, normalized and split at ";", "&" and "|"
 * so a change to one leaves its neighbours alone; spacing is not a change.
 */
const commandsOf = (line: string) =>
  normalized(line)
    .split(/[;&|]+/)
    .map((command) => command.replace(/\s+/g, " ").trim())
    .filter((command) => command !== "");

function codeOf(line: string): string {
  const comment = commentStart(line);
  return comment === -1 ? line : line.slice(0, comment);
}

/** An odd run of backslashes at the end: "\\\\" is a literal backslash. */
function continues(line: string): boolean {
  let end = line.length;
  while (end > 0 && line[end - 1] === "\\") end--;
  return (line.length - end) % 2 === 1;
}

/** Where a "#" or "//" comment starts outside quotes, or -1. */
function commentStart(line: string): number {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote !== "") {
      if (c === quote) quote = "";
      else if (c === "\\" && quote !== "'") i++;
    } else if (c === "\\") {
      i++;
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
    } else if (
      (i === 0 || (c === "#" ? /[\s;&|()]/ : /\s/).test(line[i - 1] ?? "")) &&
      (c === "#" || (c === "/" && line[i + 1] === "/"))
    ) {
      return i;
    }
  }
  return -1;
}

/** A command that runs the file it names, or makes it one that runs. */
const RUNS_FILE =
  /(?:^|[\s"'`(])(?:sh|bash|zsh|source|\.|python[\d.]*|node|chmod\s+\S*\+x)\s+(?:-\S+\s+)*["']?([^\s"'`)]+)/g;

/**
 * The media of its own skill each text has a command to run, by the text's
 * path: a shell runs a file whose first bytes are also text, whatever its
 * extension.
 */
function mediaRuns(
  files: readonly CanonicalBundleFile[],
): Map<string, Set<string>> {
  // By skill and file name, as a command may spell the folders before it.
  const media = new Map<string, string[]>();
  const keyOf = (path: string, name: string) => `${skillOf(path)}/${name}`;
  for (const { path } of files.filter((file) => mediaOf(file) !== null)) {
    const own = normalized(path.split("/").slice(2).join("/"));
    const key = keyOf(path, baseName(own));
    media.set(key, [...(media.get(key) ?? []), own]);
  }
  const runs = new Map<string, Set<string>>();
  if (media.size === 0) return runs;
  for (const file of files) {
    const kind = kindOf(file);
    if (!("text" in kind)) continue;
    const ran = changedCalls(kind.text, null).flatMap((command) =>
      [...command.matchAll(RUNS_FILE)].flatMap((match) => {
        const named = (match[1] as string).replace(/^(?:\.{1,2}\/)+/, "");
        // From the skill's folder, from one inside it, or behind a variable.
        return (media.get(keyOf(file.path, baseName(named))) ?? []).filter(
          (own) => `/${own}`.endsWith(`/${named}`) || named.endsWith(`/${own}`),
        );
      }),
    );
    if (ran.length > 0) runs.set(file.path, new Set(ran));
  }
  return runs;
}

/** Judges one version of a repository skill; never throws on content. */
export function gateSkillVersion(input: SkillGateInput): SkillGateResult {
  const { before, after } = input;
  const allowedHosts = new Set(
    [...input.allowedHosts].map((host) =>
      host.toLowerCase().replace(/\.$/, ""),
    ),
  );
  const found = new Map<
    SkillGateRule,
    { paths: Set<string>; samples: Set<string> }
  >();
  const flag = (rule: SkillGateRule, path: string, sample?: string) => {
    const entry = found.get(rule) ?? { paths: new Set(), samples: new Set() };
    found.set(rule, entry);
    entry.paths.add(path);
    if (sample !== undefined) entry.samples.add(sample);
  };
  const old = new Map((before ?? []).map((file) => [file.path, file]));
  const files = after.filter((file) => file.path !== MANIFEST);
  const ranBefore = mediaRuns(before ?? []);
  for (const [path, media] of mediaRuns(files)) {
    for (const one of media) {
      if (!ranBefore.get(path)?.has(one)) flag("media_run", path, one);
    }
  }

  for (const file of after) {
    const kind = kindOf(file);
    if ("refused" in kind) flag("file_type", file.path, kind.refused);
    for (const char of file.path.match(OVERRIDE) ?? []) {
      flag("hidden_override", file.path, codePoint(char));
    }
    // Media whose bytes are also text (an ASCII head such as "true" or
    // "%PDF-") still runs under sh or shows in an editor: its overrides block.
    const readable =
      "text" in kind ? kind.text : "media" in kind ? textOf(file) : null;
    if (readable !== null) {
      for (const char of readable.match(OVERRIDE) ?? []) {
        flag("hidden_override", file.path, codePoint(char));
      }
    }

    const earlier = old.get(file.path);
    const earlierKind = earlier === undefined ? null : kindOf(earlier);
    // Before the unchanged-bytes skip: media refused only for its execute bit
    // becomes allowed by a mode change alone.
    if (
      "media" in kind &&
      (earlierKind === null || !("media" in earlierKind))
    ) {
      flag("binary_added", file.path, kind.media);
    }
    if (earlier?.sha256 === file.sha256) continue;
    if (earlier === undefined) {
      for (const char of file.path.match(INVISIBLE) ?? []) {
        flag("hidden_unicode", file.path, codePoint(char));
      }
    }
    if (!("text" in kind)) continue;

    const script = runsAsSkillScript(file);
    // Media was never read as text, so all of a file that became text is new.
    // CRLF reads as LF: a line end is not a hidden character, a lone CR is.
    const earlierText =
      earlierKind !== null && "text" in earlierKind
        ? earlierKind.text.replace(/\r\n/g, "\n")
        : null;
    const newText = kind.text.replace(/\r\n/g, "\n");
    const { added, at } = changesOf(earlierText, newText);
    for (const line of added) {
      for (const char of line.match(INVISIBLE) ?? []) {
        flag("hidden_unicode", file.path, codePoint(char));
      }
      const plain = normalized(line);
      for (const { id, pattern } of INSTRUCTION_PATTERNS) {
        if (pattern.test(plain)) flag("instruction_like", file.path, id);
      }
      if (!script) continue;
      for (const host of codeHosts(line)) {
        // A wildcard row (`*.example.com`) allows every name under it.
        if (!egressHostsOpening(host).some((row) => allowedHosts.has(row)))
          flag("host_not_allowlisted", file.path, host);
      }
    }
    if (!script) continue;
    // A command the old text already ran as often, as written, is no new
    // call, whatever comment or spacing around it changed.
    const count = (text: string | null) => {
      const counts = new Map<string, number>();
      if (text === null) return counts;
      for (const call of changedCalls(text, null)) {
        counts.set(call, (counts.get(call) ?? 0) + 1);
      }
      return counts;
    };
    const was = count(earlierText);
    const now = count(newText);
    for (const call of changedCalls(newText, at)) {
      if ((now.get(call) ?? 0) <= (was.get(call) ?? 0)) continue;
      for (const { id, pattern } of NETWORK_CALL_PATTERNS) {
        if (pattern.test(call)) flag("network_call", file.path, id);
      }
    }
  }

  // Every script, not only what changed: what is missing depends on the
  // image, which changes without the skill.
  const owned = new Map<string, Set<string>>();
  for (const file of files) {
    const skill = skillOf(file.path);
    const text = textOf(file);
    if (skill === null || text === null || !PYTHON_SCRIPT.test(file.path))
      continue;
    const own = owned.get(skill) ?? ownModules(files, skill);
    owned.set(skill, own);
    const imports = pythonImports(text);
    const outside = [...(imports ?? [])].filter((name) => !own.has(name));
    if (imports === null || input.pythonModules === null) {
      if (imports === null || outside.length > 0)
        flag("modules_unjudged", file.path);
      continue;
    }
    for (const name of outside) {
      if (!input.pythonModules.has(name))
        flag("module_missing", file.path, name);
    }
  }

  const rootNotice = input.repositoryRootFiles.some((name) =>
    NOTICE_FILE.test(name),
  );
  const licenseState = (
    tree: readonly CanonicalBundleFile[],
    skill: string,
  ) => {
    const own = tree.filter((f) => skillOf(f.path) === skill);
    const named = (pattern: RegExp) =>
      own
        .filter((f) => pattern.test(baseName(f.path)))
        .map((f) => `${f.path}:${f.sha256}`)
        .sort()
        .join("\n");
    const md = own.find((f) => f.path === `skills/${skill}/SKILL.md`);
    return {
      license: md === undefined ? null : licenseOf(textOf(md)),
      licenseFiles: named(LICENSE_FILE),
      noticeFiles: named(NOTICE_FILE),
    };
  };
  for (const file of files) {
    const skill = SKILL_FILE.exec(file.path)?.[1];
    if (skill === undefined) continue;
    const now = licenseState(after, skill);
    // A skill new in this version is judged as on a first enable.
    const was = before?.some((f) => f.path === file.path)
      ? licenseState(before, skill)
      : null;
    const licenseChanged =
      was !== null &&
      (was.license !== now.license || was.licenseFiles !== now.licenseFiles);
    if (licenseChanged) flag("license_changed", file.path);
    // Warnings read the diff: the terms when they change, notices when theirs do.
    // A LICENSE file in the skill states the terms, whatever the field says.
    const licenseFile = now.licenseFiles !== "";
    if (was === null || licenseChanged) {
      if (now.license === null && !licenseFile) {
        flag("license_missing", file.path);
      }
      if (
        now.license !== null &&
        !licenseFile &&
        !isSpdxExpression(now.license)
      ) {
        flag("license_unclassified", file.path, now.license.slice(0, 80));
      }
    }
    const noticesChanged = was === null || was.noticeFiles !== now.noticeFiles;
    if (noticesChanged && rootNotice && now.noticeFiles === "") {
      flag("license_notice_missing", file.path);
    }
  }

  const collect = (rules: readonly SkillGateRule[]) =>
    rules.flatMap((rule) => {
      const entry = found.get(rule);
      return entry === undefined
        ? []
        : [
            {
              rule,
              paths: [...entry.paths].slice(0, MAX_SAMPLES),
              samples: [...entry.samples].slice(0, MAX_SAMPLES).map(sampleOf),
            },
          ];
    });
  const blocks = collect(BLOCK_RULES);
  const warnings = collect(WARN_RULES);
  return {
    verdict:
      blocks.length > 0 ? "block" : warnings.length > 0 ? "warn" : "pass",
    blocks,
    warnings,
    notices: collect(NOTICE_RULES),
  };
}
