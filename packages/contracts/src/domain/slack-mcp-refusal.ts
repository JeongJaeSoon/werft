import type { UserLocale } from "../access-control/auth.ts";
import type { McpRefusal } from "../api/turn.ts";
import { slackLineText } from "../notices/slack-lines.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";

/**
 * What the person who asked for a turn is told, alone, of an MCP server that
 * did not take a call of it.
 */
export function slackMcpRefusalSaid(
  locale: UserLocale,
  refusal: McpRefusal,
): SlackSaid {
  const at = { server: refusal.server };
  switch (refusal.reason) {
    case "reconnect": {
      const { account } = refusal;
      if (account === "own") {
        const tells = "tool.reconnect_own";
        return { tells, text: slackLineText(locale, tells, at, "ask_again") };
      }
      const tells = "tool.reconnect";
      return { tells, text: slackLineText(locale, tells, at, account) };
    }
    case "forbidden": {
      const { account } = refusal;
      if (account === "own") {
        const tells = "tool.refused_own";
        return { tells, text: slackLineText(locale, tells, at) };
      }
      const tells = "tool.refused";
      return { tells, text: slackLineText(locale, tells, at, account) };
    }
    case "not_connected": {
      const tells = "tool.connect_own";
      return { tells, text: slackLineText(locale, tells, at, "ask_again") };
    }
    case "no_account": {
      const tells = "tool.unconnected";
      return { tells, text: slackLineText(locale, tells, at) };
    }
    default: {
      const tells = "tool.off";
      return { tells, text: slackLineText(locale, tells, at, refusal.reason) };
    }
  }
}

/** Of `server`; `again`: a connection that had ended, else there was none. */
type Waited = { server: string; again: boolean };

/** To the person who can connect it: the work goes on once they do. */
export function slackMcpNeededSaid(
  locale: UserLocale,
  { server, again }: Waited,
): SlackSaid {
  const tells = again ? "tool.reconnect_own" : "tool.connect_own";
  return { tells, text: slackLineText(locale, tells, { server }, "goes_on") };
}

/** Connected, but the talk had moved on. */
export function slackMcpPassedSaid(
  locale: UserLocale,
  { server, again }: Waited,
): SlackSaid {
  const tells = "tool.passed";
  const of = again ? "again" : "first";
  return { tells, text: slackLineText(locale, tells, { server }, of) };
}

type WaitWords = {
  connect: string;
  /** The message the work goes on with, as from the person who asked. */
  goOn: string;
};

const WAITS: Readonly<
  Record<UserLocale, Readonly<Record<"again" | "first", WaitWords>>>
> = {
  ko: {
    again: {
      connect: "다시 연결",
      goOn: "{server}에 다시 연결됐습니다. 연결이 필요해서 멈춘 앞의 일을 이어서 해 주세요.",
    },
    first: {
      connect: "연결하기",
      goOn: "{server}에 연결됐습니다. 연결이 필요해서 멈춘 앞의 일을 이어서 해 주세요.",
    },
  },
  en: {
    again: {
      connect: "Connect again",
      goOn: "{server} is connected again. Go on with the earlier task that stopped for it.",
    },
    first: {
      connect: "Connect",
      goOn: "{server} is connected. Go on with the earlier task that stopped for it.",
    },
  },
  ja: {
    again: {
      connect: "再接続",
      goOn: "{server}に再接続しました。接続が必要で止まっていた前の作業を続けてください。",
    },
    first: {
      connect: "接続する",
      goOn: "{server}に接続しました。接続が必要で止まっていた前の作業を続けてください。",
    },
  },
};

/** What is said around work that waits for an account of `server`. */
export const slackMcpWaitText = (
  locale: UserLocale,
  word: keyof WaitWords,
  { server, again }: Waited,
): string =>
  WAITS[locale][again ? "again" : "first"][word].replaceAll(
    "{server}",
    () => server,
  );
