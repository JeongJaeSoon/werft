import { test } from "bun:test";
import { mkdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexExecutable } from "./binary.ts";
import { codexLaunch } from "./config.ts";
import { spawnAppServer } from "./process.ts";
import { assistantMessage, fakeResponses, type Seen, startOf } from "./testing/fake-responses.ts";

async function session(stateDir: string, work: string, port: number, mode: string, body: (t: any) => Promise<void>) {
  const start = startOf({ port, work, egressToken: "probe-token", permissionMode: mode });
  const launch = codexLaunch(start, { stateDir } as never, { ...process.env });
  mkdirSync(launch.home, { recursive: true });
  const proc = spawnAppServer({ command: codexExecutable(), args: launch.args, cwd: work, env: launch.env });
  const t = proc.transport;
  await t.request("initialize", { clientInfo: { name: "werft", title: null, version: "x" }, capabilities: null });
  t.notify("initialized");
  try { await body({ t, launch }); } finally { proc.kill(); await t.close(); }
}

test("resume shapes", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-probe2-"));
  const work = join(root, "work"); mkdirSync(work, { recursive: true });
  const seen: Seen[] = [];
  const server = fakeResponses(seen, () => [assistantMessage("hi")]);
  const port = server.port as number;
  const state = join(root, "state");
  let threadId = "";
  const out: Record<string, unknown> = {};
  await session(state, work, port, "default", async ({ t, launch }) => {
    const r = await t.request("thread/start", { cwd: work, model: "gpt-test", approvalPolicy: "untrusted", sandbox: "danger-full-access", config: launch.threadConfig, ephemeral: false });
    threadId = r.thread.id; out.startFull = r.sandbox;
    await t.request("turn/start", { threadId, input: [{ type: "text", text: "hello", text_elements: [] }] });
    await Bun.sleep(1500);
  });
  await session(state, work, port, "auto", async ({ t, launch }) => {
    const r = await t.request("thread/resume", { threadId, excludeTurns: true, cwd: work, model: "gpt-test", approvalPolicy: "never" });
    out.resumeNoProfile = r.sandbox;
  });
  await session(state, work, port, "auto", async ({ t, launch }) => {
    const r = await t.request("thread/resume", { threadId, excludeTurns: true, cwd: work, model: "gpt-test", approvalPolicy: "never", config: launch.threadConfig });
    out.resumeProfile = r.sandbox; out.resumeApproval = r.approvalPolicy; out.resumeReviewer = r.approvalsReviewer;
  });
  await session(join(root, "s2"), work, port, "auto", async ({ t, launch }) => {
    const r = await t.request("thread/start", { cwd: work, model: "gpt-test", approvalPolicy: "never", config: launch.threadConfig, ephemeral: false });
    out.startProfile = r.sandbox; out.startKeys = Object.keys(r); out.startApproval = r.approvalPolicy; out.startReviewer = r.approvalsReviewer;
  });
  console.log("PROBE2", JSON.stringify(out, null, 2));
  await server.stop(true);
}, 60_000);
