import { describe, expect, test } from "bun:test";
import {
  deleteMaskingRuleFileResponseSchema,
  deleteMaskingRuleResponseSchema,
  type MaskingRule,
  type MaskingRulePreview,
  maskingRuleListSchema,
  maskingRulePreviewSchema,
  maskingRuleResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import {
  type MaskingRuleRoutes,
  registerMaskingRuleRoutes,
} from "./masking-rules.ts";

const createApiApp = recordRouteErrors("routes/secrets/masking-rules.test.ts");

const ID = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const base = "/v1/workspace/masking-rules";
const INPUT = {
  name: "고객 번호",
  regex: "CUST-[0-9]{6}",
  blocks_push: false,
};
const RULE: MaskingRule = {
  id: ID,
  ...INPUT,
  revision: 1,
  overridden: false,
  updated_by: null,
  updated_at: "2026-12-28T00:00:00.000Z",
};
const PREVIEW: MaskingRulePreview = {
  covers_example: null,
  texts: 0,
  matched: 0,
  too_wide: false,
  since: "2026-12-21T00:00:00.000Z",
  complete: true,
  hits: [],
};

const fail = (code: ConstructorParameters<typeof SessionServiceError>[0]) => {
  throw new SessionServiceError(code, "no");
};
const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

const send = (
  service: Partial<MaskingRuleRoutes>,
  method: string,
  path: string,
  body?: unknown,
  ifMatch?: string,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerMaskingRuleRoutes(router, service as MaskingRuleRoutes),
  }).request(path, {
    method,
    headers: {
      Authorization: bearerFor(crypto.randomUUID()),
      "Content-Type": "application/json",
      ...(ifMatch === undefined ? {} : { "If-Match": ifMatch }),
    },
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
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

const tooLarge = JSON.stringify({
  ...INPUT,
  regex: "x".repeat(REQUEST_BODY_MAX_BYTES),
});

describe("GET /v1/workspace/masking-rules", () => {
  test("lists both sources", async () => {
    const response = await send(
      { list: async () => ({ revision: 2, repository: null, items: [RULE] }) },
      "GET",
      base,
    );
    expect(response.status).toBe(200);
    expect(maskingRuleListSchema.parse(await response.json())).toEqual({
      revision: 2,
      repository: null,
      items: [RULE],
    });
  });

  test("a refusal and an outage", () =>
    expectCodes(
      (failing) => send({ list: failing }, "GET", base),
      [["FORBIDDEN", 403]],
    ));
});

describe("POST /v1/workspace/masking-rules", () => {
  test("adds the rule as sent, its name trimmed", async () => {
    const added: unknown[] = [];
    const response = await send(
      {
        add: async (_caller, rule) => {
          added.push(rule);
          return { rule: RULE, receipt_id: RECEIPT };
        },
      },
      "POST",
      base,
      { ...INPUT, name: ` ${INPUT.name} ` },
    );
    expect(response.status).toBe(201);
    expect(maskingRuleResponseSchema.parse(await response.json()).rule).toEqual(
      RULE,
    );
    expect(added).toEqual([INPUT]);
  });

  test.each([
    ["no name", { ...INPUT, name: "  " }],
    ["no regex", { ...INPUT, regex: "" }],
    ["a line break in the regex", { ...INPUT, regex: "a\nb" }],
    ["a field it does not know", { ...INPUT, example: "CUST-104233" }],
    ["no JSON", "{"],
  ])(
    "[보안] %s is refused, and the answer repeats nothing of the rule",
    async (_, body) => {
      const response = await send({}, "POST", base, body);
      expect(response.status).toBe(400);
      const answer = await response.text();
      expect(answer).not.toContain("CUST");
    },
  );

  test("a body too large, a refusal and an outage", async () => {
    expect((await send({}, "POST", base, tooLarge)).status).toBe(413);
    await expectCodes(
      (failing) => send({ add: failing }, "POST", base, INPUT),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["ALREADY_EXISTS", 409],
        ["REVISION_CONFLICT", 409],
      ],
    );
  });
});

describe("POST /v1/workspace/masking-rules/preview", () => {
  const path = `${base}/preview`;
  const rule = { regex: INPUT.regex, blocks_push: false };

  test("tries the rule sent, with its example", async () => {
    const tried: unknown[] = [];
    const response = await send(
      {
        preview: async (_caller, asked) => {
          tried.push(asked);
          return PREVIEW;
        },
      },
      "POST",
      path,
      { ...rule, example: "CUST-104233" },
    );
    expect(response.status).toBe(200);
    expect(maskingRulePreviewSchema.parse(await response.json())).toEqual(
      PREVIEW,
    );
    expect(tried).toEqual([{ ...rule, example: "CUST-104233" }]);
  });

  test("a body too large, a refusal and an outage", async () => {
    expect((await send({}, "POST", path, tooLarge)).status).toBe(413);
    await expectCodes(
      (failing) => send({ preview: failing }, "POST", path, rule),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
      ],
    );
  });
});

