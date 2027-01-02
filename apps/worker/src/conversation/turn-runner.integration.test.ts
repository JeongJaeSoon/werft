import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ConversationRuntimeTurn,
  type ConversationTurnResult,
  conversationRuntimeTurnSchema,
} from "@werft-ai/contracts";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import { imageRuntime } from "../composition.ts";
import { createConsoleLogger } from "../console-logger.ts";
import { EngineProcesses } from "../engine-processes.ts";
import { ConversationHost } from "./conversation-host.ts";
import { ConversationTools } from "./conversation-tools.ts";
import { PermitRelay } from "./permit-relay.ts";
import { TopicDirectories } from "./topic-directories.ts";
import { TopicSessions } from "./topic-sessions.ts";
import { createConversationTurnRunner } from "./turn-runner.ts";
import type { ConversationTurnSource } from "./turn-source.ts";

// A turn that searches, on the pinned engine: where the text of a post it
// found is while the turn runs, and once it ended.

const FOLDERS = ["HOME", "CLAUDE_CONFIG_DIR", "TMPDIR"] as const;

let root: string;
let topics: string;
/** Where this process, unlike its engine, has its home and temporary files. */
let own: string;
let server: FakeAnthropicServer | undefined;
let relay: PermitRelay | undefined;
const before = Object.fromEntries(
  FOLDERS.map((name) => [name, process.env[name]]),
);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "turn-runner-engine-"));
  [topics, own] = [join(root, "topics"), join(root, "own")];
  await mkdir(topics);
  await mkdir(own);
  for (const name of FOLDERS) process.env[name] = own;
});
afterEach(async () => {
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  relay?.stop();
  server?.stop();
  await rm(root, { force: true, recursive: true });
});

/** The files under `folder` that hold `text`. */
async function holding(folder: string, text: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  const held = await Promise.all(
    files.map((file) =>
      readFile(file, "utf8").then(
        (content) => content.includes(text),
        // Gone since it was listed.
        () => false,
      ),
    ),
  );
  return files.filter((_, index) => held[index]);
}

/** The folders a running process was started with, and no other variable. */
async function foldersOf(pid: number): Promise<Record<string, string>> {
  const started =
    process.platform === "linux"
      ? (await readFile(`/proc/${pid}/environ`, "utf8")).split("\0")
      : (
          await Bun.$`ps eww -o command= -p ${pid}`.quiet().nothrow().text()
        ).split(/\s+/);
  return Object.fromEntries(
    started
      .map((pair) => pair.split("=", 2) as [string, string])
      .filter(([name]) => (FOLDERS as readonly string[]).includes(name)),
  );
}

/** What the engine leaves in the machine's shared temporary folder for `topic`. */
async function sharedLeftovers(topic: string, text: string) {
  const shared = `/tmp/claude-${process.getuid?.()}`;
  const names = await readdir(shared).catch(() => [] as string[]);
  const found = await Promise.all(
    names
      .filter((name) => name.includes(topic))
      .map((name) => holding(join(shared, name), text)),
  );
  return found.flat();
}

describe("a post a search found, on the real engine", () => {
  test("is in its topic's folder alone while the turn runs, and nowhere once the turn ended", async () => {
    const post = `post-${crypto.randomUUID()}`;
    const permit = `wec_${crypto.randomUUID()}`;
    const turn: ConversationRuntimeTurn = conversationRuntimeTurnSchema.parse({
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      lease_expires_at: new Date(Date.now() + 150_000).toISOString(),
      scope: {
        workspace_id: crypto.randomUUID(),
        agent_id: crypto.randomUUID(),
        conversation_id: crypto.randomUUID(),
        topic_id: crypto.randomUUID(),
      },
      model: "claude-haiku-5",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "egress_token", token: permit },
      },
      call: { max_tokens: 2_048 },
      input: { id: crypto.randomUUID(), text: "what was said of refunds?" },
      fresh_input: {
        id: crypto.randomUUID(),
        text: "what was said of refunds?",
      },
      channel_read_tools: ["search_channels"],
    });
    const topic = join(topics, turn.scope.topic_id);
    const engines: number[] = [];
    let whileRunning: string[] = [];
    let folders: Record<string, string> = {};
    let calls = 0;
    server = startFakeAnthropicServer(async (request) => {
      if (!JSON.stringify(request.body.tools ?? []).includes("search_channels"))
        return textReply("auxiliary");
      calls += 1;
      if (calls === 1) {
        return toolReply("mcp__conversation__search_channels", {
          query: "refund",
        });
      }
      if (calls > 2) return textReply("done");
      // The model was given the post; the engine writes it down beside that.
      expect(JSON.stringify(request.body.messages)).toContain(post);
      for (let tries = 0; tries < 50; tries += 1) {
        whileRunning = await holding(root, post);
        if (whileRunning.length > 0) break;
        await Bun.sleep(100);
      }
      folders = await foldersOf(engines[0] as number);
      return toolReply("mcp__conversation__reply", {
        body: "Refunds take a week.",
        reason: "asked",
      });
    });
    relay = new PermitRelay(server.url);
    const sessions = new TopicSessions(new TopicDirectories(topics), relay, {
      engines: () => {
        const watched = new EngineProcesses();
        const spawned = watched.onSpawn.bind(watched);
        watched.onSpawn = (pid, kill) => {
          engines.push(pid);
          spawned(pid, kill);
        };
        return watched;
      },
    });
    const lines: string[] = [];
    const reported: ConversationTurnResult[] = [];
    let onceEnded: string[] | undefined;
    const waiting = [turn];
    const source: ConversationTurnSource = {
      async next() {
        // Asked again while the turn runs, it answers none after a while.
        if (waiting.length === 0) await Bun.sleep(100);
        return waiting.shift() ?? null;
      },
      async report(_turn, result) {
        reported.push(result);
        // Before the runtime stops, which would clear every topic anyway.
        onceEnded = [
          ...(await holding(root, post)),
          ...(await sharedLeftovers(turn.scope.topic_id, post)),
        ];
        host.stop("the turn ended");
        return "recorded";
      },
      readTool: async () => ({
        outcome: "read",
        text: JSON.stringify({ posts: [{ text: post }] }),
      }),
      decisionTool: async () => ({ outcome: "accepted" }),
      followUpTool: async () => ({ outcome: "none_set" }),
      waitTool: async () => ({ outcome: "none_set" }),
      scheduledWorkTool: async () => ({ outcome: "turn_not_held" }),
      handoffTool: async () => ({ outcome: "turn_not_held" }),
      beat: async () => [],
    };
    const host = new ConversationHost({
      source,
      runner: createConversationTurnRunner({
        runtime: imageRuntime(),
        sessions,
        relay,
        tools: new ConversationTools(source),
      }),
      sessions,
      logger: createConsoleLogger({
        level: "debug",
        write: (line) => lines.push(line),
      }),
    });
    await host.run();

    expect(reported).toMatchObject([
      { outcome: "completed", decision: { body: "Refunds take a week." } },
    ]);
    expect(whileRunning).not.toEqual([]);
    for (const file of whileRunning) expect(file).toStartWith(`${topic}/`);
    expect(folders).toEqual({
      HOME: join(topic, "home"),
      CLAUDE_CONFIG_DIR: join(topic, "home", ".claude"),
      TMPDIR: join(topic, "tmp"),
    });
    expect(onceEnded).toEqual([]);
    expect(lines).not.toEqual([]);
    expect([...lines, JSON.stringify(reported)].join("\n")).not.toContain(post);
  }, 60_000);
});
