import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AgentRoutineDigestService,
  SessionServiceError,
  withChange,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentRoutineDigestRoutes } from "./agent-routine-digest.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/agent-routine-digest.test.ts",
);

const AGENT = crypto.randomUUID();
const owner = { Authorization: bearerFor(crypto.randomUUID()) };
const path = `/v1/agents/${AGENT}/routine-digest`;
const ON = {
  enabled: true,
  starts_at: "20:00",
  ends_at: "09:00",
  time_zone: "Asia/Seoul",
};

const app = (service: Partial<AgentRoutineDigestService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentRoutineDigestRoutes(
        router,
        service as AgentRoutineDigestService,
      ),
  });

const put = (body: unknown) => ({
  method: "PUT",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const saving: AgentRoutineDigestService["putAgentRoutineDigest"] = (
  _caller,
  _agentId,
  read,
) => read().then((change) => withChange(ON, change));

describe("/v1/agents/{id}/routine-digest", () => {
  test("GET answers the setting, before anyone saved one too; PUT hands the service the body", async () => {
    const unset = { ...ON, enabled: false, time_zone: null };
    const got = await app({
      getAgentRoutineDigest: async () => unset,
    }).request(path, { headers: owner });
    expect([got.status, await got.json()]).toEqual([200, unset]);
    const saved = await app({ putAgentRoutineDigest: saving }).request(
      path,
      put(ON),
    );
    expect([saved.status, await saved.json()]).toEqual([200, ON]);
    const one = await app({ putAgentRoutineDigest: saving }).request(
      path,
      put({ enabled: false }),
    );
    expect([one.status, await one.json()]).toEqual([
      200,
      { ...ON, enabled: false },
    ]);
  });

  test("nothing to change, a time that is none, hours of no length, a null time zone or another field is 400; a body too large 413", async () => {
    const statuses: number[] = [];
    for (const body of [
      {},
      { ...ON, starts_at: "24:00" },
      { ...ON, ends_at: "9:00" },
      { ...ON, ends_at: ON.starts_at },
      { ...ON, time_zone: null },
      { ...ON, scope: "all" },
      { ...ON, time_zone: "x".repeat(REQUEST_BODY_MAX_BYTES) },
    ]) {
      statuses.push(
        (await app({ putAgentRoutineDigest: saving }).request(path, put(body)))
          .status,
      );
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 400, 413]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: number[] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const refusing = async () => {
        throw new SessionServiceError(code, "refused");
      };
      const refused = app({
        getAgentRoutineDigest: refusing,
        putAgentRoutineDigest: refusing,
      });
      seen.push((await refused.request(path, { headers: owner })).status);
      seen.push((await refused.request(path, put(ON))).status);
    }
    expect(seen).toEqual([403, 403, 404, 404]);
  });
});
