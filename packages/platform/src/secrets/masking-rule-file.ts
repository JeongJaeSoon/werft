import type {
  MaskingRepositoryRule,
  MaskingRuleInput,
} from "@werft-ai/contracts";
import type { MaskingRuleReader } from "./ports/masking-rules.ts";

// The rule file a company keeps, `.werft/masking.toml`. Whether one can be
// used is the filter's to say; here is only what the screen shows of a file
// that can, and how the screen's own rules are written as one.

const nameOf = (value: unknown) =>
  typeof value === "string" ? value.normalize("NFC").trim() : "";

type FileRule = MaskingRepositoryRule & {
  /** What it is called by: a screen's rule of one of these gives way to it. */
  names: string[];
};

/** The rules of a file the filter took, in its order. */
export function rulesInFile(file: string): FileRule[] {
  const { rules } = Bun.TOML.parse(file) as {
    rules?: Record<string, unknown>[];
  };
  return (rules ?? []).map((rule) => {
    const names = [nameOf(rule.description), nameOf(rule.id)].filter(Boolean);
    return {
      name: names[0] ?? "",
      regex: String(rule.regex),
      blocks_push: rule.class !== "personal",
      names,
    };
  });
}

/**
 * The screen's rules as a rule file, for the one reader both sources have. A
 * JSON string is a TOML one but for U+007F, which no rule here may hold.
 */
export const fileOfRules = (rules: readonly MaskingRuleInput[]): string =>
  [
    "version = 1",
    ...rules.flatMap((rule) => [
      "[[rules]]",
      `id = ${JSON.stringify(rule.name)}`,
      `regex = ${JSON.stringify(rule.regex)}`,
      ...(rule.blocks_push ? [] : ['class = "personal"']),
    ]),
    "",
  ].join("\n");

/** Of the screen's rules, the names the company file has a rule of. */
export function overriddenNames(file: string | null): ReadonlySet<string> {
  return new Set(
    file === null ? [] : rulesInFile(file).flatMap(({ names }) => names),
  );
}

/**
 * Of rules to add beside those here, the names of those that cannot be: each
 * that cannot be used by itself or, where the rest cannot be used together,
 * all of them.
 */
export async function unusableRules(
  reader: MaskingRuleReader,
  here: readonly MaskingRuleInput[],
  added: readonly MaskingRuleInput[],
): Promise<string[]> {
  const usable = async (rules: readonly MaskingRuleInput[]) =>
    (await reader.read(fileOfRules(rules))).kind === "rules";
  if (await usable([...here, ...added])) return [];
  const bad: string[] = [];
  for (const rule of added) {
    if (!(await usable([rule]))) bad.push(rule.name);
  }
  const rest = added.filter(({ name }) => !bad.includes(name));
  return rest.length > 0 && !(await usable([...here, ...rest]))
    ? added.map(({ name }) => name)
    : bad;
}

/** The names of the rules that differ between two files, for the audit log. */
export function changedRules(
  before: string | null,
  after: string | null,
): { added: string[]; changed: string[]; removed: string[] } {
  // The whole rule, so a changed exception counts too.
  const byName = (file: string | null) => {
    const { rules } = (file === null ? {} : Bun.TOML.parse(file)) as {
      rules?: Record<string, unknown>[];
    };
    return new Map(
      (rules ?? []).map((rule) => [
        nameOf(rule.description) || nameOf(rule.id),
        JSON.stringify(rule),
      ]),
    );
  };
  const [was, now] = [byName(before), byName(after)];
  return {
    added: [...now.keys()].filter((name) => !was.has(name)),
    changed: [...now].flatMap(([name, rule]) =>
      was.has(name) && was.get(name) !== rule ? [name] : [],
    ),
    removed: [...was.keys()].filter((name) => !now.has(name)),
  };
}
