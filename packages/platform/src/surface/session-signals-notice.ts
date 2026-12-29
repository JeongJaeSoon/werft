import { slackDateTime, type UserLocale } from "@werft-ai/contracts";
import {
  SESSION_SIGNALS,
  type SessionSignalCounts,
} from "../sessions/index.ts";

const DM_KEY_PREFIX = "session-signals:";

/** One direct message to each manager of the agent per window of a session. */
export function sessionSignalsDmKey(
  sessionId: string,
  userId: string,
  openedAt: Date,
): string {
  return `${DM_KEY_PREFIX}${sessionId}:${userId}:${openedAt.getTime()}`;
}

/** Whom a `sessionSignalsDmKey` is for; null for any other row's key. */
export function sessionSignalsDmReader(key: string): string | null {
  if (!key.startsWith(DM_KEY_PREFIX)) return null;
  return key.slice(DM_KEY_PREFIX.length).split(":")[1] ?? null;
}

const COPY: Record<
  UserLocale,
  Record<(typeof SESSION_SIGNALS)[number], (count: number) => string> & {
    said: (agent: string, since: string, counts: string) => string;
  }
> = {
  ko: {
    egress: (count) => `막힌 바깥 접속 ${count}번`,
    refused: (count) => `거절된 도구 호출 ${count}번`,
    masked: (count) => `가려진 비밀 값 ${count}개`,
    said: (agent, since, counts) =>
      `에이전트 ${agent}의 세션 하나에서 막히거나 가려진 일이 짧은 시간에 여러 번 있었습니다. ${since}부터 ${counts}입니다.`,
  },
  ja: {
    egress: (count) => `ブロックされた外部接続 ${count} 回`,
    refused: (count) => `拒否されたツール呼び出し ${count} 回`,
    masked: (count) => `伏せられた秘密の値 ${count} 個`,
    said: (agent, since, counts) =>
      `エージェント ${agent} の一つのセッションで、ブロックや伏せ字が短い時間に何度もありました。${since} から、${counts}です。`,
  },
  en: {
    egress: (count) => `blocked outbound connections: ${count}`,
    refused: (count) => `refused tool calls: ${count}`,
    masked: (count) => `masked secret values: ${count}`,
    said: (agent, since, counts) =>
      `One session of agent ${agent} was blocked or had values masked many times in a short while. Since ${since}, ${counts}.`,
  },
};

/**
 * The agent's name, how often each thing came, and since when: nothing of what
 * was said, asked for or masked, and nothing of which session it is. The
 * outbox escapes the name, and a person who may open the session finds its
 * link under the text.
 */
export function sessionSignalsDmText(
  locale: UserLocale,
  agent: string,
  openedAt: Date,
  counts: SessionSignalCounts,
): string {
  const copy = COPY[locale];
  return copy.said(
    agent,
    slackDateTime(openedAt),
    SESSION_SIGNALS.filter((signal) => counts[signal] > 0)
      .map((signal) => copy[signal](counts[signal]))
      .join(", "),
  );
}
