/**
 * The model the pinned engine calls for each of its family names. A name
 * moves as the engine does: the conversation flow test holds these to what
 * it sends.
 */
export const MODEL_OF_FAMILY: Readonly<Record<string, string>> = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
};

/** What the engine takes off a name before it calls the provider with it. */
const LONG_WINDOW = /\[1m\]$/;

/** The model a provider is called with, and charges, for one written as `name`. */
export function calledModel(name: string): string {
  const model = name.replace(LONG_WINDOW, "");
  return Object.hasOwn(MODEL_OF_FAMILY, model)
    ? (MODEL_OF_FAMILY[model] as string)
    : model;
}
