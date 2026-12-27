import { describe, expect, test } from "bun:test";
import {
  SLACK_NOTICE_MESSAGES,
  slackPublicLineText,
} from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import type {
  SlackNoticeRecord,
  SlackNoticeSink,
} from "./slack-notice-sink.ts";
import { createOutboxSlackNoticeSink } from "./slack-outbox-enqueue.ts";
import { createMemorySlackNoticeSink } from "./testing/slack-fakes.ts";

// `SlackNoticeSink` is the Slack adapter's own seam (the function that puts a
// refusal notice in front of the person who typed), so its contract lives in
// the adapter rather than in platform's `./testing/*`. It runs against the
// outbox implementation and against the in-memory fake the other tests use:
// a fake that keeps a notice the real sink would drop makes the tests above
// it pass for the wrong reason.
type NoticeSinkSubject = {
  sink: SlackNoticeSink;
  /** What will reach a reader, in the order recorded. */
  delivered(): { channelId: string; threadTs: string; slackUserId: string }[];
};

const notice = (
  slackUserId: string,
  threadTs = "100.000100",
): SlackNoticeRecord => ({
  workspaceId: "ws-1",
  agentId: "agent-1",
  installationId: "installation-1",
  slackAppId: "slack-app-1",
  teamId: "T0ACME",
  channelId: "C0OPS",
  threadTs,
  slackUserId,
  reason: "unlinked",
  notice: { message: "connect", link_url: "https://console.example/l" },
  onceKey: `installation-1:C0OPS:${threadTs}:${slackUserId}`,
});

function describeSlackNoticeSinkContract(
  name: string,
  make: () => NoticeSinkSubject,
) {
  describe(name, () => {
    test("tells the person who typed, alone, where they typed", async () => {
      const { sink, delivered } = make();
      await sink.record(notice("U0A"));
      expect(delivered()).toEqual([
        { channelId: "C0OPS", threadTs: "100.000100", slackUserId: "U0A" },
      ]);
    });

    test("a line keyed as the thread's line is not said where that line was", async () => {
      const { sink, delivered } = make();
      const said = notice("U0A");
      await sink.recordInThread({
        ...said,
        sessionId: null,
        sessionLinkId: null,
        notice: { message: "muteOn" },
      });
      await sink.record({ ...said, unlessThreadLine: true });
      await sink.record({
        ...notice("U0A", "200.000200"),
        unlessThreadLine: true,
      });
      expect(delivered()).toEqual([
        { channelId: "C0OPS", threadTs: "200.000200", slackUserId: "U0A" },
      ]);
    });

    test("tells the same person once in a thread, however often they write", async () => {
      const { sink, delivered } = make();
      await sink.record(notice("U0A"));
      await sink.record(notice("U0A"));
      await sink.record(notice("U0A"));
      expect(delivered().map((entry) => entry.slackUserId)).toEqual(["U0A"]);
    });

    test("tells another person on their own, and the same person again in another thread", async () => {
      const { sink, delivered } = make();
      await sink.record(notice("U0A"));
      await sink.record(notice("U0A"));
      await sink.record(notice("U0B"));
      await sink.record(notice("U0A", "200.000200"));
      expect(
        delivered().map((entry) => `${entry.slackUserId}@${entry.threadTs}`),
      ).toEqual(["U0A@100.000100", "U0B@100.000100", "U0A@200.000200"]);
    });
  });
}

/**
 * An outbox that keeps a row per dedupe key, as the store's port says: the
 * same key twice enqueues once.
 */
function memoryOutbox() {
  const rows = new Map<string, SurfaceOutboxEntry>();
  const outbox: Pick<SurfaceOutboxStore, "enqueue" | "readerLocale"> = {
    async enqueue(entry) {
      if (rows.has(entry.dedupeKey)) return "duplicate";
      rows.set(entry.dedupeKey, entry);
      return "enqueued";
    },
    async readerLocale() {
      return null;
    },
  };
  return { outbox, rows };
}

