/**
 * What a package manager says it found no version for. A version the packages
 * route left out is in none of its words when it asked for a range, so the
 * range is what tells whether that version is the one it wanted.
 */
export type Requirement = {
  name: string;
  takes(version: string): boolean;
};

// One comparison of a Ruby or Python requirement, and a list of them.
const ONE = String.raw`(?:[=!~<>]{1,3} ?[\w.*+!-]+)`;
const SOME = `${ONE}(?:, ${ONE})*`;
const NAME = String.raw`[\w.-]+`;

const SAID: readonly [RegExp, (version: string, range: string) => boolean][] = [
  // npm and pnpm: demo@^2.0.0.
  [/No matching version found for (@?[^@\s]+)@(.+?)\.?(?= |$)/g, takesSemver],
  // pip: demo[extra]<3,>=2 (from versions: 1.0).
  [
    new RegExp(
      String.raw`satisfies the requirement (${NAME})(?:\[[^\]]*\])?(\S+?);? .*?\(from\b`,
      "g",
    ),
    takes,
  ],
  // Bundler: of a gem in the Gemfile, then of one another gem needs.
  [new RegExp(`Could not find gem '(${NAME}) \\((${SOME})\\)'`, "g"), takes],
  [new RegExp(`(${NAME}) (${SOME}) could not be found in`, "g"), takes],
  [new RegExp(`no versions of (${NAME}) match (${SOME})`, "g"), takes],
];

// The patterns take the square of a length to read. An install says this last,
// pip before every version it did find; no name or range is as long as a word.
const READ_MAX = 32_000;
const WORD_MAX = 300;
const LONG_WORD = new RegExp(String.raw`(\S{${WORD_MAX}})\S+`, "g");

export function unsatisfiedRequirements(output: string): Requirement[] {
  const text = output
    .slice(-READ_MAX)
    .replace(LONG_WORD, "$1")
    // Bundler wraps its lines.
    .replace(/\s+/g, " ");
  return SAID.flatMap(([said, satisfies]) =>
    [...text.matchAll(said)].map(([, name = "", range = ""]) => ({
      name,
      takes: (version: string) => satisfies(version, range),
    })),
  );
}

function takesSemver(version: string, range: string): boolean {
  return Bun.semver.satisfies(version, range);
}

const LETTER = /[a-z]/i;

/** As Ruby, Python and, for what follows a `-`, npm, Go and cargo name one. */
export const isPrerelease = (version: string): boolean =>
  LETTER.test(version.replace(/^v|\+.*$/g, ""));

/** Ruby's and Python's comparisons, which read alike but for `~>` and `~=`. */
function takes(named: string, range: string): boolean {
  // A gem built for one platform has it after the version.
  const version = named.split("-", 1)[0] ?? "";
  // Neither picks a prerelease that was not asked for.
  if (LETTER.test(version) && !LETTER.test(range)) return false;
  return range.split(",").every((one) => {
    const [, op = "", wanted = ""] = /^\s*([=!~<>]+)\s*(\S+)$/.exec(one) ?? [];
    if (wanted === "") return false;
    if (wanted.endsWith(".*")) {
      return startsWith(version, wanted.slice(0, -2)) === (op !== "!=");
    }
    const order = compareVersions(version, wanted);
    switch (op) {
      case "=":
      case "==":
      case "===":
        return order === 0;
      case "!=":
        return order !== 0;
      case ">":
        return order > 0;
      case "<":
        return order < 0;
      case "<=":
        return order <= 0;
      case "~>":
      case "~=":
        return (
          order >= 0 && startsWith(version, wanted.replace(/\.?[^.]+$/, ""))
        );
      default:
        return op === ">=" && order >= 0;
    }
  });
}

const parts = (version: string) => version.split(".");

const startsWith = (version: string, prefix: string) =>
  prefix === "" ||
  parts(prefix).every(
    (part, at) => compareVersions(parts(version)[at] ?? "0", part) === 0,
  );

export function compareVersions(a: string, b: string): number {
  const [left, right] = [parts(a), parts(b)];
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const order = (left[at] ?? "0").localeCompare(right[at] ?? "0", "en", {
      numeric: true,
    });
    if (order !== 0) return order;
  }
  return 0;
}
