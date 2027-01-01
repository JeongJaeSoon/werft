import { modelMakerOf } from "@werft-ai/ui";

// Prefixes that name the same provider as a maker's own word.
const PREFIX_ALIASES: Readonly<Record<string, string>> = { gemini: "google" };

/**
 * Whose price it is, to group the list by: the `<provider>/` prefix, else the
 * maker. undefined: neither is known.
 */
export function providerOf(model: string): string | undefined {
  const slash = model.indexOf("/");
  if (slash > 0) {
    const prefix = model.slice(0, slash);
    return PREFIX_ALIASES[prefix] ?? prefix;
  }
  // A tuned model is not its maker's, but OpenAI bills it.
  return modelMakerOf(model.replace(/^ft:/, ""));
}

export function seriesOf(model: string): string | undefined {
  const name = model.slice(model.lastIndexOf("/") + 1);
  const claude = /(?:^|\.)claude-(opus|sonnet|haiku|mythos|fable)-/.exec(name);
  if (claude) return `claude-${claude[1]}`;
  return /^gpt-\d+(?=[.-]|$)/.exec(name)?.[0];
}
