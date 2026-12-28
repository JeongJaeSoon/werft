import { STOPPED_SUBAGENT, type TurnEventMessage } from "@werft-ai/contracts";
import { formatClockTime, type TimestampLocale } from "@werft-ai/ui";
import type { InputViewNames } from "../components/session/input-view.tsx";
import type { ModuleMessageKey } from "../messages/index.ts";
import { useWerft } from "../provider.tsx";

export type BlockText = (
  key: ModuleMessageKey,
  vars?: Readonly<Record<string, string | number>>,
) => string;

export function useBlockText() {
  const { messages, locale } = useWerft();
  const t: BlockText = (key, vars = {}) =>
    messages[key].replace(/\{(\w+)\}/g, (whole, name: string) =>
      Object.hasOwn(vars, name) ? String(vars[name]) : whole,
    );
  const formatMessage = (message: TurnEventMessage) =>
    turnEventText(t, message, locale);
  return { t, formatMessage, locale };
}

/** The names of a tool request's values, for its input view. */
export const inputNamesOf = (t: BlockText): InputViewNames => ({
  tool: t("session.input.tool"),
  change: t("session.input.change"),
  reason: t("session.input.reason"),
  title: t("session.input.title"),
  openedBy: t("session.input.openedBy"),
  folder: {
    label: t("session.input.folder"),
    root: t("session.input.folderRoot"),
    outside: t("session.input.folderOutside"),
  },
});

/**
 * An event's message, a subagent among stopped commands in the reader's words
 * and a save's time on the reader's clock.
 */
export function turnEventText(
  t: BlockText,
  { key, params }: TurnEventMessage,
  locale?: TimestampLocale,
): string {
  if (typeof params?.savedAt === "string") {
    const savedAt = formatClockTime(params.savedAt, locale, true);
    return t(key, { ...params, savedAt });
  }
  if (typeof params?.commands !== "string") return t(key, params);
  const commands = params.commands
    .split(", ")
    .map((name) =>
      name === STOPPED_SUBAGENT
        ? t("session.event.backgroundTasksStopped.subagent")
        : name,
    )
    .join(", ");
  return t(key, { ...params, commands });
}
