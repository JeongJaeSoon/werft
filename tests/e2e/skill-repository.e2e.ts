import { afterAll, describe, expect, test } from "bun:test";
import {
  Api,
  bash,
  deleteMadeAgents,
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
 * skill on, approves the version the check leaves waiting and requires it of
 * the agent; a session reads the skill. Upstream moves on to a newer current
 * version, which the session does not take while the agent requires the
 * version it named; once the agent follows the current version, the
 * session's next turn reads the newer one. Switched off, a new session starts
 * without it, and so does the next turn of the session that had it.
 */
const stack = await e2eStack();
const api = new Api(stack);
const cookie = await e2eOwnerCookie(stack.apiUrl);
const TIMEOUT = 600_000;
const SKILL = "release-notes";
// Its workspace name: the repository's source name, then its SKILL.md name.
const NAME = `skills:${SKILL}`;
const MARKER = "fixture-skill-v1";
const NEXT_MARKER = "fixture-skill-v2";
// The fixture's SKILL.md (packages/testkit/src/fakes/github-main.ts) with
// its last line's marker.
const skillMd = (marker: string) =>
  `---\nname: ${SKILL}\ndescription: Use when writing release notes\n---\nStart every note with ${marker}.\n`;
// The skill's file inside the bundle a session pinned, where the worker
// unpacks it (apps/worker/src/extension-bundles.ts).
const skillFile = (digest: string) =>
  `"$HOME/.ext/${digest}/skills/${SKILL}/SKILL.md"`;
// The same file in whichever bundle the worker unpacked.
const anySkillFile = `"$HOME"/.ext/*/skills/${SKILL}/SKILL.md`;

type Detail = {
  repository: {
    id: string;
    repository: string;
    access: string;
  };
  skills: {
    id: string;
    name: string | null;
    skill_name: string | null;
    enabled: boolean;
    current_version_id: string | null;
    pending_version: { version_id: string } | null;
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
async function fakeGit(): Promise<string> {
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
  return container;
}

async function registerAuthorApp(): Promise<void> {
  const container = await fakeGit();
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

/**
 * Commits `content` as the skill's SKILL.md on the default branch of the
 * fake's anthropics/skills, as a push upstream would, inside the fake's
 * container where its bare repository lives.
 */
async function pushUpstream(content: string): Promise<void> {
  const container = await fakeGit();
  const script = [
    "set -eu",
    "bare=$(ls -d /tmp/testkit-fake-github-*/anthropics/skills.git)",
    'branch=$(git -C "$bare" symbolic-ref --short HEAD)',
    "work=$(mktemp -d)",
    'git clone -q "$bare" "$work"',
    `printf '%s' "$SKILL_MD" > "$work/skills/${SKILL}/SKILL.md"`,
    'git -C "$work" -c user.name=e2e -c user.email=e2e@example.test commit -qam upstream',
    'git -C "$work" push -q origin "HEAD:refs/heads/$branch"',
    'rm -rf "$work"',
  ].join("\n");
  const pushed = await dockerWith(
    { env: { SKILL_MD: content } },
    "exec",
    "-e",
    "SKILL_MD",
    container,
    "sh",
    "-c",
    script,
  );
  if (pushed.status !== 0) {
    throw new Error(
      `pushing upstream failed: ${pushed.stdout}${pushed.stderr}`,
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

/**
 * The skill's row once its check left a version waiting other than
 * `before`, approved as a manager does from the repository page; the version
 * approved becomes current.
 */
async function approveWaiting(
  repository: string,
  skillId: string,
  before: string | null,
): Promise<string> {
  const waiting = await poll(
    `${SKILL} to have a version waiting for approval`,
    120_000,
    async () => {
      const id = (await web<Detail>(200, "GET", repository)).skills.find(
        (skill) => skill.id === skillId,
      )?.pending_version?.version_id;
      return id && id !== before ? id : null;
    },
  );
  const skill = (await web<Detail>(200, "GET", repository)).skills.find(
    (one) => one.id === skillId,
  );
  // Waiting, it is not what agents get.
  expect(skill?.current_version_id ?? null).toBe(before);
  const approved = await web<{ version: { id: string; current: boolean } }>(
    200,
    "POST",
    `/v1/workspace/skills/versions/${waiting}/review`,
    { decision: "approved" },
  );
  expect(approved.version).toMatchObject({ id: waiting, current: true });
  expect(
    (await web<Detail>(200, "GET", repository)).skills.find(
      (one) => one.id === skillId,
    ),
  ).toMatchObject({ current_version_id: waiting, pending_version: null });
  return waiting;
}

let agentId: string | undefined;
let repositoryPath: string | undefined;
let pushed = false;

afterAll(async () => {
  // A stack's agent this run did not make outlives it: it leaves without the
  // skill, and the workspace without the repository, which a rerun adds again.
  // Each runs whether or not the other failed.
  const cleaned = await Promise.allSettled([
    agentId === undefined
      ? null
      : web(200, "DELETE", `/v1/agents/${agentId}/skills/${NAME}`),
    repositoryPath === undefined ? null : web(200, "DELETE", repositoryPath),
    // Upstream back as the fixture has it, for a rerun on this stack.
    pushed ? pushUpstream(skillMd(MARKER)) : null,
  ]);
  const failed = cleaned.filter((one) => one.status === "rejected");
  if (failed.length > 0) {
    throw new Error(
      `cleanup failed: ${failed.map((one) => String(one.reason)).join("; ")}`,
    );
  }
});
// After the hook above, which still needs the agent.
afterAll(deleteMadeAgents);

describe("a skill repository over public HTTP", () => {
  test(
    "add → switch on → approve → require of the agent → a session reads it → upstream moves on → check now → approve → the session still reads the version the agent names → follow the current version → the session's next turn reads the newer one → switch off → a new session has none → the session's next turn has none either",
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
      expect(listed).toMatchObject({ enabled: false, skill_name: NAME });
      if (listed === undefined) throw new Error(`${SKILL} is not listed`);
      const switchPath = `${repository}/skills/${listed.id}/switch`;
      // Adding a skill by its GitHub path is gone; a repository is the way.
      await web(404, "POST", "/v1/workspace/skills/github", {});

      // 2. switch on: the gate passes a version, which waits for a
      // manager; approved, it becomes current.
      await web(200, "PUT", switchPath, { enabled: true });
      const versionId = await approveWaiting(repository, listed.id, null);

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
      }>(200, "PUT", `/v1/agents/${agentId}/skills/${NAME}`, {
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
        expect.objectContaining({ name: NAME, scope: "agent" }),
      ]);
      const digest = pinned?.[0]?.digest ?? "";
      expect(await printed(pinnedId, first.body.turn_id)).toContain(digest);
      const read = await api.send(
        pinnedId,
        scripted("s2", [bash(`cat ${skillFile(digest)}`)], "read the skill"),
      );
      expect(await printed(pinnedId, read.turn_id)).toContain(MARKER);

      // 5. upstream moves on: a check leaves the new commit's content
      // waiting, the version before it current until a manager approves it;
      // approved, it is the skill's current version, which the session's
      // next turn does not take: the agent requires the version it named.
      pushed = true;
      await pushUpstream(skillMd(NEXT_MARKER));
      await web(200, "POST", `${repository}/check`);
      await approveWaiting(repository, listed.id, versionId);
      const kept = await api.send(
        pinnedId,
        scripted("s2b", [bash(`cat ${skillFile(digest)}`)], "read it again"),
      );
      const keptRead = await printed(pinnedId, kept.turn_id);
      expect(keptRead).toContain(MARKER);
      expect(keptRead).not.toContain(NEXT_MARKER);
      expect(await extensionsOf(pinnedId)).toEqual(pinned);

      // 5b. the agent follows the current version instead: the session's
      // next turn reads the newer one, on the worker that turn sends it to.
      await web(200, "PUT", `/v1/agents/${agentId}/skills/${NAME}`, {
        follow: true,
        mode: "required",
      });
      const followed = await api.send(
        pinnedId,
        scripted("s2c", [bash(`cat ${anySkillFile}`)], "read the current one"),
      );
      const followedRead = await printed(pinnedId, followed.turn_id);
      expect(followedRead).toContain(NEXT_MARKER);
      expect(followedRead).not.toContain(MARKER);
      const current = await extensionsOf(pinnedId);
      expect(current).toEqual([
        expect.objectContaining({ name: NAME, scope: "agent" }),
      ]);
      expect(current?.[0]?.digest).not.toBe(digest);

      // 6. switch off.
      await web(200, "PUT", switchPath, { enabled: false });

      // 7. a new session starts without it, though the agent requires it.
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

      // 8. the first session's next turn runs the agent's skills as they are
      // now: the worker that held the skill is sent away, and the one the
      // turn runs on unpacks no version of it.
      const after = await api.send(
        pinnedId,
        scripted(
          "s4",
          [
            bash(
              `ls ${anySkillFile} >/dev/null 2>&1 && echo pinned-present || echo pinned-absent`,
            ),
          ],
          "looked for the skill again",
        ),
      );
      const afterRead = await printed(pinnedId, after.turn_id);
      expect(afterRead).toContain("pinned-absent");
      expect(afterRead).not.toContain("pinned-present");
      expect(await extensionsOf(pinnedId)).toEqual([]);
    },
    TIMEOUT,
  );
});
