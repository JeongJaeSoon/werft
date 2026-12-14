import { describe, expect, test } from "bun:test";
import {
  type EgressCaStatus,
  egressCaStatusSchema,
  REQUEST_BODY_MAX_BYTES,
  rotateEgressCaResponseSchema,
} from "@werft-ai/contracts";
import { type EgressCaService, SessionServiceError } from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerEgressCaRoutes } from "./egress-ca.ts";

const createApiApp = recordRouteErrors("routes/workers/egress-ca.test.ts");

const WORKSPACE = crypto.randomUUID();
const headers = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};
const base = "/v1/workspace/egress-ca";

const STATUS: EgressCaStatus = {
  items: [
    {
      id: crypto.randomUUID(),
      state: "current",
      fingerprint: "ab".repeat(32),
      certificate:
        "-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----\n",
      created_at: "2026-12-14T00:00:00.000Z",
      expires_at: "2028-12-13T00:00:00.000Z",
      trusted_until: null,
    },
  ],
  waiting: false,
};

const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};
const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

const send = (
  service: Partial<EgressCaService>,
  method: string,
  path: string,
  body?: string,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerEgressCaRoutes(router, service as EgressCaService),
  }).request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });

async function expectCodes(
  call: (failing: () => Promise<never>) => Response | Promise<Response>,
  cases: readonly (readonly [
    ConstructorParameters<typeof SessionServiceError>[0],
    number,
  ])[],
) {
  for (const [code, status] of cases) {
    const response = await call(async () => fail(code));
    expect({ code, status: response.status }).toEqual({ code, status });
    expect((await errorOf(response)).code).toBe(code);
  }
  expect((await call(outage)).status).toBe(503);
}

describe("GET /v1/workspace/egress-ca", () => {
  test("answers the authorities and whether a rotation waits", async () => {
    const response = await send({ status: async () => STATUS }, "GET", base);
    expect(response.status).toBe(200);
    expect(egressCaStatusSchema.parse(await response.json())).toEqual(STATUS);
  });

  test("a refusal and an outage", async () => {
    await expectCodes(
      (failing) => send({ status: failing }, "GET", base),
      [["FORBIDDEN", 403]],
    );
  });
});

describe("POST /v1/workspace/egress-ca/rotate", () => {
  const RECEIPT = crypto.randomUUID();

  test("hands the mode to the service and answers the status with its receipt", async () => {
    const asked: unknown[] = [];
    for (const mode of ["staged", "now"] as const) {
      const response = await send(
        {
          rotate: async (_caller, body) => {
            asked.push(body);
            return { ...STATUS, receipt_id: RECEIPT };
          },
        },
        "POST",
        `${base}/rotate`,
        JSON.stringify({ mode }),
      );
      expect(response.status).toBe(200);
      expect(rotateEgressCaResponseSchema.parse(await response.json())).toEqual(
        { ...STATUS, receipt_id: RECEIPT },
      );
    }
    expect(asked).toEqual([{ mode: "staged" }, { mode: "now" }]);
  });

  test("a bad body never reaches the service; refusals keep their codes", async () => {
    let called = false;
    for (const body of [
      "{}",
      "not json",
      JSON.stringify({ mode: "later" }),
      JSON.stringify({ mode: "now", key: "x" }),
    ]) {
      const response = await send(
        {
          rotate: async () => {
            called = true;
            return { ...STATUS, receipt_id: RECEIPT };
          },
        },
        "POST",
        `${base}/rotate`,
        body,
      );
      expect([body, response.status]).toEqual([body, 400]);
    }
    const large = await send(
      {},
      "POST",
      `${base}/rotate`,
      JSON.stringify({ mode: "x".repeat(REQUEST_BODY_MAX_BYTES) }),
    );
    expect(large.status).toBe(413);
    expect(called).toBe(false);
    await expectCodes(
      (failing) =>
        send(
          { rotate: failing },
          "POST",
          `${base}/rotate`,
          JSON.stringify({ mode: "staged" }),
        ),
      [
        ["FORBIDDEN", 403],
        ["REVISION_CONFLICT", 409],
        ["BACKEND_UNAVAILABLE", 503],
      ],
    );
  });
});
