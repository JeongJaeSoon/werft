import { afterEach, describe, expect, test } from "bun:test";
import { access, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { BuiltinToolValues } from "./builtin-tools.ts";
import type { ClaudeRuntimeConfig, PermissionMode } from "./config.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";

/**
 * What an agent's settings say of the built-in tools, kept by the pinned
 * engine in both modes a session runs in: a blocked tool is in no list and
 * runs nothing, and each call of an asked one goes to a person, held for
 * their own answer.
 */

const MODELS = { auto: "claude-sonnet-5", default: "claude-sonnet-4-5" };
const MODES = ["auto", "default"] as const satisfies PermissionMode[];
const TOOLS = [
  "Read",
  "Edit",
  "Write",
  "NotebookEdit",
  "Bash",
  "WebFetch",
  "WebSearch",
];

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

type Call = { tool: string; input: Record<string, unknown> };
type Places = { workspace: string; memory: string };

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** One turn that makes `calls` one after another. */
async function turn(options: {
  mode: (typeof MODES)[number];
  builtinTools?: ClaudeRuntimeConfig["builtinTools"];
  calls: (places: Places) => Call[];
  answer?: "allow" | "deny";
  memory?: boolean;
}) {
  isolated = await createIsolatedWorkspace({ prefix: "builtin-tools-" });
  const { home, workspace } = isolated;
  const memory = join(home, "memory");
  await mkdir(memory);
  await writeFile(join(workspace, "here.txt"), "before\n");
  const calls = options.calls({ workspace, memory });
  const offered = new Set<string>();
  const results: { error: boolean; text: string }[] = [];
  let told = "";
  server = startFakeAnthropicServer((request) => {
    const messages = JSON.stringify(request.body.messages ?? []);
    if (!messages.includes("BUILTIN_PROBE")) return textReply("auxiliary");
    told = messages;
    for (const { name } of (request.body.tools ?? []) as { name?: string }[]) {
      if (name !== undefined) offered.add(name);
    }
    results.length = 0;
    for (const message of (request.body.messages ?? []) as {
      content?: unknown;
    }[]) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block.type !== "tool_result") continue;
        results.push({
          error: block.is_error === true,
          text: JSON.stringify(block.content),
        });
      }
    }
    const call = calls[results.length];
    return call === undefined
      ? textReply("done")
      : toolReply(call.tool, call.input, `toolu_${results.length}`);
  });
  const model = MODELS[options.mode];
  const asked: { tool: string; held: boolean; offer: boolean }[] = [];
  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [model],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "builtin-tools",
      mode: "new",
      cwd: workspace,
      home,
      maxTurns: 12,
      model,
      permissionMode: options.mode,
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: TOOLS,
      ...(options.builtinTools === undefined
        ? {}
        : { builtinTools: options.builtinTools }),
      ...(options.memory === true ? { memoryDirectory: memory } : {}),
    },
    {
      onPermission: async ({ tool, held, suggestedRules }) => {
        asked.push({
          tool,
          held: held === true,
          offer: suggestedRules !== undefined,
        });
        return options.answer === "allow"
          ? { behavior: "allow" }
          : { behavior: "deny", message: "Nobody allows it here" };
      },
    },
  );
  run.send({ message: "BUILTIN_PROBE", uuid: crypto.randomUUID() });
  run.finishInput();
  await Promise.race([
    (async () => {
      for await (const _frame of run) {
        // Drained so the run can end.
      }
    })(),
    Bun.sleep(60_000).then(() => {
      throw new Error("The turn did not finish");
    }),
  ]);
  return {
    asked,
    offered,
    results,
    told,
    wrote: (name: string) => exists(join(workspace, name)),
    here: () => readFile(join(workspace, "here.txt"), "utf8"),
    remembered: (name: string) =>
      readFile(join(memory, name), "utf8").catch(() => null),
  };
}

const shell = (file: string) => (places: Places) => ({
  tool: "Bash",
  input: {
    command: `touch ${join(places.workspace, file)}`,
    description: "make a file",
  },
});
const write = (file: string) => (places: Places) => ({
  tool: "Write",
  input: { file_path: join(places.workspace, file), content: "new\n" },
});
const both = (places: Places) => [
  shell("by-shell")(places),
  write("by-write")(places),
];
const FILES = ["Edit", "Write", "NotebookEdit"];
const WEB = ["WebFetch", "WebSearch"];

