import { MAX_PUSH_REFUSAL_FILES } from "@werft-ai/contracts";

/**
 * The egress proxy's packages routes, as a worker's package managers are
 * pointed at them. A lockfile written in a session can keep one (Bun rewrites
 * its entries to the configured registry), and it means nothing outside the
 * installation. Nothing answers the two of GitHub Packages any more; a lockfile
 * from before may still name them.
 */
const ROUTES =
  "(npm|github-npm|rubygems|github-rubygems|go|gosum|pypi|pypi-files|crates|crates-files|maven)";

/** For `git diff -G` (POSIX extended): narrows the diff to the files that matter. */
export const INTERNAL_ROUTE_PICKAXE = `/packages/${ROUTES}/`;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A route address on one of `origins` (the credential URL workers are given,
 * userinfo allowed) or on a worker's own relay, which package managers are
 * pointed at on a loopback port of its choosing. With no origin known, any
 * `/packages/<route>/` path is taken for one.
 */
export function internalRouteMatcher(origins: readonly string[]): RegExp {
  const hosts = origins.map((origin) => {
    const url = new URL(origin);
    return `${escaped(url.protocol)}//(?:[^@/\\s"'<>]*@)?${escaped(url.host)}`;
  });
  return new RegExp(
    `${hosts.length === 0 ? "" : `(?:${hosts.join("|")}|http://127\\.0\\.0\\.1:\\d+)`}/packages/${ROUTES}/`,
    "i",
  );
}

/**
 * The files whose added lines in a `git diff -U0` hold a route address, as git
 * names them, at most `MAX_PUSH_REFUSAL_FILES`. Removed and context lines do not count.
 */
export function filesAddingInternalRoute(
  diff: string,
  matcher: RegExp,
): string[] {
  const files: string[] = [];
  let file: string | null = null;
  let header = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      header = true;
      file = null;
    } else if (header && line.startsWith("+++ ")) {
      const name = line.slice(4);
      file = name.startsWith("b/") ? name.slice(2) : name;
    } else if (line.startsWith("@@")) {
      header = false;
    } else if (
      !header &&
      file !== null &&
      line.startsWith("+") &&
      matcher.test(line.slice(1)) &&
      !files.includes(file)
    ) {
      files.push(file);
      if (files.length === MAX_PUSH_REFUSAL_FILES) break;
    }
  }
  return files;
}
