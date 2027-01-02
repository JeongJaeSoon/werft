import { repositoryWord } from "@werft-ai/system/repository-word";
import {
  isToolName,
  isVersionOf,
  TOOL_VERSION,
  type ToolName,
} from "@werft-ai/system/tools";
import type { ToolOutcome } from "../agents/tool-outcome.ts";
import type { Asked, Unread } from "./version-files.ts";

export { VERSION_FILES } from "./version-files.ts";

declare const checked: unique symbol;
/** A version made of nothing but what one is made of (`TOOL_VERSION`). */
export type Version = string & { readonly [checked]: true };

export type Wanted = { tool: ToolName; version: Version; file: string };
export type ReadFile = { file: string; asked: readonly (Asked | Unread)[] };

/** The first that names a version of a tool is the one that counts. */
export const FILES_IN_ORDER = [
  ".werft/config.yaml",
  "mise.toml",
  ".mise.toml",
  ".tool-versions",
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".ruby-version",
  ".bun-version",
  ".deno-version",
  ".dvmrc",
  "package.json",
] as const;

const isVersion = (text: string): text is Version => TOOL_VERSION.test(text);

/** What the repository wrote, fit to be shown. */
const shown = (text: string) => repositoryWord(text, 64);

/**
 * The one version of each tool the repository asks for, the tool and the
 * version checked: what comes out is the only text of a repository that goes
 * on to an installer.
 */
export function choose(read: readonly ReadFile[]): {
  wanted: readonly Wanted[];
  skipped: readonly ToolOutcome[];
} {
  const wanted = new Map<string, Wanted>();
  const skipped: (ToolOutcome & { kind: "skipped" })[] = [];
  const place = ({ file }: ReadFile) =>
    FILES_IN_ORDER.findIndex((name) => name === file);
  const ordered = read
    .filter((one) => place(one) >= 0)
    .sort((a, b) => place(a) - place(b));
  for (const { file, asked } of ordered) {
    for (const one of asked) {
      const skip = (because: (typeof skipped)[number]["because"]) =>
        skipped.push({
          kind: "skipped",
          tool: shown(one.tool),
          file,
          asked: "version" in one ? shown(one.version) : "",
          because,
        });
      if ("because" in one) skip(one.because);
      else if (!isToolName(one.tool)) skip("not_listed");
      else if (!isVersion(one.version)) skip("not_a_version");
      else if (!wanted.has(one.tool)) {
        wanted.set(one.tool, { tool: one.tool, version: one.version, file });
      }
    }
  }
  return {
    wanted: [...wanted.values()],
    // Another file's word on the same tool counted instead.
    skipped: skipped.filter(
      ({ tool, because }) => because === "second_version" || !wanted.has(tool),
    ),
  };
}

/** Whether a command that says it is `has` is what was asked for. */
export const meets = (asked: Version, has: string | null): has is string =>
  has !== null && isVersionOf(asked, has);
