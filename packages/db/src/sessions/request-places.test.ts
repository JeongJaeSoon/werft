import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  SESSION_SHARE_SCOPE_VALUES,
  type SessionShareScope,
} from "@werft-ai/contracts";
import { approverRule, type RequestPlace } from "@werft-ai/platform";
import {
  approvalPlaceOf,
  askedUnattended,
  onceAllowCovers,
  requesterOfPlace,
  requesterRootOf,
  sessionAllowCovers,
} from "./request-places.ts";

const KEY_MAKER = "019a0000-0000-7000-8000-0000000000b1";
const STARTER = "019a0000-0000-7000-8000-0000000000b2";
const OTHER = "019a0000-0000-7000-8000-0000000000b3";

describe("requesterRootOf", () => {
  const asked = { requesterKind: "user", requesterId: STARTER };

  test("a person's turn is the root itself, with how they asked but not what it carried on", () => {
    expect(
      requesterRootOf({
        ...asked,
        requesterAuth: {
          method: "slack_link",
          carried_from: { turn: "1" },
          via: ["slack"],
        },
      }),
    ).toEqual({
      requester_kind: "user",
      requester_id: STARTER,
      requester_auth: { method: "slack_link" },
      via: ["slack"],
    } as never);
    expect(requesterRootOf({ ...asked, requesterAuth: null })).toEqual({
      requester_kind: "user",
      requester_id: STARTER,
      requester_auth: null,
      via: [],
    });
  });

  test("a turn with a root of its own passes that on, so roots never nest", () => {
    const root = { requester_kind: "user", requester_id: OTHER };
    expect(
      requesterRootOf({
        requesterKind: "agent",
        requesterId: randomUUID(),
        requesterAuth: { method: "wait", wait_id: randomUUID(), root },
      }),
    ).toEqual(root as never);
  });
});

describe("requesterOfPlace", () => {
  const followUp = (rootKeyCreator: string | null) =>
    requesterOfPlace({
      turnKind: "system",
      turnRequester: null,
      turnKeyCreator: null,
      rootKeyCreator,
      turnAuth: {
        method: "push_decision",
        root: { requester_kind: "api_key", requester_id: "key-1" },
      },
      creatorUserId: STARTER,
      creatorKeyCreator: null,
    });

  test("a push follow-up of a key's turn is that key's maker's, not the session starter's", () => {
    expect(followUp(KEY_MAKER)).toBe(KEY_MAKER);
  });

  test("a push follow-up whose key is gone has no requester", () => {
    expect(followUp(null)).toBeNull();
  });

  const woken = (root: unknown, rootKeyCreator: string | null = null) =>
    requesterOfPlace({
      turnKind: "agent",
      turnRequester: randomUUID(),
      turnKeyCreator: null,
      rootKeyCreator,
      turnAuth: { method: "wait", wait_id: randomUUID(), root },
      creatorUserId: STARTER,
      creatorKeyCreator: null,
    });

  test("a turn a wait woke asks the person who armed it, not the agent nor the session starter", () => {
    expect(woken({ requester_kind: "user", requester_id: OTHER })).toBe(OTHER);
  });

  test("a turn a wait woke, armed by a key's turn, asks that key's maker", () => {
    expect(
      woken({ requester_kind: "api_key", requester_id: "key-1" }, KEY_MAKER),
    ).toBe(KEY_MAKER);
  });

  const turnOf = (
    turnKind: string | null,
    turnRequester: string | null,
    extra: { turnKeyCreator?: string | null; turnActor?: string | null } = {},
  ) =>
    requesterOfPlace({
      turnKind,
      turnRequester,
      turnKeyCreator: extra.turnKeyCreator ?? null,
      turnAuth: null,
      turnActor: extra.turnActor ?? null,
      creatorUserId: STARTER,
      creatorKeyCreator: null,
    });

  test("a turn a bot or the platform asked for has no requester, not the session starter", () => {
    expect(turnOf("slack_bot", "UBOT")).toBeNull();
    expect(turnOf("agent", null)).toBeNull();
  });

  test("the agent's own turn after a person's word is that person's; with no such word, no one's", () => {
    const own = (causeUserId: string | null) =>
      requesterOfPlace({
        turnKind: "agent",
        turnRequester: randomUUID(),
        turnKeyCreator: null,
        turnAuth: null,
        creatorUserId: STARTER,
        creatorKeyCreator: null,
        causeUserId,
      });
    expect(own(OTHER)).toBe(OTHER);
    expect(own(null)).toBeNull();
  });

  test("a key's turn whose key is gone has no requester", () => {
    expect(turnOf("api_key", "key-1")).toBeNull();
  });

  test("a turn from before requesters were kept is its actor's, else the starter's", () => {
    expect(turnOf(null, null, { turnActor: OTHER })).toBe(OTHER);
    expect(turnOf(null, null)).toBe(STARTER);
  });

  test("a key's own turn is its maker's", () => {
    expect(
      requesterOfPlace({
        turnKind: "api_key",
        turnRequester: "key-1",
        turnKeyCreator: KEY_MAKER,
        turnAuth: null,
        creatorUserId: STARTER,
        creatorKeyCreator: null,
      }),
    ).toBe(KEY_MAKER);
  });
});