describeSlackNoticeSinkContract("the outbox notice sink", () => {
  const { outbox, rows } = memoryOutbox();
  return {
    sink: createOutboxSlackNoticeSink(outbox),
    delivered: () =>
      [...rows.values()]
        .filter((row) => row.kind === "notice")
        .map((row) => ({
          channelId: row.channelId,
          threadTs: row.threadTs,
          slackUserId: row.surfaceUserId ?? "",
        })),
  };
});

test("a refusal the thread hears of says there only that it was not done, once, and nothing in a direct message", async () => {
  const { outbox, rows } = memoryOutbox();
  const sink = createOutboxSlackNoticeSink(outbox);
  const refused = {
    ...notice("U0A"),
    notice: { message: "storageLimit" as const },
  };
  await sink.record(refused);
  await sink.record(refused);
  await sink.record({ ...refused, channelId: "D0DM", onceKey: "dm" });
  await sink.record({ ...notice("U0A"), onceKey: "of one person alone" });
  const said = [...rows.values()].map((row) => [
    row.channelId,
    row.surfaceUserId,
    row.body.tells,
  ]);
  const { channelId } = refused;
  expect(said).toEqual([
    [channelId, null, "everyone.taskNotStarted"],
    [channelId, "U0A", "storageLimit"],
    ["D0DM", "U0A", "storageLimit"],
    [channelId, "U0A", notice("U0A").notice.message],
  ]);
  const [everyone, alone] = [...rows.values()].map(({ body }) => body.text);
  expect(alone).not.toBe(everyone);
  expect(everyone).toBe(slackPublicLineText("en", "taskNotStarted"));
});

test("[보안] a line is marked by what an emergency stop of its agent makes of it", async () => {
  const { outbox, rows } = memoryOutbox();
  const sink = createOutboxSlackNoticeSink(outbox);
  const thread = (
    message: "muteOn" | "agentInactive" | "workspaceStopped",
  ) => ({
    ...notice("U0A"),
    sessionId: null,
    sessionLinkId: null,
    notice: { message },
    onceKey: message,
  });
  await sink.record(notice("U0A"));
  await sink.recordInThread(thread("muteOn"));
  await sink.recordInThread(thread("agentInactive"));
  await sink.recordInThread(thread("workspaceStopped"));
  await sink.recordInThread({
    ...thread("muteOn"),
    onceKey: "unasked",
    unasked: true,
  });
  expect([...rows.values()].map(({ body }) => body.under_stop)).toEqual([
    "goes",
    "goes",
    "only",
    "only",
    undefined,
  ]);
});

test("a refusal to a reader of no Werft language, a person of another organization, is in the language the agent's card fixes", async () => {
  const asked: unknown[] = [];
  const rows: SurfaceOutboxEntry[] = [];
  const sink = createOutboxSlackNoticeSink({
    async enqueue(entry) {
      rows.push(entry);
      return "enqueued";
    },
    async readerLocale(reader) {
      asked.push(reader);
      return reader.agentId === "agent-1" ? "ja" : null;
    },
  });
  await sink.record({
    ...notice("U0OUTSIDER"),
    channelId: "D0DM",
    threadTs: "",
    reason: "external_user",
    notice: { message: "membersOnly" },
  });
  expect(asked).toEqual([
    {
      workspaceId: "ws-1",
      teamId: "T0ACME",
      surfaceUserId: "U0OUTSIDER",
      agentId: "agent-1",
    },
  ]);
  expect(rows.map((row) => row.body.text)).toEqual([
    SLACK_NOTICE_MESSAGES.ja.membersOnly,
  ]);
});

describeSlackNoticeSinkContract("the in-memory notice sink", () => {
  const { sink, notices } = createMemorySlackNoticeSink();
  return {
    sink,
    delivered: () =>
      notices.map((held) => ({
        channelId: held.channelId,
        threadTs: held.threadTs,
        slackUserId: held.slackUserId,
      })),
  };
});
