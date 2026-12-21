import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { FAKE_DECISIONS_USAGE } from "../../packages/testkit/src/fakes/anthropic.ts";
import { docker, serviceContainer } from "../conformance/docker.ts";
import {
  Api,
  deleteMadeAgents,
  e2eOwnerCookie,
  e2eStack,
  poll,
  scripted,
} from "./client.ts";

/**
 * One achievement judgment on the stack's fake Decisions API
 * (packages/testkit/src/fakes/anthropic.ts, the `fake-decisions` connection of
 * tests/fixtures/settings/fake-model.json): the egress proxy opens the call
 * in the judgment's exchange ledger before it goes upstream, and the usage
 * the fake answered is what the ledger charges.
 *
 * The fake's control port holds the Decisions answers while the suite reads
 * the open row, which the usage report deletes once the answer is back.
 * Other suites' sessions may be judged meanwhile, so every read names this
 * suite's judgment.
 */
const TIMEOUT = 600_000;
const project = process.env.E2E_COMPOSE_PROJECT ?? "";
if (!project) {
  throw new Error("E2E_COMPOSE_PROJECT is unset: run tests/e2e/run.sh");
}
// Luna's price: $0.10 per million input tokens, nothing for its answers;
// a call is charged in whole micro-dollars, rounded up.
const EXPECTED_COST_USD =
  Math.ceil(FAKE_DECISIONS_USAGE.input_tokens * 0.1) / 1e6;
const tag = randomBytes(3).toString("hex");

let api: Api;
let messagesUrl = "";
let cookie = "";
let apiUrl = "";
let ruleFamilyId = "";
let sessionId = "";
let workspaceId = "";
// undefined until read: the test never changed the judge before that.
let originalJudgeConnection: string | null | undefined;

