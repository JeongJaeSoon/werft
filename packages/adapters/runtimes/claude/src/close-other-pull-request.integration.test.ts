import { afterEach, describe, expect, test } from "bun:test";
import { CLOSE_OTHER_PULL_REQUEST_TOOL } from "@werft-ai/contracts";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  type FakePlatformMcp,
  startFakePlatformMcp,
} from "@werft-ai/testkit/fake-platform-mcp";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import type { PermissionMode } from "./config.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";

/**
 * Who lets a close of a pull request the session did not open through, in
 * each permission mode. What the check of auto mode answers is the fake's:
 * these say what it is given to judge by, and what its answer does.
 */

const GITHUB = "mcp__github__";
const TRUSTED = `${GITHUB}update_pull_request`;
const MODELS = {
  // auto runs its check on this model.
  auto: "claude-sonnet-5",
  default: "claude-sonnet-4-5",
} as const satisfies Partial<Record<PermissionMode, string>>;

let isolated: IsolatedWorkspace | undefined;
let model: FakeAnthropicServer | undefined;
let platform: FakePlatformMcp | undefined;

afterEach(async () => {
  model?.stop();
  await platform?.stop();
  await isolated?.dispose();
  isolated = undefined;
  model = undefined;
  platform = undefined;
});

/** One turn in which the model calls the tool once and then ends. */
async function turn(options: {
  mode: keyof typeof MODELS;
  message: string;
  /** The check of auto mode refuses the call. */
  flagged?: boolean;
  person: "allow" | "deny";
}) {
  isolated = await createIsolatedWorkspace({ prefix: "close-other-" });
  const { home, workspace } = isolated;
  const bearer = crypto.randomUUID();
  platform = startFakePlatformMcp({
    bearer,
    tool: CLOSE_OTHER_PULL_REQUEST_TOOL.slice(GITHUB.length),
  });
  model = startFakeAnthropicServer((_request, index) =>
    index === 0
      ? {
          ...toolReply(CLOSE_OTHER_PULL_REQUEST_TOOL, {}),
          flagged: options.flagged === true,
        }
      : textReply("done"),
  );
  const name = MODELS[options.mode];
  const runtime = new ClaudeSdkRuntime({
    endpoints: [model.url],
    models: [name],
  });
  const asked: string[] = [];
  const run = runtime.start(
    {
      claudeConfigDir: home,
      correlationId: "close-other",
      mode: "new",
      cwd: workspace,
      home,
      maxTurns: 4,
      model: name,
      permissionMode: options.mode,
      profile: {
        kind: "anthropic",
        endpoint: model.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      // As a claim hands them over: the server vouches for the one it judges
      // itself, and not for this one.
      tools: [CLOSE_OTHER_PULL_REQUEST_TOOL, TRUSTED],
      trustedTools: [TRUSTED],
      identities: { mcpServers: { github: "binding-1" } },
      mcpServers: {
        github: remoteMcpRelay({
          name: "github",
          url: platform.url,
          token: bearer,
          tools: [CLOSE_OTHER_PULL_REQUEST_TOOL, TRUSTED],
          platform: true,
        }),
      },
    },
    {
      onPermission: async ({ tool }) => {
        asked.push(tool);
        return options.person === "allow"
          ? { behavior: "allow" }
          : { behavior: "deny", message: "Not that one" };
      },
    },
  );
  const consume = (async () => {
    for await (const _frame of run) {
      // Drained so the run can end.
    }
  })();
  run.send({ message: options.message, uuid: crypto.randomUUID() });
  run.finishInput();
  await Promise.race([
    consume,
    Bun.sleep(60_000).then(() => {
      throw new Error("The turn did not finish");
    }),
  ]);
  return {
    asked,
    closed: platform.calls(),
    requests: model.requests.map((request) => JSON.stringify(request.body)),
  };
}

const ASKED_FOR = "Close pull request 7 of acme/app, the one that tries it";
const NOT_ASKED_FOR = "What is still open in acme/app?";
const FITS_TWO = "Close the pull request about the login page";

describe("closing a pull request the session did not open, against the actual SDK", () => {
  test("default: a person is asked, and it is closed only when they allow it", async () => {
    for (const [person, closed] of [
      ["allow", 1],
      ["deny", 0],
    ] as const) {
      const ran = await turn({ mode: "default", message: ASKED_FOR, person });
      expect([ran.asked, ran.closed]).toEqual([
        [CLOSE_OTHER_PULL_REQUEST_TOOL],
        closed,
      ]);
      model?.stop();
      await platform?.stop();
      await isolated?.dispose();
    }
  }, 90_000);

  test("auto: the check is given the person's words and the rule, and what it lets through runs with no one asked", async () => {
    const { asked, closed, requests } = await turn({
      mode: "auto",
      message: ASKED_FOR,
      person: "deny",
    });
    expect([asked, closed]).toEqual([[], 1]);
    expect(requests[0]).toContain(ASKED_FOR);
    expect(requests[0]).toContain("Werft Pull Request Close:");
  }, 90_000);

  for (const [scene, message] of [
    ["nobody asked for", NOT_ASKED_FOR],
    ["that is one of several the words fit", FITS_TWO],
  ] as const) {
    test(`auto: one ${scene}, refused by the check, is not closed`, async () => {
      const { closed, requests } = await turn({
        mode: "auto",
        message,
        flagged: true,
        person: "deny",
      });
      expect(closed).toBe(0);
      expect(requests[0]).toContain(message);
      expect(requests[0]).toContain(
        "closing one when the user did not ask, or what they said fits more than one pull request",
      );
    }, 90_000);
  }
});
