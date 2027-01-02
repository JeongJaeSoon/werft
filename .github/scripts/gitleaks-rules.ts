#!/usr/bin/env bun
// Makes the rule file gitleaks.yml scans with, from the one of its gitleaks version.
//
// usage: gitleaks-rules.ts <config/gitleaks.toml of the version> <where to write>

const ALLOWLIST = /^\[(?:\[(?:rules\.)?allowlists\]|allowlist)\]/;
const PATHS = /^paths = \[\n(?:[ \t].*\n)*\]\n/m;

export function rulesOf(shipped: string): string {
  const tables = shipped.split(/^(?=\[)/m).flatMap((table) => {
    if (!ALLOWLIST.test(table) || /^condition = "AND"$/m.test(table))
      return [table];
    const rest = table.replace(PATHS, "");
    if (/^\s*paths\b/m.test(rest))
      throw new Error(`an allowlist this script cannot read:\n${table}`);
    return /^(?:regexes|stopwords|commits) = /m.test(rest) ? [rest] : ["\n"];
  });
  return tables.join("");
}

if (import.meta.main) {
  const [shipped, made] = process.argv.slice(2);
  if (!shipped || !made)
    throw new Error("usage: gitleaks-rules.ts <shipped> <made>");
  await Bun.write(made, rulesOf(await Bun.file(shipped).text()));
}
