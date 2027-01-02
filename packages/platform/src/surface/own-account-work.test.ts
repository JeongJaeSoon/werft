import { describe, expect, test } from "bun:test";
import {
  type AuthorizationSubject,
  MESSAGE_MAX_BYTES,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  createOwnAccountWork,
  EARLIER_POSTS_LABEL,
  type OwnAccountWorkDeps,
} from "./own-account-work.ts";
import type { AccountAskChosen } from "./ports/account-ask-pass-store.ts";

const USER = crypto.randomUUID();
const WORKSPACE = crypto.randomUUID();
const POST = "what is on my calendar tomorrow?";

const subject = {
  principal: { kind: "user", id: USER },
  actor_user_id: USER,
  workspace_id: WORKSPACE,
  role: "member",
  surface: { kind: "slack", slack_user_kind: "member" },
} as unknown as AuthorizationSubject;

const question = (over: Partial<AccountAskChosen> = {}): AccountAskChosen => ({
  id: crypto.randomUUID(),
  workspaceId: WORKSPACE,
  agentId: crypto.randomUUID(),
  serverName: "calendar",
  requesterUserId: USER,
  requesterSlackUserId: "U0ASKED",
  slackAppId: crypto.randomUUID(),
  installationId: crypto.randomUUID(),
  teamId: "T0TEAM",
  channelId: "C0ROOM",
  threadTs: "1700000000.000100",
  choice: "allow",
  appId: "A0APP",
  releaseId: "rel-1",
  message: {
    team_id: "T0TEAM",
    channel_id: "C0ROOM",
    ts: "1700000000.000200",
  } as AccountAskChosen["message"],
  waitedMs: 1_000,
  hidden: false,
  attached: null,
  ...over,
});

async function carry(
  given: Partial<AccountAskChosen> & {
    post?: string | null;
    earlier?: readonly { ts: string; text: string }[];
    judged?: "refused" | "dropped";
    fails?: unknown;
  } = {},
) {
  const { post = POST, earlier = [], judged, fails, ...over } = given;
  const ask = question(over);
  const did: unknown[] = [];
  const opens: Record<string, unknown>[] = [];
  let left: AccountAskChosen | null = ask;
  const send = (input: Record<string, unknown>) => {
    if (fails !== undefined) throw fails;
    opens.push(input);
    return {} as never;
  };
  const work = createOwnAccountWork({
    store: {
      chosen: async (id) => (id === ask.id ? left : null),
      done: async () => {
        left = null;
        did.push("done");
      },
    },
    sessions: {
      createSession: async (_caller, input) => {
        send(input);
        // The question's end is written with the session.
        left = null;
        did.push("created");
        return {} as never;
      },
      appendMessage: async (_caller, sessionId, input) => {
        send({ ...input, sessionId });
        did.push("appended");
        return {} as never;
      },
    } as OwnAccountWorkDeps["sessions"],
    readPost: async () => (post === null ? null : { text: post, earlier }),
    judge: async () =>
      judged === undefined
        ? { status: "allowed", subject }
        : { status: judged },
    tell: async (_ask, message) => {
      did.push(`tell:${message}`);
    },
    logger: { warn: () => {} },
  });
  const error = await work(ask.id).then(
    () => null,
    (caught: unknown) => caught,
  );
  return { did, opens, error, ask, work };
}

