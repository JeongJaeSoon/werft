import { afterAll, describe, expect, test } from "bun:test";
import { deleteMadeAgents, e2eEnv, poll } from "../e2e/client.ts";
import { type PushAgent, pushAgent } from "./agent.ts";
import { scriptId } from "./engine.ts";
import { engineFromEnv } from "./engines.ts";
import { forgeBranch, forgeFile, forgePushRequests } from "./forge.ts";

/**
 * A commit the session made goes to the agent branch on the forge once the
 * session asks to push: the agent's policy approves the request as it is made
 * and the platform pushes exactly the commit it named, with no person deciding.
 * The request is made over REST, so the path under test is the platform's, the
 * same for every engine; what an engine contributes is the commit its turn
 * leaves in the workspace and the checkpoint that holds it.
 */
const engine = engineFromEnv();
const env = e2eEnv({ needsMessages: false });
const TIMEOUT = 600_000;
afterAll(deleteMadeAgents);

type PushRequest = {
  git_commit: string;
  id: string;
  state: string;
  target_branch: string;
};

type Committed = {
  agent: PushAgent;
  content: string;
  file: string;
  sessionId: string;
};

/** A session whose turn committed a file only this scenario writes. */
async function sessionWithCommit(name: string): Promise<Committed> {
  const agent = await pushAgent(engine, env, name);
  const id = scriptId(name);
  const file = `${id}.txt`;
  const commit = [
    "cd /workspace",
    `echo ${id} > ${file}`,
    `git add ${file}`,
    // The policy refuses `git -c` (a config value can run a command), so the
    // author comes from the workspace repository's own config.
    "git config user.name conformance",
    "git config user.email conformance@example.test",
    "git commit -q -m conformance",
  ].join(" && ");
  const created = await agent.starter.request<{ session_id: string }>(
    "POST",
    "/v1/sessions",
    {
      agent_release_id: agent.releaseId,
      message: engine.prompt({ id, commands: [commit], final: "committed" }),
    },
  );
  expect(created.status).toBe(201);
  const sessionId = created.body.session_id;
  expect((await agent.approver.settleAllowing(sessionId, "1")).status).toBe(
    "completed",
  );
  await agent.starter.sessionUntil(
    sessionId,
    "has checkpointed turn 1",
    (s) => s.durability.last_checkpointed_turn_id === "1",
  );
  return { agent, content: id, file, sessionId };
}

async function requestPush(
  agent: PushAgent,
  sessionId: string,
): Promise<PushRequest> {
  const made = await agent.starter.request<PushRequest>(
    "POST",
    `/v1/sessions/${sessionId}/push-requests`,
    {},
  );
  expect(made.status).toBe(201);
  expect(made.body.state).toBe("approved");
  expect(made.body.target_branch).toBe(`agent/${sessionId}`);
  return made.body;
}

async function stateOf(
  agent: PushAgent,
  sessionId: string,
  id: string,
): Promise<string> {
  const list = await agent.starter.request<{ items: PushRequest[] }>(
    "GET",
    `/v1/sessions/${sessionId}/push-requests`,
  );
  const item = list.body.items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error(`push request ${id} is not listed`);
  return item.state;
}

describe(`push on ${engine.runtimeKind}`, () => {
  test(
    "a request the policy approves pushes the requested commit to the agent branch on the forge",
    async () => {
      const { agent, content, file, sessionId } =
        await sessionWithCommit("push-policy");
      expect(await forgeBranch(engine, sessionId)).toBeNull();
      const pushesBefore = await forgePushRequests(engine);
      const request = await requestPush(agent, sessionId);

      const state = await poll(
        `push ${request.id} to finish`,
        120_000,
        async () => {
          const current = await stateOf(agent, sessionId, request.id);
          return current === "pushed" || current === "failed" ? current : null;
        },
      );
      expect(state).toBe("pushed");
      expect(await forgeBranch(engine, sessionId)).toBe(request.git_commit);
      expect(await forgePushRequests(engine)).toBeGreaterThan(pushesBefore);

      // A turn whose command failed would still leave a checkpoint to push.
      expect(await forgeFile(engine, request.git_commit, file)).toBe(content);
    },
    TIMEOUT,
  );

  test(
    "no one approves or rejects a push: those routes are gone and push nothing",
    async () => {
      const { agent, sessionId } = await sessionWithCommit("push-no-person");
      const request = await requestPush(agent, sessionId);
      for (const action of ["approve", "reject"]) {
        const answered = await agent.approver.request(
          "POST",
          `/v1/sessions/${sessionId}/push-requests/${request.id}/${action}`,
          { git_commit: request.git_commit },
        );
        expect(answered.status).toBe(404);
      }
      const state = await poll(
        `push ${request.id} to finish`,
        120_000,
        async () => {
          const current = await stateOf(agent, sessionId, request.id);
          return current === "pushed" || current === "failed" ? current : null;
        },
      );
      expect(state).toBe("pushed");
    },
    TIMEOUT,
  );
});
