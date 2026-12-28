import { expect, test } from "bun:test";
import { SESSION_SIGNALS } from "../sessions/index.ts";
import {
  sessionSignalsDmKey,
  sessionSignalsDmText,
} from "./session-signals-notice.ts";

const AT = new Date("2026-11-03T00:00:00Z");
const WHEN =
  "<!date^1793664000^{date_short_pretty} {time}|2026-11-03 00:00 UTC>";

test("the message says in each language how often each thing came and since when", () => {
  const counts = { egress: 7, refused: 2, masked: 1 };
  expect(sessionSignalsDmText("ko", "review", AT, counts)).toBe(
    `에이전트 review의 세션 하나에서 막히거나 가려진 일이 짧은 시간에 여러 번 있었습니다. ${WHEN}부터 막힌 바깥 접속 7번, 거절된 도구 호출 2번, 가려진 비밀 값 1개입니다.`,
  );
  expect(sessionSignalsDmText("en", "review", AT, counts)).toBe(
    `One session of agent review was blocked or had values masked many times in a short while. Since ${WHEN}, blocked outbound connections: 7, refused tool calls: 2, masked secret values: 1.`,
  );
  expect(sessionSignalsDmText("ja", "review", AT, counts)).toBe(
    `エージェント review の一つのセッションで、ブロックや伏せ字が短い時間に何度もありました。${WHEN} から、ブロックされた外部接続 7 回, 拒否されたツール呼び出し 2 回, 伏せられた秘密の値 1 個です。`,
  );
});

test("a kind that did not come is not named, in any language", () => {
  const none = { egress: 0, refused: 0, masked: 0 };
  for (const locale of ["ko", "en", "ja"] as const) {
    const texts = SESSION_SIGNALS.map((signal) =>
      sessionSignalsDmText(locale, "review", AT, { ...none, [signal]: 12 }),
    );
    expect(new Set(texts).size).toBe(SESSION_SIGNALS.length);
    for (const text of texts) {
      expect(text.replace(WHEN, "").match(/\d+/g)).toEqual(["12"]);
    }
  }
});

test("the key tells a person once per window of a session, with the person third", () => {
  const [session, user] = [crypto.randomUUID(), crypto.randomUUID()];
  const key = sessionSignalsDmKey(session, user, AT);
  expect(key.split(":")[2]).toBe(user);
  const next = new Date(AT.getTime() + 1);
  expect(sessionSignalsDmKey(session, user, next)).not.toBe(key);
});
