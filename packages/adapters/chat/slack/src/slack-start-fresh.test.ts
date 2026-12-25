import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import {
  enqueueSlackTurnAnswers,
  enqueueSlackWorkReports,
} from "./slack-outbox-enqueue.ts";

const place = {
  sessionLinkId: "link-1",
  sessionId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0OPS",
  threadTs: "100.000100",
  locale: "ko" as const,
  requesterSlackUserId: "U0ASKER",
};

const turn = (
  turnId: number,
  over: Partial<SurfaceUnansweredTurn>,
): SurfaceUnansweredTurn => ({
  ...place,
  turnId,
  sources: null,
  state: "failed",
  events: [],
  ...over,
});

const answer = (text: string) => [{ type: "assistant", payload: { text } }];

function outboxOf() {
  const rows: SurfaceOutboxEntry[] = [];
  const enqueue = async (entry: SurfaceOutboxEntry) => {
    rows.push(entry);
    return "enqueued" as const;
  };
  return { rows, enqueue };
}

async function rowsFor(turns: SurfaceUnansweredTurn[]) {
  const { rows, enqueue } = outboxOf();
  await enqueueSlackTurnAnswers({
    outbox: { unansweredTurns: async () => turns, enqueue },
    consoleOrigin: "https://console.example",
    limit: 10,
  });
  return rows;
}

test("a turn of unknown outcome with no save point is told in one line with no button, before any refusal on it", async () => {
  const [row, refused, plain] = await rowsFor([
    turn(1, { terminalReason: "execution_gone", startFreshOffered: true }),
    turn(2, {
      startFreshOffered: true,
      budgetRefusal: { owner: "user", first: false },
    }),
    turn(3, { terminalReason: "execution_gone" }),
  ]);
  expect(row?.kind).toBe("failure_notice");
  expect(row?.dedupeKey).toBe("failure:link-1:1");
  expect(row?.body.text).toBe(
    "답하기 전에 작업이 끊겼어요. 이 스레드에 이어서 말하면 새로 시작해요.",
  );
  expect(row?.body.blocks).toBeUndefined();
  expect(refused?.surfaceUserId).toBeNull();
  expect(refused?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.startFresh);
  // One with a save point keeps the plain notice: abandon comes first there.
  expect(plain?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.failed);
});

test("the first answer after it opens with the earlier attempt, and with what is not known of it outside", async () => {
  const said = async (locale: "ko" | "en" | "ja", outsideUnknown: boolean) => {
    const [row] = await rowsFor([
      turn(2, {
        locale,
        state: "completed",
        events: answer("Done."),
        startedOver: { outsideUnknown },
      }),
    ]);
    return row?.body.text;
  };
  expect(await said("ko", false)).toBe(
    "앞의 시도는 답하기 전에 끊겼어요. 이 스레드를 읽고 새로 시작했어요.\n\nDone.",
  );
  expect(await said("ko", true)).toBe(
    "앞의 시도는 답하기 전에 끊겼어요. 이 스레드를 읽고 새로 시작했어요. 바깥에 한 일이 있는지는 확인하지 못했어요.\n\nDone.",
  );
  expect(await said("en", true)).toBe(
    "The earlier attempt was cut off before it answered. I read this thread and started again. I could not confirm whether it had already done anything outside.\n\nDone.",
  );
  expect(await said("ja", true)).toBe(
    "前回は返答する前に中断されました。このスレッドを読んで、新しく始めました。それまでに外部で何か行ったかどうかは確認できませんでした。\n\nDone.",
  );
  const [next] = await rowsFor([
    turn(3, { state: "completed", events: answer("Done.") }),
  ]);
  expect(next?.body.text).toBe("Done.");
});

test("a thread that hears only of its work's ends is told the same, once for the wait", async () => {
  const { rows, enqueue } = outboxOf();
  await enqueueSlackWorkReports({
    outbox: {
      workReportsDue: async () => [
        { ...place, report: "unanswered", turnId: 1, round: null },
      ],
      enqueue,
    },
    consoleOrigin: null,
    limit: 10,
  });
  expect(rows.map(({ body, dedupeKey }) => [body.text, dedupeKey])).toEqual([
    [
      `<@U0ASKER> ${SLACK_NOTICE_MESSAGES.ko.startFresh}`,
      "needs_person:link-1:recovery:1",
    ],
  ]);
});
