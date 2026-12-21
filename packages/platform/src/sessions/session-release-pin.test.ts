import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type AgentGitHub,
  type AgentGitHubSettingsRow,
  type AuthorizationRequest,
  type CreateSessionRequest,
  GITHUB_FEATURES_NONE,
  listSessionsQuerySchema,
  type RepositoryCeiling,
  scopesForRole,
  sessionCredentialUnboundDetailsSchema,
  type TurnDetail,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  callerFor,
  createAuthorizationPolicy,
  noAgentAuthority,
  workspaceWideSessions,
} from "../access-control/policy.ts";
import type { CallerLimitGate } from "../access-control/ports/agent-caller-limits-store.ts";
import type { AgentContact } from "../access-control/ports/credential-binding-store.ts";
import { releaseNotRunnableReason } from "../agents/agent-service.ts";
import type { SessionCatalogView } from "../catalog/catalog.ts";
import {
  InstallationConfigUnavailableError,
  type SessionLimits,
  type Setting,
} from "../limits/installation-limits.ts";
import {
  testCatalog,
  testConnection,
  testSpecSource,
} from "../testing/catalog-fakes.ts";
import {
  attachCatalog,
  attachmentContext,
  memoryAttachmentStore,
} from "../testing/repository-attachment-fakes.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import type { SessionStartChannels } from "./ports/session-start-channels.ts";
import {
  type AcceptSessionInput,
  type AcceptSessionResult,
  inputLimitsOf,
  type SessionDetailRecord,
  type SessionRecord,
  type TurnRecord,
} from "./ports/session-unit-of-work.ts";
import { createRepositoryAttachmentService } from "./repository-attachment-service.ts";
import { createSessionForks } from "./session-forks.ts";
import { createSessionService } from "./session-service.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const MEMBER = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-00000000b0a1";
const KEY = crypto.randomUUID();
const RECEIPT = "019a0000-0000-7000-8000-00000000c0a1";

const APP = {
  url: "https://example.invalid/app.git",
  branch: "main",
  auth: { kind: "github_app" as const, registered: true as const },
};
const connection = testConnection({
  models: ["claude-sonnet-5", "claude-opus-5-5", "claude-haiku-5-5"],
});
const catalog = testCatalog({
  connections: { "conn-1": connection },
  repositories: { app: APP },
});
// The workspace ceiling every session is held to; it holds the app.
const IN_CEILING: RepositoryCeiling = {
  repository_ids: ["app", "docs", "tools"],
  github_app_repositories: "listed",
};

const KNOWN_RELEASES = ["rel-1", "rel-app", "rel-active"];

const unreached = async () => {
  throw new Error("not reached");
};

