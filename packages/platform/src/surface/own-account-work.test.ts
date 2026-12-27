import { describe, expect, test } from "bun:test";
import type { AuthorizationSubject } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  createOwnAccountWork,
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
    judged?: "refused" | "dropped";
    fails?: unknown;
  } = {},
) {
  const { post = POST, judged, fails, ...over } = given;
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
    threadSessions: {
      stricten: async () => {
        did.push("stricten");
        return true;
      },
    },
    readPost: async () => post,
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
      attached: { sessionId, postMode: "allow" },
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

  test("the way their session posts only gets stricter", async () => {
    const at = (postMode: "allow" | "review") => ({
      sessionId: crypto.randomUUID(),
      postMode,
    });
    const stricter = await carry({ choice: "review", attached: at("allow") });
    expect(stricter.did).toEqual(["stricten", "appended", "done"]);
    const looser = await carry({ choice: "allow", attached: at("review") });
    expect(looser.did).toEqual(["appended", "done"]);
  });

  test("declined opens nothing", async () => {
    expect((await carry({ choice: "decline" })).did).toEqual(["done"]);
  });

  test.each([
    ["their post is gone", { post: null }, ["done"]],
    ["they are no one the agent hears", { judged: "dropped" }, ["done"]],
    [
      "they may not ask the agent any more",
      { judged: "refused" },
      ["tell:proposalNotStarted", "done"],
    ],
    [
      "the agent has no release to run",
      { releaseId: null },
      ["tell:proposalNotStarted", "done"],
    ],
    [
      "an admin hid the thread since",
      { hidden: true },
      ["tell:writeInNewThread", "done"],
    ],
    [
      "an admin hid the thread of the session they have there",
      {
        hidden: true,
        attached: { sessionId: crypto.randomUUID(), postMode: "allow" },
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
    expect(late.did).toEqual(["tell:failed", "done"]);
  });

  test("a refusal that does not pass is told at once", async () => {
    const { did, error } = await carry({
      fails: new SessionServiceError("FORBIDDEN", "No"),
    });
    expect(error).toBeNull();
    expect(did).toEqual(["tell:proposalNotStarted", "done"]);
  });
});
