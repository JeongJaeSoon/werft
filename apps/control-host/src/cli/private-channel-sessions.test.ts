import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  openSecret,
  type SecretAadFields,
  SecretKey,
  type SecretOwnerRef,
  sealSecret,
  UsageError,
} from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createSlackBotApi } from "../wiring/chat-slack.ts";
import {
  PRIVATE_CHANNEL_SESSIONS_EXIT,
  type PrivateChannelSessionsCommand,
  parsePrivateChannelSessionsCommand,
  runPrivateChannelSessions,
  slackOfAgents,
} from "./private-channel-sessions.ts";
import {
  type CliCase,
  type CliOption,
  type CliParts,
  expectCase,
  notUuid,
  readAs,
  refusedAs,
  uuidAnyCase,
  withOption,
  withoutOption,
  withPositionals,
  withValue,
} from "./test-support/cli-argv.ts";

const WORKSPACE = "019A0000-0000-7000-8000-0000000000F1";
const AGENT = "019a0000-0000-7000-8000-0000000000a1";

const CHANNEL_SESSIONS_USAGE =
  "Usage: bun run apps/control-host/src/cli/private-channel-sessions.ts plan [--workspace <workspace_id> | --agent <agent_id>]";
const UNREADABLE = "unknown option or argument, or an option without its value";

type ChannelSessionsCase = CliCase<PrivateChannelSessionsCommand>;

const channelSessionsRefusal = (reason: string) =>
  `${reason}\n${CHANNEL_SESSIONS_USAGE}`;

const channelSessionsCase: fc.Arbitrary<ChannelSessionsCase> = fc
  .record({
    command: fc.constantFrom("plan" as const, "apply" as const),
    filter: fc.constantFrom(undefined, "workspace" as const, "agent" as const),
    id: uuidAnyCase,
    other: uuidAnyCase,
  })
  .chain(({ command, filter, id, other }) => {
    const parts: CliParts = {
      positionals: [command],
      options: filter === undefined ? [] : [[filter, id.typed]],
    };
    const both = withOption(
      filter === undefined ? withOption(parts, ["workspace", id.typed]) : parts,
      [filter === "agent" ? "workspace" : "agent", other.typed],
    );
    return fc.oneof(
      readAs<PrivateChannelSessionsCommand>(parts, {
        command,
        filter:
          filter === undefined
            ? {}
            : filter === "workspace"
              ? { workspaceId: id.id }
              : { agentId: id.id },
      }),
      fc.oneof(
        fc
          .constantFrom("move", "Plan", "apply-all", "")
          .chain((word) =>
            refusedAs(
              "unknown command",
              withPositionals(parts, [word]),
              CHANNEL_SESSIONS_USAGE,
            ),
          ),
        fc
          .constantFrom("extra", "", "   ")
          .chain((word) =>
            refusedAs(
              "extra positional",
              withPositionals(parts, [command, word]),
              CHANNEL_SESSIONS_USAGE,
            ),
          ),
        fc
          .constantFrom<CliOption>(["dry-run"], ["workspaces", "x"], ["all"])
          .chain((option) =>
            refusedAs(
              "unknown option",
              withOption(parts, option),
              channelSessionsRefusal(UNREADABLE),
            ),
          ),
        refusedAs(
          "--workspace and --agent",
          both,
          channelSessionsRefusal("give at most one of --workspace and --agent"),
        ),
        fc
          .constantFrom("workspace", "agent")
          .chain((name) =>
            refusedAs(
              "option without value",
              withoutOption(parts, name),
              channelSessionsRefusal(UNREADABLE),
              [`--${name}`],
            ),
          ),
        ...(filter === undefined
          ? []
          : [
              fc
                .oneof(notUuid, fc.constantFrom("", " ", "   "))
                .chain((value) =>
                  refusedAs(
                    `--${filter} not a UUID`,
                    withValue(parts, filter, value),
                    channelSessionsRefusal(`--${filter} must be a UUID`),
                  ),
                ),
            ]),
      ),
    );
  });

