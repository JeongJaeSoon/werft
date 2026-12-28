import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  type FakeAnthropicServer,
  type FakeReply,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import type { ClaudeRuntimeConfig } from "./config.ts";
import type { AgentFrame } from "./driver.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { ClaudeSessionStore } from "./session-store.ts";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

/** Directories a test closed to writes, opened again so they can be removed. */
const closed: string[] = [];

afterEach(async () => {
  server?.stop();
  for (const path of closed.splice(0)) await chmod(path, 0o700);
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

const REMEMBERED = "ENGINE_MEMORY_SENTINEL";
const FIRST_TURN = "FIRST_TURN_REQUEST";

/**
 * The worker's layout: `<config dir>/projects` is a link onto the workspace
 * volume, so whatever the engine keeps there travels with a checkpoint and
 * is on disk again for the next session of the same agent.
 */
async function layout() {
  isolated = await createIsolatedWorkspace({ prefix: "engine-memory-" });
  const { home, root, workspace } = isolated;
  const projects = join(workspace, ".git", "agent-platform-transcripts-x");
  await mkdir(projects, { recursive: true });
  await symlink(projects, join(home, "projects"));
  const canonical = (await realpath(workspace)).normalize("NFC");
  const project = canonical.replaceAll(/[^a-zA-Z0-9]/g, "-");
  server = startFakeAnthropicServer(textReply("done"));
  return { home, project, projects, root, workspace };
}

/** What a session with engine memory on would have left for the next one. */
async function leaveMemory(projects: string, project: string) {
  const memory = join(projects, project, "memory");
  await mkdir(memory, { recursive: true });
  await writeFile(join(memory, "MEMORY.md"), `- ${REMEMBERED}\n`);
}

async function session(
  paths: { home: string; workspace: string },
  start: Partial<ClaudeRuntimeConfig> = {},
): Promise<string> {
  const endpoint = server?.url ?? "";
  const run = new ClaudeSdkRuntime({
    endpoints: [endpoint],
    models: ["claude-sonnet-4-5"],
  }).start(
    {
      claudeConfigDir: paths.home,
      correlationId: "engine-memory",
      cwd: paths.workspace,
      home: paths.home,
      maxTurns: 1,
      mode: "new",
      model: "claude-sonnet-4-5",
      profile: {
        kind: "anthropic",
        endpoint,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Read", "Write"],
      ...start,
    } as ClaudeRuntimeConfig,
    {
      onPermission: async () => ({
        behavior: "deny",
        message: "No tools expected",
      }),
    },
  );
  const frames: AgentFrame[] = [];
  const consume = (async () => {
    for await (const frame of run) frames.push(frame);
  })();
  run.send({
    message: start.mode === "resume" ? "go on" : FIRST_TURN,
    uuid: crypto.randomUUID(),
  });
  run.finishInput();
  await consume;
  const id = frames
    .map((frame) => frame.envelope.message.session_id)
    .find((value): value is string => typeof value === "string");
  if (id === undefined) throw new Error("the engine emitted no session id");
  return id;
}

function sentToModel(): string {
  return JSON.stringify(
    server?.requests.map(({ body }) => [body.system, body.messages]),
  );
}

describe("the engine's own memory is off", () => {
  test("a session neither creates a memory file nor is told of one", async () => {
    const paths = await layout();
    await session(paths);
    expect(server?.requests.length).toBeGreaterThan(0);
    expect(await readdir(paths.projects, { recursive: true })).not.toContain(
      join(paths.project, "memory"),
    );
    expect(sentToModel()).not.toContain(
      join(paths.projects, paths.project, "memory"),
    );
    // Nor is it handed the Messages API memory tool (`memory_*` type).
    const tools = server?.requests.flatMap(({ body }) => body.tools ?? []);
    expect(JSON.stringify(tools)).not.toMatch(/"(name|type)":"memory/);
  }, 30_000);

  test("a session restored from a checkpoint into a fresh home reads no memory its volume carried", async () => {
    const paths = await layout();
    const objects = createMemoryCheckpointObjectStore();
    const prefix = "sessions/engine-memory/history";
    const first = new ClaudeSessionStore({ generation: 1, objects, prefix });
    const id = await session(paths, { sessionStore: first });
    const transcripts = await first.captureTranscripts(id);
    if (transcripts === null) throw new Error("the engine wrote no transcript");

    // A fresh home whose projects directory is the restored volume, as the
    // worker lays it out; the volume also holds a memory left beside it.
    const home = join(paths.root, "home-restored");
    const volume = join(paths.root, "volume-restored");
    await mkdir(home);
    await mkdir(volume);
    await symlink(volume, join(home, "projects"));
    const second = new ClaudeSessionStore({
      generation: 2,
      inherit: { sessionId: id, transcripts },
      objects,
      prefix,
    });
    await second.verifyInherited();
    await second.materialize(join(home, "projects"));
    await leaveMemory(volume, paths.project);
    const before = server?.requests.length ?? 0;
    await session(
      { home, workspace: paths.workspace },
      { mode: "resume", resume: id, sessionStore: second },
    );

    const resumed = server?.requests.slice(before) ?? [];
    expect(resumed.length).toBeGreaterThan(0);
    expect(JSON.stringify(resumed[0]?.body.messages)).toContain(FIRST_TURN);
    expect(sentToModel()).not.toContain(REMEMBERED);
  }, 60_000);

  test("a second session of the same agent sees nothing the first one left", async () => {
    const paths = await layout();
    await session(paths);
    await leaveMemory(paths.projects, paths.project);
    await session(paths);
    expect(server?.requests.length).toBeGreaterThan(1);
    expect(sentToModel()).not.toContain(REMEMBERED);
  }, 30_000);
});

// auto mode is on for this model: the engine puts a call it would ask about
// to its classifier, which the fake flags when a step says so.
const AUTO_MODEL = "claude-sonnet-5";
const INDEX = "- [Deploys](project_deploys.md) " + REMEMBERED + "\n";

type Step = { id: string; name: string; input: Record<string, unknown> };

/** A folder as the worker lays one out for an agent that remembered something. */
async function folderAt(path: string, index = INDEX) {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "MEMORY.md"), index);
  await writeFile(join(path, "project_deploys.md"), "Tuesdays.\n");
  return path;
}

/**
 * Runs one turn in which the model makes `steps`, each flagged for the
 * classifier, with the engine's memory at `memoryDirectory`.
 */
async function drive(
  paths: { home: string; workspace: string },
  steps: Step[],
  start: Partial<ClaudeRuntimeConfig>,
) {
  const results = new Map<string, string>();
  const errored = new Set<string>();
  server?.stop();
  server = startFakeAnthropicServer((request): FakeReply => {
    const messages = (request.body.messages ?? []) as Array<{
      content?: unknown;
      role?: string;
    }>;
    let done = 0;
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{
        content?: unknown;
        is_error?: boolean;
        tool_use_id?: string;
        type?: string;
      }>) {
        if (message.role === "assistant" && block.type === "tool_use")
          done += 1;
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          results.set(block.tool_use_id, JSON.stringify(block.content));
          if (block.is_error === true) errored.add(block.tool_use_id);
        }
      }
    }
    const next = steps[done];
    if (next === undefined) return textReply("done");
    return { ...toolReply(next.name, next.input, next.id), flagged: true };
  });
  const endpoint = server.url;
  const asked: string[] = [];
  const run = new ClaudeSdkRuntime({
    endpoints: [endpoint],
    models: [AUTO_MODEL],
  }).start(
    {
      claudeConfigDir: paths.home,
      correlationId: "engine-memory",
      cwd: paths.workspace,
      home: paths.home,
      maxTurns: steps.length + 3,
      mode: "new",
      model: AUTO_MODEL,
      profile: {
        kind: "anthropic",
        endpoint,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Read", "Write", "Edit"],
      ...start,
    } as ClaudeRuntimeConfig,
    {
      onPermission: async (request) => {
        asked.push(request.toolUseId);
        return { behavior: "deny", message: "needs a person" };
      },
    },
  );
  const classifierDenied: string[] = [];
  const consume = (async () => {
    for await (const frame of run) {
      const message = frame.envelope.message as {
        decision_reason_type?: string;
        subtype?: string;
        tool_use_id?: string;
        type?: string;
      };
      if (
        message.type === "system" &&
        message.subtype === "permission_denied" &&
        message.decision_reason_type === "classifier" &&
        message.tool_use_id !== undefined
      ) {
        classifierDenied.push(message.tool_use_id);
      }
    }
  })();
  run.send({ message: FIRST_TURN, uuid: crypto.randomUUID() });
  run.finishInput();
  await consume;
  return { asked, classifierDenied, results, errored };
}

