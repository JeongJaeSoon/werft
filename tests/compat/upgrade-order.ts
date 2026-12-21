import { readFileSync } from "node:fs";

/**
 * The upgrade order CHANGELOG.md's newest release tells an operator, in the
 * sentence `순서는 A, B, C이다.` of its `## vX.Y.Z` section, as the parts
 * tests/compat/run.sh replaces. A section with no such sentence has no order,
 * and that is no failure.
 *
 *   bun tests/compat/upgrade-order.ts [CHANGELOG.md]
 *     prints the parts one per line, or nothing for no order
 *   bun tests/compat/upgrade-order.ts check <CHANGELOG.md> <applied>
 *     holds the parts run.sh wrote to <applied>, one per line as it brought
 *     each up, to that order; parts the order names and the run did not
 *     replace are left out of the comparison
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

/** Undefined when the run brought the parts up in the order, else why not. */
export function orderBroken(
  order: readonly Part[] | undefined,
  applied: readonly string[],
): string | undefined {
  if (!order) return undefined;
  const ran = applied.filter((part): part is Part =>
    order.includes(part as Part),
  );
  const wanted = order.filter((part) => ran.includes(part));
  return ran.join(" ") === wanted.join(" ")
    ? undefined
    : `the run brought up ${ran.join(", ")}; CHANGELOG.md's order is ${wanted.join(", ")}`;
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
  } else {
    const order = upgradeOrder(readFileSync(command ?? "CHANGELOG.md", "utf8"));
    if (order) console.log(order.join("\n"));
  }
}