const CHANNEL_SESSIONS_EXAMPLES: [ChannelSessionsCase][] = [
  [{ kind: "empty argv", argv: [], refused: CHANNEL_SESSIONS_USAGE }],
  [
    {
      kind: "unknown command",
      argv: ["move"],
      refused: CHANNEL_SESSIONS_USAGE,
    },
  ],
  [
    {
      kind: "extra positional",
      argv: ["plan", "extra"],
      refused: CHANNEL_SESSIONS_USAGE,
    },
  ],
  [
    {
      kind: "--workspace and --agent",
      argv: ["plan", "--workspace", WORKSPACE, "--agent", AGENT],
      refused: channelSessionsRefusal(
        "give at most one of --workspace and --agent",
      ),
    },
  ],
  [
    {
      kind: "--agent not a UUID",
      argv: ["plan", "--agent", "not-a-uuid"],
      refused: channelSessionsRefusal("--agent must be a UUID"),
    },
  ],
  [
    {
      kind: "option without value",
      argv: ["plan", "--agent"],
      refused: channelSessionsRefusal(UNREADABLE),
    },
  ],
  [
    {
      kind: "unknown option",
      argv: ["plan", "--dry-run"],
      refused: channelSessionsRefusal(UNREADABLE),
    },
  ],
];

describe("parsePrivateChannelSessionsCommand", () => {
  test("plan and apply, for everything, a workspace or an agent", () => {
    expect(parsePrivateChannelSessionsCommand(["plan"])).toEqual({
      command: "plan",
      filter: {},
    });
    expect(
      parsePrivateChannelSessionsCommand(["apply", "--workspace", WORKSPACE]),
    ).toEqual({
      command: "apply",
      filter: { workspaceId: WORKSPACE.toLowerCase() },
    });
    expect(
      parsePrivateChannelSessionsCommand(["plan", "--agent", AGENT]),
    ).toEqual({ command: "plan", filter: { agentId: AGENT } });
  });

  test("any argv of a plan or apply reads as that command, and one wrong part in it is a usage error", () => {
    assertProperty(
      fc.property(channelSessionsCase, (testCase) =>
        expectCase(
          parsePrivateChannelSessionsCommand,
          {
            errorName: UsageError.name,
            usage: CHANNEL_SESSIONS_USAGE,
          },
          testCase,
        ),
      ),
      { examples: CHANNEL_SESSIONS_EXAMPLES },
    );
  });
});

describe("runPrivateChannelSessions", () => {
  const io = (env: Record<string, string | undefined>) => {
    const err: string[] = [];
    let opened = 0;
    return {
      err,
      opened: () => opened,
      io: {
        env,
        out: () => {},
        err: (line: string) => err.push(line),
        loadKey: async () => null,
        openDatabase: async () => {
          opened += 1;
          throw new Error("not reached");
        },
      },
    };
  };

  test("without DATABASE_URL or the master key it stops before the database", async () => {
    const none = io({});
    expect(await runPrivateChannelSessions(["plan"], none.io)).toBe(
      PRIVATE_CHANNEL_SESSIONS_EXIT.usage,
    );
    expect(none.err[0]).toContain("DATABASE_URL is required");
    const keyless = io({ DATABASE_URL: "postgres://db.invalid/werft" });
    expect(await runPrivateChannelSessions(["apply"], keyless.io)).toBe(
      PRIVATE_CHANNEL_SESSIONS_EXIT.usage,
    );
    expect(keyless.err[0]).toContain("master_key_missing");
    expect(keyless.opened()).toBe(0);
  });
});

