import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeEvent } from "@werft-ai/runtime-core";

import { codexExecutable } from "./binary.ts";
import { codexLaunch } from "./config.ts";
import { spawnAppServer } from "./process.ts";
import { CodexRun, heldInputsFrom } from "./run.ts";
import { assistantMessage, fakeResponses, type Seen, startOf } from "./testing/fake-responses.ts";

const COMMANDS = ["touch forbidden-a.txt", "echo x && touch forbidden-b.txt", "mkdir -p notes"];

async function probe(variant: "full" | "profile") {
  const root = await mkdtemp(join(tmpdir(), "codex-probe-"));
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const seen: Seen[] = [];
  const server = fakeResponses(seen, (call) => {
    const cmd = COMMANDS[call - 1];
    return cmd === undefined
      ? [assistantMessage("done")]
      : [{ type: "function_call", call_id: `call_${call}`, name: "exec_command", arguments: JSON.stringify({ cmd }) }];
  });
  const start = startOf({ port: server.port as number, work, egressToken: "probe-token",
    permissionMode: variant === "full" ? "bypassPermissions" : "auto" });
  const launch = codexLaunch(start, { stateDir: join(root, "state") } as never, { ...process.env });
  mkdirSync(join(launch.home, "rules"), { recursive: true });
  writeFileSync(join(launch.home, "rules", "probe.rules"), 'prefix_rule(pattern=["touch"], decision="forbidden")\n');
  const proc = spawnAppServer({ command: codexExecutable(), args: launch.args, cwd: work, env: launch.env });
  const run = new CodexRun({
    transport: proc.transport,
    launch: { ...launch, approvalPolicy: "never", answers: "none" },
    cwd: work, model: "gpt-test",
    heldInputs: heldInputsFrom(launch.home),
    descendants: proc.descendants, kill: proc.kill, startupProblem: proc.startupProblem,
    probeSandbox: async () => undefined,
  });
  const events: RuntimeEvent[] = [];
  try {
    await run.ready();
    const reading = (async () => { for await (const e of run.events()) { events.push(e); if (e.type === "turn.ended") return; } })();
    run.send({ uuid: "in-1", message: "run" });
    await reading;
  } finally {
    await run.close();
    await server.stop(true);
  }
  const outputs: Record<string, unknown> = {};
  for (const s of seen) {
    const body = JSON.parse(s.body || "{}") as { input?: { type?: string; call_id?: string; output?: unknown }[] };
    for (const item of body.input ?? []) if (item.type === "function_call_output" && item.call_id) outputs[item.call_id] = item.output;
  }
  const exists = async (n: string) => Bun.file(join(work, n)).exists();
  const result = { variant, outputs, a: await exists("forbidden-a.txt"), b: await exists("forbidden-b.txt"),
    notes: await exists("notes"), asks: events.filter((e) => e.type === "approval.requested").length, stderr: proc.stderr().slice(-1500) };
  console.log("PROBE", JSON.stringify(result, null, 2));
  return result;
}

describe("probe 2780", () => {
  test("full", async () => { const r = await probe("full"); expect(r).toBeDefined(); }, 60_000);
  test("profile", async () => { const r = await probe("profile"); expect(r).toBeDefined(); }, 60_000);
});
