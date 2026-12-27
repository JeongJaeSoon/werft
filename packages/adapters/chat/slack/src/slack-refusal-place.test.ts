import { describe, expect, test } from "bun:test";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import { createOutboxSlackNoticeSink } from "./slack-outbox-enqueue.ts";

const THREAD = "100.000100";

/** What a refusal queued as `aloneInChannel` or not asks of Slack. */
async function refused(
  aloneInChannel: boolean,
  ephemeral = "ok",
  byDm = false,
  message: "failed" | "channelOff" = "failed",
) {
  const rows: SurfaceOutboxEntry[] = [];
  await createOutboxSlackNoticeSink({
    async enqueue(entry) {
      rows.push(entry);
      return "enqueued";
    },
    async readerLocale() {
      return null;
    },
  }).record({
    workspaceId: "ws-1",
    agentId: "agent-1",
    installationId: "installation-1",
    slackAppId: "slack-app",
    teamId: "T0ACME",
    channelId: "C0ROOM",
    threadTs: THREAD,
    slackUserId: "U0ASKER",
    reason: "input_failed",
    notice: { message },
    onceKey: "once",
    threadIfRefused: true,
    ...(aloneInChannel ? { aloneInChannel: true as const } : {}),
  });
  const sent: unknown[][] = [];
  const answer = (error?: string) => ({
    httpStatus: 200,
    retryAfterHeader: null,
    body: error === undefined ? { ok: true, ts: "1.0" } : { ok: false, error },
  });
  const delivery = createRowDelivery({
    slack: {
      async postEphemeral(
        _token: string,
        input: { userId: string; threadTs: string },
      ) {
        sent.push(["alone", input.userId, input.threadTs]);
        return answer(ephemeral === "ok" ? undefined : ephemeral);
      },
      async postMessage(
        _token: string,
        input: { threadTs?: string; channelId: string },
      ) {
        sent.push([
          "public",
          input.threadTs ?? "",
          ...(byDm ? [input.channelId] : []),
        ]);
        return answer();
      },
      async openDirectMessage(_token: string, userId: string) {
        sent.push(["opened", userId]);
        return "D0ASKER";
      },
    } as never,
    botToken: async () => "bot",
    consoleOrigin: null,
  });
  const row = {
    ...rows[0],
    ...(byDm ? { body: { ...rows[0]?.body, by_dm: true } } : {}),
    id: "row-1",
    claimToken: "claim",
    attempts: 1,
    appId: "A0APP",
  } as SurfaceOutboxClaim;
  await delivery.direct({ row, attempts: 1, begin: async () => true });
  return sent;
}

describe("where a refusal only its asker sees is shown", () => {
  test("a new mention in a channel: in the channel, to the asker alone", async () => {
    expect(await refused(true)).toEqual([["alone", "U0ASKER", ""]]);
  });

  test("a mention inside a thread: in that thread", async () => {
    expect(await refused(false)).toEqual([["alone", "U0ASKER", THREAD]]);
  });

  test("a question sent by direct message is posted in it, and never in the channel", async () => {
    expect(await refused(false, "ok", true)).toEqual([
      ["opened", "U0ASKER"],
      ["public", "", "D0ASKER"],
    ]);
  });

  test("Slack shows the asker no ephemeral: the public line stays in the thread", async () => {
    expect(await refused(true, "user_not_in_channel")).toEqual([
      ["alone", "U0ASKER", ""],
      ["public", THREAD],
    ]);
  });

  test("[보안] Slack shows the asker no ephemeral of a notice that is theirs alone: nothing goes to the thread", async () => {
    expect(
      await refused(true, "user_not_in_channel", false, "channelOff"),
    ).toEqual([["alone", "U0ASKER", ""]]);
  });
});
