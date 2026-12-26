import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type ConversationId,
  scopesForRole,
  type TaskProposalId,
} from "@werft-ai/contracts";
import type {
  OpenTaskProposal,
  TaskProposalStore,
} from "../conversations/ports/task-proposal-store.ts";
import { type AuthorizationPolicy, type Caller, callerFor } from "./policy.ts";
import { SessionServiceError } from "./service-errors.ts";
import { createTaskProposalListService } from "./task-proposal-list.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const SEEN = crypto.randomUUID() as ConversationId;

const person = (id: string): Caller =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

/** A stored API key acts with its creator's user id. */
const keyMadeBy = (creatorId: string): Caller =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: [...scopesForRole("admin")],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId },
  );

const VIEWER = { userId: MEMBER, agentIds: [AGENT], presentIn: [SEEN] };

/**
 * A viewer of SEEN alone, and agent.read of `readable`, keeping what it was
 * asked: the agents a viewer was asked of, and each decision.
 */
function policy(readable?: string) {
  const asked: { request: AuthorizationRequest; record: unknown }[] = [];
  const viewed: (readonly string[])[] = [];
  const authorization: AuthorizationPolicy = {
    authorize: async (
      request: AuthorizationRequest,
      options?: { record?: unknown },
    ) => {
      asked.push({ request, record: options?.record });
      return (request.action === "agent.read" &&
      request.resource.id === readable
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code: "not_found",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision;
    },
    conversationViewerOf: async (_subject, _ownerScope, agentIds) => {
      viewed.push(agentIds);
      return VIEWER;
    },
  } as AuthorizationPolicy;
  return { authorization, asked, viewed };
}

const OPENED = new Date("2026-11-24T00:00:09.000Z");
const EXPIRES = new Date("2026-11-25T00:00:09.000Z");

function row(
  conversationId: ConversationId,
  proposalId = crypto.randomUUID() as TaskProposalId,
): OpenTaskProposal {
  return {
    proposalId,
    agentId: AGENT,
    agentName: "Release helper",
    routine: null,
    conversationId,
    openedAt: OPENED,
    expiresAt: EXPIRES,
    draft: {
      goal: "Bump the lodash fix\nand open a pull request",
      doneWhen: "A pull request is open",
      repository: null,
    },
    words: "Shall I bump lodash?",
    reason: "An advisory names the version",
    lookedAt: [],
    unpostedReason: null,
    repositoryReads: [
      {
        kind: "pull_request",
        repository: "acme/web",
        path: null,
        number: 7,
        commit: null,
        read_at: "2026-11-24T00:00:05.000Z",
      },
    ],
    thread: {
      teamId: "T0LIST",
      channelId: "C0LIST",
      threadTs: "1700000001.000100",
    },
  };
}

function store(
  items: OpenTaskProposal[],
  nextCursor: string | null = null,
  skippable = true,
) {
  const asked: unknown[] = [];
  const proposals: Pick<
    TaskProposalStore,
    "openAgentIds" | "openPage" | "skip"
  > = {
    async openAgentIds(input) {
      return input.workspaceId === WORKSPACE && input.userId === MEMBER
        ? [AGENT]
        : [];
    },
    async openPage(input) {
      asked.push(input);
      return { items, nextCursor };
    },
    async skip(input) {
      asked.push(input);
      return skippable;
    },
  };
  return { proposals, asked };
}

describe("open task proposals, as the list shows them", () => {
  test("a proposal of a conversation the reader may view shows all it says", async () => {
    const seen = row(SEEN);
    const { authorization, viewed } = policy();
    const { proposals, asked } = store([seen], "next");
    const service = createTaskProposalListService({ authorization, proposals });

    expect(
      await service.list(person(MEMBER), { cursor: "here", limit: 10 }),
    ).toEqual({
      items: [
        {
          id: seen.proposalId,
          agent_id: AGENT,
          agent_name: "Release helper",
          routine: null,
          opened_at: "2026-11-24T00:00:09.000Z",
          expires_at: "2026-11-25T00:00:09.000Z",
          title: "Bump the lodash fix",
          goal: "Bump the lodash fix\nand open a pull request",
          done_when: "A pull request is open",
          words: "Shall I bump lodash?",
          reason: "An advisory names the version",
          repository_reads: [
            {
              kind: "pull_request",
              repository: "acme/web",
              path: null,
              number: 7,
              commit: null,
              read_at: "2026-11-24T00:00:05.000Z",
            },
          ],
          slack_thread: {
            team_id: "T0LIST",
            channel_id: "C0LIST",
            thread_ts: "1700000001.000100",
            url: "https://slack.com/archives/C0LIST/p1700000001000100",
          },
          looked_at: [],
          withheld: false,
        },
      ],
      next_cursor: "next",
    });
    // The store leaves out what this viewer, of the listed agents, may not see.
    expect(viewed).toEqual([[AGENT]]);
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        userId: MEMBER,
        viewer: VIEWER,
        unposted: false,
        cursor: "here",
        limit: 10,
      },
    ]);
  });

  test("narrowed to one agent, the store is asked for that agent alone", async () => {
    const other = crypto.randomUUID();
    const { authorization, viewed } = policy();
    const { proposals, asked } = store([]);
    const service = createTaskProposalListService({ authorization, proposals });

    await service.list(person(MEMBER), { agent_id: other, limit: 10 });

    expect(viewed).toEqual([[other]]);
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        userId: MEMBER,
        viewer: VIEWER,
        unposted: false,
        agentId: other,
        limit: 10,
      },
    ]);
  });

  test("a look-around proposal's routine and run are named to a reader of its agent alone", async () => {
    const id = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const kept = { id, name: "advisories", runId };
    const routine = { id, name: "advisories", run_id: runId };
    const listed = async (readable?: string) => {
      const { authorization } = policy(readable);
      const { proposals } = store([{ ...row(SEEN), routine: kept }]);
      const page = await createTaskProposalListService({
        authorization,
        proposals,
      }).list(person(MEMBER), { limit: 10 });
      return page.items.map((item) => [item.routine, item.title]);
    };
    expect(await listed(AGENT)).toEqual([[routine, "Bump the lodash fix"]]);
    expect(await listed()).toEqual([[null, "Bump the lodash fix"]]);
  });

  test("one routine's proposals are asked for by its id", async () => {
    const { authorization } = policy();
    const { proposals, asked } = store([]);
    const service = createTaskProposalListService({ authorization, proposals });
    const routineId = crypto.randomUUID();
    await service.list(person(MEMBER), { routine_id: routineId, limit: 10 });
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        userId: MEMBER,
        viewer: VIEWER,
        unposted: false,
        routineId,
        limit: 10,
      },
    ]);
  });

  test("those that never went up are asked for apart, each with why and the channels its run read, only those seen to be public by name", async () => {
    const { authorization } = policy();
    const { proposals, asked } = store([
      {
        ...row(SEEN),
        lookedAt: [
          { id: "C0SUPPORT", name: "support" },
          { id: "C0SECRET", name: "secret" },
          { id: "C0UNTOLD", name: "untold" },
        ],
        unpostedReason: "home_outsiders",
      },
    ]);
    const list = (
      channels?: Parameters<
        typeof createTaskProposalListService
      >[0]["channels"],
    ) =>
      createTaskProposalListService({
        authorization,
        proposals,
        ...(channels && { channels }),
      }).list(person(MEMBER), {
        routine_id: crypto.randomUUID(),
        unposted: "true",
        limit: 10,
      });
    const page = await list({
      publicChannel: async ({ channelId }) => {
        if (channelId === "C0UNTOLD") throw new Error("down");
        return channelId === "C0SUPPORT" ? { sharing: "internal" } : null;
      },
    });
    expect(asked).toMatchObject([{ unposted: true }]);
    expect(page.items).toMatchObject([
      {
        looked_at: [
          { channel_id: "C0SUPPORT", name: "support" },
          { channel_id: "C0SECRET", name: null },
          { channel_id: "C0UNTOLD", name: null },
        ],
        unposted_reason: "home_outsiders",
      },
    ]);
    // With no one to ask, none is known to be public.
    expect(JSON.stringify(await list())).not.toContain("support");
  });

  describe("the channels a run read, asked of Slack", () => {
    const routineId = crypto.randomUUID();
    function lists(answer: (channelId: string) => Promise<object | null>) {
      const { authorization } = policy();
      const { proposals } = store([
        {
          ...row(SEEN),
          lookedAt: ["C01", "C02", "C03"].map((id) => ({ id, name: `n${id}` })),
        },
      ]);
      const asked: string[] = [];
      const clock = { now: 1_000_000 };
      const service = createTaskProposalListService({
        authorization,
        proposals,
        channels: {
          publicChannel: ({ channelId }) => {
            asked.push(channelId);
            return answer(channelId);
          },
        },
        now: () => clock.now,
      });
      const names = async (query: { routine_id?: string } = {}) =>
        (
          await service.list(person(MEMBER), { ...query, limit: 10 })
        ).items[0]?.looked_at?.map(({ name }) => name);
      return { asked, clock, names };
    }
    const ONE = { routine_id: routineId };
    const isPublic = async () => ({ sharing: "internal" });

    test("a list of every routine's asks nothing and names none", async () => {
      const { asked, names } = lists(isPublic);
      for (let poll = 0; poll < 20; poll += 1) {
        expect(await names()).toEqual([null, null, null]);
      }
      expect(asked).toEqual([]);
    });

    test.each([1, 20])(
      "%d consoles reading one routine's list for ten minutes ask once a minute of each channel",
      async (consoles) => {
        const { asked, clock, names } = lists(isPublic);
        for (let poll = 0; poll < 20; poll += 1) {
          const read = await Promise.all(
            Array.from({ length: consoles }, () => names(ONE)),
          );
          expect(new Set(read.map(String))).toEqual(
            new Set(["nC01,nC02,nC03"]),
          );
          clock.now += 30_000;
        }
        expect(asked).toHaveLength(3 * 10);
      },
    );

    test("a channel made private is named no longer than a minute", async () => {
      let open = true;
      const { clock, names } = lists(async () => (open ? {} : null));
      expect(await names(ONE)).toEqual(["nC01", "nC02", "nC03"]);
      open = false;
      clock.now += 59_999;
      expect(await names(ONE)).toEqual(["nC01", "nC02", "nC03"]);
      clock.now += 1;
      expect(await names(ONE)).toEqual([null, null, null]);
    });

    test.each([
      ["agent's app", "agent"],
      ["workspace", "workspace"],
    ])(
      "a channel's answer does not serve the same channel of another %s",
      async (_, differs) => {
        const { authorization } = policy();
        const asked: { workspaceId: string; agentId: string }[] = [];
        let agentId = AGENT;
        const service = createTaskProposalListService({
          authorization,
          proposals: {
            ...store([]).proposals,
            openPage: async () => ({
              items: [
                {
                  ...row(SEEN),
                  agentId,
                  lookedAt: [{ id: "C01", name: "general" }],
                },
              ],
              nextCursor: null,
            }),
          },
          channels: {
            // Public to the first that asks alone.
            publicChannel: async (channel) =>
              asked.push(channel) === 1 ? {} : null,
          },
        });
        const nameTo = async (caller: Caller) =>
          (await service.list(caller, { ...ONE, limit: 10 })).items[0]
            ?.looked_at?.[0]?.name;
        const first = person(MEMBER);
        expect(await nameTo(first)).toBe("general");
        expect(await nameTo(first)).toBe("general");
        if (differs === "agent") agentId = crypto.randomUUID();
        expect(
          await nameTo(
            differs === "workspace"
              ? { ...first, ownerId: crypto.randomUUID() }
              : first,
          ),
        ).toBeNull();
        expect(asked).toHaveLength(2);
      },
    );

    test("a refusal is not asked past until the minute is over", async () => {
      let limited = true;
      const { asked, clock, names } = lists(async () => {
        if (limited) throw new Error("ratelimited");
        return {};
      });
      expect(await names(ONE)).toEqual([null, null, null]);
      expect(await names(ONE)).toEqual([null, null, null]);
      expect(asked).toHaveLength(3);
      limited = false;
      clock.now += 60_000;
      expect(await names(ONE)).toEqual(["nC01", "nC02", "nC03"]);
    });
  });

  test("a key is refused before anything is read, whoever made it", async () => {
    const { authorization, asked } = policy();
    const { proposals, asked: read } = store([row(SEEN)]);
    const service = createTaskProposalListService({ authorization, proposals });

    const refused = await service.list(keyMadeBy(MEMBER), { limit: 10 }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    expect(read).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("skipping an open task proposal", () => {
  test("asks the store for the caller's own skip in their workspace, judging nothing", async () => {
    const { authorization, asked } = policy();
    const { proposals, asked: written } = store([]);
    const service = createTaskProposalListService({ authorization, proposals });
    const proposalId = crypto.randomUUID() as TaskProposalId;

    await service.skip(person(MEMBER), proposalId);

    expect(written).toEqual([
      { workspaceId: WORKSPACE, userId: MEMBER, viewer: VIEWER, proposalId },
    ]);
    expect(asked).toEqual([]);
  });

  test("one the store does not find for the caller answers NOT_FOUND", async () => {
    const { authorization } = policy();
    const { proposals } = store([], null, false);
    const service = createTaskProposalListService({ authorization, proposals });

    const refused = await service
      .skip(person(MEMBER), crypto.randomUUID() as TaskProposalId)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({ code: "NOT_FOUND" });
  });

  test("a key is refused before anything is written, whoever made it", async () => {
    const { authorization } = policy();
    const { proposals, asked: written } = store([]);
    const service = createTaskProposalListService({ authorization, proposals });

    const refused = await service
      .skip(keyMadeBy(MEMBER), crypto.randomUUID() as TaskProposalId)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    expect(written).toEqual([]);
  });
});
