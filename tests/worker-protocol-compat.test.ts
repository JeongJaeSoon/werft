import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as contracts from "@werft-ai/contracts";
import { z } from "zod";
import { newestRelease } from "../scripts/lib/newest-release.ts";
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
import { releasedProtocol } from "../scripts/lib/worker-protocol-release.ts";

const root = join(import.meta.dir, "..");
const baseline = await releasedProtocol(root, newestRelease(root));
// As the control-host sends it: responses after its own parse.
const current = describeProtocol(contracts as never, z as never, "output");
const problems = compatibilityProblems(baseline, current);
// The tests below change `current` on purpose; what is already accepted
// between it and the baseline is not theirs to find.
const unaccepted = (found: string[]) => openProblems(found);

/** The event `kind` as the baseline control-host takes it from a worker. */
function baselineEvent(kind: string): { data?: object } {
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
  const found = request.properties.events.items.oneOf.find(
    ({ properties }) => properties.event.const === kind,
  );
  return found?.properties ?? {};
}

describe("worker protocol against the baseline release", () => {
  test("a worker of the baseline release can still talk to this control-host", () => {
    const open = unaccepted(problems);
    // On failure: follow the expand → contract order, or, when the
    // difference cannot reach a worker of that release, list it in a file of
    // your own in scripts/lib/worker-protocol-accepted/ with its proof
    // (docs/ci/release-fragments.md).
    expect(open).toEqual([]);
  });

  // What the next release's tag will make the test above compare, so that the
  // check itself cannot first fail on a schema after its release.
  test("a worker of this tree can talk to this tree's control-host", () => {
    const worker = describeProtocol(contracts as never, z as never);
    expect(compatibilityProblems(worker, current)).toEqual([]);
  });

  // One that is no longer a difference is no failure: a release makes every
  // one of them so at once, on main and in each open pull request. The next
  // release pull request deletes their files.
  test("every accepted difference has its proof", () => {
    for (const [file, entries] of ACCEPTED_BY_FILE) {
      expect(file).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*\.ts$/);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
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

  test("the baseline is the newest CHANGELOG.md version that has a tag, fetched where the clone lacks it", () => {
    const dir = mkdtempSync(join(tmpdir(), "newest-release-"));
    const git = (cwd: string, ...args: string[]) => {
      const { success, stdout, stderr } = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args],
        { cwd },
      );
      if (!success) throw new Error(stderr.toString());
      return stdout.toString().trim();
    };
    try {
      const origin = join(dir, "origin");
      mkdirSync(origin);
      git(origin, "init", "-q", "-b", "main");
      const list = (...versions: string[]) => {
        writeFileSync(
          join(origin, "CHANGELOG.md"),
          versions.map((version) => `## ${version}\n`).join("\n"),
        );
        git(origin, "add", ".");
        git(origin, "commit", "-q", "-m", "x");
      };
      const release = (version: string) =>
        git(
          origin,
          ...["tag", "-a", version, "-m"],
          `${version}\n\nCreated by the Images run 1 after the release approval`,
        );
      list("v0.1.0");
      release("v0.1.0");
      list("v0.2.0", "v0.1.0");
      release("v0.2.0");
      list("v0.3.0", "v0.2.0", "v0.1.0");
      // Pushed by hand: no version of the changelog.
      git(origin, "tag", "v9.9.9");
      git(origin, "commit", "-q", "--allow-empty", "-m", "two");

      for (const depth of [[], ["--depth=1"]]) {
        const clone = join(dir, `clone${depth.length}`);
        const url = `file://${origin}`;
        git(dir, "clone", "-q", "--no-tags", ...depth, url, clone);
        const before = git(clone, "rev-parse", "--is-shallow-repository");
        expect(newestRelease(clone)).toBe("v0.2.0");
        expect(git(clone, "tag").split("\n")).toContain("v0.2.0");
        // A full clone keeps its history.
        expect(git(clone, "rev-parse", "--is-shallow-repository")).toBe(before);
      }
      // A remote that cannot be read is no answer about a tag.
      const cut = join(dir, "clone0");
      git(cut, "remote", "set-url", "origin", join(dir, "gone"));
      expect(() => newestRelease(cut)).toThrow("ls-remote");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The other way round: a newer worker marks a tool result that stands for
  // no run `not_run`, inside the event's data. The baseline control-host
  // names no shape for that data, so it stores the event; its readers do not
  // know the mark and show the result as they did.
  test("the baseline control-host takes a tool result a newer worker marked not_run", () => {
    const { data } = baselineEvent("tool_result");
    expect(Object.keys(data ?? { type: 1 })).toEqual(["description"]);
  });

  // A newer worker marks the later parts of a long answer `continues`, beside
  // their text. The baseline control-host drops the key it does not know and
  // keeps the text, so its readers show each part as an answer of its own.
  test("the baseline control-host takes the parts of a long answer a newer worker sends", () => {
    const { data } = baselineEvent("assistant") as {
      data?: { additionalProperties?: unknown; properties: object };
    };
    expect(data?.properties).toMatchObject({ text: { type: "string" } });
    expect(data?.additionalProperties).not.toBe(false);
  });

  // The routes the control-host registers are the table's (worker.test.ts);
  // a new route the baseline worker never calls is no difference.
  test("every route of the baseline its worker calls is still in the route table", () => {
    const gone = Object.keys(baseline.routes)
      .filter((path) => !(path in current.routes))
      .map((path) => `${path}: the route is gone`);
    expect(unaccepted(gone)).toEqual([]);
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
      "output",
    );
    const worker = describeProtocol(contracts as never, z as never);
    expect(
      compatibilityProblems(worker, later).filter((line) =>
        line.trimStart().startsWith("error"),
      ),
    ).toEqual([]);
  });

  describe("a node JSON Schema cannot carry", () => {
    const tree = (value: z.ZodType) => ({
      WORKER_PROTOCOL_ROUTES: {
        "/ready": {
          request: z.object({ value }).strict(),
          response: z.object({ value }).strict(),
        },
      },
      apiErrorResponseSchema: contracts.apiErrorResponseSchema,
    });
    const before = describeProtocol(tree(z.string()) as never, z as never);
    const after = (value: z.ZodType) =>
      compatibilityProblems(
        before,
        describeProtocol(tree(value) as never, z as never, "output"),
      ).filter((line) => line.startsWith("/ready response"));
    const unrepresented = (type: string) =>
      `/ready response: code-only check $/properties/value no JSON Schema (${type}) is new or changed; JSON Schema cannot show what it accepts`;

    test("a transform's output", () => {
      expect(after(z.string().transform((value) => value))).toEqual([
        "/ready response $.value: the sender may send any value; the receiver does not accept every value",
        "/ready response: code-only check $.value pipe is new or changed; JSON Schema cannot show what it accepts",
        expect.stringMatching(
          /^\/ready response: code-only check \$\.value\|out transform [0-9a-f]{16} is new or changed;/,
        ),
        unrepresented("transform"),
      ]);
    });

    // The shape of /told-errors: a transform that reads an unknown value.
    const read = z.array(z.unknown().transform((value) => String(value)));
    const between = (was: z.ZodType, now: z.ZodType) =>
      compatibilityProblems(
        describeProtocol(tree(was) as never, z as never),
        describeProtocol(tree(now) as never, z as never, "output"),
      );

    test("an unchanged transform is no difference", () => {
      expect(between(read, read)).toEqual([]);
    });

    test.each([
      [
        "changed",
        read,
        z.array(z.unknown().transform((value) => Number(value))),
      ],
      ["added", z.array(z.unknown()), read],
      ["removed", read, z.array(z.unknown())],
    ])("a transform %s is one, in a request and a response", (_, was, now) => {
      const found = between(was, now);
      for (const side of ["request", "response"]) {
        expect(found).toContainEqual(
          expect.stringMatching(
            new RegExp(`^/ready ${side}: code-only check .*transform`),
          ),
        );
      }
    });

    test("a type with no JSON form, even where zod's stand-in compares equal", () => {
      // The new request schema's stand-in {} takes the old worker's string.
      const request = compatibilityProblems(
        before,
        describeProtocol(tree(z.date()) as never, z as never, "output"),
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
      expect.stringMatching(/^\$\.b\|in transform [0-9a-f]{16}$/),
      "$.c catch",
      "$.d[] pipe",
      expect.stringMatching(/^\$\.d\[\]\|out transform [0-9a-f]{16}$/),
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
