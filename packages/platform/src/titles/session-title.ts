import {
  normalizeSessionTitle,
  SESSION_TITLE_MAX_GRAPHEMES,
  titleGraphemes,
} from "@werft-ai/contracts";
import { chatTextWithoutNames, tellsSomething } from "./nameless-text.ts";

/**
 * The title a session gets from its first message when none was given.
 * Deterministic and model-free: the people and channels a Slack message names
 * are left out, as anybody reads a title; whitespace collapsed, then cut on a
 * grapheme boundary so an emoji or a combined character is never split. Null
 * when nothing is left, or nothing that says what the message is about.
 */
export function deriveSessionTitle(text: string): string | null {
  const said = chatTextWithoutNames(text);
  if (said !== text && !tellsSomething(said)) return null;
  const normalized = normalizeSessionTitle(said);
  if (normalized === "") return null;
  const parts = titleGraphemes(normalized);
  if (parts.length <= SESSION_TITLE_MAX_GRAPHEMES) return normalized;
  const kept = parts
    .slice(0, SESSION_TITLE_MAX_GRAPHEMES - 1)
    .join("")
    .trimEnd();
  return `${kept}…`;
}
