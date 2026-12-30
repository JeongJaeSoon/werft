import { describe, expect, test } from "bun:test";
import type { SlackBlockActionsPayload } from "@werft-ai/contracts";
import type { SurfaceCardClaim, SurfaceOutboxClaim } from "@werft-ai/platform";
import { slackNoticeNow } from "./slack-notice-over.ts";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";
import type { PressHost } from "./slack-press-host.ts";
import {
  type RunContinuePress,
  type RunContinueResult,
  runContinuePress,
} from "./slack-run-continue.ts";

const RUN = crypto.randomUUID();
const BODY = {
  tells: "routine.not_done",
  text: "실행하지 않은 작업: 볼륨 3개 삭제",
  locale: "ko",
  continue_run_id: RUN,
} as const;

const line = () =>
  slackOutboxPresentation({
    id: crypto.randomUUID(),
    claimToken: crypto.randomUUID(),
    attempts: 1,
    workspaceId: "ws",
    agentId: "agent-1",
    appId: "app",
    installationId: "install",
    kind: "routine_notice",
    channelId: "C1",
    threadTs: "1.0",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { ...BODY },
    dedupeKey: "key",
  } as unknown as SurfaceOutboxClaim) as { blocks: unknown[] };

async function pressed(
  came: RunContinueResult | Error,
  value: string | undefined = JSON.stringify({ t: RUN }),
) {
  const seen = {
    asked: [] as RunContinuePress[],
    told: [] as unknown[],
    settled: [] as string[],
    failed: 0,
    results: [] as string[],
  };
  const work: Promise<void>[] = [];
  const host = {
    ok: (result: string) => ({ kind: "ok", body: { ok: true }, result }),
    defer: (run: () => Promise<void>) => {
      work.push(run());
    },
    botToken: async () => "a-token",
    localeOf: async () => "ko",
    tell: async (_pressed: unknown, text: unknown, url?: string) => {
      seen.told.push(url === undefined ? text : [text, url]);
    },
    settle: async (_pressed: unknown, ts: string) => {
      seen.settled.push(ts);
    },
    failed: () => {
      seen.failed += 1;
    },
    handled: (_agentId: string, outcome: { result: string }) => {
      seen.results.push(outcome.result);
    },
  } as unknown as PressHost;
  await runContinuePress(host, {
    continues: {
      continue: async (input) => {
        seen.asked.push(input);
        if (came instanceof Error) throw came;
        return came;
      },
    },
    connectUrl: "https://app.example/link",
  })(
    "agent-1",
    { workspaceId: "ws", slackAppId: "app", appId: "A1" },
    {
      team: { id: "T1" },
      user: { id: "U1" },
      channel: { id: "C1" },
      message: { ts: "2.0", thread_ts: "1.0" },
    } as unknown as SlackBlockActionsPayload,
    value,
  );
  await Promise.all(work);
  return seen;
}

describe("the line about work a run left undone", () => {
  test("is a line with [Ask to continue] that names the run alone", () => {
    const { blocks } = line();
    expect(JSON.stringify(blocks.slice(0, -1))).toContain(BODY.text);
    expect(blocks.at(-1)).toEqual({
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "routine.continue",
          text: { type: "plain_text", text: "이어서 시키기", emoji: false },
          value: JSON.stringify({ t: RUN }),
        },
      ],
    });
  });

  test("once pressed says who asked where its button was", async () => {
    const seen = await pressed({ result: "continued" });
    expect(seen.asked).toEqual([
      {
        agentId: "agent-1",
        workspaceId: "ws",
        slackAppId: "app",
        appId: "A1",
        teamId: "T1",
        slackUserId: "U1",
        channelId: "C1",
        threadTs: "1.0",
        messageTs: "2.0",
        runId: RUN,
      },
    ]);
    expect(seen.settled).toEqual(["2.0"]);
    const now = await slackNoticeNow(
      {
        kind: "routine_notice",
        channelId: "C1",
        body: {
          ...BODY,
          over: "<@U1> 님이 이어서 시킴",
          mention_user_ids: ["U1"],
        },
      } as unknown as SurfaceCardClaim,
      BODY.tells,
      { standing: "went_on", forNow: true },
    );
    const drawn = JSON.stringify(now);
    expect(drawn).toContain(BODY.text);
    expect(drawn).toContain("<@U1> 님이 이어서 시킴");
    expect(drawn).not.toContain('"actions"');
    expect(seen.told).toEqual([]);
    expect(seen.results).toEqual(["routine_continue:continued"]);
  });

  test("a press that starts nothing tells the presser alone why, and leaves the button", async () => {
    const said = async (came: RunContinueResult | Error) => {
      const { settled, told } = await pressed(came);
      expect(settled).toEqual([]);
      return told;
    };
    const told = (text: string) => ({ tells: "routine.not_continued", text });
    expect(await said({ result: "refused" })).toEqual([
      told("이 에이전트에게 일을 시킬 권한이 없어 이어서 시키지 못했습니다."),
    ]);
    expect(await said({ result: "unlinked" })).toEqual([
      [
        told(
          "Slack 계정이 Werft와 연결되어 있지 않아 이어서 시키지 못했습니다. 계정을 연결한 뒤 다시 눌러 주세요.",
        ),
        "https://app.example/link",
      ],
    ]);
    expect(await said({ result: "over" })).toEqual([
      told("세션이 끝나 이어서 시킬 수 없습니다. 새 스레드에서 시켜 주세요."),
    ]);
    expect(await said(new Error("the database is gone"))).toEqual([
      told("이어서 시키지 못했습니다. 잠시 뒤에 다시 눌러 주세요."),
    ]);
    // Someone was first: the line says who, and there is nothing to add.
    expect(await said({ result: "taken" })).toEqual([]);
  });

  test("a press with no run in it asks nothing", async () => {
    expect((await pressed({ result: "taken" }, "{}")).asked).toEqual([]);
  });
});
