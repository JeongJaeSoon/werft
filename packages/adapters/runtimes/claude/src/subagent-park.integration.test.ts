import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  type FakeAnthropicServer,
  type FakeReply,
  startFakeAnthropicServer,
  textReply,
  toolsReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import type { PermissionDecision, PermissionRequest } from "./driver.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { ClaudeSessionStore } from "./session-store.ts";

const MODEL = "claude-sonnet-4-5";
const PREFIX = "sessions/subagent-park/mirror";
/** What the main thread is told once people answered, as the server says it. */
const ANSWERED = "ANSWERED-GO-ON";
const DENIED = "DENIED-GO-ON";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

type Place = "foreground" | "background";
type Scene = {
  place: Place;
  subagents: readonly string[];
  /** The main thread's own call waits beside them. */
  main?: true;
  /** `park`: the wait is set aside and the turn cut; `kill`: the worker is lost. */
  end: "park" | "kill";
  answer?: "allow" | "deny";
  /** What the woken subagent runs, unless the same command again. */
  woken?: (who: string) => string;
  /** The main thread makes the subagent's call itself before it wakes it. */
  mainFirst?: true;
};

/** Outside the workspace, where the engine writes nothing unasked. */
const mark = (who: string) => `echo ${who} >> ../ran.txt`;
const call = (name: string, input: Record<string, unknown>) => ({
  id: `toolu_${crypto.randomUUID()}`,
  name,
  input,
});

/** Plays the model: the main thread's turns and each subagent's. */
function model(scene: Scene, asked: readonly PermissionRequest[]) {
  const saw = new Map<string, string>();
  const reply = (messages: readonly unknown[]): FakeReply => {
    const all = JSON.stringify(messages);
    const last = JSON.stringify(
      messages.filter((m) => (m as { role?: string }).role === "user").at(-1),
    );
    const who = scene.subagents.find(
      (name) => all.includes(`TASK-${name}.`) && !all.includes("USER-ASKS"),
    );
    if (who !== undefined) {
      saw.set(who, `${saw.get(who) ?? ""}${all}\n`);
      if (last.includes(DENIED)) {
        return textReply(`${who} went on without it`);
      }
      if (last.includes(ANSWERED)) {
        return toolsReply([
          call("Bash", { command: scene.woken?.(who) ?? mark(who) }),
        ]);
      }
      return last.includes("tool_result")
        ? textReply(`${who} done`)
        : toolsReply([call("Bash", { command: mark(who) })]);
    }
    if (last.includes("CARRY-ON")) {
      const word = scene.answer === "deny" ? DENIED : ANSWERED;
      return toolsReply(
        asked.flatMap(({ input, subagent }) => [
          ...(subagent === undefined || scene.mainFirst
            ? [call("Bash", input)]
            : []),
          ...(subagent === undefined
            ? []
            : [
                call("SendMessage", {
                  to: subagent,
                  summary: "go on",
                  message: word,
                }),
              ]),
        ]),
      );
    }
    if (last.includes("USER-ASKS")) {
      return toolsReply(
        scene.subagents.map((name) =>
          call("Agent", {
            description: `mark ${name}`,
            prompt: `TASK-${name}. Run the marker.`,
            subagent_type: "general-purpose",
            run_in_background: scene.place === "background",
          }),
        ),
      );
    }
    return scene.main === true && !all.includes(mark("main"))
      ? toolsReply([call("Bash", { command: mark("main") })])
      : textReply("the main thread is done");
  };
  return { reply, saw };
}

/**
 * Runs a turn until its subagents' calls wait on a person, saves it there,
 * ends that engine, and carries on in another from what was saved. Only the
 * calls people allowed are let through, each once.
 */
