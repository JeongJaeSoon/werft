import { describe, expect, test } from "bun:test";
import type { SlackUserKind } from "@werft-ai/contracts";
import type { LinkedSurfaceAccount } from "@werft-ai/platform";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";
import { createSlackLinkedKinds } from "./slack-linked-kinds.ts";

const WHO = { workspaceId: "ws", userId: "u" };
const TEAM = "T0A";

const account = (
  over: Partial<LinkedSurfaceAccount> = {},
): LinkedSurfaceAccount => ({
  workspaceId: "ws",
  teamId: TEAM,
  slackUserId: "U0A",
  kind: null,
  installs: [{ installationId: "i1", agentId: "a1" }],
  ask: true,
  ...over,
});

const user = (kind: SlackUserKind) => ({
  id: "U0A",
  team_id: kind === "external" ? "T0OTHER" : TEAM,
  is_restricted: kind === "guest",
});
const refusedWith = (code: string) =>
  new SlackApiError("users.info", code, true);

function world(
  accounts: LinkedSurfaceAccount[],
  answer: (agentId: string) => SlackUserKind | Error,
  tokenOf: (agentId: string) => string | null = (agentId) => agentId,
) {
  const clock = { now: 1_000_000 };
  const asked: string[] = [];
  const kept: unknown[] = [];
  const kinds = createSlackLinkedKinds({
    accounts: { accountsOf: async () => accounts },
    people: {
      applyChange: async (change) => {
        kept.push(change);
      },
    },
    slack: {
      userInfo: async (agentId) => {
        asked.push(agentId);
        const said = answer(agentId);
        if (said instanceof Error) throw said;
        return user(said);
      },
    },
    tokenOf: async (_workspaceId, agentId) => tokenOf(agentId),
    logger: { warn: () => {} },
    storageUnavailable: (error) =>
      error instanceof Error && error.message === "store down",
    now: () => clock.now,
  });
  const kind = async () => (await kinds.kindOf(WHO)).kind;
  return { kinds, kind, clock, asked, kept };
}

describe("what a person's linked Slack accounts are", () => {
  test("a kept kind answers without asking Slack, though every install is gone", async () => {
    for (const [kind, expected] of [
      ["guest", "guest"],
      ["member", "member"],
      ["external", "external"],
    ] as const) {
      for (const installs of [account().installs, []]) {
        const w = world([account({ kind, installs, ask: false })], () =>
          refusedWith("fatal_error"),
        );
        expect(await w.kind()).toBe(expected);
        expect(w.asked).toEqual([]);
      }
    }
  });

  test("no link, or nothing known and no install left, is a member", async () => {
    for (const accounts of [[], [account({ installs: [], ask: false })]]) {
      const w = world(accounts, () => "guest");
      expect(await w.kind()).toBe("member");
      expect(w.asked).toEqual([]);
    }
  });

  test("one nothing is known of is asked about, and the answer kept as of the ask", async () => {
    for (const kind of ["member", "guest"] as const) {
      const w = world([account()], () => kind);
      expect(await w.kind()).toBe(kind);
      expect(w.kept).toEqual([
        {
          installationId: "i1",
          slackUserId: "U0A",
          kind,
          seenAt: new Date(w.clock.now),
        },
      ]);
    }
  });

  test("a guest of one team is a guest, whatever the other says", async () => {
    const accounts = [
      account({ kind: "member", ask: false }),
      account({ teamId: "T0B", kind: "guest", ask: false }),
    ];
    expect(await world(accounts, () => "member").kind()).toBe("guest");
  });

  test("another organization's account of theirs is said beside the kind", async () => {
    for (const [others, expected] of [
      [[], { kind: "external", external: true }],
      [["member"], { kind: "external", external: true }],
      [["guest"], { kind: "guest", external: true }],
    ] as const) {
      const accounts = [
        ...others.map((kind) => account({ teamId: "T0B", kind, ask: false })),
        account(),
      ];
      const w = world(accounts, () => "external");
      expect(await w.kinds.kindOf(WHO)).toEqual(expected);
    }
    const none = world([account()], () => "member");
    expect((await none.kinds.kindOf(WHO)).external).toBe(false);
  });

  test("a guest of one team is a guest while Slack cannot tell of another", async () => {
    for (const code of ["fatal_error", "invalid_auth"]) {
      const accounts = [
        account(),
        account({ teamId: "T0B", kind: "guest", ask: false }),
      ];
      const w = world(accounts, () => refusedWith(code));
      expect(await w.kind()).toBe("guest");
      expect(w.asked).toEqual(["a1"]);
    }
  });

  test("a kind told before the app was installed again stands when Slack cannot be asked", async () => {
    const w = world([account({ kind: "guest" })], () =>
      refusedWith("fatal_error"),
    );
    expect(await w.kind()).toBe("guest");
    expect(w.asked).toEqual(["a1"]);
  });

  test("a kind told before the app was installed again gives way to what Slack says now", async () => {
    const w = world([account({ kind: "guest" })], () => "member");
    expect(await w.kind()).toBe("member");
  });
});