describe("slackOfAgents", () => {
  const APP = "019a0000-0000-7000-8000-0000000000b1";
  const place = {
    workspaceId: WORKSPACE.toLowerCase(),
    agentId: AGENT,
    installationId: "019a0000-0000-7000-8000-0000000000c1",
    teamId: "T0TEAM",
    channelId: "C0CHANNEL",
  };
  const fields: SecretAadFields = {
    id: "019a0000-0000-7000-8000-0000000000e1",
    workspaceId: place.workspaceId,
    ownerRef: `slack_app:${APP}` as SecretOwnerRef,
    purpose: "slack_bot_token",
    secretVersion: 1,
    keyVersion: 1,
  };
  const newKey = () =>
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST");
  const app = async () => ({ id: APP }) as never;
  // Never reached: each case ends before there is anything to ask Slack with.
  const api = {} as Parameters<typeof slackOfAgents>[0]["api"];

  test("a bot credential sealed under another key leaves the channel unread as master_key_mismatch", async () => {
    const sealed = sealSecret(newKey(), fields, "sealed by the API");
    // The command's own key, which is not the one the API sealed with.
    const commandKey = newKey();
    const slack = slackOfAgents({
      apps: { findForAgent: app },
      secrets: { get: async () => openSecret(commandKey, fields, sealed) },
      api,
    });
    expect(await slack.kindOf(place)).toEqual({
      unconfirmed: "master_key_mismatch",
    });
  });

  test("an agent with no app is SLACK_NOT_INSTALLED, and an error without a code stays failed", async () => {
    const none = slackOfAgents({
      apps: { findForAgent: async () => null },
      secrets: { get: async () => null },
      api,
    });
    expect(await none.kindOf(place)).toEqual({
      unconfirmed: "SLACK_NOT_INSTALLED",
    });
    const broken = slackOfAgents({
      apps: { findForAgent: app },
      secrets: {
        get: async () => {
          throw new Error("the database went away");
        },
      },
      api,
    });
    expect(await broken.kindOf(place)).toEqual({ unconfirmed: "failed" });
  });

  const readable = (fetchImpl: typeof fetch) => {
    const commandKey = newKey();
    const sealed = sealSecret(commandKey, fields, "bot-token-for-test");
    return slackOfAgents({
      apps: { findForAgent: app },
      secrets: { get: async () => openSecret(commandKey, fields, sealed) },
      api: createSlackBotApi({ fetch: fetchImpl }),
    });
  };
  const answer = (body: unknown, status = 200) =>
    (async () => Response.json(body, { status })) as unknown as typeof fetch;

  test("a conversation Slack calls a direct message is unconfirmed as dm, not taken for a channel kind", async () => {
    const slack = readable(
      answer({ ok: true, channel: { id: "D0DM", is_im: true } }),
    );
    expect(await slack.kindOf(place)).toEqual({ unconfirmed: "dm" });
  });

  describe("memberIds says why the list went unread", () => {
    test("a Slack error answer gives its code", async () => {
      const slack = readable(answer({ ok: false, error: "missing_scope" }));
      expect(await slack.memberIds(place)).toEqual({
        unconfirmed: "slack_error:missing_scope",
      });
    });

    test("rate limiting, an HTTP failure and no answer are told apart", async () => {
      expect(await readable(answer({}, 429)).memberIds(place)).toEqual({
        unconfirmed: "slack_error:ratelimited",
      });
      expect(await readable(answer("<html>", 502)).memberIds(place)).toEqual({
        unconfirmed: "http_502",
      });
      const down = (async () => {
        throw new TypeError("connect ECONNREFUSED with the token in it");
      }) as unknown as typeof fetch;
      expect(await readable(down).memberIds(place)).toEqual({
        unconfirmed: "unreachable",
      });
    });

    test("20,000 members are read whole, following every cursor", async () => {
      let pages = 0;
      const ids = (page: number) =>
        Array.from({ length: 1000 }, (_, n) => `U${page * 1000 + n}`);
      const many = (async () => {
        const page = pages;
        pages += 1;
        return Response.json({
          ok: true,
          members: ids(page),
          response_metadata: { next_cursor: page === 19 ? "" : `c${page}` },
        });
      }) as unknown as typeof fetch;
      const read = await readable(many).memberIds(place);
      expect(pages).toBe(20);
      expect("memberIds" in read && read.memberIds.length).toBe(20_000);
      expect("memberIds" in read && read.memberIds.includes("U19999")).toBe(
        true,
      );
    });

    test("a cursor already followed ends the read as slack_cursor_stalled with its pages", async () => {
      let pages = 0;
      const looping = (async () => {
        const page = pages;
        pages += 1;
        return Response.json({
          ok: true,
          members: [`U${page}`],
          response_metadata: { next_cursor: page === 2 ? "c0" : `c${page}` },
        });
      }) as unknown as typeof fetch;
      expect(await readable(looping).memberIds(place)).toEqual({
        unconfirmed: "slack_cursor_stalled",
        pages: 3,
      });
      expect(pages).toBe(3);
    });

    test("any other error leaves only its name", async () => {
      const key = newKey();
      const sealed = sealSecret(key, fields, "bot-token-for-test");
      const again = slackOfAgents({
        apps: { findForAgent: app },
        secrets: { get: async () => openSecret(key, fields, sealed) },
        api: {
          channelMembers: async () => {
            throw new RangeError("sk-secret-in-the-message");
          },
        } as never,
      });
      expect(await again.memberIds(place)).toEqual({
        unconfirmed: "exception:RangeError",
      });
    });
  });
});
