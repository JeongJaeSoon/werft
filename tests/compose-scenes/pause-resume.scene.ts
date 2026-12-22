import { afterAll, expect, test } from "bun:test";
import { docker, serviceContainer } from "../conformance/docker.ts";
import {
  Api,
  bash,
  deleteMadeAgents,
  e2eStack,
  scripted,
} from "../e2e/client.ts";

/**
 * A session on the worker image, paused and resumed, on the stack
 * tests/e2e/run.sh --compose-scenes started: what the API answers and what
 * the database holds agree at each step, and the resumed worker finishes a
 * turn in the workspace the first one left. tests/e2e/alpha-path.e2e.ts
 * pauses and resumes too, but a worker-path PR can run this job without e2e.
 */
const api = new Api(await e2eStack());
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;

/** The session's row, as psql in the stack's postgres container reads it. */
async function row(sessionId: string): Promise<string> {
  const out = await docker([
    "exec",
    await serviceContainer("postgres"),
    "sh",
    "-c",
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"',
    "sh",
    `select admission_state || ' ' || status from sessions where id = '${sessionId}'`,
  ]);
  return out.trim();
}

const revision = async (sessionId: string) =>
  (await api.session(sessionId)).revision;

test(
  "pause → resume → a turn ends, in the API and the database",
  async () => {
    const created = await api.createSession(
      // The file holds what the shell computes, a value neither command
      // names: an error that echoes a command cannot pass for it.
      scripted(
        "cs-pause-1",
        [bash('echo "$((6 * 7))-kept" > /dev/null')],
        "written",
      ),
    );
    expect(created.status).toBe(201);
    const sessionId = created.body.session_id;
    expect((await api.settleAllowing(sessionId, "1")).status).toBe("completed");
    await api.sessionUntil(sessionId, "is idle", (s) => s.status === "idle");

    const pause = await api.control(sessionId, "pause", {
      expected_revision: await revision(sessionId),
      reason: "compose-scenes",
    });
    expect(pause.status).toBe(202);
    await api.sessionUntil(
      sessionId,
      "is paused",
      (s) => s.admission_state === "paused",
    );
    expect(await row(sessionId)).toStartWith("paused ");

    const resume = await api.control(sessionId, "resume", {
      expected_revision: await revision(sessionId),
    });
    expect(resume.status).toBe(202);
    await api.sessionUntil(
      sessionId,
      "is active again",
      (s) => s.admission_state === "active",
    );
    expect(await row(sessionId)).toStartWith("active ");

    const sent = await api.send(
      sessionId,
      scripted("cs-pause-2", [bash("cat kept.txt")], "restored"),
    );
    expect((await api.settleAllowing(sessionId, sent.turn_id)).status).toBe(
      "completed",
    );
    const read = (
      await api.events(
        sessionId,
        (event) =>
          event.event === "tool_result" && event.data.turn_id === sent.turn_id,
      )
    ).at(-1);
    expect(read?.data.data.is_error).not.toBe(true);
    expect(JSON.stringify(read?.data.data)).toContain("42-kept");
    await api.sessionUntil(sessionId, "is idle", (s) => s.status === "idle");
    expect(await row(sessionId)).toBe("active idle");
  },
  TIMEOUT,
);
