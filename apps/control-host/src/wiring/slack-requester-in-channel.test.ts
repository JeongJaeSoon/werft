import { describe, expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import {
  judgesSlackRequester,
  wireOwnAccountWork,
} from "./slack-account-asks.ts";

// Work that goes on after its person, where no post of theirs says they are
// still in the channel they asked in.
const TEAM = "T0ACME";
const TS = "1700000000.000200";
const ID = {
  workspace: crypto.randomUUID(),
  agent: crypto.randomUUID(),
  installation: crypto.randomUUID(),
  person: crypto.randomUUID(),
};

type Answer = "member" | "not_member" | "unknowable" | "unconfirmed";
type Scene = {
  answer: Answer;
  kind?: "public_channel" | "private_channel" | null;
  outcome?: "allow" | "deny";
  /** Slack turned their account off. */
  deleted?: boolean;
};

function parts({ answer, kind = "private_channel", outcome, deleted }: Scene) {
  const asked: unknown[] = [];
  const started: string[] = [];
  const told: unknown[] = [];
  const parts = {
    secrets: () => ({ get: async () => crypto.randomUUID() }),
    botApi: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: TEAM,
        ...(deleted === undefined ? {} : { deleted }),
      }),
      threadReplies: async () => ({
        messages: [{ ts: TS, user: "U0MINJI", text: "내 일정 알려 줘" }],
        nextCursor: null,
      }),
      postEphemeral: async (...sent: unknown[]) => {
        told.push(sent);
        return {};
      },
    },
    authorization: {
      authorize: async () => ({ outcome: outcome ?? "allow" }),
    },
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: ID.workspace,
        agentId: ID.agent,
        identity: { id: crypto.randomUUID(), revision: 1 },
        installationId: ID.installation,
        botUserId: "U0BOT",
      }),
    },
    links: {
      resolveLinkedSubject: async () => ({
        status: "active",
        userId: ID.person,
        linkedAccount: {},
      }),
    },
    bindings: {
      resolveSlackChannel: async (_installation: string, id: string | null) =>
        id === null
          ? null
          : {
              id: crypto.randomUUID(),
              agentId: ID.agent,
              mode: "mention",
              channelKind: kind,
            },
      findPendingApproval: async () => null,
      findLiveSlackChannel: async () => null,
    },
    channelMembers: {
      answerMembership: async (question: unknown) => {
        asked.push(question);
        return answer;
      },
    },
    sessions: {
      createSession: async () => {
        started.push("created");
        throw new Error("started");
      },
      appendMessage: async () => {
        started.push("appended");
        throw new Error("started");
      },
    },
    outbox: { readerLocale: async () => "ko" },
    consoleOrigin: "https://werft.example.test",
    logger: { warn() {} },
  };
  return { asked, started, told, parts };
}

function judging(scene: Scene, channelId = "C0ROOM") {
  const { asked, parts: deps } = parts(scene);
  const judge = judgesSlackRequester(
    deps as unknown as Parameters<typeof judgesSlackRequester>[0],
  );
  const judged = judge({
    workspaceId: ID.workspace,
    agentId: ID.agent,
    installationId: ID.installation,
    slackAppId: crypto.randomUUID(),
    appId: "A0APP",
    teamId: TEAM,
    releaseId: "rel-1",
    requesterUserId: ID.person,
    requesterSlackUserId: "U0MINJI",
    // Where the work is now; what counts is where it was asked for.
    channelId: channelId.startsWith("D") ? channelId : "C0CODE",
    threadTs: TS,
    message: { team_id: TEAM, channel_id: channelId, ts: TS },
  } as unknown as Parameters<typeof judge>[0]);
  return { asked, judged };
}

