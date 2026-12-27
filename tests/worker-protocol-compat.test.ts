import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as contracts from "@werft-ai/contracts";
import { z } from "zod";
import { UNION_REFUSES } from "../scripts/lib/schema-subset.ts";
import {
  ACCEPTED_BY_FILE,
  openProblems,
} from "../scripts/lib/worker-protocol-accepted.ts";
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
// The tests below change `current` on purpose; what is already accepted
// between it and the baseline is not theirs to find.
const unaccepted = (found: string[]) => openProblems(found);

describe("worker protocol against the baseline release", () => {
  test("a worker of the baseline release can still talk to this control-host", () => {
    const open = unaccepted(problems);
    // On failure: follow the expand → contract order, or, when the
    // difference cannot reach a worker of that release, list it in a file of
    // your own in scripts/lib/worker-protocol-accepted/ with its proof
    // (docs/ci/release-fragments.md). Never regenerate the baseline to make
    // this pass.
    expect(open).toEqual([]);
  });

  test("every accepted difference is still live and has its proof", () => {
    for (const [file, entries] of ACCEPTED_BY_FILE) {
      expect(file).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*\.ts$/);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(problems).toContain(entry.problem);
        expect(entry.why.length).toBeGreaterThan(0);
        expect(existsSync(join(root, entry.proof))).toBe(true);
      }
    }
  });

  test("a union's line is accepted with the lines under it, and only then", () => {
    const union = `/a response $: ${UNION_REFUSES}`;
    const inner = `  /a response $.b: ${UNION_REFUSES}`;
    const accept = (problem: string) => ({ problem, why: "x", proof: "x" });
    const found = [union, "  one", inner, "    two", "three"];
    expect(openProblems(found, ["  one", "    two"].map(accept))).toEqual([
      "three",
    ]);
    expect(openProblems(found, ["  one", "three"].map(accept))).toEqual([
      union,
      inner,
      "    two",
    ]);
    expect(openProblems([union], [accept(union)])).toEqual([union]);
  });

  test("a file is deleted once every difference in it is gone, whatever its union's line says", async () => {
    // A copy: the module reads and deletes the files next to it.
    const lib = mkdtempSync(join(tmpdir(), "accepted-"));
    try {
      const module = join(lib, "worker-protocol-accepted.ts");
      copyFileSync(
        join(root, "scripts/lib/worker-protocol-accepted.ts"),
        module,
      );
      writeFileSync(
        join(lib, "schema-subset.ts"),
        `export const UNION_REFUSES = ${JSON.stringify(UNION_REFUSES)};\n`,
      );
      const union = `/a response $: ${UNION_REFUSES}`;
      const files = {
        "gone.ts": [union, "  old"],
        "half.ts": [union, "  old", "  live"],
        "live.ts": ["  live"],
      };
      mkdirSync(join(lib, "worker-protocol-accepted"));
      for (const [file, lines] of Object.entries(files)) {
        writeFileSync(
          join(lib, "worker-protocol-accepted", file),
          `export default ${JSON.stringify(lines.map((problem) => ({ problem })))};\n`,
        );
      }
      const { deleteStale } = await import(module);
      expect(deleteStale([union, "  live"])).toEqual(["gone.ts"]);
      expect(readdirSync(join(lib, "worker-protocol-accepted")).sort()).toEqual(
        ["half.ts", "live.ts"],
      );
    } finally {
      rmSync(lib, { recursive: true, force: true });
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

  // The routes the control-host registers are the table's (worker.test.ts);
  // a new route the baseline worker never calls is no difference.
  test("every route of the baseline is still in the route table", () => {
    expect(Object.keys(current.routes)).toEqual(
      expect.arrayContaining(Object.keys(baseline.routes)),
    );
  });

  // An upgrade keeps the old runtime answering until the control plane is
  // replaced, so it talks to the new one as an old worker does.
  test("the baseline holds the conversation runtime's routes", () => {
    expect(
      Object.keys(baseline.routes).filter((path) =>
        path.startsWith("conversation-runtime/"),
      ),
    ).toEqual(
      // Those a turn cannot run without; a release has the others it added.
      expect.arrayContaining(
        ["next-turn", "turn-result", "heartbeat", "enroll"].map(
          (path) => `conversation-runtime/${path}`,
        ),
      ),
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

  test("a worker of this tree takes an error with a code and fields it does not know", () => {
    const later = describeProtocol(
      {
        ...contracts,
        apiErrorResponseSchema: z.object({
          error: z
            .object({
              code: z.enum(["merge_off"]),
              message: z.string().min(1),
              next: z.string(),
            })
            .strict(),
        }),
      } as never,
      z as never,
      { release: null, commit: "" },
      "output",
    );
    const worker = describeProtocol(contracts as never, z as never, {
      release: null,
      commit: "",
    });
    expect(
      compatibilityProblems(worker, later).filter((line) =>
        line.trimStart().startsWith("error"),
      ),
    ).toEqual([]);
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
