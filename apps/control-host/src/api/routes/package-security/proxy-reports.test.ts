import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { hashToken } from "@werft-ai/platform";
import {
  expectRefusal,
  recordingLogger,
} from "../../../testing/listener-refusal.ts";
import {
  PACKAGE_SECURITY_PATHS as PATHS,
  type PackageSecurityDeps,
  routePackageSecurity,
} from "./proxy-reports.ts";

const PROXY = randomBytes(24).toString("hex");
const SESSION = randomBytes(24).toString("hex");
const LEFT_PAD = { registry: "npm", package: "left-pad", version: "2.0.0" };
const YOUNG = {
  token: SESSION,
  ...LEFT_PAD,
  published_at: "2026-12-01T09:00:00.000Z",
  min_release_age_days: 7,
};
const MALICIOUS = {
  token: SESSION,
  ...LEFT_PAD,
  reason: "known_malware",
  advisory_id: "MAL-2026-1",
};
const INSTALLS = {
  token: SESSION,
  packages: [LEFT_PAD, { ...LEFT_PAD, version: "2.0.1", early: "fix" }],
};

function routes(deps: Partial<PackageSecurityDeps> = {}) {
  const { logger, records } = recordingLogger();
  const told: unknown[] = [];
  let blocked = 0;
  const keep = async (report: unknown) => {
    told.push(report);
    return { outcome: "recorded" };
  };
  const route = routePackageSecurity(
    {
      recordHold: keep,
      recordInstalls: keep,
      advisories: async () => null,
      toolVersions: async () => null,
      fetchedFiles: async () => null,
      defaultBranchVersions: async () => [],
      allowances: async () => [],
      blocked: () => {
        blocked += 1;
      },
      logger,
      token: PROXY,
      ...deps,
    },
    async () => new Response("rest"),
  );
  const ask = (
    path: string,
    body?: unknown,
    init: { method?: string; as?: string; headers?: HeadersInit } = {},
  ) =>
    route(
      new Request(`http://authorizer${path}`, {
        method: init.method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          authorization: `Bearer ${init.as ?? PROXY}`,
          ...init.headers,
        },
        ...(body === undefined
          ? {}
          : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      }),
    );
  return { ask, told, records, blocked: () => blocked };
}

describe("refusals", () => {
  const down = async () => {
    throw new Error("down");
  };
  test.each([
    [405, "BAD_REQUEST", PATHS.holds, undefined, {}],
    [405, "BAD_REQUEST", PATHS.advisories, "x", {}],
    [401, "UNAUTHORIZED", PATHS.holds, YOUNG, { as: SESSION }],
    [401, "UNAUTHORIZED", PATHS.installs, INSTALLS, { as: SESSION }],
    [401, "UNAUTHORIZED", PATHS.advisories, undefined, { as: SESSION }],
    [
      401,
      "UNAUTHORIZED",
      PATHS.defaultBranch,
      { token: SESSION },
      { as: SESSION },
    ],
    [413, "PAYLOAD_TOO_LARGE", PATHS.holds, "x".repeat(4097), {}],
    [
      413,
      "PAYLOAD_TOO_LARGE",
      PATHS.installs,
      "{}",
      { headers: { "content-length": String(1024 * 1024 + 1) } },
    ],
    [400, "BAD_REQUEST", PATHS.holds, "not json", {}],
    [400, "BAD_REQUEST", PATHS.defaultBranch, {}, {}],
    [503, "BACKEND_UNAVAILABLE", PATHS.holds, YOUNG, {}],
    [503, "BACKEND_UNAVAILABLE", PATHS.installs, INSTALLS, {}],
    [503, "BACKEND_UNAVAILABLE", PATHS.advisories, undefined, {}],
    [503, "BACKEND_UNAVAILABLE", PATHS.allowances, { token: YOUNG.token }, {}],
    [503, "BACKEND_UNAVAILABLE", PATHS.defaultBranch, { token: SESSION }, {}],
  ] as const)("%i %s at %s", async (status, code, path, body, init) => {
    const { ask, records } = routes({
      recordHold: down,
      recordInstalls: down,
      advisories: down,
      defaultBranchVersions: down,
      allowances: down,
    });
    await expectRefusal(await ask(path, body, init), records, status, code);
  });

  test("any other path is the rest of the listener's", async () => {
    const { ask } = routes();
    expect(await (await ask("/authorize", "{}")).text()).toBe("rest");
  });
});