describe("when Slack cannot tell", () => {
  const two = account({
    installs: [
      { installationId: "i1", agentId: "a1" },
      { installationId: "i2", agentId: "a2" },
    ],
  });

  test("a failure for now is unconfirmed, and is not asked again until the hold is over", async () => {
    let said: SlackUserKind | Error = refusedWith("fatal_error");
    const w = world([account()], () => said);
    expect(await w.kind()).toBe("unconfirmed");
    said = "member";
    w.clock.now += 29_999;
    expect(await w.kind()).toBe("unconfirmed");
    expect(w.asked).toHaveLength(1);
    w.clock.now += 1;
    expect(await w.kind()).toBe("member");
  });

  test("a rate limit is held as long as Slack says", async () => {
    const w = world(
      [account()],
      () => new SlackRateLimitedError("users.info", 90),
    );
    expect(await w.kind()).toBe("unconfirmed");
    w.clock.now += 89_999;
    await w.kinds.kindOf(WHO);
    expect(w.asked).toHaveLength(1);
    w.clock.now += 1;
    await w.kinds.kindOf(WHO);
    expect(w.asked).toHaveLength(2);
  });

  test("a refused token goes on to another agent's app; refused by every one is unreadable", async () => {
    const one = world([two], (agentId) =>
      agentId === "a1" ? refusedWith("invalid_auth") : "guest",
    );
    expect(await one.kind()).toBe("guest");
    for (const code of ["token_revoked", "missing_scope"]) {
      const none = world([two], () => refusedWith(code));
      expect(await none.kind()).toBe("unreadable");
      expect(none.asked).toEqual(["a1", "a2"]);
    }
    const noToken = world(
      [two],
      () => "member",
      () => null,
    );
    expect(await noToken.kind()).toBe("unreadable");
  });

  test("questions at once share one ask", async () => {
    const w = world([account()], () => "member");
    await Promise.all([w.kinds.kindOf(WHO), w.kinds.kindOf(WHO)]);
    expect(w.asked).toHaveLength(1);
  });

  test.each([{ teamId: "T0B" }, { workspaceId: "ws2" }])(
    "the same account id in %o is asked about on its own",
    async (other) => {
      const w = world([], () => refusedWith("fatal_error"));
      await Promise.all([w.kinds.ask(account()), w.kinds.ask(account(other))]);
      expect(w.asked).toHaveLength(2);
      const held = world([], () => refusedWith("fatal_error"));
      await held.kinds.ask(account());
      await held.kinds.ask(account(other));
      expect(held.asked).toHaveLength(2);
    },
  );

  test("a failure of Werft's own store is no answer about the person", async () => {
    const w = world([account()], () => new Error("store down"));
    expect(w.kinds.kindOf(WHO)).rejects.toThrow("store down");
  });
});
