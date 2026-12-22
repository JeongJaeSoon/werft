/** A name without a `<provider>/` prefix takes the first rule it matches. */
const NAME_PROVIDERS: readonly (readonly [RegExp, string])[] = [
  // A Bedrock id names its maker after an optional region.
  [
    /^(?:(?:us|eu|au|jp|apac|global|ca|in|us-gov)\.)?(anthropic|openai|meta|amazon|mistral|cohere|ai21|deepseek|qwen|google|nvidia|minimax|moonshotai|writer|zai)\./,
    "$1",
  ],
  [/^claude-/, "anthropic"],
  [/^gemini-/, "google"],
  [/^(?:ft:)?(?:gpt-|o\d)/, "openai"],
];

// Prefixes that name the same provider as a rule above.
const PREFIX_ALIASES: Readonly<Record<string, string>> = { gemini: "google" };

/** undefined: no rule knows the name. */
export function providerOf(model: string): string | undefined {
  const slash = model.indexOf("/");
  if (slash > 0) {
    const prefix = model.slice(0, slash);
    return PREFIX_ALIASES[prefix] ?? prefix;
  }
  for (const [pattern, provider] of NAME_PROVIDERS) {
    const match = pattern.exec(model);
    if (match) return provider.replace("$1", match[1] ?? "");
  }
  return undefined;
}

export function seriesOf(model: string): string | undefined {
  const name = model.slice(model.lastIndexOf("/") + 1);
  const claude = /(?:^|\.)claude-(opus|sonnet|haiku|mythos|fable)-/.exec(name);
  if (claude) return `claude-${claude[1]}`;
  return /^gpt-\d+(?=[.-]|$)/.exec(name)?.[0];
}