describe("the person work goes on for", () => {
  test.each([
    ["private_channel", "member", "allowed"],
    ["private_channel", "not_member", "refused"],
    ["private_channel", "unknowable", "refused"],
    [null, "member", "allowed"],
    [null, "not_member", "refused"],
  ] as const)(
    "in a channel of kind %s and answered %s is %s",
    async (kind, answer, status) => {
      const { asked, judged } = judging({ kind, answer });
      expect((await judged).status).toBe(status);
      expect(asked).toEqual([
        {
          workspaceId: ID.workspace,
          agentId: ID.agent,
          channelId: "C0ROOM",
          userId: ID.person,
        },
      ]);
    },
  );

  test("is judged at the next pass while Slack does not answer", async () => {
    const { judged } = judging({ answer: "unconfirmed" });
    await expect(judged).rejects.toThrow();
  });

  test("is not asked about in a public channel", async () => {
    const { asked, judged } = judging({
      kind: "public_channel",
      answer: "not_member",
    });
    expect((await judged).status).toBe("allowed");
    expect(asked).toEqual([]);
  });

  test("is not asked about in a direct message", async () => {
    const { asked, judged } = judging({ answer: "not_member" }, "D0ASKED");
    expect((await judged).status).toBe("allowed");
    expect(asked).toEqual([]);
  });

  test.each([
    [true, "dropped"],
    [false, "allowed"],
  ] as const)(
    "whose Slack account is off (%s) is %s, in a direct message too",
    async (deleted, status) => {
      for (const channel of ["C0ROOM", "D0ASKED"]) {
        const { judged } = judging({ answer: "member", deleted }, channel);
        expect((await judged).status).toBe(status);
      }
    },
  );

  test("is refused by the policy whatever channel they are in", async () => {
    const { judged } = judging({ answer: "member", outcome: "deny" });
    expect((await judged).status).toBe("refused");
  });
});

/** The work of a question `slackUserId` answered with [Use], of U0MINJI's post. */
const workOf = (
  deps: ReturnType<typeof parts>["parts"],
  slackUserId = "U0MINJI",
) =>
  wireOwnAccountWork({
    ...deps,
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ name: "Helper" }] }),
      }),
      // The question's end is written in one.
      transaction: async () => {},
      execute: async () => ({
        rows: [
          {
            id: "a",
            workspaceId: ID.workspace,
            agentId: ID.agent,
            installationId: ID.installation,
            slackAppId: crypto.randomUUID(),
            appId: "A0APP",
            releaseId: "rel-1",
            channelId: "C0ROOM",
            threadTs: TS,
            requesterUserId: ID.person,
            requesterSlackUserId: slackUserId,
            teamId: TEAM,
            choice: "allow",
            waitedMs: 0,
            hidden: false,
            message: { team_id: TEAM, channel_id: "C0ROOM", ts: TS },
            attachedSessionId: null,
          },
        ],
      }),
    },
  } as unknown as Parameters<typeof wireOwnAccountWork>[0]);

test.each([
  ["member", ["created"]],
  ["not_member", []],
  ["unknowable", []],
  ["unconfirmed", []],
] as const)(
  "work a person let use their account, answered %s of its channel, starts %j",
  async (answer, begun) => {
    const { started, parts: deps } = parts({ answer });
    const done = workOf(deps)("a").then(
      () => "done",
      () => "left for the next pass",
    );
    // A refusal is the last word on it; what Slack did not say is not.
    expect(await done).toBe(
      answer === "member" || answer === "unconfirmed"
        ? "left for the next pass"
        : "done",
    );
    expect(started).toEqual([...begun]);
  },
);

test("one who had another's work continued is told why it does not start with their account", async () => {
  const { started, told, parts: deps } = parts({ answer: "member" });
  await workOf(deps, "U0JUN")("a");
  expect(started).toEqual([]);
  expect(told).toHaveLength(1);
  const said = JSON.stringify(told);
  expect(said).toContain("U0JUN");
  expect(said).toContain(SLACK_NOTICE_MESSAGES.ko.mcpAskPostNotFound);
});
