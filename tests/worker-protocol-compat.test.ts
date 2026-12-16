import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as contracts from "@werft-ai/contracts";
import { z } from "zod";
import { ACCEPTED } from "../scripts/lib/worker-protocol-accepted.ts";
import {
  compatibilityProblems,
  describeProtocol,
  opaqueParts,
  type Protocol,
} from "../scripts/lib/worker-protocol-compat.ts";
import { BASELINE_FILE } from "../scripts/worker-protocol-baseline.ts";

const root = join(import.meta.dir, "..");
const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Protocol;
// As the control-host sends it: responses after its own parse.
const current = describeProtocol(
  contracts,
  z,
  { release: null, commit: "" },
  "output",
);
const problems = compatibilityProblems(baseline, current);
const accepted = new Set(ACCEPTED.map((entry) => entry.problem));
// The tests below change `current` on purpose; what is already accepted
// between it and the baseline is not theirs to find.
const unaccepted = (found: string[]) =>
  found.filter((problem) => !accepted.has(problem));

describe("worker protocol against the baseline release", () => {
  test("a worker of the baseline release can still talk to this control-host", () => {
    const open = unaccepted(problems);
    // On failure: follow the expand → contract order, or, when the
    // difference cannot reach a worker of that release, list it in
    // scripts/lib/worker-protocol-accepted.ts with its proof. Never
    // regenerate the baseline to make this pass.
    expect(open).toEqual([]);
  });

  test("every accepted difference is still live and has its proof", () => {
    for (const entry of ACCEPTED) {
      expect(problems).toContain(entry.problem);
      expect(entry.why.length).toBeGreaterThan(0);
      expect(existsSync(join(root, entry.proof))).toBe(true);
    }
  });

  test("the baseline names a released version, or none before the first one", () => {
    expect(baseline.commit).toMatch(/^[0-9a-f]{40}$/);
    if (baseline.release !== null) {
      const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
      expect(changelog.split("\n")).toContain(`## ${baseline.release}`);
    }
  });

  // The other way round: a newer worker marks a tool result that stands for
  // no run `not_run`, inside the event's data. The baseline control-host
  // names no shape for that data, so it stores the event; its readers do not
  // know the mark and show the result as they did.
  test("the baseline control-host takes a tool result a newer worker marked not_run", () => {
    const request = baseline.routes["/append-events"]?.request.schema as {
      properties: {
        events: {
          items: {
            oneOf: {
              properties: { event: { const: string }; data: object };
            }[];
          };
        };
      };
    };
    const kinds = request.properties.events.items.oneOf;
    const toolResult = kinds.find(
      (kind) => kind.properties.event.const === "tool_result",
    );
    expect(Object.keys(toolResult?.properties.data ?? { type: 1 })).toEqual([
      "description",
    ]);
  });

  // A seat handover asks an idle worker to stop its background work with a
  // top-level field of the next-input answer. The baseline worker's answer
  // schema is open, so it drops the field and waits its grace out as before.
  test("the baseline worker drops a next-input answer's stop_background", () => {
    type ObjectSchema = {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties?: unknown;
    };
    const response = (protocol: Protocol) =>
      protocol.routes["/next-input"]?.response.schema as ObjectSchema;
    expect(response(baseline).additionalProperties).toBeUndefined();
    expect(Object.keys(response(baseline).properties)).not.toContain(
      "stop_background",
    );
    expect(response(current).properties.stop_background).toEqual({
      type: "boolean",
      const: true,
    });
    expect(response(current).required).not.toContain("stop_background");
  });

  // The routes the control-host registers are the table's (worker.test.ts);
  // a new route the baseline worker never calls is no difference.
  test("every route of the baseline is still in the route table", () => {
    expect(Object.keys(contracts.WORKER_PROTOCOL_ROUTES)).toEqual(
      expect.arrayContaining(Object.keys(baseline.routes)),
    );
  });
});

