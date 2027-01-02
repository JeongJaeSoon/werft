import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rulesOf } from "../.github/scripts/gitleaks-rules.ts";

const rule = (id: string) => `[[rules]]
id = "${id}"
regex = '''${id}-[a-z]{8}'''
`;
const both = `[[rules.allowlists]]
condition = "AND"
paths = [
    '''\\.inc$''',
]
regexes = ['''LICENSE''']
`;

test("the rule file is made of the one that came with gitleaks", () => {
  const made = rulesOf(
    `title = "t"

[allowlist]
paths = [
    '''a\\.b$''',
]
regexes = ['''^x$''']

${rule("one")}[[rules.allowlists]]
paths = [
    '''c$''',
]

${rule("two")}${both}`,
  );
  expect(made).toBe(
    `title = "t"

[allowlist]
regexes = ['''^x$''']

${rule("one")}
${rule("two")}${both}`,
  );
});

test("a rule file written in a way the script does not know is refused", () => {
  expect(() => rulesOf(`[[allowlists]]\npaths = ['''a''']\n`)).toThrow(
    "cannot read",
  );
});

test("gitleaks.yml scans with the rule file it makes", () => {
  const workflow = readFileSync(
    join(import.meta.dir, "../.github/workflows/gitleaks.yml"),
    "utf8",
  );
  expect(workflow).toContain('gitleaks-rules.ts" shipped.toml rules.toml');
  expect(workflow).toContain('git --config "$RUNNER_TEMP/rules.toml"');
});