async function parkAndCarryOn(scene: Scene) {
  isolated = await createIsolatedWorkspace({ prefix: "subagent-park-" });
  const { home, root, workspace } = isolated;
  const asked: PermissionRequest[] = [];
  const played = model(scene, asked);
  server = startFakeAnthropicServer(({ body }) =>
    played.reply(body.messages ?? []),
  );
  const objects = createMemoryCheckpointObjectStore();
  const first = new ClaudeSessionStore({
    generation: 1,
    objects,
    prefix: PREFIX,
  });
  let pid = 0;
  const runtime = new ClaudeSdkRuntime(
    { endpoints: [server.url], models: [MODEL] },
    {
      onSpawn: (spawned) => {
        pid = spawned;
      },
    },
  );
  const config = (directory: string) => ({
    claudeConfigDir: directory,
    correlationId: "subagent-park",
    cwd: workspace,
    home: directory,
    maxTurns: 20,
    model: MODEL,
    permissionMode: "default" as const,
    profile: {
      kind: "anthropic" as const,
      endpoint: server?.url ?? "",
      auth: { kind: "api_key" as const, value: "placeholder-local" },
      principal: { ownerScope: "owner-a" },
    },
    settingSources: [] as [],
    tools: ["Bash", "Agent"],
  });

  let sessionId = "";
  const setAside: ((decision: PermissionDecision) => void)[] = [];
  const everyone = scene.subagents.length + (scene.main === true ? 1 : 0);
  const all = Promise.withResolvers<void>();
  const run = runtime.start(
    { ...config(home), mode: "new", sessionStore: first },
    {
      onPermission: (request) => {
        asked.push(request);
        if (asked.length === everyone) all.resolve();
        return new Promise((resolve) => setAside.push(resolve));
      },
    },
  );
  const consumed = (async () => {
    for await (const frame of run) {
      const message = frame.envelope.message;
      if (typeof message.session_id === "string") {
        sessionId = message.session_id;
      }
      if (message.type === "result") run.finishInput();
    }
  })().catch(() => {});
  run.send({ message: "USER-ASKS", uuid: crypto.randomUUID() });
  await Promise.race([all.promise, consumed]);
  expect(asked).toHaveLength(everyone);
  const { lease, preparation } = await run.leaseCheckpoint("approval_wait");
  if (lease === null) throw new Error(JSON.stringify(preparation));
  let transcripts = await first.captureTranscripts(sessionId);
  lease.release();
  const parkable = run.parkable();
  if (scene.end === "park") {
    for (const settle of setAside) {
      settle({ behavior: "deny", message: "set aside", interrupt: true });
    }
    await run.interrupt();
    await consumed;
    transcripts = await first.captureTranscripts(sessionId);
  } else {
    process.kill(pid, "SIGKILL");
    await consumed;
  }
  if (transcripts === null) throw new Error("the engine wrote no transcript");

  const fresh = join(root, "home-carried-on");
  await mkdir(fresh);
  const second = new ClaudeSessionStore({
    generation: 2,
    inherit: { sessionId, transcripts },
    objects,
    prefix: PREFIX,
  });
  await second.verifyInherited();
  await second.materialize(join(fresh, "projects"));
  const allows =
    scene.answer === "deny" ? [] : asked.map(({ input }) => input.command);
  const askedAnew: unknown[] = [];
  const carried = runtime.start(
    {
      ...config(fresh),
      mode: "resume",
      resume: sessionId,
      sessionStore: second,
    },
    {
      onPermission: async ({ input }) => {
        const index = allows.indexOf(input.command);
        if (index === -1) {
          askedAnew.push(input.command);
          return { behavior: "deny", message: "ask a person" };
        }
        allows.splice(index, 1);
        return { behavior: "allow" };
      },
    },
  );
  /** Allows left as the turn they came with ended. */
  let unspent: number | undefined;
  let live = 0;
  const frames = (async () => {
    for await (const { envelope } of carried) {
      const { message } = envelope;
      if (message.subtype === "background_tasks_changed") {
        live = (message.tasks as unknown[]).length;
      }
      if (message.type !== "result") continue;
      unspent ??= allows.length;
      if (live === 0) carried.finishInput();
    }
  })();
  carried.send({
    message: "CARRY-ON",
    uuid: crypto.randomUUID(),
    ...(allows.length === 0 ? {} : { bringsAllows: true as const }),
  });
  await frames;
  const ran = await readFile(join(workspace, "../ran.txt"), "utf8").catch(
    () => "",
  );
  return {
    askedAnew,
    asked,
    parkable,
    ran: ran.split("\n").filter(Boolean).sort(),
    saw: played.saw,
    unspent,
  };
}

