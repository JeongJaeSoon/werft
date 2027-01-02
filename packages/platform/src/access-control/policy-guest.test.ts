import { describe, expect, test } from "bun:test";
import {
  type AuthorizationAction,
  type AuthorizationReason,
  type AuthorizationSubject,
  type AuthorizationSurface,
  PENDING_REQUEST_KIND_VALUES,
  type PendingRequestKind,
  SLACK_SURFACE_ACTION_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { judgeGiver } from "../action/index.ts";
import type {
  PrivateChannelPlace,
  RequestPlace,
  SessionViewer,
} from "../sessions/ports/session-share-store.ts";
import type { LinkedSurfaceKind } from "../surface/ports/linked-surface-people.ts";
import { createAuthorizationPolicy } from "./policy.ts";
import type { ConversationPlaceFacts } from "./ports/conversation-access.ts";

// One guest judgement for the console, a personal key and Slack.

const id = (): string => crypto.randomUUID();
const WORKSPACE = id();
const AGENT = id();
const ME = id();
const KEY = id();
const REQUEST = "req-1";

// The person is in JOINED and in the private channel, not in ELSEWHERE.
// Slack cannot say of UNKNOWN.
const JOINED = id();
const ELSEWHERE = id();
const UNKNOWN = id();
const PRIVATE = id();
const DM = id();
const CHANNELS: Record<string, string> = {
  [JOINED]: "C0JOINED",
  [ELSEWHERE]: "C0ELSEWHERE",
  [UNKNOWN]: "C0UNKNOWN",
  [PRIVATE]: "C0PRIVATE",
};
const IN_NOW = new Set(["C0JOINED", "C0PRIVATE"]);
const CONVERSATIONS = [JOINED, ELSEWHERE, UNKNOWN, PRIVATE, DM];
const NAMES: Record<string, string> = {
  [JOINED]: "joined",
  [ELSEWHERE]: "elsewhere",
  [UNKNOWN]: "unknown",
  [PRIVATE]: "private",
  [DM]: "dm",
};
// A session of each conversation, and one started on the console.
const CONSOLE = id();
const sessionOf = new Map(CONVERSATIONS.map((at) => [at, id()]));
const parentOf = new Map([...sessionOf].map(([at, session]) => [session, at]));

const placeOf = (conversationId: string): PrivateChannelPlace => ({
  conversationId,
  agentId: AGENT,
  channelId: CHANNELS[conversationId] as string,
});
const PUBLICS = [JOINED, ELSEWHERE, UNKNOWN];

type World = {
  kind?: LinkedSurfaceKind;
  /** One of their accounts is another organization's. */
  external?: boolean;
  /** SessionShareStore.requestAskedOnlyBy; a store without it for null. */
  mine?: boolean | null;
  enabled?: boolean;
  role?: WorkspaceRole;
  /** The caller is a personal key of the person's, or one no person made. */
  key?: boolean | "personless";
  /** Every session is shared with others only. */
  unshared?: boolean;
  /** They may use the agent without being on its managing team. */
  usageOnly?: boolean;
  /** The channels whose member list is still being read. */
  reading?: string[];
  /** SessionShareStore.guestsAlone; a store without it for null. */
  alone?: boolean | null;
  /** What the request asks for; a store that cannot say for null. */
  asks?: PendingRequestKind | null;
  /** The code channel each public channel's work was moved to. */
  moved?: string;
};

// What sessionVisibleTo does with the viewer; session-door.test.ts holds the
// query itself to it.
function sees(viewer: SessionViewer, conversationId: string | undefined) {
  if (conversationId === undefined) return true;
  if (conversationId === DM) {
    return viewer.guest?.dms !== false && viewer.apiKeyId === null;
  }
  if (conversationId === PRIVATE) {
    return viewer.privateChannels?.includes(PRIVATE) === true;
  }
  return (
    viewer.agentIds?.includes(AGENT) === true &&
    (viewer.guest === undefined ||
      viewer.guest.publicIn.includes(conversationId))
  );
}

function world(options: World = {}) {
  const { role = "member" } = options;
  const asked: string[] = [];
  const answer = (channelId: string) =>
    IN_NOW.has(channelId)
      ? "member"
      : channelId === "C0UNKNOWN"
        ? "unconfirmed"
        : "not_member";
  const policy = createAuthorizationPolicy({
    identity: {
      reread: async ({ principal }) => ({
        status: "ok",
        principal:
          principal.kind === "installation"
            ? {
                kind: "user",
                id: ME,
                workspace_id: WORKSPACE,
                role,
                scopes: [...scopesForRole(role)],
              }
            : principal,
        ...(options.key === true ? { keyCreator: { userId: ME, role } } : {}),
      }),
    },
    agents: {
      agentOf: async () => AGENT,
      agentOfRelease: async () => AGENT,
      relationTo: async () =>
        options.usageOnly !== true ? "team_member" : null,
      usageOf: async () => ({ allowed: true, basis: "public", teamId: null }),
      usableAgents: async () => [AGENT],
    },
    slackGuests: { enabled: async () => options.enabled === true },
    linkedSlack: {
      async kindOf({ userId }) {
        asked.push(userId);
        return {
          kind: options.kind ?? "guest",
          external: options.external === true,
        };
      },
    },
    sessions: {
      visibleTo: async (_owner, session, viewer) =>
        !options.unshared && sees(viewer, parentOf.get(session)),
      originOf: async () => ({ creatorUserId: ME, creatorApiKeyId: null }),
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
      privateChannels: async (_owner, session) =>
        session === null || parentOf.get(session) === PRIVATE
          ? [placeOf(PRIVATE)]
          : [],
      publicChannels: async (_owner, session) =>
        PUBLICS.filter(
          (at) => session === null || parentOf.get(session) === at,
        ).map(placeOf),
      codeChannels: async (_owner, session) => {
        const at = parentOf.get(session);
        return options.moved === undefined || at === undefined
          ? []
          : [
              {
                conversationId: id(),
                agentId: AGENT,
                channelId: options.moved,
                openedFromChannelId: CHANNELS[at] as string,
              },
            ];
      },
      requestPlace: async (_owner, session) => requestAt(session),
      ...(options.alone === null
        ? {}
        : { guestsAlone: async () => options.alone ?? true }),
      ...(options.mine === null
        ? {}
        : {
            requestAskedOnlyBy: async (
              _owner: string,
              _session: string,
              request: string,
              user: string,
            ) => request === REQUEST && user === ME && (options.mine ?? false),
          }),
      requestKind: async () =>
        options.asks === undefined ? "permission" : options.asks,
    },
    channelMembers: {
      isMember: async ({ channelId }) => answer(channelId) === "member",
      membership: async ({ channelId }) => answer(channelId),
      cachedMembership: async ({ channelId }) =>
        options.reading?.includes(channelId) ? "pending" : answer(channelId),
      answerMembership: async ({ channelId }) => answer(channelId),
    },
    conversations: {
      placeOf: async (_workspace, at): Promise<ConversationPlaceFacts> =>
        at === DM
          ? { kind: "dm", agentId: AGENT, personUserId: ME }
          : {
              kind: "channel",
              agentId: AGENT,
              channelId: CHANNELS[at] as string,
              private: at === PRIVATE,
            },
      privatePlaces: async () => [placeOf(PRIVATE)],
      publicPlaces: async () => PUBLICS.map(placeOf),
      slackLinked: async () => true,
      isMember: async ({ channelId }) => answer(channelId) === "member",
      archived: async () => false,
      listening: async () => "mention",
    },
  });
  const subject = (surface: AuthorizationSurface = { kind: "web" }) =>
    ({
      principal: options.key
        ? {
            kind: "api_key",
            id: KEY,
            owner_id: WORKSPACE,
            workspace_id: WORKSPACE,
            scopes: [...scopesForRole(role)],
          }
        : {
            kind: "user",
            id: ME,
            workspace_id: WORKSPACE,
            role,
            scopes: [...scopesForRole(role)],
          },
      ...(options.key === "personless" ? {} : { actor_user_id: ME }),
      surface,
    }) as AuthorizationSubject;
  const reason = async (
    action: AuthorizationAction,
    kind: "session" | "conversation",
    target: string,
    extra: Record<string, string | true> = {},
    as = subject(),
  ): Promise<AuthorizationReason> =>
    (
      await policy.authorize({
        subject: as,
        action,
        resource: { kind, id: target, owner_scope: WORKSPACE, ...extra },
        request_id: "r",
      })
    ).reason_code;
  const start = async (): Promise<AuthorizationReason> =>
    (
      await policy.authorize({
        subject: subject(),
        action: "session.submit",
        resource: {
          kind: "session",
          id: null,
          agent_id: AGENT,
          owner_scope: WORKSPACE,
          release_id: id(),
        },
        request_id: "r",
      })
    ).reason_code;
  return { policy, subject, reason, start, asked };
}

const requestAt = (session: string): RequestPlace => {
  const at = parentOf.get(session);
  return {
    workspaceId: WORKSPACE,
    agentId: AGENT,
    place:
      at === undefined
        ? "console"
        : at === DM
          ? "dm"
          : at === PRIVATE
            ? "private_channel"
            : "public_channel",
    requesterUserId: ME,
    channels: at === PRIVATE ? [placeOf(PRIVATE)] : [],
  };
};

const waitingIn = (sessionId: string) => ({
  sessionId,
  place: requestAt(sessionId),
});

/** The conversations open by each way there is to read one; they must agree. */
async function open(options: World): Promise<string[]> {
  const { policy, subject, reason } = world(options);
  const viewer = {
    userId: options.key ? null : ME,
    apiKeyId: options.key ? KEY : null,
  };
  const found = await policy.privateChannelsOf?.(subject(), WORKSPACE);
  const listed = {
    ...viewer,
    agentIds: found?.agentIds ?? [],
    privateChannels: found?.conversationIds ?? [],
    ...(found?.guest && { guest: found.guest }),
  };
  const inList = CONVERSATIONS.filter((at) => sees(listed, at));
  const inDetail: string[] = [];
  const viewed: string[] = [];
  for (const [at, session] of sessionOf) {
    if ((await reason("session.read", "session", session)) === "ok") {
      inDetail.push(at);
    }
    if ((await reason("conversation.view", "conversation", at)) === "ok") {
      viewed.push(at);
    }
  }
  expect(inDetail).toEqual(inList);
  const across = await policy.conversationViewerOf(subject(), WORKSPACE, [
    AGENT,
  ]);
  const acrossSeen = CONVERSATIONS.filter((at) =>
    at === DM
      ? across.userId === ME && across.guest?.dms !== false
      : at === PRIVATE
        ? across.presentIn.includes(at)
        : across.agentIds.includes(AGENT) &&
          (across.guest === undefined || across.guest.publicIn.includes(at)),
  );
  // No key reaches a conversation; its sessions are what it reads.
  expect(viewed).toEqual(options.key ? [] : inList);
  expect(acrossSeen).toEqual(viewed);
  return inList.map((at) => NAMES[at] as string);
}

const EVERY = ["joined", "elsewhere", "unknown", "private", "dm"];

describe("what a linked Slack account opens on the console and the API", () => {
  test("a member's is every public channel's, whatever the setting", async () => {
    for (const enabled of [false, true]) {
      expect(await open({ kind: "member", enabled })).toEqual(EVERY);
    }
  });

  test("a guest's is nothing from Slack while the setting is off", async () => {
    expect(await open({ enabled: false })).toEqual([]);
  });

  test("a guest's is the channels they are in now while it is on, not one Slack cannot say of", async () => {
    expect(await open({ enabled: true })).toEqual(["joined", "private", "dm"]);
  });

  test("a personal key opens the public channels its creator may, and no private one", async () => {
    const key = true;
    expect(await open({ key, kind: "member" })).toEqual([
      "joined",
      "elsewhere",
      "unknown",
    ]);
    expect(await open({ key, enabled: true })).toEqual(["joined"]);
    expect(await open({ key, enabled: false })).toEqual([]);
  });

  test("a key no person made has no one behind it to be a guest", async () => {
    const w = world({ key: "personless" });
    expect(
      await w.reason(
        "session.read",
        "session",
        sessionOf.get(JOINED) as string,
      ),
    ).toBe("ok");
    expect(w.asked).toEqual([]);
  });

  test("a guest's list waits on the member list of a public channel as of a private one", async () => {
    for (const [channelId, at] of [
      ["C0JOINED", JOINED],
      ["C0PRIVATE", PRIVATE],
    ] as const) {
      const { policy, subject } = world({
        enabled: true,
        reading: [channelId],
      });
      expect(
        await policy.privateChannelsOf?.(subject(), WORKSPACE),
      ).toMatchObject({ pending: true, pendingConversationIds: [at] });
    }
  });

  test("a session started on the console has no channel, and stays", async () => {
    for (const enabled of [false, true]) {
      expect(
        await world({ enabled }).reason("session.read", "session", CONSOLE),
      ).toBe("ok");
    }
  });

  test("a guest made a member, or a member made a guest, is judged so at the next check", async () => {
    const kinds: LinkedSurfaceKind[] = ["guest", "member", "guest"];
    const seen = [];
    for (const kind of kinds) seen.push((await open({ kind })).length);
    expect(seen).toEqual([0, EVERY.length, 0]);
  });
});

describe("an account that cannot be told", () => {
  const table = [
    // Slack failed for now, refused the token, or no install is left.
    ["unconfirmed", "slack_account_unconfirmed"],
    ["unreadable", "slack_account_unreadable"],
    ["member", "ok"],
  ] as const;

  test("holds a member to the guest setting, and never an owner", async () => {
    for (const [kind, refused] of table) {
      const member = world({ kind });
      expect(await member.start()).toBe(refused);
      expect(await open({ kind })).toEqual(refused === "ok" ? EVERY : []);
      expect(await member.policy.slackAccountOf?.(member.subject())).toBe(
        kind === "member" ? null : kind,
      );
      const admin = world({ kind, role: "owner" });
      expect(await admin.start()).toBe("ok");
      expect(await open({ kind, role: "owner" })).toEqual(EVERY);
      expect(await admin.policy.slackAccountOf?.(admin.subject())).toBeNull();
    }
  });

  test("opens the joined channels while the setting is on", async () => {
    expect(await open({ kind: "unconfirmed", enabled: true })).toEqual([
      "joined",
      "private",
      "dm",
    ]);
  });

  test("an owner known to be a guest is held as one, and is told no account failed", async () => {
    const admin = world({ role: "owner" });
    expect(await admin.start()).toBe("guest_disabled");
    expect(await admin.policy.slackAccountOf?.(admin.subject())).toBeNull();
  });
});

describe("an account of another organization", () => {
  test("holds a member to the guest setting, in a guest's words, and never an owner", async () => {
    const kind = "external";
    for (const enabled of [false, true]) {
      const member = world({ kind, enabled });
      expect(await member.start()).toBe(enabled ? "ok" : "guest_disabled");
      expect(await open({ kind, enabled })).toEqual(
        enabled ? ["joined", "private", "dm"] : [],
      );
      expect(await member.policy.slackAccountOf?.(member.subject())).toBeNull();
      const role = "owner";
      expect(await world({ kind, enabled, role }).start()).toBe("ok");
      expect(await open({ kind, enabled, role })).toEqual(EVERY);
    }
  });
});

describe("a guest's use of an agent", () => {
  test("starts, messages and answers nothing while the setting is off", async () => {
    const { reason, start, policy, subject } = world();
    expect(await start()).toBe("guest_disabled");
    expect(await reason("session.submit", "session", CONSOLE)).toBe(
      "guest_disabled",
    );
    const card = { pending_request_id: REQUEST };
    expect(await reason("session.approve", "session", CONSOLE, card)).toBe(
      "guest_disabled",
    );
    const session = sessionOf.get(JOINED) as string;
    expect(await reason("session.approve", "session", session, card)).toBe(
      "not_found",
    );
    expect(
      await policy.answerableAmong?.(subject(), WORKSPACE, [
        waitingIn(CONSOLE),
        waitingIn(session),
      ]),
    ).toEqual([false, false]);
  });

  // A member the agent is open to starts it; the setting opens that to no
  // guest and to no one of another organization.
  test("while it is on, using the agent alone starts nothing", async () => {
    const starts = async (kind: LinkedSurfaceKind, enabled: boolean) => {
      const { start, reason } = world({ kind, enabled, usageOnly: true });
      return [await start(), await reason("task.spawn", "conversation", DM)];
    };
    expect(await starts("member", false)).toEqual(["ok", "ok"]);
    for (const kind of ["guest", "external", "unconfirmed"] as const) {
      expect([kind, await starts(kind, true)]).toEqual([
        kind,
        ["role", "role"],
      ]);
    }
  });

  test("while it is on, answers what a member would but for a channel they are not in", async () => {
    const { start, policy, subject } = world({ enabled: true });
    expect(await start()).toBe("ok");
    const card = { pending_request_id: REQUEST };
    // A card of their own is theirs to answer though the session is not
    // shared with them.
    for (const unshared of [false, true]) {
      const { reason } = world({ enabled: true, unshared });
      const answers: Record<string, string> = {};
      for (const [at, session] of sessionOf) {
        answers[NAMES[at] as string] = await reason(
          "session.approve",
          "session",
          session,
          card,
        );
      }
      expect(answers).toEqual({
        joined: "ok",
        elsewhere: "not_found",
        unknown: "not_found",
        private: "ok",
        dm: "ok",
      });
    }
    // Counted one at a time, so the count keeps to the same answers.
    expect(
      await policy.answerableAmong?.(subject(), WORKSPACE, [
        waitingIn(CONSOLE),
      ]),
    ).toBeNull();
  });
});

/** An event of now; one with no channel is a direct message. */
const slack = (kind: "member" | "guest", channelId?: string) =>
  ({
    principal: {
      kind: "installation",
      id: id(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: [...scopesForRole("member")],
    },
    actor_user_id: ME,
    surface: {
      kind: "slack",
      slack_user_kind: kind,
      agent_id: AGENT,
      ...(channelId === undefined ? {} : { channel_id: channelId }),
      ceiling: {
        actions: [...SLACK_SURFACE_ACTION_VALUES],
        disclosure: "full",
      },
    },
  }) as AuthorizationSubject;

describe("an approval, by whose work the session is", () => {
  const session = sessionOf.get(JOINED) as string;
  const card = { pending_request_id: REQUEST };
  const press = (
    options: World,
    extra: Record<string, string | true> = card,
    as?: AuthorizationSubject,
  ) =>
    world({ enabled: true, ...options }).reason(
      "session.approve",
      "session",
      session,
      extra,
      as,
    );

  test("is refused ahead of the presser's rights, on the web and on Slack alike", async () => {
    for (const role of ["member", "owner"] as const) {
      const others = { role, alone: false };
      expect(await press(others)).toBe("member_approval_only");
      expect(await press(others, card, slack("guest", "C0JOINED"))).toBe(
        "member_approval_only",
      );
      expect(await press({ role })).toBe("ok");
      expect(await press({ role }, card, slack("guest", "C0JOINED"))).toBe(
        "ok",
      );
      const member = { ...others, kind: "member" } as const;
      expect(await press(member)).toBe("ok");
      expect(await press(member, card, slack("member", "C0JOINED"))).toBe("ok");
    }
  });

  test("is refused too where the presser's account cannot be told", async () => {
    for (const kind of ["unconfirmed", "unreadable"] as const) {
      expect(await press({ kind, alone: false })).toBe("member_approval_only");
      expect(await press({ kind })).toBe("ok");
    }
  });

  // Whatever else is told of them, `unconfirmed` leaves an owner free.
  const outside = [
    { external: true, kind: "member" },
    { external: true, kind: "unconfirmed" },
  ] as const;

  test("is refused by what the presser's linked account says, whatever their role", async () => {
    for (const told of outside) {
      for (const role of ["member", "owner"] as const) {
        const others = { ...told, role, alone: false };
        expect(await press(others)).toBe("member_approval_only");
        expect(await press(others, {})).toBe("member_approval_only");
        expect(await press({ ...told, role })).toBe("ok");
        expect(await press({ ...told, role }, { ...card, lasting: true })).toBe(
          "member_approval_only",
        );
      }
    }
  });

  test("given on Slack, is judged again later by the linked account as well", async () => {
    for (const at of [JOINED, DM]) {
      const again = (options: World, lasting: boolean) =>
        judgeGiver(world({ enabled: true, ...options }).policy, {
          sessionId: sessionOf.get(at) as string,
          ownerScope: WORKSPACE,
          allow: { requestId: REQUEST, subject: slack("member", CHANNELS[at]) },
          lasting,
          requestId: "r",
        });
      for (const role of ["member", "owner"] as const) {
        for (const kind of ["member", "unconfirmed"] as const) {
          expect(await again({ kind, role }, true)).toBe("allowed");
        }
        for (const now of [{ kind: "guest" }, outside[0]] as const) {
          expect(await again({ ...now, role }, true)).toBe("refused");
          const others = { ...now, role, alone: false };
          expect(await again(others, false)).toBe("refused");
        }
      }
    }
  });

  test("an event of now is judged alike in a channel and a direct message, by what it says", async () => {
    for (const told of [{ kind: "guest" }, ...outside] as const) {
      for (const role of ["member", "owner"] as const) {
        for (const enabled of [false, true]) {
          for (const at of [JOINED, DM]) {
            const judged = async (
              action: AuthorizationAction,
              asks: PendingRequestKind,
              extra: Record<string, string> = card,
            ) => {
              const w = world({ ...told, role, enabled, asks, alone: false });
              const reason = await w.reason(
                action,
                "session",
                sessionOf.get(at) as string,
                extra,
                slack("member", CHANNELS[at]),
              );
              return [reason, w.asked];
            };
            const place = NAMES[at];
            expect({
              place,
              message: await judged("session.submit", "permission", {}),
              approval: await judged("session.approve", "permission"),
              answer: await judged("session.approve", "question"),
            }).toEqual({
              place,
              message: ["ok", []],
              approval: ["ok", []],
              answer: ["ok", []],
            });
          }
        }
      }
    }
  });

  test("the list offers no request it would refuse", async () => {
    const { policy, subject } = world({ ...outside[0], role: "owner" });
    // Asked one at a time, by the same decision a press gets.
    expect(
      await policy.answerableAmong?.(subject(), WORKSPACE, [
        waitingIn(session),
      ]),
    ).toBeNull();
  });

  test("a question is answered on the web by who asked for all of the work", async () => {
    for (const told of outside) {
      for (const role of ["member", "owner"] as const) {
        const asked = { ...told, role, asks: "question" } as const;
        expect(await press({ ...asked, mine: true })).toBe("ok");
        expect(await press({ ...asked, mine: false })).toBe("role");
        expect(await press({ ...asked, mine: null })).toBe("role");
      }
    }
    // Nobody else is asked whose work it is.
    for (const kind of ["guest", "member"] as const) {
      expect(await press({ kind, asks: "question", mine: false })).toBe("ok");
    }
  });

  test("no key gives one, a personal key's included", async () => {
    for (const alone of [false, true]) {
      expect(await press({ key: true, alone })).toBe("role");
    }
  });

  test("a lasting one is judged apart from the one call", async () => {
    const lasting = { ...card, lasting: true } as const;
    expect(await press({}, lasting)).toBe("member_approval_only");
    expect(await press({}, lasting, slack("guest", "C0JOINED"))).toBe(
      "member_approval_only",
    );
    expect(await press({ kind: "member" }, lasting)).toBe("ok");
  });

  test("is judged so for every kind of request but a question", async () => {
    for (const asks of [...PENDING_REQUEST_KIND_VALUES, null]) {
      expect({ asks, reason: await press({ asks, alone: false }) }).toEqual({
        asks,
        reason: asks === "question" ? "ok" : "member_approval_only",
      });
    }
  });

  test("is refused where the store cannot say whose the work is", async () => {
    expect(await press({ alone: null })).toBe("member_approval_only");
  });

  test("is judged so with no card too, as for a pull request", async () => {
    expect(await press({ role: "owner", alone: false }, {})).toBe(
      "member_approval_only",
    );
    expect(await press({ role: "owner" }, {})).toBe("ok");
  });

  test("what is written to GitHub is judged so too, by key and signed in alike", async () => {
    const submit = (options: World, extra: Record<string, true> = {}) =>
      world({ enabled: true, ...options }).reason(
        "session.submit",
        "session",
        session,
        extra,
      );
    const write = { github_write: true } as const;
    for (const key of [true, false]) {
      for (const role of ["member", "owner"] as const) {
        for (const told of [{ kind: "guest" }, ...outside] as const) {
          const others = { ...told, key, role, alone: false };
          expect(await submit(others, write)).toBe("member_approval_only");
          // No other message is judged so, nor a write of their own work.
          expect(await submit(others)).toBe("ok");
          expect(await submit({ ...others, alone: true }, write)).toBe("ok");
        }
        const member = { kind: "member", key, role, alone: false } as const;
        expect(await submit(member, write)).toBe("ok");
      }
    }
    for (const kind of ["unconfirmed", "unreadable"] as const) {
      expect(await submit({ kind, key: true, alone: false }, write)).toBe(
        "member_approval_only",
      );
    }
    // A key no person made has no account to judge.
    expect(await submit({ key: "personless", alone: false }, write)).toBe("ok");
  });

  test("leaves a session that cannot be seen hidden, and stopping the turn open", async () => {
    expect(await press({ alone: false, unshared: true })).toBe("not_found");
    expect(
      await world({ enabled: true, alone: false }).reason(
        "session.control",
        "session",
        session,
      ),
    ).toBe("ok");
  });
});

describe("an answer to a public channel's work in a code channel", () => {
  const card = { pending_request_id: REQUEST };
  const answer = async (
    options: World,
    from = JOINED,
    as?: AuthorizationSubject,
  ) => {
    const answers = [];
    for (const asks of ["permission", "question"] as const) {
      answers.push(
        await world({ enabled: true, mine: true, ...options, asks }).reason(
          "session.approve",
          "session",
          sessionOf.get(from) as string,
          card,
          as,
        ),
      );
    }
    // A permission and a question are judged alike here.
    expect(new Set(answers).size).toBe(1);
    return answers[0];
  };
  const [IN, OUT, UNTOLD] = ["C0PRIVATE", "C0ELSEWHERE", "C0UNKNOWN"];

  test("is a member's to give from anywhere", async () => {
    for (const role of ["member", "owner"] as const) {
      for (const moved of [IN, OUT, UNTOLD]) {
        for (const from of PUBLICS) {
          expect(await answer({ kind: "member", role, moved }, from)).toBe(
            "ok",
          );
        }
      }
    }
  });

  const others = [
    { kind: "guest" },
    { kind: "external", external: true },
    { kind: "unconfirmed" },
    { kind: "unreadable" },
  ] as const;

  test("is anyone else's only while known to be in both channels", async () => {
    for (const told of others) {
      for (const role of ["member", "owner"] as const) {
        const by = { ...told, role };
        expect(await answer({ ...by, moved: IN })).toBe("ok");
        for (const moved of [OUT, UNTOLD]) {
          expect(await answer({ ...by, moved })).toBe("code_channel_only");
        }
        for (const from of [ELSEWHERE, UNKNOWN]) {
          expect(await answer({ ...by, moved: IN }, from)).not.toBe("ok");
        }
      }
    }
  });

  test("is judged so where a guest presses on Slack", async () => {
    const press = (moved: string) =>
      answer({ moved }, JOINED, slack("guest", "C0JOINED"));
    expect(await press(IN)).toBe("ok");
    expect(await press(OUT)).toBe("code_channel_only");
    expect(await press(UNTOLD)).toBe("code_channel_only");
  });

  test("is counted for them one at a time, by the same decision", async () => {
    for (const told of others) {
      const { policy, subject } = world({
        ...told,
        role: "owner",
        enabled: true,
        moved: OUT,
      });
      expect(
        await policy.answerableAmong?.(subject(), WORKSPACE, [
          waitingIn(sessionOf.get(JOINED) as string),
        ]),
      ).toBeNull();
    }
  });
});

describe("on Slack", () => {
  const submit = (options: World, kind: "member" | "guest", at: string) => {
    const w = world(options);
    return w
      .reason(
        "session.submit",
        "session",
        sessionOf.get(at) as string,
        {},
        slack(kind, "C0ELSEWHERE"),
      )
      .then((reason) => ({ reason, asked: w.asked }));
  };

  test("the event says the kind, so no linked account is asked about, and the channel it came from is open", async () => {
    expect(
      await submit({ enabled: true, kind: "guest" }, "member", UNKNOWN),
    ).toEqual({ reason: "ok", asked: [] });
    expect(await submit({ enabled: true }, "guest", ELSEWHERE)).toEqual({
      reason: "ok",
      asked: [],
    });
    expect(await submit({ enabled: true }, "guest", UNKNOWN)).toEqual({
      reason: "not_found",
      asked: [],
    });
    expect(await submit({}, "guest", ELSEWHERE)).toEqual({
      reason: "guest_disabled",
      asked: [],
    });
  });
});