describe("a blocked built-in tool", () => {
  test.each(MODES)(
    "%s: leaves the list and runs nothing, and the other tools go on",
    async (mode) => {
      const noShell = await turn({
        mode,
        builtinTools: { ask: [], block: ["Bash"] },
        calls: both,
        answer: "allow",
      });
      expect([...noShell.offered].sort()).toEqual(
        TOOLS.filter((tool) => tool !== "Bash").sort(),
      );
      expect(await noShell.wrote("by-shell")).toBe(false);
      expect(await noShell.wrote("by-write")).toBe(true);
      await isolated?.dispose();

      const noFiles = await turn({
        mode,
        builtinTools: { ask: [], block: [...FILES, ...WEB] },
        calls: both,
        answer: "allow",
      });
      expect([...noFiles.offered].sort()).toEqual(["Bash", "Read"]);
      // The shell still changes files: it is a tool of its own.
      expect(await noFiles.wrote("by-shell")).toBe(true);
      expect(await noFiles.wrote("by-write")).toBe(false);
      expect(noFiles.results.map(({ error }) => error)).toEqual([false, true]);
    },
    120_000,
  );

  test("the turn ends with an answer though every one is blocked, and the model is told why and who changes it", async () => {
    const seen = await turn({
      mode: "auto",
      builtinTools: { ask: [], block: ["Bash", ...FILES, ...WEB] },
      calls: () => [],
    });
    expect([...seen.offered]).toEqual(["Read"]);
    expect(seen.told).toContain(
      "This agent's settings turn off running shell commands and changing files and the web.",
    );
    expect(seen.told).toContain("도구와 격리");
  }, 90_000);

  test("one that nothing is said of is told of nothing", async () => {
    const seen = await turn({ mode: "auto", calls: () => [] });
    expect(seen.told).not.toContain("settings turn off");
    expect([...seen.offered].sort()).toEqual([...TOOLS].sort());
  }, 90_000);
});

