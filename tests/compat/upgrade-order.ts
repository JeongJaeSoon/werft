import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The upgrade order CHANGELOG.md's newest release tells an operator, in the
 * sentence `순서는 A, B, C이다.` of its `## vX.Y.Z` section, as the parts
 * tests/compat/run.sh replaces. A section with no such sentence has no order,
 * and that is no failure.
 *
 *   bun tests/compat/upgrade-order.ts [CHANGELOG.md]
 *     prints the parts one per line, or nothing for no order
 *   bun tests/compat/upgrade-order.ts first [CHANGELOG.md]
 *     prints control-host or egress-proxy, the one run.sh brings up first,
 *     and on stderr why
 *   bun tests/compat/upgrade-order.ts check <CHANGELOG.md> <applied>
 *     holds the parts run.sh wrote to <applied>, one per line as it brought
 *     each up, to that order; the control-host and the proxy, which every
 *     run replaces, must both be there when the order names them; other
 *     parts the run did not replace are left out of the comparison
 *   bun tests/compat/upgrade-order.ts stops-first <old migrations> <migrations>
 *     prints the migrations this upgrade runs that the old servers must be
 *     stopped for, one per line, or nothing: see `stopsFirst`
 *   bun tests/compat/upgrade-order.ts owner-write <old migrations>
 *     prints 200 or 403: see `ownerWriteAnswer`
 */

export const PARTS = [
  "migrate",
  "control-host",
  "egress-proxy",
  "worker",
  "web",
] as const;
export type Part = (typeof PARTS)[number];

/** Which part an item of the sentence names; the first word that matches wins. */
const NAMES: readonly [RegExp, Part][] = [
  [/migrate/i, "migrate"],
  [/egress[ -]?proxy/i, "egress-proxy"],
  [/control-host|\bapi\b/i, "control-host"],
  [/worker/i, "worker"],
  [/\bweb\b/i, "web"],
];

/** The newest release's section: from its heading to the next release's. */
function newestRelease(changelog: string): string | undefined {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => /^## v\d/.test(line));
  if (start < 0) return undefined;
  const end = lines.findIndex((line, at) => at > start && /^## /.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

export function upgradeOrder(changelog: string): Part[] | undefined {
  const section = newestRelease(changelog);
  const sentence = section?.match(/순서는 ([^.\n]+?)이다/)?.[1];
  if (!sentence) return undefined;
  const parts: Part[] = [];
  // Commas between items only: one inside parentheses lists what an item holds.
  for (const item of sentence.split(/,\s*(?![^(]*\))/)) {
    const part = NAMES.find(([name]) => name.test(item))?.[1];
    if (part && !parts.includes(part)) parts.push(part);
  }
  return parts.length > 0 ? parts : undefined;
}

/** The parts every run.sh run replaces, whatever else it does. */
const ALWAYS: readonly Part[] = ["control-host", "egress-proxy"];

/**
 * Which of the proxy and the control-host run.sh brings up first: the one the
 * order names first when it names both, else the proxy, with why.
 */
export function firstUpgrade(order: readonly Part[] | undefined): {
  first: "control-host" | "egress-proxy";
  why: string;
} {
  const named = (order ?? []).filter((part) => ALWAYS.includes(part));
  if (named.length === 2) {
    return {
      first: named[0] as "control-host" | "egress-proxy",
      why: `CHANGELOG.md's order: ${named.join(", ")}`,
    };
  }
  if (named.length === 1) {
    return {
      first: "egress-proxy",
      why: `CHANGELOG.md's order names only ${named[0]}, so the proxy first`,
    };
  }
  return { first: "egress-proxy", why: "none told, so the proxy first" };
}

/** Undefined when the run brought the parts up in the order, else why not. */
export function orderBroken(
  order: readonly Part[] | undefined,
  applied: readonly string[],
): string | undefined {
  if (!order) return undefined;
  // A part the order names and every run replaces must have been brought up:
  // a run that skipped one would pass the comparison below unseen.
  const missing = order.filter(
    (part) => ALWAYS.includes(part) && !applied.includes(part),
  );
  if (missing.length > 0) {
    return `the run never brought up ${missing.join(", ")}, which CHANGELOG.md's order names`;
  }
  const ran = applied.filter((part): part is Part =>
    order.includes(part as Part),
  );
  const wanted = order.filter((part) => ran.includes(part));
  return ran.join(" ") === wanted.join(" ")
    ? undefined
    : `the run brought up ${ran.join(", ")}; CHANGELOG.md's order is ${wanted.join(", ")}`;
}

/** The line of a migration the previous release's servers cannot run on. */
const STOP_FIRST = /^-- upgrade: stop api, slack and scheduler first$/m;

/**
 * The migrations of `now` that say the servers stop before them and that the
 * old release does not have. Once a release holds such a migration, an upgrade
 * from it no longer runs it, so the line needs no taking back.
 */
export function stopsFirst(old: string, now: string): string[] {
  const had = new Set(readdirSync(old));
  return readdirSync(now)
    .filter((name) => name.endsWith(".sql") && !had.has(name))
    .filter((name) => STOP_FIRST.test(readFileSync(join(now, name), "utf8")))
    .sort();
}

/**
 * What the old release answers its first owner's settings write on the new
 * schema: 403 from before the owner role merged into admin (0417), else 200.
 * The baseline took 0417 in. Throws when the migrations show neither side.
 */
export function ownerWriteAnswer(old: string): 200 | 403 {
  const names = readdirSync(old).filter((name) => name.endsWith(".sql"));
  if (
    names.includes("0417_merge_owner_into_admin.sql") ||
    names.includes("20261226193415_baseline.sql")
  ) {
    return 200;
  }
  if (names.length > 0 && names.every((name) => /^\d{4}_/.test(name))) {
    return 403;
  }
  throw new Error(
    `compat: cannot tell whether the old release merged owner into admin: ${old} has neither 0417 nor the baseline that took it in, and is not numbered migrations alone`,
  );
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "check") {
    const [changelog = "CHANGELOG.md", appliedPath = ""] = rest;
    const order = upgradeOrder(readFileSync(changelog, "utf8"));
    const applied = readFileSync(appliedPath, "utf8")
      .split("\n")
      .filter(Boolean);
    console.log(
      `upgrade order: ${order ? order.join(", ") : "none (순서 없음)"}`,
    );
    console.log(`applied: ${applied.join(", ")}`);
    const broken = orderBroken(order, applied);
    if (broken) {
      console.error(`compat: ${broken}`);
      process.exit(1);
    }
  } else if (command === "first") {
    const [changelog = "CHANGELOG.md"] = rest;
    const { first, why } = firstUpgrade(
      upgradeOrder(readFileSync(changelog, "utf8")),
    );
    console.error(`== upgrade order: ${why}`);
    console.log(first);
  } else if (command === "stops-first") {
    const [old = "", now = ""] = rest;
    const names = stopsFirst(old, now);
    if (names.length > 0) console.log(names.join("\n"));
  } else if (command === "owner-write") {
    console.log(ownerWriteAnswer(rest[0] ?? ""));
  } else {
    const order = upgradeOrder(readFileSync(command ?? "CHANGELOG.md", "utf8"));
    if (order) console.log(order.join("\n"));
  }
}
