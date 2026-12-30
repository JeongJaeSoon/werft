import { describe, expect, test } from "bun:test";
import type { SlackMemberCheckCause } from "@werft-ai/contracts";
import type {
  ChannelMemberStore,
  SurfaceMemberCheckStore,
} from "@werft-ai/platform";
import { createSlackChannelMembers } from "./slack-channel-members.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { fakeSlackValue } from "./testing/slack-fakes.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const INSTALL = "019a0000-0000-7000-8000-0000000000e1";
const PERSON = "019a0000-0000-7000-8000-0000000000a1";
const REF = {
  workspaceId: WORKSPACE,
  agentId: AGENT,
  installationId: INSTALL,
  channelId: "G0ONE",
};
const ASKER = { workspaceId: WORKSPACE, userId: PERSON };

type Kept = {
  channelId: string;
  cause: SlackMemberCheckCause;
  againAt: number;
};

/** The check over one Slack answer, with the app's failure kept in memory. */
function setup(
  options: {
    remembers?: "overtaken" | "stale" | Error;
    botToken?: null;
    checks?: Partial<SurfaceMemberCheckStore>;
  } = {},
) {
  let now = Date.parse("2026-12-26T10:00:00.000Z");
  let answer: () => Response | Promise<Response> = () =>
    Response.json({ ok: true, members: ["U0ONE"] });
  let kept: Kept | null = null;
  let calls = 0;
  const warnings: Record<string, unknown>[] = [];
  const store: ChannelMemberStore = {
    subject: async () => ({ installationId: INSTALL, slackUserId: "U0ONE" }),
    cached: async () => ({
      memberIds: null,
      checkedAt: new Date(now),
      fetchedAt: null,
      voidedAt: null,
    }),
    remember: async () => {
      if (options.remembers instanceof Error) throw options.remembers;
      return options.remembers ?? "kept";
    },
    forget: async () => {},
  };
  const checks: SurfaceMemberCheckStore = {
    async failed({ channelId }, cause, againInSeconds) {
      kept = { channelId, cause, againAt: now + againInSeconds * 1_000 };
    },
    async answered() {
      kept = null;
    },
    async failureFor() {
      return kept === null
        ? null
        : {
            installationId: INSTALL,
            agentId: AGENT,
            channelId: kept.channelId,
            cause: kept.cause,
            againAt: new Date(kept.againAt),
            due: kept.againAt <= now,
            linked: true,
          };
    },
    ...options.checks,
  };
  const members = createSlackChannelMembers({
    store,
    checks,
    slack: createSlackBotApi({
      apiUrl: "http://slack.test/api",
      fetch: (async () => {
        calls += 1;
        return answer();
      }) as unknown as typeof fetch,
    }),
    botToken: async () =>
      options.botToken === null ? null : fakeSlackValue("xoxb"),
    logger: { warn: (_message, fields) => warnings.push(fields ?? {}) },
    now: () => now,
  });
  return {
    members,
    warnings,
    kept: () => kept,
    calls: () => calls,
    answers: (next: typeof answer) => {
      answer = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const says = (error: string) => () => Response.json({ ok: false, error });
const rateLimited = (seconds: number) => () =>
  new Response(null, {
    status: 429,
    headers: { "retry-after": `${seconds}` },
  });

describe("what a failed member read says of the app", () => {
  test.each<
    [string, SlackMemberCheckCause, () => Response | Promise<Response>]
  >([
    [
      "no connection",
      "unreachable",
      () => Promise.reject(new TypeError("fetch failed")),
    ],
    [
      "no answer in time",
      "timeout",
      () => Promise.reject(new DOMException("late", "TimeoutError")),
    ],
    ["a 429", "rate_limited", rateLimited(30)],
    ["token_revoked", "disconnected", says("token_revoked")],
    ["account_inactive", "disconnected", says("account_inactive")],
    ["invalid_auth", "credentials", says("invalid_auth")],
    ["not_authed", "credentials", says("not_authed")],
    ["token_expired", "credentials", says("token_expired")],
    ["missing_scope", "missing_scope", says("missing_scope")],
    [
      "a page that is not JSON",
      "unreadable",
      () => new Response("<html>", { status: 502 }),
    ],
    [
      "an answer of another shape",
      "unreadable",
      () => Response.json({ ok: true, members: 1 }),
    ],
    ["an error Werft does not know", "unknown", says("internal_error")],
  ])("%s is kept as %s", async (_label, cause, answer) => {
    const t = setup();
    t.answers(answer);
    await t.members.fill(REF);
    expect(t.kept()?.cause).toBe(cause);
    expect(await t.members.appFailure(ASKER)).toMatchObject({ cause });
    expect(t.members.refused(REF)).toBe(
      ["disconnected", "credentials", "missing_scope"].includes(cause),
    );
  });

  test("no bot token is kept as disconnected", async () => {
    const t = setup({ botToken: null });
    await t.members.fill(REF);
    expect(t.kept()?.cause).toBe("disconnected");
    expect(t.members.refused(REF)).toBe(true);
  });

  test("a failure of Werft's own is kept as unknown", async () => {
    const t = setup({ remembers: new Error("not Slack's") });
    await t.members.fill(REF);
    expect(t.kept()?.cause).toBe("unknown");
  });

  test.each([
    ["channel_not_found", true],
    ["not_in_channel", true],
    ["fetch_members_failed", false],
    ["invalid_cursor", false],
  ])(
    "%s is about one channel: logged, and the app is answered",
    async (code, refused) => {
      const t = setup();
      t.answers(says("missing_scope"));
      await t.members.fill(REF);
      t.answers(says(code));
      const other = { ...REF, channelId: "G0OTHER" };
      await t.members.fill(other);
      expect(t.members.refused(other)).toBe(refused);
      expect(t.kept()).toBeNull();
      expect(await t.members.appFailure(ASKER)).toBeNull();
      expect(t.warnings.at(-1)).toMatchObject({ slack_error: code });
    },
  );

  test.each([
    ["slack_cursor_stalled", undefined],
    ["overtaken", "overtaken"],
    ["stale_read", "stale"],
  ] as const)("%s is logged and not kept", async (reason, remembers) => {
    const t = setup(remembers ? { remembers } : {});
    if (!remembers) {
      t.answers(() =>
        Response.json({
          ok: true,
          members: [],
          response_metadata: { next_cursor: "again" },
        }),
      );
    }
    await t.members.fill(REF);
    expect(t.kept()).toBeNull();
    expect(t.warnings.at(-1)).toMatchObject({ reason });
  });
});

describe("asking again", () => {
  test("a 429 holds the channel, and dates the next check, as long as Slack said", async () => {
    const t = setup();
    t.answers(rateLimited(300));
    const question = { ...REF, userId: PERSON };
    expect(await t.members.cachedMembership(question)).toBe("pending");
    await t.members.idle();
    expect(await t.members.appFailure(ASKER)).toEqual({
      cause: "rate_limited",
      againAt: new Date("2026-12-26T10:05:00.000Z"),
      linked: true,
    });
    t.advance(299_000);
    expect(await t.members.cachedMembership(question)).toBe("unconfirmed");
    await t.members.appFailure(ASKER);
    await t.members.idle();
    expect(t.calls()).toBe(1);
    t.advance(1_000);
    expect(await t.members.cachedMembership(question)).toBe("pending");
    await t.members.idle();
    expect(t.calls()).toBe(2);
  });

  test("reading the failure asks Slack again once it is due, and it is gone when Slack answers", async () => {
    const t = setup();
    t.answers(says("internal_error"));
    await t.members.fill(REF);
    t.answers(() => Response.json({ ok: true, members: ["U0ONE"] }));

    t.advance(59_000);
    expect(await t.members.appFailure(ASKER)).not.toBeNull();
    await t.members.idle();
    expect(t.calls()).toBe(1);

    t.advance(1_000);
    expect(await t.members.appFailure(ASKER)).not.toBeNull();
    await t.members.idle();
    expect(t.calls()).toBe(2);
    expect(await t.members.appFailure(ASKER)).toBeNull();
  });

  test("a failure another process kept is not asked about before it is due", async () => {
    const t = setup({
      checks: {
        failureFor: async () => ({
          installationId: INSTALL,
          agentId: AGENT,
          channelId: REF.channelId,
          cause: "rate_limited",
          againAt: new Date("2026-12-26T10:05:00.000Z"),
          due: false,
          linked: true,
        }),
      },
    });
    expect(await t.members.appFailure(ASKER)).not.toBeNull();
    await t.members.idle();
    expect(t.calls()).toBe(0);
  });

  test("a failure that cannot be kept leaves the check's own answer as it is", async () => {
    const down = async () => {
      throw new Error("down");
    };
    const t = setup({ checks: { failed: down, answered: down } });
    const question = { ...REF, userId: PERSON };
    expect(await t.members.membership(question)).toBe("member");
    t.answers(says("internal_error"));
    expect(await t.members.membership(question)).toBe("unconfirmed");
    expect(t.warnings).toContainEqual(
      expect.objectContaining({ event: "slack.member_check.not_kept" }),
    );
  });
});
