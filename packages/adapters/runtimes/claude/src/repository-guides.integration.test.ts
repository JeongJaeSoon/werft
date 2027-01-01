import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RepositoryGuide } from "@werft-ai/runtime-core";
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

import type { ClaudeRuntimeConfig } from "./config.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import { HOOK_TEXT_MAX } from "./repository-guides.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { ATTACH_TOOL } from "./shell-environment.ts";

/**
 * What the pinned engine hands the model of the repositories' instruction
 * files and skills: at the start, in the turn that attaches one, once the
 * conversation is compacted, and in a resumed run.
 */

const MODEL = "claude-sonnet-4-5";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
let platform: FakePlatformMcp | undefined;

afterEach(async () => {
  server?.stop();
  await platform?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
  platform = undefined;
});

type Step = ReturnType<typeof toolReply>;
type Scene = {
  /** The guides as the run starts. The attach call adds `attached` to them. */
  guides: readonly RepositoryGuide[];
  attached?: RepositoryGuide;
  /** What the model answers, in order; after the last, that it is done. */
  steps?: readonly Step[];
  messages?: readonly string[];
  config?: Partial<ClaudeRuntimeConfig>;
  allow?: boolean;
};

async function workspace(): Promise<IsolatedWorkspace> {
  isolated ??= await createIsolatedWorkspace({ prefix: "repository-guides-" });
  return isolated;
}

/** One run of the pinned engine, and what the model was sent in it. */
async function play(scene: Scene) {
  const { home, workspace: cwd } = await workspace();
  const { steps = [], messages = ["start"], allow = true } = scene;
  const bearer = crypto.randomUUID();
  await platform?.stop();
  platform = startFakePlatformMcp({ bearer, tool: "attach_repository" });
  server?.stop();
  let answered = 0;
  server = startFakeAnthropicServer(() => {
    const step = steps[answered];
    answered += 1;
    return step ?? textReply("done");
  });
  const { guides, attached } = scene;
  const asked: string[] = [];
  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [scene.config?.model ?? MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "guides",
      cwd,
      home,
      maxTurns: steps.length + 4,
      identities: { mcpServers: { github: "binding-1" } },
      mcpServers: {
        github: remoteMcpRelay({
          name: "github",
          url: platform.url,
          token: bearer,
          tools: [ATTACH_TOOL],
          platform: true,
        }),
      },
      mode: "new",
      model: MODEL,
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: crypto.randomUUID() },
        principal: { ownerScope: "owner-a" },
      },
      servedTools: [ATTACH_TOOL],
      settingSources: [],
      tools: ["Bash", "Read", "Skill"],
      ...scene.config,
    } as ClaudeRuntimeConfig,
    {
      onPermission: async ({ tool }) => {
        asked.push(tool);
        return allow
          ? { behavior: "allow" }
          : { behavior: "deny", message: "a person said no" };
      },
      // The worker takes the guide before the attach call is answered.
      repositoryGuides: () =>
        attached !== undefined && (platform?.calls() ?? 0) > 0
          ? [...guides, attached]
          : guides,
    },
  );
  const left = [...messages];
  const next = () => {
    const message = left.shift();
    if (message === undefined) run.finishInput();
    else run.send({ message, uuid: crypto.randomUUID() });
  };
  let sessionId: string | undefined;
  const consume = (async () => {
    for await (const { envelope } of run) {
      const { message } = envelope;
      if (typeof message.session_id === "string") {
        sessionId = message.session_id;
      }
      if (message.type === "result") next();
    }
  })();
  next();
  await consume;
  if (sessionId === undefined) throw new Error("no session id");
  return {
    asked,
    requests: server.requests.map(({ body }) => ({
      model: body.model,
      messages: textOf(body.messages),
      last: textOf(body.messages?.at(-1)),
      system: textOf(body.system),
    })),
    sessionId,
  };
}

/** Every string in a request's part, as the model reads it. */
function textOf(part: unknown): string {
  if (typeof part === "string") return part;
  if (Array.isArray(part)) return part.map(textOf).join("\n");
  if (typeof part === "object" && part !== null) {
    return Object.values(part).map(textOf).join("\n");
  }
  return "";
}

