import { STOPPED_SUBAGENT, type TurnEventMessage } from "@werft-ai/contracts";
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
    turnEventText(t, message);
  return { t, formatMessage, locale };
}

/** An event's message, a subagent among stopped commands in the reader's words. */
export function turnEventText(
  t: BlockText,
  { key, params }: TurnEventMessage,
): string {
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
