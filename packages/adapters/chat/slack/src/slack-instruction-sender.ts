import type { UserLocale } from "@werft-ai/contracts";
import type { SurfaceUnpostedInstruction } from "@werft-ai/platform";
import { SLACK_USERNAME_MAX, slackNameWithin } from "./slack-sender-name.ts";

type Channel = SurfaceUnpostedInstruction["channel"];

const CAME_BY: Readonly<Record<UserLocale, Readonly<Record<Channel, string>>>> =
  {
    ko: { web: "웹 콘솔", api: "API", assistant: "비서" },
    ja: { web: "Webコンソール", api: "API", assistant: "アシスタント" },
    en: { web: "Web console", api: "API", assistant: "Assistant" },
  };

/**
 * Who an instruction came from, as its `username`; an app that cannot set
 * the name puts it on the text's first line instead.
 */
export function slackInstructionSender(
  channel: Channel,
  senderName: string | null,
  locale: UserLocale,
): string {
  const via = CAME_BY[locale][channel];
  const name = senderName?.replace(/\s+/g, " ").trim();
  if (!name) return via;
  const suffix = ` (${via})`;
  return `${slackNameWithin(name, SLACK_USERNAME_MAX - suffix.length)}${suffix}`;
}