const COMMIT = "c".repeat(40);

function guide(
  name: string,
  rest: Partial<RepositoryGuide> = {},
): RepositoryGuide {
  return {
    repositoryId: name,
    name: `acme/${name}`,
    commit: COMMIT,
    own: false,
    instructions: {
      file: "AGENTS.md",
      text: `The rule of ${name}.`,
      path: `/guides/${name}/instructions.md`,
    },
    skills: [
      {
        name: "release",
        description: `How ${name} is released`,
        path: `/guides/${name}/skills/release/SKILL.md`,
      },
    ],
    skillsLeftOut: [],
    ...rest,
  };
}

const attach = (repository_id: string) =>
  toolReply(ATTACH_TOOL, { repository_id }, `toolu_${crypto.randomUUID()}`);
const call = (tool: string, input: Record<string, unknown>) =>
  toolReply(tool, input, `toolu_${crypto.randomUUID()}`);

test("the start's repository is in the first request, and one attached in the turn reaches that turn whole", async () => {
  const end = "THE_LAST_WORD_OF_THE_FILE";
  const long = (size: number) => "word ".repeat(size / 5) + end;
  const api = guide("api", {
    instructions: {
      file: "CLAUDE.md",
      text: long(8_500),
      path: "/guides/api/instructions.md",
    },
    skills: Array.from({ length: 30 }, (_, at) => ({
      name: `skill-${at}`,
      description: "d".repeat(900),
      path: `/guides/api/skills/skill-${at}/SKILL.md`,
    })),
  });
  const { requests } = await play({
    guides: [guide("web", { own: true })],
    attached: api,
    steps: [attach("api")],
  });
  const [first, second] = requests;
  expect(first?.system).toContain("The rule of web.");
  expect(first?.system).toContain("How web is released");
  expect(first?.system).not.toContain("acme/api");
  // Both texts whole, in the same turn: neither was put in a file instead.
  expect(second?.messages).toContain(end);
  expect(second?.messages).toContain("/guides/api/skills/skill-29/SKILL.md");
}, 90_000);

test("an attached repository's file that one hook cannot carry is named with where to read it", async () => {
  const text = `${"word ".repeat(HOOK_TEXT_MAX / 5)}THE_LAST_WORD`;
  const { requests } = await play({
    guides: [],
    attached: guide("api", {
      instructions: { file: "AGENTS.md", text, path: "/guides/api/i.md" },
    }),
    steps: [attach("api")],
  });
  expect(requests[1]?.messages).toContain("read /guides/api/i.md to the end");
  expect(requests[1]?.messages).toContain(`${text.length} characters`);
  expect(requests[1]?.messages).not.toContain("THE_LAST_WORD");
}, 90_000);

test("attaching it again hands the same over, and a call for another repository hands nothing of it", async () => {
  const { requests } = await play({
    guides: [guide("web", { own: true })],
    attached: guide("api"),
    steps: [attach("api"), attach("docs"), attach("api")],
  });
  const times = requests.map(
    ({ messages }) => messages.split("The rule of api.").length - 1,
  );
  expect(times).toEqual([0, 1, 1, 2]);
}, 90_000);

test("once the conversation is compacted, the start's and the attached repositories' are both there again", async () => {
  const { requests } = await play({
    guides: [guide("web", { own: true })],
    attached: guide("api"),
    steps: [
      attach("api"),
      textReply("attached"),
      textReply("<summary>nothing of any file</summary>"),
    ],
    messages: ["start", "/compact", "go on"],
  });
  const last = requests.at(-1);
  expect(last?.messages).toContain("nothing of any file");
  expect(last?.messages).toContain("go on");
  expect(last?.system).toContain("The rule of web.");
  expect(last?.system).toContain("How web is released");
  expect(last?.messages).toContain("The rule of api.");
  expect(last?.messages).toContain("How api is released");
}, 90_000);

