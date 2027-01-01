import { afterAll, describe, expect, test } from "bun:test";
import {
  Api,
  bash,
  deleteMadeAgents,
  e2eStack,
  poll,
  type SessionDetail,
  type Step,
  scripted,
  write,
} from "./client.ts";
import { docker } from "./docker.ts";

/**
 * A session that loses its workspace volume while paused comes back from its
 * last committed checkpoint, with and without a repository, on the stack
 * tests/e2e/run.sh started. Deleting the volume is test scaffolding, the
 * one step here that is not public HTTP: it stands in for a lost disk or a
 * reclaimed volume, which no API call causes.
 */
const api = new Api(await e2eStack());
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;
const WORKSPACE = "/workspace";
/**
 * The fake Messages API keeps every call it served, so a rerun against the
 * same stack (E2E_UP_ONLY=1) would read the last run's calls by spec id.
 */
const RUN = crypto.randomUUID().slice(0, 8);
const spec = (name: string) => `wl-${name}-${RUN}`;

/**
 * Every line of `path`, read from disk. Not Read: the resumed engine
 * remembers writing the file and answers a Read of it with "file unchanged
 * since your last Read" instead of its content.
 */
const linesOf = (path: string): Step => ({
  tool: "Grep",
  input: { pattern: ".", path, output_mode: "content" },
});

const installation = process.env.EXECUTION_INSTALLATION_ID;
if (!installation) {
  throw new Error(
    "EXECUTION_INSTALLATION_ID is unset: run tests/e2e/run.sh, or source its vars.sh (E2E_UP_ONLY=1)",
  );
}

/** The session's workspace volumes, found by the labels the backend sets. */
async function workspaceVolumes(sessionId: string): Promise<string[]> {
  const volumeLabelNamespace =
    process.env.EXECUTION_VOLUME_LABEL_NAMESPACE || "werft";
  const listed = await docker(
    "volume",
    "ls",
    "-q",
    "--filter",
    `label=${volumeLabelNamespace}.installation=${installation}`,
    "--filter",
    `label=${volumeLabelNamespace}.session-id=${sessionId}`,
  );
  if (listed.status !== 0)
    throw new Error(`docker volume ls: ${listed.stderr}`);
  return listed.stdout.split("\n").filter((name) => name !== "");
}

/**
 * Removes the paused session's one workspace volume and returns its name.
 * The worker's container can outlive the pause by a moment, and the volume
 * is in use until it is gone.
 */
async function loseWorkspace(sessionId: string): Promise<string> {
  const [volume, ...more] = await workspaceVolumes(sessionId);
  expect(volume).toBeDefined();
  expect(more).toEqual([]);
  const name = volume as string;
  await poll(`removal of ${name}`, 120_000, async () => {
    const removed = await docker("volume", "rm", name);
    if (removed.status === 0) return true;
    if (!removed.stderr.includes("in use")) {
      throw new Error(`docker volume rm ${name}: ${removed.stderr}`);
    }
    return null;
  });
  expect(await workspaceVolumes(sessionId)).toEqual([]);
  return name;
}

async function completedWithCheckpoint(sessionId: string, turnId: string) {
  const turn = await api.settleAllowing(sessionId, turnId);
  expect(turn.status).toBe("completed");
  return api.sessionUntil(
    sessionId,
    `checkpoints turn ${turnId}`,
    (s) => s.durability.last_checkpointed_turn_id === turnId,
  );
}

/** pause → lose the workspace volume → resume; returns the lost volume. */
async function pauseLoseResume(session: SessionDetail): Promise<string> {
  const pause = await api.control(session.id, "pause", {
    expected_revision: session.revision,
    reason: "e2e: workspace loss",
  });
  expect(pause.status).toBe(202);
  await api.sessionUntil(
    session.id,
    "is paused",
    (s) => s.admission_state === "paused",
  );
  const lost = await loseWorkspace(session.id);
  const resume = await api.control(session.id, "resume", {
    expected_revision: (await api.session(session.id)).revision,
  });
  expect(resume.status).toBe(202);
  await api.sessionUntil(
    session.id,
    "is active again",
    (s) => s.admission_state === "active",
  );
  return lost;
}

async function toolResultText(
  sessionId: string,
  turnId: string,
): Promise<string> {
  const result = (
    await api.events(
      sessionId,
      (event) => event.event === "tool_result" && event.data.turn_id === turnId,
    )
  ).at(-1);
  return JSON.stringify(result?.data.data);
}

/**
 * The turn after the restore: its tool result reads back what the turn
 * before the loss wrote, the engine sent that turn's prompt as history, and
 * the workspace is a new volume.
 */
async function expectRestored(
  sessionId: string,
  lost: string,
  before: string,
  after: string,
  turnId: string,
  contents: string[],
) {
  await completedWithCheckpoint(sessionId, turnId);
  const text = await toolResultText(sessionId, turnId);
  for (const content of contents) expect(text).toContain(content);
  const [first] = await api.modelCalls(after);
  expect(first?.history).toEqual([before, after]);
  const volumes = await workspaceVolumes(sessionId);
  expect(volumes).toHaveLength(1);
  expect(volumes[0]).not.toBe(lost);
  console.log(
    `workspace loss restored ${sessionId}: ${lost} -> ${volumes[0]}, history ${JSON.stringify(first?.history)}`,
  );
}