describe("approvalPlaceOf", () => {
  const ROUTINE = randomUUID();
  const SESSIONS = [
    { conversationKind: "channel", behind: false, channel: "slack" },
    { conversationKind: "channel", behind: true, channel: "slack" },
    { conversationKind: "dm", behind: false, channel: "slack" },
    { conversationKind: null, behind: false, channel: "web" },
  ].map((session) => ({ ...session, handed: false }));
  const placeOf = (
    session: (typeof SESSIONS)[number],
    turnKind: string | null,
    turnAuth: unknown = null,
  ) =>
    approvalPlaceOf({
      ...session,
      shareScope: "workspace",
      creatorApiKeyId: null,
      turnKind,
      turnAuth,
    });

  test("a session kept private is its starter's place wherever and by whomever its turn was asked, and no other share is", () => {
    const places = (shareScope: SessionShareScope) =>
      SESSIONS.flatMap((session) =>
        ["user", "api_key", "routine", "agent"].map((turnKind) =>
          approvalPlaceOf({
            ...session,
            shareScope,
            creatorApiKeyId: null,
            turnKind,
            turnAuth: null,
          }),
        ),
      );
    expect(new Set(places("private"))).toEqual(new Set(["private_session"]));
    for (const scope of SESSION_SHARE_SCOPE_VALUES) {
      if (scope === "private") continue;
      expect(places(scope)).toEqual(places("workspace"));
      expect(places(scope)).not.toContain("private_session");
    }
  });

  test("work another agent handed the session is asked of its starter alone, wherever it was handed on", () => {
    for (const session of SESSIONS) {
      for (const shareScope of SESSION_SHARE_SCOPE_VALUES) {
        const place = approvalPlaceOf({
          ...session,
          shareScope,
          creatorApiKeyId: null,
          turnKind: "user",
          turnAuth: null,
          handed: true,
        });
        expect(place).toBe("private_session");
      }
    }
  });

  test("a routine's run, and a push follow-up of one, is asked where only the agent's managers answer, wherever it runs", () => {
    const followUp = {
      method: "push_decision",
      root: { requester_kind: "routine", requester_id: ROUTINE },
    };
    for (const session of SESSIONS) {
      for (const [kind, auth] of [
        ["routine", null],
        ["routine", { method: "routine" }],
        ["agent", followUp],
      ] as const) {
        const place = placeOf(session, kind, auth);
        expect(place).toBe("scheduled");
        const rule = approverRule(place);
        expect(rule).toMatchObject({ requester: false, agent: "team_member" });
        expect(rule.workspace).toBeUndefined();
      }
    }
  });

  test("a turn a wait woke is asked where the turn that armed it would be: a routine's where only owners answer, a person's where it runs", () => {
    const wait = (root: unknown) => ({
      method: "wait",
      wait_id: randomUUID(),
      root,
    });
    for (const session of SESSIONS) {
      expect(
        placeOf(
          session,
          "agent",
          wait({ requester_kind: "routine", requester_id: ROUTINE }),
        ),
      ).toBe("scheduled");
    }
    expect(
      SESSIONS.map((session) =>
        placeOf(
          session,
          "agent",
          wait({ requester_kind: "user", requester_id: OTHER }),
        ),
      ),
    ).toEqual(["public_channel", "private_channel", "dm", "console"]);
  });

  test("the agent's own turn that carries a routine's run on is asked where only the agent's managers answer; one that carries a person's word on, where the session is", () => {
    for (const session of SESSIONS) {
      const place = approvalPlaceOf({
        ...session,
        shareScope: "workspace",
        creatorApiKeyId: null,
        turnKind: "agent",
        turnAuth: null,
        carriesRoutine: true,
      });
      expect(place).toBe("scheduled");
      expect(approverRule(place).notify).toBe("agent_admins");
    }
    expect(SESSIONS.map((session) => placeOf(session, "agent"))).toEqual([
      "public_channel",
      "private_channel",
      "dm",
      "console",
    ]);
  });

  test("a routine's work is asked of no one: its run, a turn that carries one on, not a person's turn nor one that carries a person's word on", () => {
    const wait = (kind: string) => ({
      method: "wait",
      wait_id: randomUUID(),
      root: { requester_kind: kind, requester_id: ROUTINE },
    });
    const asked = (
      turnKind: string | null,
      turnAuth: unknown = null,
      carriesRoutine = false,
    ) => askedUnattended({ turnKind, turnAuth, carriesRoutine });
    expect([
      asked("routine"),
      asked("agent", wait("routine")),
      asked("agent", null, true),
    ]).toEqual([true, true, true]);
    expect([
      asked("user"),
      asked("user", null, true),
      asked("api_key"),
      asked("agent", wait("user"), true),
      asked("agent"),
      asked("slack_bot"),
      asked(null),
    ]).toEqual([false, false, false, false, false, false, false]);
  });

  test("a person's turn is not a routine's even in a routine's run", () => {
    expect(
      approvalPlaceOf({
        shareScope: "workspace",
        conversationKind: null,
        behind: false,
        handed: false,
        channel: "web",
        creatorApiKeyId: null,
        turnKind: "user",
        turnAuth: null,
        carriesRoutine: true,
      }),
    ).toBe("console");
  });

  test("a person's turn in the same session is asked where it was", () => {
    expect(SESSIONS.map((session) => placeOf(session, "user"))).toEqual([
      "public_channel",
      "private_channel",
      "dm",
      "console",
    ]);
  });
});