test.each([
  ["one", ["A"]],
  ["two", ["A", "B"]],
] as const)(
  "%s subagent(s) the main thread waits for park as their calls wait on a person, and each makes its call once in another engine, within the turn that brought the allows",
  async (_count, subagents) => {
    const carried = await parkAndCarryOn({
      place: "foreground",
      subagents,
      end: "park",
    });
    expect(carried.parkable.ok).toBe(true);
    expect(carried.asked.every(({ subagent }) => subagent !== undefined)).toBe(
      true,
    );
    expect(carried.ran).toEqual([...subagents]);
    expect(carried.unspent).toBe(0);
    expect(carried.askedAnew).toEqual([]);
    // The platform says itself that the cut was no person's refusal, and only
    // to one that waited.
    for (const who of subagents) {
      const [before = "", ...after] = (carried.saw.get(who) ?? "").split("\n");
      expect(before).not.toContain("From Werft");
      expect(after.join("\n")).toContain("it is not that person's answer");
    }
  },
  120_000,
);

test.each([
  ["a subagent the main thread waits for", "foreground", ["A"], undefined],
  [
    "two background subagents beside the main thread's own call",
    "background",
    ["A", "B"],
    true,
  ],
] as const)(
  "a worker lost while %s waits on a person: every call that waited runs once in another",
  async (_who, place, subagents, main) => {
    const carried = await parkAndCarryOn({
      place,
      subagents,
      ...(main === undefined ? {} : { main }),
      end: "kill",
    });
    // A park would mark a background subagent as stopped by the user.
    expect(carried.parkable).toMatchObject(
      place === "background"
        ? { ok: false, reason: "tool_executing", background: true }
        : { ok: true },
    );
    expect(carried.ran).toEqual(
      [...subagents, ...(main === undefined ? [] : ["main"])].sort(),
    );
    expect(carried.unspent).toBe(0);
    expect(carried.askedAnew).toEqual([]);
  },
  120_000,
);

test("a denial reaches the subagent that waited, and nothing runs", async () => {
  const carried = await parkAndCarryOn({
    place: "foreground",
    subagents: ["A"],
    end: "park",
    answer: "deny",
  });
  expect(carried.saw.get("A")).toContain(DENIED);
  expect(carried.saw.get("A")).not.toContain("From Werft");
  expect(carried.ran).toEqual([]);
  expect(carried.askedAnew).toEqual([]);
}, 120_000);

test("a woken subagent that changes its call is asked about anew, and the allow stays unspent", async () => {
  const carried = await parkAndCarryOn({
    place: "foreground",
    subagents: ["A"],
    end: "park",
    woken: (who) => `${mark(who)} && true`,
  });
  expect(carried.askedAnew).toEqual([`${mark("A")} && true`]);
  expect(carried.unspent).toBe(1);
  expect(carried.ran).toEqual([]);
}, 120_000);

test("the main thread that makes the call itself spends the allow: the subagent's own is asked about anew", async () => {
  const carried = await parkAndCarryOn({
    place: "foreground",
    subagents: ["A"],
    end: "park",
    mainFirst: true,
  });
  expect(carried.ran).toEqual(["A"]);
  expect(carried.askedAnew).toEqual([mark("A")]);
}, 120_000);
