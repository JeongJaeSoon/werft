import {
  type CompanyFound,
  type CompanyRules,
  MEDIA_START_BYTES,
  type PdfText,
  scanFile,
  startsAsMedia,
  type WorkspaceRulesOf,
  withCompanyMarkers,
  withheldTextFor,
} from "@werft-ai/system";

/** What reading one file may take; past it the file is unchecked. */
const CHECK_MS = 60_000;
/** A file is whole in memory while it is read. One larger is unchecked. */
export const COMPANY_FILE_MAX_BYTES = 64 * 1024 * 1024;

export type CompanyFileFound =
  | { found: "clear" }
  /** By these rules. */
  | { found: "secret"; rules: readonly string[] }
  | { found: "too_large" }
  /** Of a form that is not read, locked or broken, or the check did not end. */
  | { found: "unchecked" };

/**
 * Whether a file has what a rule of its workspace keeps from being pushed.
 * Nothing of it is asked for where no rule does, and only `start`, its first
 * `MEDIA_START_BYTES` or all it has, of one too large to read.
 */
export type CompanyFileCheck = (file: {
  sessionId: string;
  path: string;
  size: number;
  start: () => Promise<Uint8Array>;
  bytes: () => Promise<Uint8Array>;
}) => Promise<CompanyFileFound>;

/** What blocks a push in each text. Throws when one was not told of. */
async function blockingIn(
  rules: CompanyRules,
  texts: readonly string[],
): Promise<CompanyFound[][]> {
  const found = await rules.find(texts);
  return texts.map((_, at) => {
    const matches = found[at];
    if (matches === undefined) throw new Error("the rules did not answer");
    return matches.filter(({ blocksPush }) => blocksPush);
  });
}

export function createCompanyFileCheck(deps: {
  rulesOf: WorkspaceRulesOf;
  pdfText: PdfText;
}): CompanyFileCheck {
  return async ({ sessionId, path, size, start, bytes }) => {
    const rules = await deps.rulesOf({ sessionId });
    if (rules === null || rules.blocksNoPush) return { found: "clear" };
    const names = new Set<string>();
    const finds = async (text: string) => {
      const [matches = []] = await blockingIn(rules, [text]);
      for (const { name } of matches) names.add(name);
      return matches.length > 0;
    };
    const large = size > COMPANY_FILE_MAX_BYTES;
    if (large && !startsAsMedia((await start()).subarray(0, MEDIA_START_BYTES)))
      return { found: "too_large" };
    const found = await scanFile(
      // Of a large picture, video or sound its name alone is left to read.
      { name: path, bytes: large ? new Uint8Array() : await bytes() },
      {
        finds,
        pdfText: deps.pdfText,
        deadline: performance.now() + CHECK_MS,
      },
    );
    return found === "secret" ? { found, rules: [...names] } : { found };
  };
}

export type ShownFileName = {
  path: string;
  /** Why `path` is not the file's own, which cannot be had then. */
  held?: "secret" | "unchecked";
};

/** Files' paths as people read them, in the order given. */
export async function shownFileNames(
  rulesOf: WorkspaceRulesOf | undefined,
  sessionId: string,
  paths: readonly string[],
): Promise<ShownFileName[]> {
  const asTheyAre = () => paths.map((path) => ({ path }));
  if (rulesOf === undefined || paths.length === 0) return asTheyAre();
  try {
    const rules = await rulesOf({ sessionId });
    if (rules === null || rules.blocksNoPush) return asTheyAre();
    const found = await blockingIn(rules, paths);
    return paths.map((path, at) => {
      const places = found[at] ?? [];
      return places.length === 0
        ? { path }
        : { path: withCompanyMarkers(path, places), held: "secret" };
    });
  } catch {
    return paths.map((path) => ({
      path: withheldTextFor(path),
      held: "unchecked",
    }));
  }
}
