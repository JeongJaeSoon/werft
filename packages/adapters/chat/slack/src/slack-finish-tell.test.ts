import { beforeEach, describe, expect, test } from "bun:test";
import type { UserLocale } from "@werft-ai/contracts";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxEntry,
} from "@werft-ai/platform";
import {
  createSlackFinishReader,
  type SlackFinishTellDue,
  sweepSlackFinishTells,
} from "./slack-finish-tell.ts";

const TEAM = "T0ACME";
const due: SlackFinishTellDue = {
  workspaceId: "w",
  agentId: "a",
  agentName: "Ops",
  slackAppId: "app",
  installationId: "i",
  teamId: TEAM,
  channelId: "C0OPS",
  ts: "100.000100",
  slackUserId: "U0PERSON",
  sessionId: "s",
  done: true,
  result: { ts: "100.000300", threadTs: "100.000100" },
};

describe("telling who asked to be told", () => {
  let tells: SlackFinishTellDue[];
  let sent: SurfaceOutboxEntry[];
  let settled: string[];
  let permalink: string | Error;
  let locale: UserLocale;
  let enqueueError: Error | null;
  beforeEach(() => {
    tells = [due];
    sent = [];
    settled = [];
    permalink = "https://acme.slack.com/archives/C0OPS/p100000300";
    locale = "ko";
    enqueueError = null;
  });
  const sweep = () =>
    sweepSlackFinishTells({
      tells: {
        due: () => Promise.resolve(tells),
        settle: (tell) => {
          settled.push(tell.slackUserId);
          return Promise.resolve();
        },
      },
      outbox: {
        enqueue: (entry) => {
          if (enqueueError !== null) return Promise.reject(enqueueError);
          const known = sent.some((one) => one.dedupeKey === entry.dedupeKey);
          if (!known) sent.push(entry);
          return Promise.resolve(known ? "duplicate" : "enqueued");
        },
        readerLocale: () => Promise.resolve(locale),
      },
      slack: {
        permalink: () =>
          permalink instanceof Error
            ? Promise.reject(permalink)
            : Promise.resolve(permalink),
      },
      botToken: () => Promise.resolve("held"),
      logger: { warn() {} },
      limit: 10,
      deadline: Date.now() + 10_000,
    });

  test.each([
    ["ko", "Ops 에이전트가 부탁한 일을 마쳤습니다", "결과 보기"],
    ["ja", "Ops が依頼された作業を終えました", "結果を見る"],
    ["en", "Ops finished what you asked for", "See the result"],
  ] as const)(
    "a direct message in their language (%s) with a link and why they got it",
    async (theirs, text, link) => {
      locale = theirs;
      expect(await sweep()).toEqual({ told: 1 });
      expect(sent).toMatchObject([
        {
          kind: "finish_dm",
          channelId: "U0PERSON",
          threadTs: "",
          sessionId: null,
          body: { text, finished: { channel_id: "C0OPS" } },
        },
      ]);
      expect(sent[0]?.body.blocks).toHaveLength(2);
      expect(JSON.stringify(sent[0]?.body.blocks)).toContain(
        JSON.stringify({ type: "link", url: permalink, text: link }),
      );
      expect(settled).toEqual(["U0PERSON"]);
    },
  );

  test("the line names the session its thread is checked by as it goes, if there is one", async () => {
    tells = [due, { ...due, slackUserId: "U0OTHER", sessionId: null }];
    await sweep();
    expect(sent.map(({ body }) => body.finished)).toEqual([
      { channel_id: "C0OPS", session_id: "s" },
      { channel_id: "C0OPS" },
    ]);
  });

  test("asked for again after it was sent, it is not sent again", async () => {
    await sweep();
    expect(await sweep()).toEqual({ told: 0 });
    expect(sent).toHaveLength(1);
    expect(settled).toHaveLength(2);
  });

  test("work that ended with nothing to tell of is let go unsaid", async () => {
    tells = [{ ...due, done: false }];
    await sweep();
    expect(sent).toEqual([]);
    expect(settled).toEqual(["U0PERSON"]);
  });

  test("with no link from Slack, the link is made from where the answer is", async () => {
    permalink = new Error("down");
    await sweep();
    expect(JSON.stringify(sent[0]?.body.blocks)).toContain(
      "https://slack.com/archives/C0OPS/p100000300?thread_ts=100.000100&cid=C0OPS",
    );
  });

  test("a row that could not be written keeps the wish", async () => {
    enqueueError = new Error("storage");
    await expect(sweep()).rejects.toThrow("storage");
    expect(settled).toEqual([]);
  });
});

describe("whether a person may read where the work was asked", () => {
  let user: Record<string, unknown> | Error;
  let kind: string | Error;
  let membership: "member" | "not_member" | "unconfirmed";
  beforeEach(() => {
    user = {};
    kind = "private_channel";
    membership = "member";
  });
  type Deps = Parameters<typeof createSlackFinishReader>[0];
  const may = (channelId: string | null = "C0OPS") =>
    createSlackFinishReader({
      slack: {
        userInfo: (_token: string, id: string) =>
          user instanceof Error
            ? Promise.reject(user)
            : Promise.resolve({ id, team_id: TEAM, ...user }),
        channelPlace: () =>
          kind instanceof Error
            ? Promise.reject(kind)
            : Promise.resolve({ kind, sharing: "internal" }),
      } as unknown as Deps["slack"],
      members: { slackMembership: () => Promise.resolve(membership) },
      botToken: () => Promise.resolve("held"),
      teamOf: () => Promise.resolve(TEAM),
      logger: { warn() {} },
    })({
      workspaceId: "w",
      agentId: "a",
      appId: "app",
      installationId: "i",
      channelId: "U0PERSON",
      body: {
        text: "",
        ...(channelId === null ? {} : { finished: { channel_id: channelId } }),
      },
    } as unknown as SurfaceOutboxClaim);

  test("a member of the private channel may", async () => {
    expect(await may()).toBe("yes");
  });

  test("one who left it may not", async () => {
    membership = "not_member";
    expect(await may()).toBe("no");
  });

  test("anyone of the company may read a public one, in it or not", async () => {
    kind = "public_channel";
    membership = "not_member";
    expect(await may()).toBe("yes");
  });

  test.each([
    ["a guest", { is_restricted: true }],
    ["someone of another company", { team_id: "T0OTHER" }],
  ])("%s may not, in a public channel either", async (_name, who) => {
    user = who;
    for (const place of ["private_channel", "public_channel"]) {
      kind = place;
      expect(await may()).toBe("no");
    }
  });

  test("in their own DM with the agent, they may", async () => {
    kind = new Error("not asked");
    expect(await may("D0PERSON")).toBe("yes");
  });

  test("what Slack does not say is not taken for a yes", async () => {
    membership = "unconfirmed";
    expect(await may()).toBe("unknown");
    kind = new Error("down");
    expect(await may()).toBe("unknown");
    user = new Error("down");
    expect(await may()).toBe("unknown");
    expect(await may(null)).toBe("no");
  });
});
