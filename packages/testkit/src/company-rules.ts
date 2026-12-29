/**
 * Stand-ins for a company's masking rules, matched by the patterns of
 * JavaScript. What the filter itself makes of a rule file is its own test's.
 */

type Rule = {
  name: string;
  /** With the flag `g`. */
  regex: RegExp;
  /** On unless said. */
  blocksPush?: boolean;
};

const matches = (rules: readonly Rule[], text: string) =>
  rules.flatMap(({ name, regex, blocksPush = true }) =>
    [...text.matchAll(regex)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      name,
      blocksPush,
    })),
  );

/** Rules as a text is checked by them. */
export const companyRules = (...rules: Rule[]) => ({
  names: new Set(rules.map(({ name }) => name)),
  blocksNoPush: rules.every(({ blocksPush = true }) => !blocksPush),
  find: async (texts: readonly string[]) =>
    texts.map((text) => matches(rules, text)),
});

/** Rules in the file a company keeps, as the filter would find by it. */
export const ruleFileFinder = {
  find: async (file: string, texts: readonly string[]) => {
    const { rules = [] } = Bun.TOML.parse(file) as {
      rules?: {
        id?: string;
        description?: string;
        regex: string;
        class?: string;
      }[];
    };
    const read = rules.map((rule) => ({
      name: rule.description ?? rule.id ?? "",
      regex: new RegExp(rule.regex, "g"),
      blocksPush: rule.class !== "personal",
    }));
    return texts.map((text) => matches(read, text));
  },
};