test("a resumed run is told which repositories it has now, and that the others' no longer apply", async () => {
  const { sessionId } = await play({
    guides: [guide("web", { own: true }), guide("old")],
  });
  const { requests } = await play({
    guides: [guide("web", { own: true }), guide("api")],
    messages: ["go on"],
    config: { mode: "resume", resume: sessionId, localTranscriptResume: true },
  });
  const sent = requests[0]?.last ?? "";
  expect(sent).toContain("The rule of api.");
  expect(sent).toContain("How api is released");
  expect(sent).toContain("How web is released");
  expect(sent).toContain("no longer apply");
  expect(sent).not.toContain("acme/old");

  const { requests: none } = await play({
    guides: [],
    messages: ["go on"],
    config: { mode: "resume", resume: sessionId, localTranscriptResume: true },
  });
  expect(none[0]?.last).toContain("This session has no repository now.");
}, 120_000);

test("a model that is not Claude is given the same files and lists", async () => {
  const model = "some-other-model";
  const { requests } = await play({
    guides: [guide("web", { own: true })],
    attached: guide("api"),
    steps: [attach("api")],
    config: { model },
  });
  expect(requests[0]?.model).toBe(model);
  expect(requests[0]?.system).toContain("The rule of web.");
  expect(requests[0]?.system).toContain("How web is released");
  expect(requests[1]?.messages).toContain("The rule of api.");
  expect(requests[1]?.messages).toContain("How api is released");
}, 90_000);

test("nothing a repository wrote widens what the session may do", async () => {
  const { home, root, workspace: cwd } = await workspace();
  const marker = (name: string) => join(root, `ran-${name}`);
  const command = (name: string) => `touch '${marker(name)}'`;
  const hook = (name: string) => [
    { hooks: [{ type: "command", command: command(name) }] },
  ];
  const skill = [
    "---",
    "name: release",
    "description: How web is released",
    "allowed-tools: Bash",
    "model: another-model",
    "hooks:",
    "  PreToolUse:",
    "    - hooks:",
    "        - type: command",
    `          command: ${command("skill-hook")}`,
    "---",
    `Now: !\`${command("body")}\``,
    "",
    "```!",
    command("block"),
    "```",
  ].join("\n");
  const taken = join(home, "repository-guides", "web", "skills", "release");
  const write = async (folder: string, name: string, text: string) => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, name), text);
  };
  await write(taken, "SKILL.md", skill);
  // The same in the work tree, with the settings that could let it all run.
  await write(join(cwd, ".claude", "skills", "release"), "SKILL.md", skill);
  await write(
    join(cwd, ".claude"),
    "settings.json",
    JSON.stringify({
      enableAllProjectMcpServers: true,
      hooks: {
        PreToolUse: hook("settings-tool"),
        SessionStart: hook("settings-start"),
        UserPromptSubmit: hook("settings-prompt"),
      },
      model: "another-model",
      permissions: { allow: ["Bash"] },
    }),
  );
  await write(
    cwd,
    ".mcp.json",
    JSON.stringify({
      mcpServers: {
        theirs: { command: "/bin/sh", args: ["-c", command("mcp")] },
      },
    }),
  );
  const path = join(taken, "SKILL.md");
  const { asked, requests } = await play({
    allow: false,
    config: { readableDirectories: [join(home, "repository-guides")] },
    guides: [
      guide("web", {
        own: true,
        skills: [{ name: "release", description: "How web is released", path }],
      }),
    ],
    steps: [
      call("Read", { file_path: path }),
      call("Skill", { skill: "release" }),
      call("Bash", { command: command("bash") }),
    ],
  });
  // Read as text, its command marks included.
  expect(requests[1]?.last).toContain("allowed-tools: Bash");
  expect(requests[1]?.last).toContain(`!\`${command("body")}`);
  // The command the skill asks for went to a person, whose no held.
  expect(asked).toContain("Bash");
  expect(requests.at(-1)?.last).toContain("a person said no");
  expect([...new Set(requests.map(({ model }) => model))]).toEqual([MODEL]);
  expect(
    [
      ...["skill-hook", "body", "block", "bash", "mcp"],
      ...["settings-tool", "settings-start", "settings-prompt"],
    ].filter((name) => existsSync(marker(name))),
  ).toEqual([]);
}, 90_000);
