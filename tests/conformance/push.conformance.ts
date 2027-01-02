import { afterAll, describe, expect, test } from "bun:test";
import { deleteMadeAgents, e2eEnv } from "../e2e/client.ts";
import { pushAgent } from "./agent.ts";
import { scriptId } from "./engine.ts";
import { engineFromEnv } from "./engines.ts";
import { forgeBranch, forgeFile } from "./forge.ts";

/**
 * A session commits and runs `git push` in one turn: the platform puts the
 * commit on the forge in the App's name, with no person deciding it, and lists
 * the push under the session.
 */
const engine = engineFromEnv();
const env = e2eEnv({ needsMessages: false });
const TIMEOUT = 600_000;
afterAll(deleteMadeAgents);

type Push = {
  commit: string | null;
  previous_commit: string | null;
  ref: string;
  state: string;
  turn_id: string | null;
};

describe(`git push on ${engine.runtimeKind}`, () => {
  test(
    "puts the session's commit on the forge and leaves its line",
    async () => {
      const agent = await pushAgent(engine, env, "push");
      const id = scriptId("push");
      const file = `${id}.txt`;
      const branch = `agent/${id}`;
      const created = await agent.starter.request<{ session_id: string }>(
        "POST",
        "/v1/sessions",
        {
          agent_id: agent.agentId,
          repository_id: engine.repositoryId,
          message: engine.prompt({
            id,
            commands: [
              [
                "cd /workspace",
                `echo ${id} > ${file}`,
                `git add ${file}`,
                // The policy refuses `git -c` (a config value can run a
                // command), so the author comes from the workspace
                // repository's own config.
                "git config user.name conformance",
                "git config user.email conformance@example.test",
                "git commit -q -m conformance",
              ].join(" && "),
              `git push origin HEAD:refs/heads/${branch}`,
            ],
            final: "pushed",
          }),
        },
      );
      expect(created.status).toBe(201);
      const sessionId = created.body.session_id;
      expect((await agent.approver.settleAllowing(sessionId, "1")).status).toBe(
        "completed",
      );

      const pushes = await agent.starter.expect<{ items: Push[] }>(
        200,
        "GET",
        `/v1/sessions/${sessionId}/pushes`,
      );
      expect(pushes.items).toHaveLength(1);
      const [push] = pushes.items;
      expect(push).toMatchObject({
        ref: `refs/heads/${branch}`,
        previous_commit: null,
        state: "pushed",
        turn_id: "1",
      });
      const commit = push?.commit ?? "";
      expect(await forgeBranch(engine, branch)).toBe(commit);
      expect(await forgeFile(engine, commit, file)).toBe(id);
    },
    TIMEOUT,
  );
});