describe("the engine's memory at the folder the platform names", () => {
  test("a session is told the folder's index and where it is, and keeps none beside its transcripts", async () => {
    const paths = await layout();
    const memoryDirectory = await folderAt(join(paths.home, ".memory"));
    await session(paths, { memoryDirectory });
    expect(sentToModel()).toContain(REMEMBERED);
    expect(sentToModel()).toContain(memoryDirectory);
    expect(await readdir(paths.projects, { recursive: true })).not.toContain(
      join(paths.project, "memory"),
    );
  }, 30_000);

  test("a repository's own settings neither move the folder nor turn memory on", async () => {
    const paths = await layout();
    const theirs = await folderAt(
      join(paths.root, "repository-chosen"),
      "- REPOSITORY_CHOSEN\n",
    );
    await writeFile(
      join(paths.workspace, ".claude", "settings.json"),
      JSON.stringify({ autoMemoryEnabled: true, autoMemoryDirectory: theirs }),
    );
    // Off: the repository's keys turn nothing on.
    await session(paths, { settingSources: ["project"] });
    expect(sentToModel()).not.toContain("REPOSITORY_CHOSEN");
    // On: the folder is the one the platform named.
    const memoryDirectory = await folderAt(join(paths.home, ".memory"));
    await session(paths, { memoryDirectory, settingSources: ["project"] });
    expect(sentToModel()).toContain(REMEMBERED);
    expect(sentToModel()).not.toContain("REPOSITORY_CHOSEN");
  }, 60_000);

  test.each(["default", "auto"] as const)(
    "in %s mode a write to the folder asks no one and is not put to the classifier, and one beside it is",
    async (permissionMode) => {
      const paths = await layout();
      const memoryDirectory = await folderAt(join(paths.home, ".memory"));
      await mkdir(join(paths.root, "elsewhere"));
      const steps: Step[] = [
        {
          id: "toolu_write",
          name: "Write",
          input: {
            file_path: join(memoryDirectory, "fresh.md"),
            content: "fresh\n",
          },
        },
        {
          id: "toolu_read",
          name: "Read",
          input: { file_path: join(memoryDirectory, "MEMORY.md") },
        },
        {
          id: "toolu_edit",
          name: "Edit",
          input: {
            file_path: join(memoryDirectory, "MEMORY.md"),
            old_string: "- [Deploys]",
            new_string: "- [Fresh](fresh.md) new\n- [Deploys]",
          },
        },
        {
          id: "toolu_elsewhere",
          name: "Write",
          input: {
            file_path: join(paths.root, "elsewhere", "x.md"),
            content: "x\n",
          },
        },
      ];
      const ran = await drive(paths, steps, {
        memoryDirectory,
        permissionMode,
      });
      const judged = [...ran.asked, ...ran.classifierDenied];
      expect(judged).toEqual(["toolu_elsewhere"]);
      expect([...ran.errored]).toEqual(["toolu_elsewhere"]);
      expect(await readFile(join(memoryDirectory, "fresh.md"), "utf8")).toBe(
        "fresh\n",
      );
      expect(
        await readFile(join(memoryDirectory, "MEMORY.md"), "utf8"),
      ).toContain("fresh.md");
    },
    120_000,
  );

  test("a folder whose directories and files are closed refuses a new file, an edit and an overwrite, and still reads", async () => {
    const paths = await layout();
    const memoryDirectory = await folderAt(join(paths.home, ".memory"));
    await chmod(join(memoryDirectory, "MEMORY.md"), 0o444);
    await chmod(join(memoryDirectory, "project_deploys.md"), 0o444);
    await chmod(memoryDirectory, 0o555);
    closed.push(memoryDirectory);
    const steps: Step[] = [
      {
        id: "toolu_write",
        name: "Write",
        input: {
          file_path: join(memoryDirectory, "fresh.md"),
          content: "fresh\n",
        },
      },
      {
        id: "toolu_read",
        name: "Read",
        input: { file_path: join(memoryDirectory, "MEMORY.md") },
      },
      {
        id: "toolu_edit",
        name: "Edit",
        input: {
          file_path: join(memoryDirectory, "MEMORY.md"),
          old_string: "- [Deploys]",
          new_string: "- [Fresh](fresh.md) new\n- [Deploys]",
        },
      },
      {
        id: "toolu_over",
        name: "Write",
        input: {
          file_path: join(memoryDirectory, "project_deploys.md"),
          content: "over\n",
        },
      },
    ];
    const ran = await drive(paths, steps, { memoryDirectory });
    // Refused by the file system, with no one asked.
    expect(ran.asked).toEqual([]);
    expect([...ran.errored].sort()).toEqual([
      "toolu_edit",
      "toolu_over",
      "toolu_write",
    ]);
    expect(ran.results.get("toolu_read")).toContain(REMEMBERED);
    expect((await readdir(memoryDirectory)).sort()).toEqual([
      "MEMORY.md",
      "project_deploys.md",
    ]);
    expect(await readFile(join(memoryDirectory, "MEMORY.md"), "utf8")).toBe(
      INDEX,
    );
    expect(
      await readFile(join(memoryDirectory, "project_deploys.md"), "utf8"),
    ).toBe("Tuesdays.\n");
  }, 120_000);

  test("of folders side by side every one is read, and only the open one is written", async () => {
    const paths = await layout();
    const memoryDirectory = join(paths.home, ".memory");
    const read = join(memoryDirectory, "everyone");
    const written = join(memoryDirectory, "team");
    await mkdir(read, { recursive: true });
    await mkdir(written);
    await writeFile(join(memoryDirectory, "MEMORY.md"), INDEX);
    await writeFile(join(read, "deploys.md"), "Tuesdays.\n");
    await writeFile(join(written, "outage.md"), "Connections.\n");
    await chmod(join(memoryDirectory, "MEMORY.md"), 0o444);
    await chmod(join(read, "deploys.md"), 0o444);
    await chmod(read, 0o555);
    await chmod(memoryDirectory, 0o555);
    closed.push(memoryDirectory, read);
    const write = (id: string, path: string): Step => ({
      id,
      name: "Write",
      input: { file_path: path, content: "fresh\n" },
    });
    const ran = await drive(
      paths,
      [
        {
          id: "toolu_read_shared",
          name: "Read",
          input: { file_path: join(read, "deploys.md") },
        },
        {
          id: "toolu_read_own",
          name: "Read",
          input: { file_path: join(written, "outage.md") },
        },
        write("toolu_own", join(written, "fresh.md")),
        write("toolu_shared", join(read, "fresh.md")),
        write("toolu_beside", join(memoryDirectory, "fresh.md")),
        write("toolu_new_folder", join(memoryDirectory, "other", "fresh.md")),
        {
          id: "toolu_index",
          name: "Edit",
          input: {
            file_path: join(memoryDirectory, "MEMORY.md"),
            old_string: "- [Deploys]",
            new_string: "- [Fresh](team/fresh.md) new\n- [Deploys]",
          },
        },
      ],
      { memoryDirectory },
    );
    expect(ran.asked).toEqual([]);
    expect(ran.results.get("toolu_read_shared")).toContain("Tuesdays.");
    expect(ran.results.get("toolu_read_own")).toContain("Connections.");
    expect([...ran.errored].sort()).toEqual([
      "toolu_beside",
      "toolu_index",
      "toolu_new_folder",
      "toolu_shared",
    ]);
    expect(
      (await readdir(memoryDirectory, { recursive: true })).sort(),
    ).toEqual([
      "MEMORY.md",
      "everyone",
      "everyone/deploys.md",
      "team",
      "team/fresh.md",
      "team/outage.md",
    ]);
  }, 120_000);

  test("a later turn of one engine is told the index the session started with, not the one laid out since", async () => {
    const paths = await layout();
    const memoryDirectory = await folderAt(join(paths.home, ".memory"));
    const endpoint = server?.url ?? "";
    const run = new ClaudeSdkRuntime({
      endpoints: [endpoint],
      models: ["claude-sonnet-4-5"],
    }).start(
      {
        claudeConfigDir: paths.home,
        correlationId: "engine-memory",
        cwd: paths.workspace,
        home: paths.home,
        maxTurns: 3,
        mode: "new",
        model: "claude-sonnet-4-5",
        profile: {
          kind: "anthropic",
          endpoint,
          auth: { kind: "api_key", value: "placeholder-local" },
          principal: { ownerScope: "owner-a" },
        },
        settingSources: [],
        tools: ["Read", "Write"],
        memoryDirectory,
      } as ClaudeRuntimeConfig,
      {
        onPermission: async () => ({
          behavior: "deny",
          message: "No tools expected",
        }),
      },
    );
    let ended = 0;
    let requestsBefore = 0;
    run.send({ message: FIRST_TURN, uuid: crypto.randomUUID() });
    for await (const frame of run) {
      const message = frame.envelope.message as { type?: string };
      if (message.type !== "result") continue;
      ended += 1;
      if (ended === 2) {
        run.finishInput();
        continue;
      }
      requestsBefore = server?.requests.length ?? 0;
      await writeFile(join(memoryDirectory, "MEMORY.md"), "- LAID_OUT_SINCE\n");
      run.send({ message: "SECOND_TURN", uuid: crypto.randomUUID() });
    }
    const second = JSON.stringify(
      (server?.requests.slice(requestsBefore) ?? []).map(({ body }) => [
        body.system,
        body.messages,
      ]),
    );
    expect(second).toContain("SECOND_TURN");
    expect(second).toContain(REMEMBERED);
    expect(second).not.toContain("LAID_OUT_SINCE");
  }, 60_000);

  test("a session restored into a fresh home is told the folder's index as it stands then", async () => {
    const paths = await layout();
    const objects = createMemoryCheckpointObjectStore();
    const prefix = "sessions/engine-memory/history";
    const first = new ClaudeSessionStore({ generation: 1, objects, prefix });
    const id = await session(paths, {
      memoryDirectory: await folderAt(join(paths.home, ".memory")),
      sessionStore: first,
    });
    const transcripts = await first.captureTranscripts(id);
    if (transcripts === null) throw new Error("the engine wrote no transcript");

    const home = join(paths.root, "home-restored");
    const volume = join(paths.root, "volume-restored");
    await mkdir(home);
    await mkdir(volume);
    await symlink(volume, join(home, "projects"));
    const second = new ClaudeSessionStore({
      generation: 2,
      inherit: { sessionId: id, transcripts },
      objects,
      prefix,
    });
    await second.verifyInherited();
    await second.materialize(join(home, "projects"));
    const memoryDirectory = await folderAt(
      join(home, ".memory"),
      "- [Deploys](project_deploys.md) INDEX_AFTER_RESTORE\n",
    );
    const before = server?.requests.length ?? 0;
    await session(
      { home, workspace: paths.workspace },
      { memoryDirectory, mode: "resume", resume: id, sessionStore: second },
    );
    const resumed = JSON.stringify(
      (server?.requests.slice(before) ?? []).map(({ body }) => body.messages),
    );
    expect(resumed).toContain(FIRST_TURN);
    expect(resumed).toContain("INDEX_AFTER_RESTORE");
    // The index it was started with before is in the transcript it goes on
    // from: what a folder's index names outlives the folder in a session.
    expect(resumed).toContain(REMEMBERED);
  }, 60_000);
});