describe("a download the proxy refused", () => {
  test("is recorded by the token's hash, for its age or as malicious, and only the malicious one is counted", async () => {
    const { ask, told, blocked } = routes();
    const whole = { ...MALICIOUS, registry: "maven", version: "*" };
    const undated = { ...YOUNG, published_at: null };
    for (const body of [undated, YOUNG, MALICIOUS, whole]) {
      expect((await ask(PATHS.holds, body)).status).toBe(204);
    }
    const tokenHash = hashToken(SESSION);
    expect(told).toEqual([
      { tokenHash, ...LEFT_PAD, publishedAt: null, minReleaseAgeDays: 7 },
      {
        tokenHash,
        ...LEFT_PAD,
        publishedAt: new Date(YOUNG.published_at),
        minReleaseAgeDays: 7,
      },
      { tokenHash, ...LEFT_PAD, advisoryId: "MAL-2026-1" },
      {
        tokenHash,
        ...LEFT_PAD,
        registry: "maven",
        version: "*",
        advisoryId: "MAL-2026-1",
      },
    ]);
    expect(blocked()).toBe(2);
  });

  test("one kept already is not counted again", async () => {
    const { ask, blocked } = routes({
      recordHold: async () => ({ outcome: "duplicate" }),
    });
    await ask(PATHS.holds, MALICIOUS);
    expect(blocked()).toBe(0);
  });

  test("anything else is refused before it is recorded", async () => {
    const { ask, told } = routes();
    for (const body of [
      { ...YOUNG, registry: "gosum" },
      { ...YOUNG, registry: "pypi-files" },
      { ...YOUNG, min_release_age_days: 0 },
      { ...YOUNG, published_at: "yesterday" },
      { ...YOUNG, extra: true },
      { ...MALICIOUS, reason: "other" },
      { ...MALICIOUS, advisory_id: "" },
    ]) {
      expect((await ask(PATHS.holds, body)).status).toBe(400);
    }
    expect(told).toEqual([]);
  });
});

describe("the versions a session took", () => {
  test("are recorded by the token's hash, each with what let it in early", async () => {
    const { ask, told } = routes();
    expect((await ask(PATHS.installs, INSTALLS)).status).toBe(204);
    expect(told).toEqual([
      {
        tokenHash: hashToken(SESSION),
        packages: [
          { ...LEFT_PAD, early: null },
          { ...LEFT_PAD, version: "2.0.1", early: "fix" },
        ],
      },
    ]);
  });

  test("none, too many or one let in some other way is refused", async () => {
    const { ask, told } = routes();
    for (const packages of [
      [],
      Array(501).fill(LEFT_PAD),
      [{ ...LEFT_PAD, early: "asked" }],
    ]) {
      const body = { token: SESSION, packages };
      expect((await ask(PATHS.installs, body)).status).toBe(400);
    }
    expect(told).toEqual([]);
  });
});

describe("what the proxy asks for", () => {
  test.each(["advisories", "toolVersions"] as const)(
    "the list of %s with its tag, nothing new to one that has it, and no content while there is none",
    async (list) => {
      const content = randomBytes(64);
      const sha256 = "ab".repeat(32);
      const { ask } = routes({
        [list]: async (held: string | null) =>
          held === sha256 ? "unchanged" : { sha256, content },
      });
      const first = await ask(PATHS[list]);
      expect(first.status).toBe(200);
      expect(Buffer.from(await first.arrayBuffer())).toEqual(content);
      const tag = first.headers.get("etag") ?? "";
      const again = await ask(PATHS[list], undefined, {
        headers: { "if-none-match": tag },
      });
      expect(again.status).toBe(304);
      expect((await routes().ask(PATHS[list])).status).toBe(204);
    },
  );

  test("the versions an owner let in, by the token's hash", async () => {
    const asked: Uint8Array[] = [];
    const letIn = { ...LEFT_PAD, reason: "known_malware" as const };
    const { ask } = routes({
      allowances: async (hash) => {
        asked.push(hash);
        return [letIn];
      },
    });
    const answer = await ask(PATHS.allowances, { token: YOUNG.token });
    expect(await answer.json()).toEqual({ allowances: [letIn] });
    expect(asked).toEqual([hashToken(YOUNG.token)]);
  });

  test("the default branches' versions by the token's hash, and to ask again when they could not be read", async () => {
    const asked: Uint8Array[] = [];
    const { ask } = routes({
      defaultBranchVersions: async (hash) => {
        asked.push(hash);
        return [
          {
            ecosystem: "npm",
            name: "ms",
            version: "2.1.3",
            hashes: ["sha1:00"],
          },
        ];
      },
    });
    const answer = await ask(PATHS.defaultBranch, { token: SESSION });
    expect(await answer.json()).toEqual({
      versions: [["npm", "ms", "2.1.3", ["sha1:00"]]],
    });
    expect(asked).toEqual([hashToken(SESSION)]);
    const unread = routes({ defaultBranchVersions: async () => null });
    expect(
      (await unread.ask(PATHS.defaultBranch, { token: SESSION })).status,
    ).toBe(503);
  });
});
