import { afterEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  type CheckpointTranscripts,
  transcriptBytes,
  transcriptParts,
} from "@werft-ai/runtime-core";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolsReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { ClaudeSessionStore } from "./session-store.ts";

const MODEL = "claude-sonnet-4-5";
const MiB = 1024 * 1024;
const LONG = "x1 y2 z3 ".repeat(40_000);

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

const call = (name: string, input: Record<string, unknown>) => ({
  id: `toolu_${crypto.randomUUID()}`,
  name,
  input,
});

/**
 * One engine run over `store`. `turn` ends once its subagents have too, and
 * leaves the run ready for a checkpoint.
 */
function engine(options: {
  cwd: string;
  home: string;
  store: ClaudeSessionStore;
  url: string;
  resume?: string;
}) {
  const { home, resume, url } = options;
  const run = new ClaudeSdkRuntime({ endpoints: [url], models: [MODEL] }).start(
    {
      claudeConfigDir: home,
      correlationId: "subagent-recall",
      cwd: options.cwd,
      home,
      maxTurns: 10,
      model: MODEL,
      permissionMode: "default",
      profile: {
        kind: "anthropic",
        endpoint: url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Agent"],
      sessionStore: options.store,
      ...(resume === undefined
        ? { mode: "new" as const }
        : { mode: "resume" as const, resume }),
    },
    { onPermission: async () => ({ behavior: "allow" }) },
  );
  const frames = run[Symbol.asyncIterator]();
  let session = resume ?? "";
  let live = 0;
  return {
    session: () => session,
    async turn(message: string) {
      run.send({ message, uuid: crypto.randomUUID() });
      let ended = false;
      while (!ended || live > 0) {
        const { done, value } = await frames.next();
        if (done) throw new Error(`the engine ended in ${message}`);
        const said = value.envelope.message;
        if (typeof said.session_id === "string") session = said.session_id;
        if (said.subtype === "background_tasks_changed") {
          live = (said.tasks as unknown[]).length;
        }
        if (said.type === "result") ended = true;
      }
      const ready = await run.prepareCheckpoint();
      if (ready.status !== "ready") throw new Error(JSON.stringify(ready));
    },
    async close() {
      run.finishInput();
      while (!(await frames.next()).done);
    },
  };
}

test.each([
  ["after the conversation was shortened", false],
  ["once it had been woken after that, before the next checkpoint", true],
])(
  "a subagent woken in the next worker goes on from its whole conversation, %s",
  async (_, wokenBefore) => {
    isolated = await createIsolatedWorkspace({ prefix: "recall-" });
    const { home, root, workspace } = isolated;
    let id = "";
    const subagentSaw: string[] = [];
    server = startFakeAnthropicServer(({ body }, index) => {
      const messages = (body.messages ?? []) as { role?: string }[];
      const all = JSON.stringify(messages);
      const last = JSON.stringify(
        messages.filter(({ role }) => role === "user").at(-1),
      );
      if (last.includes("detailed summary")) {
        return textReply("<summary>SUMMARY</summary>");
      }
      // Each request of the main thread carries one of its own words.
      if (!/USER-ASKS|FILL-|AFTER-SUMMARY|WAKE-IT|SUMMARY/.test(all)) {
        subagentSaw.push(all);
        return textReply("SUBAGENT-ANSWERS");
      }
      if (last.includes("tool_result")) return textReply("done");
      if (last.includes("WAKE-IT")) {
        return toolsReply([
          call("SendMessage", { to: id, summary: "more", message: "GO-ON" }),
        ]);
      }
      if (last.includes("USER-ASKS")) {
        return toolsReply([
          call("Agent", {
            description: "study",
            prompt: "Remember the number 4711.",
            subagent_type: "general-purpose",
            run_in_background: false,
          }),
        ]);
      }
      return textReply(`ANSWER-${index} ${LONG}`);
    });
    const { url } = server;
    const objects = createMemoryCheckpointObjectStore();
    const open = (
      generation: number,
      at: string,
      inherit?: { sessionId: string; transcripts: CheckpointTranscripts },
    ) =>
      new ClaudeSessionStore({
        archivePrefix: "sessions/long/transcript-archive/",
        engineDirectory: join(at, "projects"),
        generation,
        objects,
        prefix: "sessions/long/transcripts",
        transcriptLimits: { partBytes: 16 * MiB, totalBytes: 8 * MiB },
        ...(inherit && { inherit }),
      });

    const store = open(1, home);
    const first = engine({ cwd: workspace, home, store, url });
    await first.turn("USER-ASKS");
    const capture = async (from: ClaudeSessionStore) => {
      const transcripts = await from.captureTranscripts(first.session());
      if (transcripts === null) throw new Error("nothing captured");
      return transcripts;
    };
    const lane = Object.keys((await capture(store)).subagents)[0] ?? "";
    id = lane.replace("subagents/agent-", "");
    // At a summary the engine drops what came before from its own file only
    // once that is past about 5 MiB (measured), whatever the limit here.
    for (let turn = 1; turn <= 18; turn += 1) await first.turn(`FILL-${turn}`);
    const filled = transcriptBytes(transcriptParts(await capture(store)));
    expect(filled).toBeGreaterThan(6 * MiB);
    await first.turn("/compact");
    await first.turn("AFTER-SUMMARY");
    expect(await store.shortenTranscripts(first.session())).not.toBeNull();
    expect((await capture(store)).subagents).toEqual({});
    if (wokenBefore) await first.turn("WAKE-IT");
    const transcripts = await capture(store);
    expect(Object.keys(transcripts.subagents)).toEqual(
      wokenBefore ? [lane] : [],
    );
    await first.close();

    const fresh = join(root, "home-2");
    await mkdir(fresh);
    const sessionId = first.session();
    const second = open(2, fresh, { sessionId, transcripts });
    await second.verifyInherited();
    await second.materialize(join(fresh, "projects"));
    subagentSaw.length = 0;
    const next = engine({
      cwd: workspace,
      home: fresh,
      store: second,
      url,
      resume: sessionId,
    });
    await next.turn("WAKE-IT");
    await next.close();

    expect(subagentSaw.length).toBeGreaterThan(0);
    for (const saw of subagentSaw) {
      expect(saw).toContain("4711");
      expect(saw.split("SUBAGENT-ANSWERS")).toHaveLength(wokenBefore ? 3 : 2);
    }
    const after = (await capture(second)).subagents[lane];
    if (after === undefined) throw new Error("the subagent is not pinned");
    expect(JSON.stringify(await second.loadRevision(after))).toContain("4711");
  },
  60_000,
);
