import {
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  type UserLocale,
} from "@werft-ai/contracts";

const utf8 = new TextEncoder();

/** The languages by the name a model is told them by. */
export const LANGUAGE_NAMES: Readonly<Record<UserLocale, string>> = {
  ko: "Korean",
  en: "English",
  ja: "Japanese",
};

/**
 * What an agent is told of its own name: the engine's prompt calls the model
 * by the engine's name, and people know the agent by the console's.
 */
export function agentNameLine(name: string): string {
  return `Your name is ${JSON.stringify(name)}. When you introduce yourself or speak of yourself, use that name, never the name of the model, engine or tool you run on. When someone asks which model or tools you run on, answer that truthfully.`;
}

/** What a work session is told of an end, or a whole answer, it cannot give. */
export const UNREACHED_END_LINE =
  "When you cannot do something you were asked, or cannot reach the end you were given for it, never say that it is done: say what is left undone, and why. Nothing follows an answer by itself, so never say that the rest comes next: give all that was asked for, or say first how much of it this answer holds.";

/**
 * An agent's instructions as a work session follows them: its name, what to
 * say of an end it cannot reach, then its own text. The text alone when they
 * would pass what a claim carries.
 */
export function sessionAgentText(agent: {
  name: string;
  agentsMd: string | null;
}): string {
  const lines = `${agentNameLine(agent.name)}\n\n${UNREACHED_END_LINE}`;
  if (agent.agentsMd === null) return lines;
  const text = `${lines}\n\n${agent.agentsMd}`;
  return utf8.encode(text).length > REPOSITORY_INSTRUCTIONS_MAX_BYTES
    ? agent.agentsMd
    : text;
}
