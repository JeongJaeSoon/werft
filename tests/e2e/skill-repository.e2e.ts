import { afterAll, describe, expect, test } from "bun:test";
import {
  Api,
  bash,
  e2eOwnerCookie,
  e2eStack,
  poll,
  scripted,
} from "./client.ts";
import { docker, dockerWith } from "./docker.ts";

/**
 * A skill repository from the console to a session. The stack's API reaches
 * GitHub through the fake (MOCK_GITHUB_API_URL in tests/e2e/compose.yml),
 * which serves a public anthropics/skills. The owner adds it, switches one
 * skill on and requires it of the agent; a session reads the skill. Switched
 * off, a new session starts without it, and the session that pinned it still
 * reads it after a pause and resume.
 */
const stack = await e2eStack();
const api = new Api(stack);
const cookie = await e2eOwnerCookie(stack.apiUrl);
const TIMEOUT = 600_000;
const SKILL = "release-notes";
const MARKER = "fixture-skill-v1";
// The skill's file inside the bundle a session pinned, where the worker
// unpacks it (apps/worker/src/extension-bundles.ts).
const skillFile = (digest: string) =>
  `"$HOME/.ext/${digest}/skills/${SKILL}/SKILL.md"`;

type Detail = {
  repository: { id: string; repository: string; access: string };
  skills: {
    id: string;
    name: string | null;
    enabled: boolean;
    current_version_id: string | null;
  }[];
};
type Extension = { name: string; digest: string; scope: string };