describe("sessionAllowCovers", () => {
  const at = (
    requesterUserId: string | null,
    place: RequestPlace["place"] = "public_channel",
    workspaceId: string | null = "w",
  ): RequestPlace => ({
    workspaceId,
    agentId: null,
    place,
    requesterUserId,
    channels: [],
  });

  test("covers a later turn of the same requester in the same place", () => {
    expect(sessionAllowCovers(at(STARTER), at(STARTER.toUpperCase()))).toBe(
      true,
    );
  });

  test("another person's turn asks again", () => {
    expect(sessionAllowCovers(at(STARTER), at(OTHER))).toBe(false);
  });

  test("the same person in another place asks again", () => {
    expect(sessionAllowCovers(at(STARTER), at(STARTER, "dm"))).toBe(false);
  });

  test("a turn no one asked for, or one it cannot place, asks again", () => {
    expect(sessionAllowCovers(at(null), at(null))).toBe(false);
    expect(sessionAllowCovers(at(STARTER), null)).toBe(false);
    expect(sessionAllowCovers(null, at(STARTER))).toBe(false);
  });

  test("a session from before workspaces keeps its allow", () => {
    expect(sessionAllowCovers(at(null, "console", null), at(OTHER))).toBe(true);
  });

  test("an allow of one call also covers it where no person asked for either turn, in the same place", () => {
    const run = at(null, "scheduled");
    expect(onceAllowCovers(run, run)).toBe(true);
    expect(onceAllowCovers(at(STARTER), at(STARTER))).toBe(true);
    expect(onceAllowCovers(run, at(null))).toBe(false);
    expect(onceAllowCovers(run, at(STARTER, "scheduled"))).toBe(false);
    expect(onceAllowCovers(at(STARTER, "scheduled"), run)).toBe(false);
    expect(onceAllowCovers(at(STARTER), at(OTHER))).toBe(false);
    expect(onceAllowCovers(run, null)).toBe(false);
  });
});