function createWithoutRepository(message: string) {
  return api.createSession(message, undefined, null);
}

describe("sessions without a repository", () => {
  test(
    "a question with no file written still commits a checkpoint",
    async () => {
      const created = await createWithoutRepository(
        scripted(spec("qa"), [], "an answer, no files"),
      );
      expect(created.status).toBe(201);
      const sessionId = created.body.session_id;
      const session = await completedWithCheckpoint(sessionId, "1");
      expect(session.repository_id).toBeNull();
      expect(session.checkpoint_revision).not.toBeNull();
      console.log(
        `none Q&A ${sessionId}: checkpoint_revision ${session.checkpoint_revision}`,
      );
    },
    TIMEOUT,
  );

  test(
    "out/ written before the workspace volume is lost comes back on resume",
    async () => {
      const report = `${WORKSPACE}/out/report.md`;
      const created = await createWithoutRepository(
        scripted(
          spec("n1"),
          [write(report, "report from turn one\n")],
          "wrote the report",
        ),
      );
      expect(created.status).toBe(201);
      const sessionId = created.body.session_id;
      const lost = await pauseLoseResume(
        await completedWithCheckpoint(sessionId, "1"),
      );
      const next = await api.send(
        sessionId,
        scripted(spec("n2"), [linesOf(report)], "read it back"),
      );
      await expectRestored(
        sessionId,
        lost,
        spec("n1"),
        spec("n2"),
        next.turn_id,
        ["report from turn one"],
      );
    },
    TIMEOUT,
  );
});

describe("a worker killed while its turn waits for an approval", () => {
  /** The session's worker container, running or not. */
  const workerOf = async (sessionId: string) => {
    const { stdout } = await docker(
      "ps",
      "-q",
      "--filter",
      `label=werft.installation=${installation}`,
      "--filter",
      `label=werft.session-id=${sessionId}`,
    );
    return stdout.trim().split("\n")[0] || null;
  };

  test(
    "the request stays, and its answer has a new worker run the call once",
    async () => {
      // Twice in the script: the engine closes the call that was cut off with a
      // result of its own, and the answer's turn has the model make it again.
      const call = write(".kube/asked.txt", "written once\n");
      const created = await api.createSession(
        scripted(spec("k1"), [call, call], "written"),
      );
      expect(created.status).toBe(201);
      const sessionId = created.body.session_id;
      const [request] = await api.pendingUntil(sessionId, 1);
      const requestId = request?.request_id ?? "";
      const killed = (await workerOf(sessionId)) ?? "";
      expect(killed).not.toBe("");

      // How long the checkpoint of a waiting approval takes on this image.
      const captured = await poll("the checkpoint", 60_000, async () => {
        const { stdout, stderr } = await docker("logs", killed);
        const line = `${stdout}\n${stderr}`
          .split("\n")
          .find((text) => text.includes("worker.approval_checkpoint.captured"));
        return line?.match(/"elapsed_ms":(\d+)/)?.[1] ?? null;
      });
      console.log(`approval checkpoint of ${sessionId}: ${captured} ms`);
      // The worker drops a slower one (APPROVAL_CHECKPOINT_MS).
      expect(Number(captured)).toBeLessThan(10_000);

      expect((await docker("kill", killed)).status).toBe(0);
      await poll("the worker to go", 60_000, async () =>
        (await workerOf(sessionId)) === killed ? null : true,
      );
      expect(
        (await api.pending(sessionId)).map((item) => item.request_id),
      ).toEqual([requestId]);

      await api.allow(sessionId, requestId);
      // The turn that waited is parked, and a turn of its own takes the answer.
      const events = await api.events(
        sessionId,
        (event) => event.event === "result" && event.data.turn_id !== "1",
        300_000,
      );
      const resumed = events.at(-1)?.data.turn_id ?? "";
      expect((await api.settledTurn(sessionId, "1")).status).toBe(
        "interrupted",
      );
      expect((await api.settledTurn(sessionId, resumed)).status).toBe(
        "completed",
      );
      const ran = events.filter((event) => event.event === "tool_result");
      expect(ran.map((event) => event.data.turn_id)).toEqual([resumed]);
    },
    TIMEOUT,
  );
});

describe("sessions with a repository", () => {
  test(
    "files written before the workspace volume is lost come back on resume",
    async () => {
      const created = await api.createSession(
        scripted(
          spec("r1"),
          [
            bash(
              "mkdir -p out && echo repo-report > out/report.md && echo repo-notes > notes.txt",
            ),
          ],
          "wrote two files",
        ),
      );
      expect(created.status).toBe(201);
      const sessionId = created.body.session_id;
      const lost = await pauseLoseResume(
        await completedWithCheckpoint(sessionId, "1"),
      );
      const next = await api.send(
        sessionId,
        scripted(
          spec("r2"),
          [bash("cat out/report.md notes.txt")],
          "read back",
        ),
      );
      await expectRestored(
        sessionId,
        lost,
        spec("r1"),
        spec("r2"),
        next.turn_id,
        ["repo-report", "repo-notes"],
      );
    },
    TIMEOUT,
  );
});