async function web<T>(
  status: number,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${stack.apiUrl}${path}`, {
    method,
    headers: {
      cookie,
      "x-requested-with": "werft-web",
      ...(method === "POST" ? { "idempotency-key": crypto.randomUUID() } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status !== status) {
    throw new Error(
      `${method} ${path} answered ${response.status}, expected ${status}: ${text}`,
    );
  }
  return (text === "" ? null : JSON.parse(text)) as T;
}

/**
 * The fake App becomes the workspace's author App through the console's
 * route, sent from inside the fake's container: its key never leaves it.
 */
async function registerAuthorApp(): Promise<void> {
  const project = process.env.E2E_COMPOSE_PROJECT ?? "";
  if (project === "") {
    throw new Error("E2E_COMPOSE_PROJECT is unset: run tests/e2e/run.sh");
  }
  const listed = await docker(
    "ps",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    "label=com.docker.compose.service=fake-git",
  );
  const container = listed.stdout.trim().split("\n")[0] ?? "";
  if (listed.status !== 0 || container === "") {
    throw new Error(`no fake-git container in ${project}: ${listed.stderr}`);
  }
  const seeded = await dockerWith(
    {
      stdin: JSON.stringify({ githubApps: ["author"] }),
      env: { SEED_COOKIE: cookie },
    },
    "exec",
    "-i",
    "-e",
    "SEED_COOKIE",
    container,
    "bun",
    "run",
    "packages/testkit/src/seed-credentials-main.ts",
  );
  if (seeded.status !== 0) {
    throw new Error(
      `registering the author App failed: ${seeded.stdout}${seeded.stderr}`,
    );
  }
}

/** The tool output of the turn's last command. */
async function printed(sessionId: string, turnId: string): Promise<string> {
  expect((await api.settleAllowing(sessionId, turnId)).status).toBe(
    "completed",
  );
  const result = (
    await api.events(
      sessionId,
      (event) => event.event === "tool_result" && event.data.turn_id === turnId,
    )
  ).at(-1);
  return JSON.stringify(result?.data.data);
}

async function extensionsOf(sessionId: string): Promise<Extension[] | null> {
  const detail = await api.expect<{ extensions?: Extension[] | null }>(
    200,
    "GET",
    `/v1/sessions/${sessionId}`,
  );
  return detail.extensions ?? null;
}

let agentId: string | undefined;
let repositoryPath: string | undefined;

afterAll(async () => {
  // The stack's agent is every later suite's: it leaves without the skill,
  // and the workspace without the repository, which a rerun adds again.
  // Each runs whether or not the other failed.
  const cleaned = await Promise.allSettled([
    agentId === undefined
      ? null
      : web(200, "DELETE", `/v1/agents/${agentId}/skills/${SKILL}`),
    repositoryPath === undefined ? null : web(200, "DELETE", repositoryPath),
  ]);
  const failed = cleaned.filter((one) => one.status === "rejected");
  if (failed.length > 0) {
    throw new Error(
      `cleanup failed: ${failed.map((one) => String(one.reason)).join("; ")}`,
    );
  }
});

describe("a skill repository over public HTTP", () => {
  test(
    "add → switch on → require of the agent → a session reads it → switch off → a new session has none → the pinned session, resumed, still reads it",
    async () => {
      await registerAuthorApp();

      // 1. add: every skill is listed, and off.
      const added = await web<Detail>(
        201,
        "POST",
        "/v1/workspace/skill-repositories",
        { url: "https://github.com/anthropics/skills" },
      );
      const repository = `/v1/workspace/skill-repositories/${added.repository.id}`;
      repositoryPath = repository;
      expect(added.repository).toMatchObject({
        repository: "anthropics/skills",
        access: "public",
      });
      const listed = added.skills.find((skill) => skill.name === SKILL);
      expect(listed).toMatchObject({ enabled: false });
      if (listed === undefined) throw new Error(`${SKILL} is not listed`);
      const switchPath = `${repository}/skills/${listed.id}/switch`;

      // 2. switch on: the gate passes a version, which becomes current.
      await web(200, "PUT", switchPath, { enabled: true });
      const versionId = await poll(
        `${SKILL} to have a current version`,
        120_000,
        async () =>
          (await web<Detail>(200, "GET", repository)).skills.find(
            (skill) => skill.id === listed.id,
          )?.current_version_id ?? null,
      );

      // 3. require that version of the stack's agent, as the console does.
      const { items } = await web<{
        items: { id: string; active_release_id: string | null }[];
      }>(200, "GET", "/v1/agents?limit=100");
      agentId = items.find(
        (agent) => agent.active_release_id === stack.releaseId,
      )?.id;
      if (agentId === undefined) throw new Error("no agent runs the release");
      const attached = await web<{
        attachment: { version_id: string | null; follows: boolean } | null;
      }>(200, "PUT", `/v1/agents/${agentId}/skills/${SKILL}`, {
        version_id: versionId,
        mode: "required",
      });
      expect(attached.attachment).toMatchObject({
        version_id: versionId,
        follows: false,
      });

      // 4. a new session pins it, and its worker has that bundle's file.
      const first = await api.createSession(
        scripted("s1", [bash('ls "$HOME/.ext"')], "listed the bundles"),
      );
      expect(first.status).toBe(201);
      const pinnedId = first.body.session_id;
      const pinned = await extensionsOf(pinnedId);
      expect(pinned).toEqual([
        expect.objectContaining({ name: SKILL, scope: "agent" }),
      ]);
      const digest = pinned?.[0]?.digest ?? "";
      expect(await printed(pinnedId, first.body.turn_id)).toContain(digest);
      const read = await api.send(
        pinnedId,
        scripted("s2", [bash(`cat ${skillFile(digest)}`)], "read the skill"),
      );
      expect(await printed(pinnedId, read.turn_id)).toContain(MARKER);

      // 5. switch off.
      await web(200, "PUT", switchPath, { enabled: false });

      // 6. a new session starts without it, though the agent requires it.
      const second = await api.createSession(
        scripted(
          "s3",
          [
            bash(
              `test -e ${skillFile(digest)} && echo pinned-present || echo pinned-absent`,
            ),
          ],
          "looked for the skill",
        ),
      );
      expect(second.status).toBe(201);
      expect(await extensionsOf(second.body.session_id)).toEqual([]);
      const without = await printed(
        second.body.session_id,
        second.body.turn_id,
      );
      expect(without).toContain("pinned-absent");
      expect(without).not.toContain("pinned-present");

      // 7. the first session, paused and resumed on a new worker, still has
      // the version it pinned.
      await api.sessionUntil(pinnedId, "is idle", (s) => s.status === "idle");
      const pause = await api.control(pinnedId, "pause", {
        expected_revision: (await api.session(pinnedId)).revision,
        reason: "e2e",
      });
      expect(pause.status).toBe(202);
      await api.sessionUntil(
        pinnedId,
        "is paused",
        (s) => s.admission_state === "paused",
      );
      const resume = await api.control(pinnedId, "resume", {
        expected_revision: (await api.session(pinnedId)).revision,
      });
      expect(resume.status).toBe(202);
      await api.sessionUntil(
        pinnedId,
        "is active again",
        (s) => s.admission_state === "active",
      );
      const again = await api.send(
        pinnedId,
        scripted("s4", [bash(`cat ${skillFile(digest)}`)], "read it again"),
      );
      expect(await printed(pinnedId, again.turn_id)).toContain(MARKER);
      expect(await extensionsOf(pinnedId)).toEqual(pinned);
    },
    TIMEOUT,
  );
});