describe("PUT /v1/workspace/masking-rules/{id}", () => {
  test("replaces the rule in the path at the revision read", async () => {
    const saved: unknown[] = [];
    const response = await send(
      {
        update: async (_caller, id, rule, ifMatch) => {
          saved.push([id, rule, ifMatch]);
          return { rule: { ...RULE, revision: 2 }, receipt_id: null };
        },
      },
      "PUT",
      `${base}/${ID}`,
      INPUT,
      '"1"',
    );
    expect(response.status).toBe(200);
    expect(saved).toEqual([[ID, INPUT, '"1"']]);
  });

  test("an id that is none, a body too large, a refusal and an outage", async () => {
    expect((await send({}, "PUT", `${base}/none`, INPUT, "1")).status).toBe(
      404,
    );
    expect((await send({}, "PUT", `${base}/${ID}`, tooLarge, "1")).status).toBe(
      413,
    );
    await expectCodes(
      (failing) =>
        send({ update: failing }, "PUT", `${base}/${ID}`, INPUT, "1"),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["ALREADY_EXISTS", 409],
        ["REVISION_CONFLICT", 409],
        ["VERSION_MISMATCH", 412],
        ["PRECONDITION_REQUIRED", 428],
      ],
    );
  });
});

describe("DELETE /v1/workspace/masking-repository", () => {
  const path = "/v1/workspace/masking-repository";

  test("answers the names of the rules, deleted at the revision read", async () => {
    const removed: unknown[] = [];
    const response = await send(
      {
        removeFile: async (_caller, ifMatch) => {
          removed.push(ifMatch);
          return { names: ["사번"], receipt_id: RECEIPT };
        },
      },
      "DELETE",
      path,
      undefined,
      "7",
    );
    expect(response.status).toBe(200);
    expect(
      deleteMaskingRuleFileResponseSchema.parse(await response.json()).names,
    ).toEqual(["사번"]);
    expect(removed).toEqual(["7"]);
  });

  test("a refusal and an outage", () =>
    expectCodes(
      (failing) =>
        send({ removeFile: failing }, "DELETE", path, undefined, "1"),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["REVISION_CONFLICT", 409],
        ["VERSION_MISMATCH", 412],
        ["PRECONDITION_REQUIRED", 428],
      ],
    ));
});

describe("DELETE /v1/workspace/masking-rules/{id}", () => {
  test("deletes the rule in the path at the revision read", async () => {
    const removed: unknown[] = [];
    const response = await send(
      {
        remove: async (_caller, id, ifMatch) => {
          removed.push([id, ifMatch]);
          return { id, deleted: true, receipt_id: RECEIPT };
        },
      },
      "DELETE",
      `${base}/${ID}`,
      undefined,
      "3",
    );
    expect(response.status).toBe(200);
    expect(
      deleteMaskingRuleResponseSchema.parse(await response.json()).id,
    ).toBe(ID);
    expect(removed).toEqual([[ID, "3"]]);
  });

  test("a refusal and an outage", () =>
    expectCodes(
      (failing) =>
        send({ remove: failing }, "DELETE", `${base}/${ID}`, undefined, "1"),
      [
        ["BAD_REQUEST", 400],
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["VERSION_MISMATCH", 412],
        ["PRECONDITION_REQUIRED", 428],
      ],
    ));
});