describe("doing what a person chose of their own account", () => {
  test("allowed opens their own private session with their post alone, attached by the question", async () => {
    const { did, opens, ask } = await carry();
    expect(did).toEqual(["created"]);
    expect(opens).toMatchObject([
      {
        shareScope: "private",
        accountAskId: ask.id,
        idempotencyKey: `mcp_ask:${ask.id}`,
        body: { agent_release_id: "rel-1", message: POST },
      },
    ]);
  });

  test.each([
    ["opened", {}],
    ["gone on in", { attached: { sessionId: crypto.randomUUID() } }],
  ])(
    "a session %s is given what they wrote before that in the thread, and named as made from it",
    async (_name, over) => {
      const { opens } = await carry({
        ...over,
        post: "yes, do that",
        earlier: [
          { ts: "1700000000.000110", text: "is there room on Friday?" },
          { ts: "1700000000.000150", text: "book it for two" },
        ],
      });
      const { body, origin } = opens[0] as {
        body: { message: string };
        origin: {
          intake: { sources: { direct: unknown[] }; standings: unknown[] };
        };
      };
      expect(body.message).toBe(
        `yes, do that\n\n${EARLIER_POSTS_LABEL}\n<<<DATA\n| is there room on Friday?\nDATA>>>\n<<<DATA\n| book it for two\nDATA>>>`,
      );
      const { sources, standings } = origin.intake;
      expect(sources.direct.map((source) => JSON.stringify(source))).toEqual([
        expect.stringContaining("1700000000.000110"),
        expect.stringContaining("1700000000.000150"),
      ]);
      expect(standings).toEqual([
        {
          kind: "slack_user",
          id: "U0ASKED",
          teamId: "T0TEAM",
          standing: "member",
        },
      ]);
    },
  );

  test("the session is told to ask them and not to guess what they mean, and its title is the post alone", async () => {
    expect(EARLIER_POSTS_LABEL).toContain(
      "do not guess: ask them with a question, which they alone see",
    );
    const { opens } = await carry({
      earlier: [{ ts: "1700000000.000110", text: "is there room?" }],
    });
    expect(opens[0]?.titleFrom).toBe(POST);
  });

  test("what has no room is left out, the oldest first, and the post never", async () => {
    const long = (letter: string) => letter.repeat(MESSAGE_MAX_BYTES / 2);
    const { opens } = await carry({
      earlier: [
        { ts: "1700000000.000110", text: long("a") },
        { ts: "1700000000.000120", text: long("b") },
        { ts: "1700000000.000130", text: "the last" },
      ],
    });
    const { message } = opens[0]?.body as { message: string };
    expect(message).toStartWith(POST);
    expect(message).toContain("| bbb");
    expect(message).toContain("| the last");
    expect(message).not.toContain("| aaa");
    const over = await carry({
      earlier: [{ ts: "1700000000.000110", text: long("c") + long("c") }],
    });
    expect(over.opens[0]?.body).toMatchObject({ message: POST });
  });

  test("their post is of the channel it is in, wherever the question was asked", async () => {
    const { opens } = await carry({ channelId: "C0CODE" });
    const origin = JSON.stringify(opens[0]?.origin);
    expect(origin).toContain("C0ROOM");
    expect(origin).not.toContain("C0CODE");
  });

  test("done once, a second call does nothing", async () => {
    const { did, work, ask } = await carry();
    await work(ask.id);
    expect(did).toEqual(["created"]);
  });

  test("goes on in the session they have in the thread, with no second one", async () => {
    const sessionId = crypto.randomUUID();
    const { did, opens, ask } = await carry({
      attached: { sessionId },
    });
    expect(did).toEqual(["appended", "done"]);
    expect(opens).toMatchObject([
      {
        sessionId,
        idempotencyKey: `mcp_ask:${ask.id}`,
        body: { message: POST, mode: "enqueue" },
      },
    ]);
  });

  test("declined opens nothing", async () => {
    expect((await carry({ choice: "decline" })).did).toEqual(["done"]);
  });

  test.each([
    [
      "their post is gone, or was another's",
      { post: null },
      ["tell:mcpAskPostNotFound", "done"],
    ],
    ["they are no one the agent hears", { judged: "dropped" }, ["done"]],
    [
      "they may not ask the agent any more",
      { judged: "refused" },
      ["tell:account.startRefused", "done"],
    ],
    [
      "the agent has no release to run",
      { releaseId: null },
      ["tell:account.startRefused", "done"],
    ],
    [
      "an owner hid the thread since",
      { hidden: true },
      ["tell:writeInNewThread", "done"],
    ],
    [
      "an owner hid the thread of the session they have there",
      {
        hidden: true,
        attached: { sessionId: crypto.randomUUID() },
      },
      ["tell:writeInNewThread", "done"],
    ],
  ] as const)("opens nothing when %s", async (_name, given, did) => {
    const result = await carry(given);
    expect(result.did).toEqual([...did]);
    expect(result.opens).toEqual([]);
  });

  test("a failure that passes is left for the next pass, and told once it was tried for an hour", async () => {
    const fails = new Error("slack is down");
    const soon = await carry({ fails });
    expect(soon.error).toBe(fails);
    expect(soon.did).toEqual([]);
    const late = await carry({ fails, waitedMs: 61 * 60_000 });
    expect(late.error).toBeNull();
    expect(late.did).toEqual(["tell:account.startFailed", "done"]);
  });

  test.each([
    ["FORBIDDEN", "account.startRefused"],
    ["SESSION_PAUSED", "workPaused"],
    ["SESSION_CLOSED", "workEnded"],
  ] as const)(
    "a refusal that does not pass (%s) is told at once, by what it is",
    async (code, line) => {
      const { did, error } = await carry({
        fails: new SessionServiceError(code, "No"),
      });
      expect(error).toBeNull();
      expect(did).toEqual([`tell:${line}`, "done"]);
    },
  );

  test("work being resumed is asked again at the next pass", async () => {
    const fails = new SessionServiceError("SESSION_RESUMING", "No");
    expect(await carry({ fails })).toMatchObject({ did: [], error: fails });
  });
});