describe("compatibilityProblems", () => {
  // The bootstrap-claim response with the two fields the profile removal
  // dropped while workers of the release before still required them.
  const withProfile = (protocol: Protocol): Protocol => {
    const copy = structuredClone(protocol);
    const response = copy.routes["/bootstrap-claim"]?.response.schema as {
      properties: Record<
        string,
        { properties: Record<string, unknown>; required: string[] }
      >;
      required: string[];
    };
    const runtime = response.properties.runtime;
    if (runtime === undefined)
      throw new Error("no runtime in the claim response");
    runtime.properties.profile_id = { type: "string" };
    runtime.required.push("profile_id");
    response.properties.profile_fingerprint = { type: "string" } as never;
    response.required.push("profile_fingerprint");
    return copy;
  };

  test("finds a response field removed while the baseline worker requires it", () => {
    const found = unaccepted(
      compatibilityProblems(withProfile(baseline), current),
    );
    expect(found).toEqual([
      '/bootstrap-claim response $: the receiver requires "profile_fingerprint"; the sender may leave it out',
      '/bootstrap-claim response $.runtime: the receiver requires "profile_id"; the sender may leave it out',
    ]);
  });

  test("finds a removed route", () => {
    const fewer = structuredClone(current);
    delete fewer.routes["/heartbeat"];
    expect(unaccepted(compatibilityProblems(baseline, fewer))).toEqual([
      "/heartbeat: the route is gone",
    ]);
  });

  describe("a node JSON Schema cannot carry", () => {
    const head = { release: null, commit: "" };
    const tree = (value: z.ZodType) => ({
      WORKER_PROTOCOL_ROUTES: {
        "/ready": {
          request: z.object({ value }).strict(),
          response: z.object({ value }).strict(),
        },
      },
      apiErrorResponseSchema: contracts.apiErrorResponseSchema,
    });
    const before = describeProtocol(tree(z.string()) as never, z, head);
    const after = (value: z.ZodType) =>
      compatibilityProblems(
        before,
        describeProtocol(tree(value) as never, z, head, "output"),
      ).filter((line) => line.startsWith("/ready response"));
    const unrepresented = (type: string) =>
      `/ready response: code-only check $/properties/value no JSON Schema (${type}) is new or changed; JSON Schema cannot show what it accepts`;

    test("a transform's output", () => {
      expect(after(z.string().transform((value) => value))).toEqual([
        "/ready response $.value: the sender may send any value; the receiver does not accept every value",
        "/ready response: code-only check $.value pipe is new or changed; JSON Schema cannot show what it accepts",
        "/ready response: code-only check $.value|out transform is new or changed; JSON Schema cannot show what it accepts",
        unrepresented("transform"),
      ]);
    });

    test("a type with no JSON form, even where zod's stand-in compares equal", () => {
      // The new request schema's stand-in {} takes the old worker's string.
      const request = compatibilityProblems(
        before,
        describeProtocol(tree(z.date()) as never, z, head, "output"),
      ).filter((line) => line.startsWith("/ready request"));
      expect(request).toEqual([
        "/ready request: code-only check $/properties/value no JSON Schema (date) is new or changed; JSON Schema cannot show what it accepts",
      ]);
      expect(after(z.literal(1n))).toEqual([
        "/ready response $.value: the receiver refuses 1",
        unrepresented("literal"),
      ]);
    });
  });

  test("finds a code-only check that changed", () => {
    const changed = structuredClone(current);
    const route = changed.routes["/finalize"];
    if (route === undefined) throw new Error("no finalize route");
    route.request.opaque = route.request.opaque.map((part) =>
      part.replace(/refine [0-9a-f]+$/, "refine 0000000000000000"),
    );
    const found = unaccepted(compatibilityProblems(baseline, changed));
    expect(found.length).toBeGreaterThan(0);
    expect(
      found.every((line) =>
        line.startsWith("/finalize request: code-only check"),
      ),
    ).toBe(true);
  });
});

describe("opaqueParts", () => {
  test("names refines with their body, and transforms, catches and pipes by place", () => {
    const schema = z.object({
      a: z.string().refine((value) => value !== "x"),
      b: z.preprocess((value) => value, z.number()),
      c: z.string().catch("d"),
      d: z.array(z.string().transform((value) => value.length)),
      e: z.string().optional(),
    });
    const parts = opaqueParts(schema as never);
    expect(parts[0]).toMatch(/^\$\.a refine [0-9a-f]{16}$/);
    expect(parts.slice(1)).toEqual([
      "$.b pipe",
      "$.b|in transform",
      "$.c catch",
      "$.d[] pipe",
      "$.d[]|out transform",
    ]);
  });

  test("a refine with another body hashes differently", () => {
    const one = opaqueParts(
      z.string().refine((value) => value !== "x") as never,
    );
    const two = opaqueParts(
      z.string().refine((value) => value !== "y") as never,
    );
    expect(one).not.toEqual(two);
  });
});
