import { expect, test } from "bun:test";
import {
  SLACK_NOTICE_MESSAGES,
  slackDateTime,
  slackLineText,
} from "@werft-ai/contracts";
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

test("a turn of unknown outcome with no save point is told in one line with no button, after what it was refused for", async () => {
  const [row, limited, plain] = await rowsFor([
    turn(1, { terminalReason: "execution_gone", startFreshOffered: true }),
    turn(2, { startFreshOffered: true, sessionLimit: "spend" }),
    turn(3, { terminalReason: "execution_gone" }),
  ]);
  const words = async (over: Partial<SurfaceUnansweredTurn>) =>
    (
      await rowsFor([
        turn(4, { budgetRefusal: { owner: "user", first: false }, ...over }),
      ])
    ).map(({ kind, surfaceUserId, body }) => [kind, surfaceUserId, body.text]);
  expect(await words({ startFreshOffered: true })).toEqual(await words({}));
  expect(row?.kind).toBe("failure_notice");
  expect(row?.dedupeKey).toBe("failure:link-1:1");
  expect(row?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.startFresh);
  expect(row?.body.blocks).toBeUndefined();
  expect(limited?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.sessionLimitSpend);
  // One with a save point keeps the plain notice: abandon comes first there.
  expect(plain?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.failed);
});

test("the first answer after it tells under it of the earlier attempt, and of what is not known of it outside", async () => {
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
  for (const locale of ["ko", "en", "ja"] as const) {
    const { startedFresh, startedFreshOutsideUnknown } =
      SLACK_NOTICE_MESSAGES[locale];
    expect(await said(locale, false)).toBe(`Done.\n\n${startedFresh}`);
    expect(await said(locale, true)).toBe(
      `Done.\n\n${startedFresh}${locale === "ja" ? "" : " "}${startedFreshOutsideUnknown}`,
    );
  }
  const [next] = await rowsFor([
    turn(3, { state: "completed", events: answer("Done.") }),
  ]);
  expect(next?.body.text).toBe("Done.");
});

test("the first answer after a session went on from its last save says so under it, and a failed one does not", async () => {
  const wentOnFrom = new Date("2026-12-26T05:02:00Z");
  const said = async (locale: "ko" | "en" | "ja") => {
    const [row] = await rowsFor([
      turn(2, {
        locale,
        state: "completed",
        events: answer("Done."),
        wentOnFrom,
      }),
    ]);
    return row?.body.text;
  };
  for (const locale of ["ko", "en", "ja"] as const) {
    expect(await said(locale)).toBe(
      `Done.\n\n${slackLineText(locale, "save.fell_back", { time: slackDateTime(wentOnFrom) }, "last_save")}`,
    );
  }
  const [failed] = await rowsFor([
    turn(2, { terminalReason: "execution_gone", wentOnFrom }),
  ]);
  expect(failed?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.failed);
});

test.each([[new Date("2026-12-26T05:02:00Z")], [null]])(
  "the first answer after an emergency stop says under it what was not saved: last save %p",
  async (savedAt) => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const [row] = await rowsFor([
        turn(2, {
          locale,
          state: "completed",
          events: answer("Done."),
          stoppedUnsaved: { savedAt },
        }),
      ]);
      const said =
        savedAt === null
          ? slackLineText(locale, "save.fell_back", {}, "stopped_never")
          : slackLineText(
              locale,
              "save.fell_back",
              { time: slackDateTime(savedAt) },
              "stopped",
            );
      expect(row?.body.text).toBe(`Done.\n\n${said}`);
    }
  },
);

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