describe("an asked built-in tool", () => {
  test("auto: unsaid, no one is asked", async () => {
    const seen = await turn({ mode: "auto", calls: both });
    expect(seen.asked).toEqual([]);
    expect(await seen.wrote("by-shell")).toBe(true);
    expect(await seen.wrote("by-write")).toBe(true);
  }, 90_000);

  // The console says this to whoever manages an agent with such a model.
  test("default: unsaid, everyday commands, files of the workspace and the engine's own list of sites ask no one, and the rest does", async () => {
    const run = (command: string) => () => ({
      tool: "Bash",
      input: { command, description: "run it" },
    });
    const fetched = (url: string) => () => ({
      tool: "WebFetch",
      input: { url, prompt: "read" },
    });
    const outside = ({ memory }: Places) => ({
      tool: "Write",
      input: { file_path: join(memory, "..", "out.txt"), content: "new\n" },
    });
    const search = () => ({ tool: "WebSearch", input: { query: "werft" } });
    const asksNoOne = [
      run("ls"),
      run("rm here.txt"),
      write("by-write"),
      fetched("https://docs.python.org/3/"),
    ];
    const asks = [
      run("python3 -c 'print(1)'"),
      outside,
      fetched("https://example.invalid/"),
      search,
    ];
    // Nothing listens there, so that no page is read for real.
    const proxied = {
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1",
    };
    const before = Object.keys(proxied).map(
      (name) => [name, process.env[name]] as const,
    );
    Object.assign(process.env, proxied);
    try {
      const seen = await turn({
        mode: "default",
        calls: (places) => [...asksNoOne, ...asks].map((call) => call(places)),
      });
      expect(seen.results).toHaveLength(asksNoOne.length + asks.length);
      expect(seen.asked.map(({ tool }) => tool)).toEqual([
        "Bash",
        "Write",
        "WebFetch",
        "WebSearch",
      ]);
      expect(await seen.wrote("here.txt")).toBe(false);
      expect(await seen.wrote("by-write")).toBe(true);
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }, 90_000);

  test.each(MODES)(
    "%s: each call goes to a person, held, with nothing to keep, and runs only when allowed",
    async (mode) => {
      const again = (places: Places) => {
        const call = shell("by-shell")(places);
        const first = [call, call, ...both(places).slice(1)];
        return [
          ...first,
          {
            tool: "Read",
            input: { file_path: join(places.workspace, "here.txt") },
          },
          {
            tool: "Edit",
            input: {
              file_path: join(places.workspace, "here.txt"),
              old_string: "before",
              new_string: "after",
            },
          },
          {
            tool: "WebFetch",
            input: { url: "https://example.invalid/", prompt: "read" },
          },
          { tool: "WebSearch", input: { query: "werft" } },
        ];
      };
      const ask = { ask: ["Bash", ...FILES, ...WEB], block: [] };
      const held = (tool: string) => ({ tool, held: true, offer: false });
      const refused = await turn({ mode, builtinTools: ask, calls: again });
      expect([...refused.offered].sort()).toEqual([...TOOLS].sort());
      expect(refused.asked).toEqual(
        ["Bash", "Bash", "Write", "Edit", "WebFetch", "WebSearch"].map(held),
      );
      expect(await refused.wrote("by-shell")).toBe(false);
      expect(await refused.wrote("by-write")).toBe(false);
      expect(await refused.here()).toBe("before\n");
      await isolated?.dispose();

      const allowed = await turn({
        mode,
        builtinTools: ask,
        calls: (places) => again(places).slice(0, 5),
        answer: "allow",
      });
      expect(allowed.asked).toEqual(
        ["Bash", "Bash", "Write", "Edit"].map(held),
      );
      expect(await allowed.wrote("by-shell")).toBe(true);
      expect(await allowed.wrote("by-write")).toBe(true);
      expect(await allowed.here()).toBe("after\n");
    },
    180_000,
  );
});

describe("the agent's memory", () => {
  const remember = (places: Places): Call[] => [
    {
      tool: "Write",
      input: { file_path: join(places.memory, "note.md"), content: "kept\n" },
    },
    write("by-write")(places),
    // Out of the folder, though its name starts the path.
    {
      tool: "Write",
      input: {
        file_path: `${places.memory}/../outside.md`,
        content: "new\n",
      },
    },
  ];

  test.each(MODES)(
    "%s: is written with changing files blocked, and nothing else is",
    async (mode) => {
      const seen = await turn({
        mode,
        builtinTools: { ask: [], block: FILES },
        calls: remember,
        answer: "allow",
        memory: true,
      });
      expect(await seen.remembered("note.md")).toBe("kept\n");
      expect(await seen.wrote("by-write")).toBe(false);
      expect(await seen.remembered("../outside.md")).toBeNull();
      expect(seen.results.map(({ error }) => error)).toEqual([
        false,
        true,
        true,
      ]);
      expect(seen.offered).not.toContain("NotebookEdit");
    },
    90_000,
  );

  test("auto: is written without asking with changing files always asked", async () => {
    const seen = await turn({
      mode: "auto",
      builtinTools: { ask: FILES, block: [] },
      calls: remember,
      memory: true,
    });
    expect(await seen.remembered("note.md")).toBe("kept\n");
    expect(seen.asked.map(({ tool }) => tool)).toEqual(["Write", "Write"]);
    expect(await seen.wrote("by-write")).toBe(false);
  }, 90_000);

  test("a link in the folder lets nothing out of it be written", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "builtin-links-" });
    const { home, workspace } = isolated;
    const memory = join(home, "memory");
    await mkdir(memory);
    await writeFile(join(workspace, "there.txt"), "before");
    await symlink(workspace, join(memory, "folder"));
    await symlink(join(workspace, "there.txt"), join(memory, "file.md"));
    await symlink(join(workspace, "none.txt"), join(memory, "broken.md"));
    const values = new BuiltinToolValues({
      builtinTools: { ask: [], block: ["Write", "Bash"] },
      cwd: workspace,
      memoryDirectory: memory,
    });
    const judge = (path: string) =>
      values.judge("Write", { file_path: join(memory, path) });
    for (const path of ["folder/new.txt", "file.md", "broken.md", ".", ".."]) {
      expect([path, await judge(path)]).toEqual([path, "block"]);
    }
    expect(await judge("new/one.md")).toBe("allow");
    // The name of the folder in another tool's input opens nothing.
    expect(
      await values.judge("Bash", { file_path: join(memory, "one.md") }),
    ).toBe("block");
  });
});