function setup(
  options: {
    unbound?: string[];
    contacts?: AgentContact[];
    /** What the acceptance finds: an earlier acceptance, or an unbind. */
    accept?:
      | "replayed"
      | "credential_unbound"
      | "unsupported"
      | "fork_extensions_changed";
    catalog?: SessionCatalogView;
    /** The runtime release rel-1's snapshot names; absent, 0.3.270. */
    releaseRuntime?: string;
    /** The agent's status; absent, active. */
    agentStatus?: "active" | "paused" | "archived";
    /** The release's approval; absent, approved. */
    approvedAt?: string | null;
    /** The agent's active release; absent, the release named. */
    activeRelease?: string | null;
    /** AGENT's active release when named by id, read at each start; absent, rel-1. */
    agentActive?: { release: string | null };
    /** The session getSession and appendMessage find. */
    session?: SessionDetailRecord;
    /** What listSessions finds. */
    listed?: SessionRecord[];
    /** What listTurns and getTurn find, by turn id. */
    turns?: TurnRecord<TurnDetail>[];
    /** Names a Slack start channel; absent, the dep is left out. */
    slackChannels?: SessionStartChannels;
    /** Idempotency keys of messages accepted earlier. */
    appendedKeys?: string[];
    /** The release's GitHub settings. */
    github?: AgentGitHub;
    /** The agent's own settings row. */
    agentSettings?: AgentGitHubSettingsRow;
    /** Absent: IN_CEILING. */
    repositoryCeiling?: RepositoryCeiling | null;
    /** Whether a listed image may launch; absent, the dep is left out. */
    launchable?: () => boolean;
    /** Absent: a 1000 USD budget with no token limit. */
    limits?: Setting<SessionLimits>;
    /** Whether the caller administers the agent; absent, not. */
    agentAdmin?: boolean;
    /** Where the caller comes from; absent, the console. */
    surface?: "web" | "api";
    /** The private channels the policy finds the caller a member of. */
    privateChannels?: { conversationIds: string[]; pending: boolean };
    /** Who started the session, which then names AGENT's; absent, unread. */
    origin?: string | null;
    /** The session was started by this API key, whose id is KEY. */
    originKey?: boolean;
    /** The caller is this kind of API key, with KEY's id; absent, MEMBER's cookie. */
    callerKey?: "personal" | "agent" | "operator";
    /** An operator key may belong to no workspace. */
    keyWorkspace?: null;
  } = {},
) {
  const viewers: (SessionViewer | undefined)[] = [];
  const accepted: AcceptSessionInput[] = [];
  const appended: string[] = [];
  const asked: AuthorizationRequest[] = [];
  const limitsAsked: Parameters<CallerLimitGate["startRefusal"]>[0][] = [];
  // The actions asked with record: false, kept out of the audit log.
  const unrecorded: string[] = [];
  const policy = createAuthorizationPolicy({
    // A personal key's row names the person who made it, an agent key's the
    // agent it is bound to.
    ...(options.callerKey && {
      identity: {
        reread: async (subject) => ({
          status: "ok" as const,
          principal: subject.principal,
          ...(options.callerKey === "personal"
            ? { keyCreator: { userId: MEMBER, role: "member" as const } }
            : options.callerKey === "agent"
              ? { keyAgentId: AGENT }
              : {}),
        }),
      },
    }),
    // The caller is on the agent's managing team.
    agents: {
      ...noAgentAuthority,
      ...(options.origin !== undefined && {
        agentOf: async (workspaceId, resource) =>
          resource.kind === "session"
            ? AGENT
            : noAgentAuthority.agentOf(workspaceId, resource),
      }),
      isInside: async () => true,
      isAdmin: async () => options.agentAdmin ?? false,
    },
    credentials: { unboundRefs: async () => options.unbound ?? [] },
    ...(options.origin !== undefined && {
      sessions: {
        ...workspaceWideSessions,
        originOf: async () => ({
          creatorUserId: options.origin ?? null,
          creatorApiKeyId: options.originKey ? KEY : null,
        }),
      },
    }),
  });
  const service = createSessionService({
    place: { observe: async () => {} },
    authorization: {
      authorize: (request, authorizeOptions) => {
        asked.push(request);
        if (authorizeOptions?.record === false) unrecorded.push(request.action);
        return policy.authorize(request, authorizeOptions);
      },
      ...(options.privateChannels && {
        privateChannelsOf: async () =>
          options.privateChannels ?? { conversationIds: [], pending: false },
      }),
    },
    catalog: options.catalog ?? catalog,
    callerLimits: {
      startRefusal: async (input) => {
        limitsAsked.push(input);
        return null;
      },
    },
    releases: {
      agentGitHubSettings: async () => options.agentSettings ?? null,
      repositoryCeiling: async () =>
        options.repositoryCeiling === undefined
          ? IN_CEILING
          : options.repositoryCeiling,
      notRunnableReason: (workspaceId, release) =>
        releaseNotRunnableReason(
          { agentStatus: async () => options.agentStatus ?? "active" },
          workspaceId,
          release,
        ),
      activeReleaseOf: async (_workspaceId, releaseId) =>
        KNOWN_RELEASES.includes(releaseId)
          ? options.activeRelease === undefined
            ? releaseId
            : options.activeRelease
          : null,
      activeReleaseOfAgent: async (_workspaceId, agentId) =>
        agentId === AGENT
          ? options.agentActive === undefined
            ? "rel-1"
            : options.agentActive.release
          : null,
      async resolveRelease(_workspaceId, releaseId) {
        if (!KNOWN_RELEASES.includes(releaseId)) {
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        }
        return {
          id: releaseId,
          agent_id: AGENT,
          // The active one was approved when it was activated.
          approved_at:
            options.approvedAt === undefined || releaseId === "rel-active"
              ? "2026-01-01T00:00:00.000Z"
              : options.approvedAt,
          connection_id: "conn-1",
          repository_id: releaseId === "rel-app" ? "app" : null,
          runtime_config_snapshot: {
            model: "claude-opus-5-5",
            runtime: {
              kind: "claude_agent_sdk",
              version: options.releaseRuntime ?? "0.3.270",
            },
          },
          effective_tools: { tools: ["Read"], mcp: [] },
          policy_pins:
            options.github === undefined ? {} : { github: options.github },
        };
      },
    },
    inputs: {
      async acceptInputAtomic(
        input: AcceptSessionInput,
      ): Promise<AcceptSessionResult> {
        // Like the database, a new input reads the limits; a replay does not.
        if (options.accept !== "replayed") inputLimitsOf(input.limits);
        accepted.push(input);
        // Like the database, after it finds no earlier acceptance of the key.
        if (input.notRunnableReason && options.accept !== "replayed") {
          return { outcome: "not_runnable", reason: input.notRunnableReason };
        }
        if (
          options.accept === "credential_unbound" ||
          (input.credentialsUnbound && options.accept !== "replayed")
        ) {
          return { outcome: "credential_unbound", receiptId: RECEIPT };
        }
        if (options.accept === "fork_extensions_changed") {
          return { outcome: options.accept };
        }
        return {
          outcome: options.accept ?? "accepted",
          response: {
            session_id: "019a0000-0000-7000-8000-00000000e0a1",
            turn_id: "1",
            receipt_id: "019a0000-0000-7000-8000-00000000c0a1",
            receipt_status: "accepted",
            status: "queued",
          },
        };
      },
      async appendInputAtomic(input) {
        const replay = options.appendedKeys?.includes(input.idempotencyKey);
        if (!replay) inputLimitsOf(input.limits);
        if (!replay) appended.push(input.message);
        return {
          outcome: replay ? "replayed" : "accepted",
          response: {
            turn_id: "2",
            receipt_id: RECEIPT,
            receipt_status: "accepted",
          },
        };
      },
    },
    controls: {
      terminateAtomic: unreached,
      pauseAtomic: unreached,
      closeAtomic: unreached,
      decideRecoveryAtomic: unreached,
      resumeAtomic: unreached,
      renameAtomic: unreached,
    },
    credentials: {
      contacts: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE && agentId === AGENT
          ? (options.contacts ?? [])
          : [],
    },
    reader: {
      listSessions: async () => ({
        items: options.listed ?? [],
        next_cursor: null,
      }),
      countSessions: unreached,
      getSession: async (_ownerId, _sessionId, viewer) => {
        viewers.push(viewer);
        return options.session ?? null;
      },
      listTurns: async () => ({
        items: options.turns ?? [],
        next_cursor: null,
      }),
      getTurn: async (_ownerId, _sessionId, turnId) =>
        options.turns?.find((turn) => turn.turn_id === turnId) ?? null,
      getReceipt: unreached,
      hiddenAgentRefs: unreached,
      readEvents: unreached,
    },
    ...(options.launchable === undefined
      ? {}
      : { launchable: options.launchable }),
    ...(options.slackChannels === undefined
      ? {}
      : { slackChannels: options.slackChannels }),
    limits: options.limits ?? {
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
  });
  const caller = callerFor(
    options.callerKey
      ? {
          kind: "api_key",
          id: KEY,
          owner_id: WORKSPACE,
          workspace_id: options.keyWorkspace === null ? null : WORKSPACE,
          scopes: [...scopesForRole("member")],
        }
      : {
          kind: "user",
          id: MEMBER,
          workspace_id: WORKSPACE,
          role: "member",
          scopes: [...scopesForRole("member")],
        },
    { kind: options.surface ?? (options.callerKey ? "api" : "web") },
    "r",
    options.callerKey === "personal"
      ? { creatorId: MEMBER, kind: "personal" }
      : options.callerKey === "agent"
        ? { creatorId: null, agentId: AGENT, kind: "agent" }
        : options.callerKey === "operator"
          ? { creatorId: null, kind: "operator" }
          : undefined,
  );
  return {
    service,
    caller,
    viewers,
    accepted,
    appended,
    asked,
    unrecorded,
    limitsAsked,
  };
}

const body = { agent_release_id: "rel-1", repository_id: "app", message: "hi" };

describe("a session pinned to an agent release", () => {
  test("is authorized as that agent's and stores the pin", async () => {
    const { service, caller, accepted, asked } = setup();
    await service.createSession(caller, {
      idempotencyKey: "k",
      body,
    });
    expect(asked[0]?.resource).toMatchObject({
      id: null,
      agent_id: AGENT,
      release_id: "rel-1",
    });
    expect(accepted[0]?.agentReleaseId).toBe("rel-1");
  });

  test("a start by agent_id runs the agent's active release as it is at that start", async () => {
    const agentActive = { release: "rel-1" as string | null };
    const s = setup({ agentActive });
    const start = () =>
      s.service.createSession(s.caller, {
        idempotencyKey: crypto.randomUUID(),
        body: { agent_id: AGENT, message: "hi" },
      });
    await start();
    // A save makes a new release and activates it.
    agentActive.release = "rel-active";
    await start();
    expect(s.accepted.map((input) => input.agentReleaseId)).toEqual([
      "rel-1",
      "rel-active",
    ]);
  });

  test("a start by agent_id of an agent with no active release, or not in the workspace, is 404 and accepts nothing", async () => {
    const s = setup({ agentActive: { release: null } });
    for (const agentId of [AGENT, crypto.randomUUID()]) {
      await expect(
        s.service.createSession(s.caller, {
          idempotencyKey: crypto.randomUUID(),
          body: { agent_id: agentId, message: "hi" },
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(s.accepted).toEqual([]);
  });

  test("limits that cannot be read refuse a new session; a detail leaves only its budget line out", async () => {
    const blocked = async (): Promise<SessionLimits> => {
      throw new InstallationConfigUnavailableError("session_cost_limit_usd");
    };
    const s = setup({
      limits: blocked,
      session: { ...sessionOn(), spent_usd: 2_000 },
    });
    await expect(
      s.service.createSession(s.caller, { idempotencyKey: "k", body }),
    ).rejects.toBeInstanceOf(InstallationConfigUnavailableError);
    expect(s.accepted).toEqual([]);
    expect(
      (await s.service.getSession(s.caller, SESSION)).attention,
    ).toBeNull();

    const down = setup({
      limits: async () => {
        throw new Error("connection reset");
      },
      session: sessionOn(),
    });
    await expect(down.service.getSession(down.caller, SESSION)).rejects.toThrow(
      "connection reset",
    );
  });

  test("a detail reads other sessions, its forks, with the private channels the policy found its caller a member of, and says while some are still being confirmed", async () => {
    const channel = crypto.randomUUID();
    const confirming = setup({
      session: sessionOn(),
      privateChannels: { conversationIds: [channel], pending: true },
    });
    const detail = await confirming.service.getSession(
      confirming.caller,
      SESSION,
    );
    expect(confirming.viewers).toEqual([
      {
        userId: MEMBER,
        apiKeyId: null,
        keyAgentId: null,
        privateChannels: [channel],
      },
    ]);
    expect(detail.private_channels_pending).toBe(true);

    const confirmed = setup({
      session: sessionOn(),
      privateChannels: { conversationIds: [], pending: false },
    });
    expect(
      Object.hasOwn(
        await confirmed.service.getSession(confirmed.caller, SESSION),
        "private_channels_pending",
      ),
    ).toBe(false);
  });

  test("a detail says whether its reader may read the refused destinations and the reached addresses, without a record", async () => {
    const session = {
      ...sessionOn(),
      agent: {
        id: AGENT,
        name: "Reviewer",
        release_version_no: 1,
        release_label: null,
        release_is_active: true,
        release_unapplied_reason: null,
        archived: false,
      },
    };
    const member = setup({ session });
    const memberDetail = await member.service.getSession(
      member.caller,
      SESSION,
    );
    expect(memberDetail.egress_denials_readable).toBe(false);
    expect(memberDetail.egress_accesses_readable).toBe(false);
    const admin = setup({ session, agentAdmin: true });
    const adminDetail = await admin.service.getSession(admin.caller, SESSION);
    expect(adminDetail.egress_denials_readable).toBe(true);
    expect(adminDetail.egress_accesses_readable).toBe(true);
    expect(admin.unrecorded).toEqual([
      "egress_denial.read",
      "egress_access.read",
      "session.rename",
    ]);
  });

  test("a detail says whether its reader may rename the session, by the rule the rename is judged by, without a record", async () => {
    const renamable = async (
      options: Parameters<typeof setup>[0],
    ): Promise<boolean | undefined> => {
      const s = setup({ session: sessionOn(), ...options });
      return (await s.service.getSession(s.caller, SESSION)).renamable;
    };
    const someoneElse = crypto.randomUUID();

    expect(await renamable({ origin: someoneElse })).toBe(false);
    expect(await renamable({ origin: someoneElse, agentAdmin: true })).toBe(
      true,
    );
    expect(await renamable({ origin: MEMBER })).toBe(true);
  });

  // The rename route takes a cookie session only, so no key may rename.
  const renamableBy = async (
    options: Parameters<typeof setup>[0],
  ): Promise<boolean | undefined> => {
    const s = setup({ session: sessionOn(), ...options });
    return (await s.service.getSession(s.caller, SESSION)).renamable;
  };

  test("a detail read with the key that started the session says it is not renamable, whatever kind of key it is", async () => {
    expect(
      await renamableBy({
        origin: MEMBER,
        originKey: true,
        callerKey: "personal",
      }),
    ).toBe(false);
    expect(
      await renamableBy({ origin: null, originKey: true, callerKey: "agent" }),
    ).toBe(false);
    // An operator key, which may belong to no workspace, is a key as well.
    expect(
      await renamableBy({
        origin: null,
        originKey: true,
        callerKey: "operator",
      }),
    ).toBe(false);
    expect(
      await renamableBy({
        origin: null,
        originKey: true,
        callerKey: "operator",
        keyWorkspace: null,
      }),
    ).toBe(false);
    // Nor does that change for a key whose person administers the agent.
    expect(
      await renamableBy({
        origin: MEMBER,
        originKey: true,
        callerKey: "personal",
        agentAdmin: true,
      }),
    ).toBe(false);
  });

  test("a detail read with the personal key of the person who started the session says it is not renamable, while their cookie says it is", async () => {
    expect(await renamableBy({ origin: MEMBER, callerKey: "personal" })).toBe(
      false,
    );
    expect(await renamableBy({ origin: MEMBER })).toBe(true);
  });

  test("limits that cannot be read still answer a replay of an input already taken", async () => {
    const blocked = async (): Promise<SessionLimits> => {
      throw new InstallationConfigUnavailableError("storage_limit_bytes");
    };
    const started = setup({ limits: blocked, accept: "replayed" });
    const replayed = await started.service.createSession(started.caller, {
      idempotencyKey: "k",
      body,
    });
    expect(replayed.turn_id).toBe("1");

    const sent = setup({
      limits: blocked,
      session: sessionOn(),
      appendedKeys: ["m"],
    });
    const again = await sent.service.appendMessage(sent.caller, SESSION, {
      idempotencyKey: "m",
      body: { message: "again", mode: "enqueue" },
    });
    expect(again.turn_id).toBe("2");
    await expect(
      sent.service.appendMessage(sent.caller, SESSION, {
        idempotencyKey: "new",
        body: { message: "new", mode: "enqueue" },
      }),
    ).rejects.toBeInstanceOf(InstallationConfigUnavailableError);
    expect(sent.appended).toEqual([]);
  });

  test("a repository outside the release's GitHub repositories is refused as repository_not_allowed before acceptance", async () => {
    const github: AgentGitHub = {
      repositories: ["other"],
      features: GITHUB_FEATURES_NONE,
      actions_allow: [],
    };
    const refused = setup({ github });
    const error = await refused.service
      .createSession(refused.caller, {
        idempotencyKey: "k",
        body,
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionServiceError);
    expect(error).toMatchObject({
      code: "GITHUB_REFUSED",
      details: { reason_code: "repository_not_allowed", receipt_id: null },
    });
    expect(refused.accepted).toEqual([]);

    const allowed = setup({ github: { ...github, repositories: ["app"] } });
    await allowed.service.createSession(allowed.caller, {
      idempotencyKey: "k",
      body,
    });
    expect(allowed.accepted[0]?.repository).toMatchObject({ id: "app" });
  });

  describe("attached repositories", () => {
    const attaching = testCatalog({
      connections: catalog.connections,
      repositories: {
        app: APP,
        docs: {
          url: "https://example.invalid/docs.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
        tools: {
          url: "https://example.invalid/tools.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
        elsewhere: {
          url: "https://example.invalid/elsewhere.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    });
    const github: AgentGitHub = {
      repositories: ["app", "docs", "tools", "elsewhere"],
      features: GITHUB_FEATURES_NONE,
      actions_allow: [],
    };
    type Options = Omit<NonNullable<Parameters<typeof setup>[0]>, "github"> & {
      /** Null: a release without GitHub settings. */
      github?: AgentGitHub | null;
    };
    const create = (
      { github: settings = github, ...options }: Options,
      sent: Record<string, unknown>,
    ) => {
      const target = setup({
        catalog: attaching,
        ...options,
        ...(settings === null ? {} : { github: settings }),
      });
      // An undefined value in `sent` leaves the key out.
      const merged = JSON.parse(
        JSON.stringify({ ...body, ...sent }),
      ) as CreateSessionRequest;
      return {
        ...target,
        result: target.service
          .createSession(target.caller, {
            idempotencyKey: "k",
            body: merged,
          })
          .catch((caught: unknown) => caught),
      };
    };

    test("are stored as sent, and as none when not sent", async () => {
      const listed = create({}, { attached_repository_ids: ["docs"] });
      await listed.result;
      expect(listed.accepted[0]?.attachedRepositoryIds).toEqual(["docs"]);
      const empty = create({}, { attached_repository_ids: [] });
      await empty.result;
      expect(empty.accepted[0]?.attachedRepositoryIds).toEqual([]);
      const omitted = create({}, {});
      await omitted.result;
      expect(omitted.accepted[0]?.attachedRepositoryIds).toEqual([]);
      const repositoryless = create({}, { repository_id: undefined });
      await repositoryless.result;
      expect(repositoryless.accepted[0]?.attachedRepositoryIds).toEqual([]);
    });

    test("not sent, the session's agent attaches a repository for real; a null list from before has the release's whole list already", async () => {
      const omitted = create({}, {});
      await omitted.result;
      const stored = omitted.accepted[0]?.attachedRepositoryIds ?? null;
      for (const [attached, expected] of [
        [stored, { status: "pending", already_attached: false }],
        [null, { status: "attached", already_attached: true }],
      ] as const) {
        const store = memoryAttachmentStore(undefined, attached);
        const attachments = createRepositoryAttachmentService({
          store,
          context: {
            context: async () =>
              attachmentContext({ attachedRepositoryIds: store.attached() }),
          },
          catalog: attachCatalog,
        });
        const outcome = await attachments.attach({
          sessionId: "11111111-1111-4111-8111-111111111111",
          attemptId: "att_1",
          actor: {
            principal: { kind: "user", id: MEMBER },
            actor_user_id: MEMBER,
            agent_id: AGENT,
          },
          requestId: crypto.randomUUID(),
          repositoryId: "docs",
        });
        expect(outcome).toMatchObject(expected);
        expect(store.attached()).toEqual(attached === null ? null : ["docs"]);
        expect(store.receipts).toHaveLength(attached === null ? 0 : 1);
      }
    });

    test("are stored for a session started without a repository", async () => {
      const started = create(
        {},
        { repository_id: undefined, attached_repository_ids: ["docs"] },
      );
      expect(await started.result).not.toBeInstanceOf(Error);
      expect(started.accepted[0]?.repository).toBe("none");
      expect(started.accepted[0]?.attachedRepositoryIds).toEqual(["docs"]);
    });

    test("are refused as repository_not_allowed off the release's list or the ceiling, or as the session's own", async () => {
      const cases: Array<[Options, Record<string, unknown>]> = [
        // The release does not list it.
        [
          { github: { ...github, repositories: ["app", "docs"] } },
          { attached_repository_ids: ["docs", "tools"] },
        ],
        // A release without GitHub settings lists none.
        [{ github: null }, { attached_repository_ids: ["docs"] }],
        // The workspace ceiling does not hold it.
        [{}, { attached_repository_ids: ["elsewhere"] }],
        // No workspace ceiling holds none.
        [{ repositoryCeiling: null }, { attached_repository_ids: ["docs"] }],
        // Not in the catalog.
        [
          { github: { ...github, repositories: ["app", "missing"] } },
          { attached_repository_ids: ["missing"] },
        ],
        // The session's own repository.
        [{}, { attached_repository_ids: ["app"] }],
        // Without a repository, still the release's list.
        [
          { github: { ...github, repositories: ["docs"] } },
          { repository_id: undefined, attached_repository_ids: ["tools"] },
        ],
      ];
      for (const [options, sent] of cases) {
        const target = create(options, sent);
        expect(await target.result).toMatchObject({
          code: "GITHUB_REFUSED",
          details: { reason_code: "repository_not_allowed", receipt_id: null },
        });
        expect(target.accepted).toEqual([]);
      }
    });
  });

  test("runs the card's model unless the request names another the connection offers", async () => {
    const { service, caller, accepted } = setup();
    const create = (extra: object) =>
      service.createSession(caller, {
        idempotencyKey: "k",
        body: { ...body, agent_release_id: "rel-1", ...extra },
      });
    await create({});
    expect(accepted[0]?.model).toBe("claude-opus-5-5");
    await create({ model: "claude-haiku-5-5" });
    expect(accepted[1]?.model).toBe("claude-haiku-5-5");
    await create({ model: "claude-fable-5-1" });
    expect(accepted[2]).toMatchObject({ repository: null });
    expect(accepted[2]?.model).toBeUndefined();
  });

  test("is accepted as unbilled by its own model's word: the one model the connection sets to none, not the others", async () => {
    const { service, caller, accepted } = setup({
      catalog: testCatalog({
        connections: {
          "conn-1": testConnection({
            models: ["claude-opus-5-5", "claude-haiku-5-5"],
            billingOverrides: { "claude-haiku-5-5": "none" },
          }),
        },
        repositories: { app: APP },
      }),
    });
    for (const model of ["claude-haiku-5-5", "claude-opus-5-5"]) {
      await service.createSession(caller, {
        idempotencyKey: `k-${model}`,
        body: { ...body, model },
      });
    }
    expect(accepted.map(({ model, unmetered }) => [model, unmetered])).toEqual([
      ["claude-haiku-5-5", true],
      ["claude-opus-5-5", false],
    ]);
  });

  test("a new session says which model left the list, whether the request or the release named it", async () => {
    // The connection no longer offers claude-opus-5-5, the release's model.
    const narrowed = testCatalog({
      connections: {
        "conn-1": testConnection({ models: ["claude-haiku-5-5"] }),
      },
      repositories: { app: APP },
    });
    const refused = async (extra: object) => {
      const { service, caller } = setup({
        accept: "unsupported",
        catalog: narrowed,
      });
      return service
        .createSession(caller, {
          idempotencyKey: "k",
          body: { ...body, agent_release_id: "rel-1", ...extra },
        })
        .catch((error: unknown) => error);
    };
    expect(await refused({})).toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message: expect.stringContaining("claude-opus-5-5"),
    });
    expect(await refused({ model: "claude-fable-5-1" })).toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message: expect.stringContaining("claude-fable-5-1"),
    });
  });

  describe("a model the connection dropped, with a newer one still listed", () => {
    const listing = (models: string[]) =>
      testCatalog({
        connections: { "conn-1": testConnection({ models }) },
        repositories: { app: APP },
      });

    test("a new session on the release is refused, naming the model: nothing starts it on the newer one", async () => {
      const { service, caller, accepted } = setup({
        accept: "unsupported",
        catalog: listing(["claude-opus-5-6"]),
      });
      const error = await service
        .createSession(caller, { idempotencyKey: "k", body })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({
        code: "UNSUPPORTED_CAPABILITY",
        message: expect.stringContaining("claude-opus-5-5"),
      });
      expect(accepted[0]?.model).toBeUndefined();
    });

    test("a waiting session shows attention naming the model, and none once the model is listed again", async () => {
      const row = {
        ...sessionOn(),
        model: "claude-opus-5-5",
        spec: testSpecSource({ model: "claude-opus-5-5" }),
      };
      const stopped = setup({
        catalog: listing(["claude-opus-5-6"]),
        session: row,
      });
      expect(
        (await stopped.service.getSession(stopped.caller, SESSION)).attention,
      ).toMatchObject({
        code: "CATALOG_MISMATCH",
        reason: expect.stringContaining("claude-opus-5-5"),
      });
      const listed = setup({
        catalog: listing(["claude-opus-5-6", "claude-opus-5-5"]),
        session: row,
      });
      expect(
        (await listed.service.getSession(listed.caller, SESSION)).attention,
      ).toBe(null);
    });
  });

  test("a session waiting for a launch with every listed image retracted says no worker image may take it", async () => {
    const attentionOf = async (
      launchable: boolean | undefined,
      session: Partial<SessionDetailRecord> = {},
    ) => {
      const s = setup({
        ...(launchable === undefined ? {} : { launchable: () => launchable }),
        session: { ...sessionOn(), ...session },
      });
      return (await s.service.getSession(s.caller, SESSION)).attention;
    };
    const waiting = {
      code: "NO_WORKER_IMAGE",
      reason: "runtime_retired",
    } as const;
    expect(await attentionOf(false)).toEqual(waiting);
    expect(await attentionOf(false, { admission_state: "resuming" })).toEqual(
      waiting,
    );
    expect(await attentionOf(true)).toBeNull();
    expect(await attentionOf(undefined)).toBeNull();
    // Released: the detail still shows the last attempt's execution.
    expect(
      await attentionOf(false, {
        execution: {
          backend: "local_docker",
          state: "suspended",
          observed_at: null,
        },
      }),
    ).toEqual(waiting);
    // Not waiting for a launch: paused, closed, or a worker already named.
    expect(await attentionOf(false, { admission_state: "paused" })).toBeNull();
    expect(await attentionOf(false, { admission_state: "closed" })).toBeNull();
    expect(
      await attentionOf(false, {
        holds_execution: true,
        execution: {
          backend: "local_docker",
          state: "pending",
          observed_at: null,
        },
      }),
    ).toBeNull();
    // Judged on every read: listing an unretracted image clears it.
    let launchable = false;
    const s = setup({ launchable: () => launchable, session: sessionOn() });
    expect((await s.service.getSession(s.caller, SESSION)).attention).toEqual(
      waiting,
    );
    launchable = true;
    expect(
      (await s.service.getSession(s.caller, SESSION)).attention,
    ).toBeNull();
    // Before the budget: raising the budget would launch nothing either.
    expect(await attentionOf(true, { spent_usd: 2_000 })).toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
    expect(await attentionOf(false, { spent_usd: 2_000 })).toEqual(waiting);
    // What the store says, and a catalog the session no longer fits, come first.
    expect(
      await attentionOf(false, {
        attention: {
          code: "RESTORE_FAILED",
          reason: "runtime_retired",
          failures: 1,
          retry_at: null,
        },
      }),
    ).toMatchObject({ code: "RESTORE_FAILED" });
    expect(await attentionOf(false, { spec: null })).toMatchObject({
      code: "CATALOG_MISMATCH",
    });
  });

  test("a budget account's refusal is attention below the session's own limit", async () => {
    const attentionOf = async (session: Partial<SessionDetailRecord>) => {
      const s = setup({ session: { ...sessionOn(), ...session } });
      return (await s.service.getSession(s.caller, SESSION)).attention;
    };
    const spentTo = (owner: "user" | "team" | "agent") => ({
      owner,
      reserveCostUsd: null,
    });
    expect(
      await attentionOf({ budget_account_refused: spentTo("team") }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason: "The agent team's monthly budget account refused a model call",
      budget_owner: "team",
    });
    expect(
      await attentionOf({ budget_account_refused: spentTo("user") }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason: "The requester's monthly budget account refused a model call",
      budget_owner: "user",
    });
    expect(
      await attentionOf({ budget_account_refused: spentTo("agent") }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason: "The agent's monthly budget account refused a model call",
      budget_owner: "agent",
    });
    // Only the call's reserve took the account over its line: its cost too.
    expect(
      await attentionOf({
        budget_account_refused: { owner: "team", reserveCostUsd: 2.8672 },
      }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason:
        "The agent team's monthly budget account refused a model call: the call's highest expected cost goes past what is left of it",
      budget_owner: "team",
      budget_reserve_cost_usd: "2.867200",
    });
    // The budget time zone its month lifts in, as the refusal kept it.
    expect(
      await attentionOf({
        budget_account_refused: {
          owner: "user",
          reserveCostUsd: null,
          timeZone: "Asia/Seoul",
        },
      }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason: "The requester's monthly budget account refused a model call",
      budget_owner: "user",
      budget_time_zone: "Asia/Seoul",
    });
    // And the day it lifts on there.
    expect(
      await attentionOf({
        budget_account_refused: {
          owner: "team",
          reserveCostUsd: null,
          timeZone: "UTC",
          liftsOn: "2027-02-01",
        },
      }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason: "The agent team's monthly budget account refused a model call",
      budget_owner: "team",
      budget_time_zone: "UTC",
      budget_lifts_on: "2027-02-01",
    });
    // The session's own limit keeps its words and says nothing of an account.
    const spent = await attentionOf({
      budget_account_refused: spentTo("user"),
      spent_usd: 2_000,
    });
    expect(spent).toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(spent).not.toHaveProperty("budget_owner");
    expect(spent?.code === "BUDGET_EXCEEDED" && spent.reason).toStartWith(
      "The session has reached its",
    );
  });

  test("a call its own limit refused at its open is attention, naming the limit, below an account's refusal", async () => {
    const attentionOf = async (session: Partial<SessionDetailRecord>) => {
      const s = setup({ session: { ...sessionOn(), ...session } });
      return (await s.service.getSession(s.caller, SESSION)).attention;
    };
    expect(
      await attentionOf({ session_limit_refused: "unknown_price_tokens" }),
    ).toEqual({
      code: "BUDGET_EXCEEDED",
      reason:
        "The call's model has no known price, or an earlier call of the session had a cost that could not be counted, so a model call was refused",
      session_limit: "unknown_price_tokens",
    });
    expect(await attentionOf({ session_limit_refused: "spend" })).toEqual({
      code: "BUDGET_EXCEEDED",
      reason:
        "With a model call's expected usage the session would pass its cost or token limit, so the call was refused",
      session_limit: "spend",
    });
    const both = await attentionOf({
      budget_account_refused: { owner: "team", reserveCostUsd: null },
      session_limit_refused: "spend",
    });
    expect(both).toMatchObject({ budget_owner: "team" });
    expect(both).not.toHaveProperty("session_limit");
  });

  test("a session whose version string only an image of another engine ships says the images no longer ship its runtime", async () => {
    const spec = testSpecSource();
    const { kind, version } = spec.runtime;
    const otherEngine = setup({
      catalog: {
        ...catalog,
        runtime_versions: {
          accepted: [{ kind: "codex_app_server", engine: "codex", version }],
        },
      },
      session: { ...sessionOn(), spec },
    });
    expect(
      (await otherEngine.service.getSession(otherEngine.caller, SESSION))
        .attention,
    ).toMatchObject({
      code: "CATALOG_MISMATCH",
      reason: expect.stringContaining(
        `${kind} ${version}, which the worker images no longer ship`,
      ),
    });
    const sameEngine = setup({
      catalog: {
        ...catalog,
        runtime_versions: { accepted: [{ kind, engine: "claude", version }] },
      },
      session: { ...sessionOn(), spec },
    });
    expect(
      (await sameEngine.service.getSession(sameEngine.caller, SESSION))
        .attention,
    ).toBeNull();
  });

  test("a release on a runtime the worker images no longer accept takes no new session", async () => {
    const stale = setup({
      accept: "unsupported",
      catalog: {
        ...catalog,
        runtime_versions: {
          accepted: [
            { kind: "claude_agent_sdk", engine: "claude", version: "0.3.280" },
            { kind: "claude_agent_sdk", engine: "claude", version: "2.1.280" },
          ],
        },
      },
    });
    await expect(
      stale.service.createSession(stale.caller, { idempotencyKey: "k", body }),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message: expect.stringContaining(
        "claude_agent_sdk 0.3.270, which the current worker images do not ship",
      ),
    });
    expect(stale.accepted[0]).toMatchObject({ repository: null });
    expect(stale.accepted[0]?.model).toBeUndefined();

    // The release's version string, shipped by an image of another engine.
    const otherEngine = setup({
      accept: "unsupported",
      catalog: {
        ...catalog,
        runtime_versions: {
          accepted: [
            { kind: "codex_app_server", engine: "codex", version: "0.3.270" },
          ],
        },
      },
    });
    await expect(
      otherEngine.service.createSession(otherEngine.caller, {
        idempotencyKey: "k",
        body,
      }),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message: expect.stringContaining(
        "claude_agent_sdk 0.3.270, which the current worker images do not ship",
      ),
    });

    const current = setup({
      catalog: {
        ...catalog,
        runtime_versions: {
          accepted: [
            { kind: "claude_agent_sdk", engine: "claude", version: "0.3.270" },
            { kind: "claude_agent_sdk", engine: "claude", version: "2.1.270" },
          ],
        },
      },
    });
    await current.service.createSession(current.caller, {
      idempotencyKey: "k",
      body,
    });
    expect(current.accepted[0]?.repository).toMatchObject({ id: "app" });
  });

  test("with only the release named, runs on its connection and its repository", async () => {
    const { service, caller, accepted } = setup();
    await service.createSession(caller, {
      idempotencyKey: "k",
      body: { agent_release_id: "rel-app", message: "hi" },
    });
    expect(accepted[0]).toMatchObject({
      agentReleaseId: "rel-app",
      repository: {
        id: "app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
    });
    // A release without a repository runs without one.
    await service.createSession(caller, {
      idempotencyKey: "k2",
      body: { agent_release_id: "rel-1", message: "hi" },
    });
    expect(accepted[1]).toMatchObject({ repository: "none" });
  });

  test.each(["paused", "archived"] as const)(
    "refuses a %s agent with agent_inactive",
    async (agentStatus) => {
      const { service, caller, accepted } = setup({ agentStatus });
      const error = await service
        .createSession(caller, {
          idempotencyKey: "k",
          body,
        })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({
        code: "AGENT_NOT_RUNNABLE",
        details: { reason_code: "agent_inactive", agent_id: AGENT },
      });
      expect(accepted[0]?.notRunnableReason).toBe("agent_inactive");
    },
  );

  test("a retry of a session made before the agent was paused gets its first answer", async () => {
    const { service, caller } = setup({
      agentStatus: "paused",
      accept: "replayed",
    });
    const created = await service.createSession(caller, {
      idempotencyKey: "k",
      body,
    });
    expect(created.session_id).toBe("019a0000-0000-7000-8000-00000000e0a1");
  });

  test("a preview by the agent's admin runs a release never approved, alone", async () => {
    const { service, caller, accepted } = setup({
      approvedAt: null,
      agentAdmin: true,
    });
    await service.createSession(caller, {
      idempotencyKey: "k",
      body: { ...body, preview: true },
    });
    expect(accepted[0]?.notRunnableReason).toBeUndefined();
    expect(accepted[0]?.preview).toBe(true);
    expect(accepted[0]?.shareScope).toBe("private");
  });

  test("a preview from inside the agent but not its admin is 403 role, before the acceptance", async () => {
    const { service, caller, accepted } = setup({ approvedAt: null });
    const error = await service
      .createSession(caller, {
        idempotencyKey: "k",
        body: { ...body, preview: true },
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    expect(accepted).toEqual([]);
  });

  test("a preview from anything but the console is 400", async () => {
    const { service, caller, accepted } = setup({
      agentAdmin: true,
      surface: "api",
    });
    const error = await service
      .createSession(caller, {
        idempotencyKey: "k",
        body: { ...body, preview: true },
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "BAD_REQUEST",
      details: { reason_code: "preview_web_only" },
    });
    expect(accepted).toEqual([]);
  });

  test("refuses a release that was never approved with release_unapproved", async () => {
    const { service, caller, accepted } = setup({
      approvedAt: null,
      activeRelease: null,
    });
    const error = await service
      .createSession(caller, {
        idempotencyKey: "k",
        body,
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "AGENT_NOT_RUNNABLE",
      details: { reason_code: "release_unapproved", release_id: "rel-1" },
    });
    expect(accepted[0]?.notRunnableReason).toBe("release_unapproved");
  });

  test("an older release id starts the session on the agent's active release", async () => {
    const { service, caller, accepted, asked, limitsAsked } = setup({
      activeRelease: "rel-active",
    });
    await service.createSession(caller, {
      idempotencyKey: "k",
      body,
    });
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.agentReleaseId).toBe("rel-active");
    expect(accepted[0]?.notRunnableReason).toBeUndefined();
    // Credentials and caller limits are judged on the release that runs.
    expect(
      asked
        .filter((request) => request.action === "session.submit")
        .map((request) => request.resource.release_id),
    ).toEqual(["rel-active"]);
    expect(limitsAsked.map((input) => input.releaseId)).toEqual(["rel-active"]);
  });

  test("a release id never approved starts on the agent's active release", async () => {
    const { service, caller, accepted } = setup({
      approvedAt: null,
      activeRelease: "rel-active",
    });
    await service.createSession(caller, {
      idempotencyKey: "k",
      body,
    });
    expect(accepted[0]?.agentReleaseId).toBe("rel-active");
    expect(accepted[0]?.notRunnableReason).toBeUndefined();
  });

  test("a preview stays on the release it names, not the active one", async () => {
    const { service, caller, accepted } = setup({
      approvedAt: null,
      activeRelease: "rel-active",
      agentAdmin: true,
    });
    await service.createSession(caller, {
      idempotencyKey: "k",
      body: { ...body, preview: true },
    });
    expect(accepted[0]?.agentReleaseId).toBe("rel-1");
    expect(accepted[0]?.preview).toBe(true);
  });

  test("a fork's session starts on the agent's active release as any session does, not on the one its source ran, and is no preview", async () => {
    const { service, caller, accepted } = setup({
      activeRelease: "rel-active",
    });
    const forkId = "019a0000-0000-7000-8000-0000000f0a1c";
    const forks = createSessionForks({
      // The asker may still read the source session.
      authorization: {
        authorize: async () =>
          ({ outcome: "allow", reason_code: "ok" }) as never,
      },
      forks: {
        request: unreached,
        refuseOpen: unreached,
        find: async () => ({
          failureReason: null,
          firstInput: "do it on v2 too",
          id: forkId,
          origin: null,
          // The release the source session was pinned to.
          source: {
            attachedRepositoryIds: null,
            model: null,
            releaseId: "rel-1",
            repositoryId: "app",
          },
          sourceRevision: 3,
          sourceSessionId: "019a0000-0000-7000-8000-0000000050a1",
          status: "copied",
        }),
      },
      sessions: service,
    });

    await forks.openForkedSession(caller, forkId);

    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({
      agentReleaseId: "rel-active",
      fork: { id: forkId },
      idempotencyKey: forkId,
      message: "do it on v2 too",
    });
    expect(accepted[0]?.preview).toBeUndefined();
  });

  test("a fork whose session would start with other extensions than its source started with is answered CHECKPOINT_UNAVAILABLE with that reason, and the fork is failed", async () => {
    const { service, caller } = setup({ accept: "fork_extensions_changed" });
    const forkId = "019a0000-0000-7000-8000-0000000f0a1c";
    const refused: { id: string; reason: string }[] = [];
    const forks = createSessionForks({
      authorization: {
        authorize: async () =>
          ({ outcome: "allow", reason_code: "ok" }) as never,
      },
      forks: {
        request: unreached,
        refuseOpen: async (_asker, id, reason) => {
          refused.push({ id, reason });
        },
        find: async () => ({
          failureReason: null,
          firstInput: "do it on v2 too",
          id: forkId,
          origin: null,
          source: {
            attachedRepositoryIds: null,
            model: null,
            releaseId: "rel-1",
            repositoryId: "app",
          },
          sourceRevision: 3,
          sourceSessionId: "019a0000-0000-7000-8000-0000000050a1",
          status: "copied",
        }),
      },
      sessions: service,
    });

    const error = await forks
      .openForkedSession(caller, forkId)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(SessionServiceError);
    expect(error).toMatchObject({
      code: "CHECKPOINT_UNAVAILABLE",
      details: { reason_code: "extensions_changed" },
    });
    // What the person who asked is told: why, not only that it failed.
    expect((error as Error).message).toBe(
      "Nothing was opened: the agent's extensions changed after the source session started, so that session's saved work cannot be carried on in a new one",
    );
    // Failed for that reason, so that opening it again can say it again.
    expect(refused).toEqual([{ id: forkId, reason: "extensions_changed" }]);
  });

  test("an unknown release is not found, and nothing is accepted", async () => {
    const { service, caller, accepted } = setup();
    expect(
      await service
        .createSession(caller, {
          idempotencyKey: "k",
          body: { ...body, agent_release_id: "rel-2" },
        })
        .catch((e: unknown) => e),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(accepted).toEqual([]);
  });

  test("does not start while a credential its release uses is unbound", async () => {
    const admins: AgentContact[] = [
      {
        userId: "019a0000-0000-7000-8000-0000000000a2",
        displayName: "관리자",
        email: "admin+bot@example.invalid",
      },
      {
        userId: "019a0000-0000-7000-8000-0000000000a3",
        displayName: "둘째",
        email: "second@example.invalid",
      },
    ];
    const { service, caller, accepted } = setup({
      unbound: ["slack_bot_token"],
      contacts: admins,
    });
    const error = await service
      .createSession(caller, {
        idempotencyKey: "k",
        body,
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionServiceError);
    expect(error).toMatchObject({
      code: "CREDENTIAL_UNBOUND",
      details: {
        reason_code: "credential_unbound",
        guidance:
          "연결 설정이 바뀌어 시작하지 못했어요. 에이전트 관리자에게 문의하세요",
        agent_id: AGENT,
        admins: [
          {
            user_id: admins[0]?.userId,
            display_name: "관리자",
            email: "admin+bot@example.invalid",
          },
          {
            user_id: admins[1]?.userId,
            display_name: "둘째",
            email: "second@example.invalid",
          },
        ],
        admin_link:
          "mailto:admin%2Bbot%40example.invalid,second%40example.invalid",
      },
    });
    // The requester learns who to ask, never which names are missing.
    expect(JSON.stringify(error)).not.toContain("slack_bot_token");
    expect(
      sessionCredentialUnboundDetailsSchema.parse(
        (error as SessionServiceError).details,
      ),
    ).toBeTruthy();
    // Only the acceptance can tell a replay, so it is asked for nothing else.
    expect(accepted.map((input) => input.credentialsUnbound)).toEqual([true]);
  });

  test("with no one to ask, the link is null", async () => {
    const { service, caller } = setup({ unbound: ["x"] });
    expect(
      await service
        .createSession(caller, {
          idempotencyKey: "k",
          body,
        })
        .catch((e: unknown) => e),
    ).toMatchObject({
      code: "CREDENTIAL_UNBOUND",
      details: { admins: [], admin_link: null },
    });
  });

  test("a replay of a session accepted before the unbind gets its answer back", async () => {
    const { service, caller } = setup({
      unbound: ["slack_bot_token"],
      accept: "replayed",
    });
    expect(
      await service.createSession(caller, {
        idempotencyKey: "k",
        body,
      }),
    ).toMatchObject({ session_id: "019a0000-0000-7000-8000-00000000e0a1" });
  });

  test("an unbind between the decision and the acceptance still refuses", async () => {
    const { service, caller, accepted } = setup({
      accept: "credential_unbound",
    });
    expect(
      await service
        .createSession(caller, {
          idempotencyKey: "k",
          body,
        })
        .catch((e: unknown) => e),
    ).toMatchObject({
      code: "CREDENTIAL_UNBOUND",
      details: {
        reason_code: "credential_unbound",
        agent_id: AGENT,
        receipt_id: RECEIPT,
      },
    });
    expect(accepted[0]?.credentialsUnbound).toBeUndefined();
  });
});

describe("which policy a new session runs on", () => {
  const ROW: AgentGitHubSettingsRow = {
    repositories: ["app"],
    pushApproval: true,
    features: { ...GITHUB_FEATURES_NONE },
    actionsAllow: [],
    startRepositoryId: "app",
    pushAttached: null,
    revision: 2,
    updatedBy: null,
  };
  const CEILING: RepositoryCeiling = {
    repository_ids: ["app"],
    github_app_repositories: "listed",
  };
  const PIN: AgentGitHub = {
    repositories: ["app"],
    features: GITHUB_FEATURES_NONE,
    actions_allow: [],
  };
  const start = async (
    options: Parameters<typeof setup>[0],
    sent: Partial<CreateSessionRequest> = {},
    release = "rel-1",
  ) => {
    const run = setup(options);
    const outcome = await run.service
      .createSession(run.caller, {
        idempotencyKey: "k",
        body: {
          message: "hi",
          agent_release_id: release,
          ...sent,
        },
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    return { refusal: outcome, accepted: run.accepted[0] };
  };

  test("no row: the release's, with its repository, as before", async () => {
    const { refusal, accepted } = await start({ github: PIN }, {}, "rel-app");
    expect(refusal).toBeNull();
    expect(accepted).toMatchObject({
      repository: { id: "app" },
      githubPolicySource: "release",
    });
    // The release's pin is the whole policy: nothing to snapshot.
    expect(accepted).not.toHaveProperty("captureGitHubPolicyStart");
  });

  test("a row: the agent's, starting without a repository though the row names one, with the settings snapshotted at start", async () => {
    expect(ROW.startRepositoryId).toBe("app");
    const { refusal, accepted } = await start({
      agentSettings: ROW,
      repositoryCeiling: CEILING,
    });
    expect(refusal).toBeNull();
    expect(accepted).toMatchObject({
      githubPolicySource: "agent",
      captureGitHubPolicyStart: true,
    });
    expect(accepted?.repository).toBe("none");
  });

  test("a row's start repository, list and ceiling do not stop a session that names none", async () => {
    for (const options of [
      { agentSettings: { ...ROW, repositories: ["docs"] } },
      { agentSettings: ROW },
      {
        agentSettings: ROW,
        repositoryCeiling: { ...CEILING, repository_ids: ["docs"] },
      },
    ]) {
      const { refusal, accepted } = await start(
        options as Parameters<typeof setup>[0],
      );
      expect(refusal).toBeNull();
      expect(accepted?.repository).toBe("none");
    }
  });

  test("a row with a repository the caller names starts on it", async () => {
    const { refusal, accepted } = await start(
      { agentSettings: ROW, repositoryCeiling: CEILING },
      { repository_id: "app" },
    );
    expect(refusal).toBeNull();
    expect(accepted).toMatchObject({ repository: { id: "app" } });
  });

  test("a row without a start repository starts on none", async () => {
    const { refusal, accepted } = await start({
      agentSettings: { ...ROW, startRepositoryId: null },
    });
    expect(refusal).toBeNull();
    expect(accepted).toMatchObject({
      githubPolicySource: "agent",
    });
    expect(accepted?.repository).toBe("none");
  });

  test.each([
    {
      name: "off the row's list",
      options: {
        agentSettings: { ...ROW, repositories: ["docs"] },
        repositoryCeiling: CEILING,
      },
    },
    {
      name: "no workspace ceiling",
      options: { agentSettings: ROW, repositoryCeiling: null },
    },
    {
      name: "off the workspace ceiling",
      options: {
        agentSettings: ROW,
        repositoryCeiling: { ...CEILING, repository_ids: ["docs"] },
      },
    },
    {
      name: "a row this image cannot read",
      options: {
        agentSettings: { ...ROW, repositories: "a later shape" },
        repositoryCeiling: CEILING,
      },
    },
  ])("a repository the caller names is refused: $name", async ({ options }) => {
    const { refusal, accepted } = await start(
      options as Parameters<typeof setup>[0],
      { repository_id: "app" },
    );
    expect(refusal).toBeInstanceOf(SessionServiceError);
    expect((refusal as SessionServiceError).code).toBe("GITHUB_REFUSED");
    expect(accepted).toBeUndefined();
  });
});

const SESSION = "019a0000-0000-7000-8000-00000000d0a1";

function sessionOn(): SessionDetailRecord {
  return {
    id: SESSION,
    title: "On a ceiling",
    title_deleted_at: null,
    agent: null,
    preview: false,
    agent_hidden: false,
    created_by: null,
    channel: null,
    slack_permalink: null,
    slack_channel: null,
    revision: 1,
    admission_state: "active",
    status: "idle",
    repository_id: "app",
    repository: { id: "app", full_name: "app", branch: "main" },
    current_turn_id: null,
    queued_turn_count: 0,
    turn_time_ms: 0,
    last_turn_cut_off: false,
    last_event_at: null,
    created_at: "2026-10-29T00:00:00.000Z",
    updated_at: "2026-10-29T00:00:00.000Z",
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: null,
    durability: {
      last_transcript_persisted_at: null,
      checkpoint_committed_at: null,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    model: "claude-sonnet-5",
    spec: testSpecSource(),
    spent_usd: 0,
    provider_tokens: 0,
    repo_url: "https://example.invalid/app.git",
    branch: "main",
    repository_mode: "repository",
    github_policy_source: "release",
    holds_execution: false,
    budget_account_refused: null,
    session_limit_refused: null,
  };
}

describe("attached repositories in a session read", () => {
  const withDocs = testCatalog({
    connections: catalog.connections,
    repositories: {
      ...catalog.repositories,
      docs: {
        url: "https://github.com/acme/docs.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
      tools: {
        url: "file:///srv/git/tools.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  });
  const read = async (ids: string[] | null) => {
    const record = {
      ...sessionOn(),
      attached_repository_ids: ids,
    };
    const { service, caller } = setup({
      catalog: withDocs,
      session: record,
      // The list reads the same record; the detail-only fields are ignored.
      listed: [record as unknown as SessionRecord],
    });
    return {
      detail: await service.getSession(caller, SESSION),
      listed: (
        await service.listSessions(caller, listSessionsQuerySchema.parse({}))
      ).items[0],
    };
  };

  test("name each id from the catalog, in id order, in both reads", async () => {
    const { detail, listed } = await read(["tools", "docs"]);
    const expected = [
      { id: "docs", full_name: "acme/docs" },
      { id: "tools", full_name: "tools" },
    ];
    expect(detail.attached_repositories).toEqual(expected);
    expect(listed?.attached_repositories).toEqual(expected);
  });

  test("none attached reads [], a list the session does not hold reads absent", async () => {
    const none = await read([]);
    expect(none.detail.attached_repositories).toEqual([]);
    expect(none.listed?.attached_repositories).toEqual([]);
    const unknown = await read(null);
    expect("attached_repositories" in unknown.detail).toBe(false);
    expect(unknown.listed && "attached_repositories" in unknown.listed).toBe(
      false,
    );
  });
});

// Session records keep the repo_url they started with, so moving the example
// repository to another host or path would strand every one of them.
describe("a session recorded on the example git host", () => {
  const RECORDED = "http://fake-git:3000/agent/sample-app.git";
  const root = join(import.meta.dir, "../../../..");

  test.each(["real-model", "fake-model", "local-model"])(
    "keeps running under %s",
    async (name) => {
      const { repositories } = (await Bun.file(
        join(root, "tests/fixtures/settings", `${name}.json`),
      ).json()) as {
        repositories: Record<string, { url: string; branch: string }>;
      };
      const example = repositories["sample-app"];
      if (example === undefined) throw new Error(`${name} has no sample-app`);
      const { service, caller } = setup({
        catalog: testCatalog({
          connections: catalog.connections,
          repositories: {
            app: { ...example, auth: { kind: "github_app", registered: true } },
          },
        }),
        session: { ...sessionOn(), repo_url: RECORDED },
      });
      const { attention } = await service.getSession(caller, SESSION);
      expect(attention).toBeNull();
    },
  );
});

describe("the Slack channel a session and its turns started in", () => {
  const CHANNEL = "C0START1";
  const NAME = "payments-secret-name";
  const place = { agentId: AGENT, channelId: CHANNEL };
  const turn = (turnId: string, slackPlace: typeof place | null) =>
    ({
      turn_id: turnId,
      session_id: SESSION,
      slack_channel: null,
      slackPlace: slackPlace,
    }) as unknown as TurnRecord<TurnDetail>;

  /** A namer that answers as a member of CHANNEL would hear, and keeps what it was asked. */
  function namer(answer: { name: string | null; is_private: boolean } | null) {
    const asked: Parameters<SessionStartChannels["named"]>[0][] = [];
    const slackChannels: SessionStartChannels = {
      named: async (question) => {
        asked.push(question);
        return answer;
      },
    };
    return { asked, slackChannels };
  }

  const channel = { name: NAME, is_private: false };
  function started() {
    const { asked, slackChannels } = namer(channel);
    const s = setup({
      slackChannels,
      session: { ...sessionOn(), slackPlace: place },
      listed: [
        { ...sessionOn(), slackPlace: place },
        { ...sessionOn(), slackPlace: place },
        { ...sessionOn(), slackPlace: null },
      ],
      turns: [turn("1", place), turn("2", place), turn("3", null)],
    });
    return { ...s, asked };
  }

  test("a detail carries the channel and no place", async () => {
    const s = started();
    const detail = await s.service.getSession(s.caller, SESSION);
    expect(detail.slack_channel).toEqual(channel);
    expect(Object.hasOwn(detail, "slackPlace")).toBe(false);
  });

  test("a list carries each session's channel and no place", async () => {
    const s = started();
    const list = await s.service.listSessions(
      s.caller,
      listSessionsQuerySchema.parse({}),
    );
    expect(list.items.map((item) => item.slack_channel)).toEqual([
      channel,
      channel,
      null,
    ]);
    expect(list.items.some((item) => Object.hasOwn(item, "slackPlace"))).toBe(
      false,
    );
  });

  test("a list asks once per place", async () => {
    const s = started();
    await s.service.listSessions(s.caller, listSessionsQuerySchema.parse({}));
    expect(s.asked).toHaveLength(1);
  });

  test("the turns carry each turn's channel and no place", async () => {
    const s = started();
    const page = await s.service.listTurns(s.caller, SESSION, { limit: 10 });
    expect(page.items.map((item) => item.slack_channel)).toEqual([
      channel,
      channel,
      null,
    ]);
    expect(page.items.some((item) => Object.hasOwn(item, "slackPlace"))).toBe(
      false,
    );
  });

  test("one turn carries its channel and no place", async () => {
    const s = started();
    const one = await s.service.getTurn(s.caller, SESSION, "1");
    expect(one.slack_channel).toEqual(channel);
    expect(Object.hasOwn(one, "slackPlace")).toBe(false);
  });

  test("asks as the signed-in person, and as no one for a key", async () => {
    const person = namer({ name: null, is_private: true });
    const asPerson = setup({
      slackChannels: person.slackChannels,
      session: { ...sessionOn(), slackPlace: place },
    });
    await asPerson.service.getSession(asPerson.caller, SESSION);
    expect(person.asked).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        channelId: CHANNEL,
        viewerUserId: MEMBER,
      },
    ]);

    const key = namer({ name: null, is_private: true });
    const asKey = setup({
      callerKey: "personal",
      slackChannels: key.slackChannels,
      session: { ...sessionOn(), slackPlace: place },
    });
    await asKey.service.getSession(asKey.caller, SESSION);
    expect(key.asked.map((question) => question.viewerUserId)).toEqual([null]);
  });

  test("a withheld name stays withheld, and a namer that fails hides it", async () => {
    const withheld = namer({ name: null, is_private: true });
    const s = setup({
      slackChannels: withheld.slackChannels,
      session: { ...sessionOn(), slackPlace: place },
    });
    const detail = await s.service.getSession(s.caller, SESSION);
    expect(detail.slack_channel).toEqual({ name: null, is_private: true });
    expect(JSON.stringify(detail)).not.toContain(NAME);

    const failing = setup({
      slackChannels: {
        named: async () => {
          throw new Error(`boom ${NAME}`);
        },
      },
      session: { ...sessionOn(), slackPlace: place },
    });
    expect(
      (await failing.service.getSession(failing.caller, SESSION)).slack_channel,
    ).toEqual({ name: null, is_private: true });
  });

  test("without a namer the channel stays null", async () => {
    const s = setup({ session: { ...sessionOn(), slackPlace: place } });
    expect((await s.service.getSession(s.caller, SESSION)).slack_channel).toBe(
      null,
    );
  });
});
