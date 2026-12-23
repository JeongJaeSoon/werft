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
const UNSEEN = crypto.randomUUID() as ConversationId;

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

/**
 * Allows conversation.view of SEEN alone, and agent.read of `readable`,
 * keeping what it was asked.
 */
function policy(readable?: string) {
  const asked: { request: AuthorizationRequest; record: unknown }[] = [];
  const authorization: AuthorizationPolicy = {
    authorize: async (
      request: AuthorizationRequest,
      options?: { record?: unknown },
    ) => {
      asked.push({ request, record: options?.record });
      return ((request.action === "conversation.view" &&
        request.resource.id === SEEN) ||
      (request.action === "agent.read" && request.resource.id === readable)
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code: "not_found",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision;
    },
  } as AuthorizationPolicy;
  return { authorization, asked };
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
  const proposals: Pick<TaskProposalStore, "openPage" | "skip"> = {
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
    const { authorization } = policy();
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
          withheld: false,
        },
      ],
      next_cursor: "next",
    });
    expect(asked).toEqual([
      { workspaceId: WORKSPACE, userId: MEMBER, cursor: "here", limit: 10 },
    ]);
  });

  test("narrowed to one agent, the store is asked for that agent alone", async () => {
    const { authorization } = policy();
    const { proposals, asked } = store([]);
    const service = createTaskProposalListService({ authorization, proposals });

    await service.list(person(MEMBER), { agent_id: AGENT, limit: 10 });

    expect(asked).toEqual([
      { workspaceId: WORKSPACE, userId: MEMBER, agentId: AGENT, limit: 10 },
    ]);
  });

  test("a proposal of a conversation the reader may not view keeps its agent and times alone, withheld", async () => {
    const unseen = row(UNSEEN);
    const { authorization } = policy();
    const { proposals } = store([unseen]);
    const service = createTaskProposalListService({ authorization, proposals });

    expect(await service.list(person(MEMBER), { limit: 10 })).toEqual({
      items: [
        {
          id: unseen.proposalId,
          agent_id: AGENT,
          agent_name: "Release helper",
          routine: null,
          opened_at: "2026-11-24T00:00:09.000Z",
          expires_at: "2026-11-25T00:00:09.000Z",
          title: null,
          goal: null,
          done_when: null,
          words: null,
          reason: null,
          repository_reads: null,
          slack_thread: null,
          withheld: true,
        },
      ],
      next_cursor: null,
    });
  });

  test("each conversation is judged once, on conversation.view, recording nothing", async () => {
    const { authorization, asked } = policy();
    const { proposals } = store([row(SEEN), row(UNSEEN), row(SEEN)]);
    const service = createTaskProposalListService({ authorization, proposals });

    const page = await service.list(person(MEMBER), { limit: 10 });

    expect(page.items.map((item) => item.withheld)).toEqual([
      false,
      true,
      false,
    ]);
    expect(
      asked.map(({ request, record }) => [
        request.action,
        request.resource.kind,
        request.resource.id,
        record,
      ]),
    ).toEqual([
      ["conversation.view", "conversation", SEEN, false],
      ["conversation.view", "conversation", UNSEEN, false],
    ]);
  });

  test("a look-around proposal's routine and run are named to a reader of its agent alone, whether or not what it says is withheld", async () => {
    const id = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const kept = { id, name: "advisories", runId };
    const routine = { id, name: "advisories", run_id: runId };
    const rows = [
      { ...row(SEEN), routine: kept },
      { ...row(UNSEEN), routine: kept },
    ];
    const listed = async (readable?: string) => {
      const { authorization } = policy(readable);
      const { proposals } = store(rows);
      const page = await createTaskProposalListService({
        authorization,
        proposals,
      }).list(person(MEMBER), { limit: 10 });
      return page.items.map((item) => [item.routine, item.title]);
    };
    expect(await listed(AGENT)).toEqual([
      [routine, "Bump the lodash fix"],
      [routine, null],
    ]);
    expect(await listed()).toEqual([
      [null, "Bump the lodash fix"],
      [null, null],
    ]);
  });

  test("one routine's proposals are asked for by its id", async () => {
    const { authorization } = policy();
    const { proposals, asked } = store([]);
    const service = createTaskProposalListService({ authorization, proposals });
    const routineId = crypto.randomUUID();
    await service.list(person(MEMBER), { routine_id: routineId, limit: 10 });
    expect(asked).toEqual([
      { workspaceId: WORKSPACE, userId: MEMBER, routineId, limit: 10 },
    ]);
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
      { workspaceId: WORKSPACE, userId: MEMBER, proposalId },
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