async function web<T>(
  status: number,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      cookie,
      "x-requested-with": "werft-web",
      ...(method === "GET" ? {} : { "idempotency-key": crypto.randomUUID() }),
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

/** psql in the stack's postgres container, as the container's own user. */
async function sql(query: string): Promise<string[]> {
  const out = await docker([
    "exec",
    await serviceContainer("postgres"),
    "sh",
    "-c",
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"',
    "sh",
    query,
  ]);
  return out.split("\n").filter((line) => line.trim() !== "");
}

function decisions(action: "hold" | "release") {
  return fetch(`${messagesUrl}/decisions/${action}`, { method: "POST" });
}

beforeAll(async () => {
  const env = await e2eStack();
  api = new Api(env);
  messagesUrl = env.messagesUrl;
  apiUrl = env.apiUrl;
  cookie = await e2eOwnerCookie(apiUrl);
  const me = await web<{ workspace: { id: string } }>(
    200,
    "GET",
    "/v1/auth/me",
  );
  workspaceId = me.workspace.id;
  const judge = await web<{
    achievement_judge: { connection_id: string | null };
  }>(200, "GET", `/v1/workspaces/${workspaceId}/achievement-judge`);
  originalJudgeConnection = judge.achievement_judge.connection_id;
}, TIMEOUT);

afterAll(async () => {
  try {
    await decisions("release");
    if (ruleFamilyId !== "") {
      await web(200, "POST", `/v1/achievement-rules/${ruleFamilyId}/disable`);
    }
    if (sessionId !== "") {
      const { revision } = await api.session(sessionId);
      await api.control(sessionId, "terminate", {
        expected_revision: revision,
        reason: "e2e",
      });
    }
  } finally {
    // The stack is shared with other suites: leave the judge as found.
    if (originalJudgeConnection !== undefined) {
      await web(200, "PUT", `/v1/workspaces/${workspaceId}/achievement-judge`, {
        connection_id: originalJudgeConnection,
      });
    }
  }
}, TIMEOUT);
afterAll(deleteMadeAgents);

describe("a judgment call on the fake Decisions API", () => {
  test(
    "is opened in the exchange ledger before it goes upstream, then charged the usage the fake answered",
    async () => {
      const judge = await web<{
        achievement_judge: { connection_id: string | null };
      }>(200, "PUT", `/v1/workspaces/${workspaceId}/achievement-judge`, {
        connection_id: "fake-decisions",
      });
      expect(judge.achievement_judge.connection_id).toBe("fake-decisions");
      const { category } = await web<{ category: { id: string } }>(
        201,
        "POST",
        "/v1/achievement-categories",
        { name: `judged ${tag}` },
      );
      const { type } = await web<{ type: { id: string } }>(
        201,
        "POST",
        "/v1/achievement-types",
        {
          key: `talk_${tag}`,
          name: `Talk ${tag}`,
          evidence_kind: "conversation",
        },
      );
      const { rule } = await web<{ rule: { family_id: string } }>(
        201,
        "POST",
        "/v1/achievement-rules",
        {
          category_id: category.id,
          title: `Answered ${tag}`,
          type_id: type.id,
          definition: "The agent answered the person.",
          judge: "luna",
          agent_ids: null,
        },
      );
      ruleFamilyId = rule.family_id;

      const started = await api.createSession(
        scripted(`judged-${tag}`, [], "Answered."),
      );
      expect(started.status).toBe(201);
      sessionId = started.body.session_id;
      expect(
        (await api.settledTurn(sessionId, started.body.turn_id)).status,
      ).toBe("completed");
      // A session's conversation is evidence once its first message gave it a title.
      await poll(`a title for ${sessionId}`, 120_000, async () => {
        const [titled] = await sql(
          `select count(*) from sessions where id = '${sessionId}' and title is not null`,
        );
        return titled === "1" ? true : null;
      });

      expect((await decisions("hold")).status).toBe(204);
      const { judgment_id: judgmentId } = await web<{ judgment_id: string }>(
        202,
        "POST",
        `/v1/sessions/${sessionId}/achievement-judgments`,
      );
      // The judgment waits its quiet time (2 min), then the next pass (30 s).
      const open = await poll(
        `judgment ${judgmentId}'s call open in the ledger`,
        300_000,
        async () => {
          const rows = await sql(
            `select released_at is null from achievement_judgment_exchanges where judgment_id = '${judgmentId}'`,
          );
          return rows.length > 0 ? rows : null;
        },
        1_000,
      );
      expect(open).toEqual(["t"]);
      // Held: the fake has not answered, so nothing is charged yet.
      expect(
        await sql(
          `select count(*) from achievement_judgment_usage where judgment_id = '${judgmentId}'`,
        ),
      ).toEqual(["0"]);

      expect((await decisions("release")).status).toBe(204);
      const charged = await poll(
        `judgment ${judgmentId}'s usage`,
        120_000,
        async () => {
          const rows = await sql(
            `select input_tokens || ' ' || cost_usd from achievement_judgment_usage where judgment_id = '${judgmentId}'`,
          );
          return rows.length > 0 ? rows : null;
        },
      );
      expect(
        charged.map((row) => {
          const [tokens, cost] = row.split(" ");
          return { tokens: Number(tokens), cost: Number(cost) };
        }),
      ).toEqual([
        {
          tokens: FAKE_DECISIONS_USAGE.input_tokens,
          cost: EXPECTED_COST_USD,
        },
      ]);
      const finished = await poll(
        `judgment ${judgmentId} to finish`,
        120_000,
        async () => {
          const [row] = await sql(
            `select status || ' ' || calls || ' ' || estimated_calls || ' ' || input_tokens from achievement_judgments where id = '${judgmentId}'`,
          );
          const pending = ["queued", "running"].includes(
            row?.split(" ")[0] ?? "",
          );
          return row !== undefined && !pending ? row : null;
        },
      );
      expect(finished).toBe(
        `succeeded 1 0 ${FAKE_DECISIONS_USAGE.input_tokens}`,
      );
      // The report took the open row off.
      expect(
        await sql(
          `select count(*) from achievement_judgment_exchanges where judgment_id = '${judgmentId}'`,
        ),
      ).toEqual(["0"]);
    },
    TIMEOUT,
  );
});
