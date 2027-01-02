import { describe, expect, test } from "bun:test";
import {
  checkSkillRepositoryResponseSchema,
  putSkillRepositoryRefResponseSchema,
  putSkillRepositorySkillSwitchResponseSchema,
  registerSkillRepositoryResponseSchema,
  removeSkillRepositoryResponseSchema,
  type SkillRepositoryDetail,
  setSkillRepositoryAccessResponseSchema,
  skillRepositoryDetailSchema,
  skillRepositoryGenerationSchema,
  skillRepositoryListSchema,
  skillRepositoryUsageSchema,
} from "@werft-ai/contracts";
import {
  currentDeadline,
  RequestDeadline,
  runWithDeadline,
} from "@werft-ai/db/pool";
import {
  SessionServiceError,
  SKILL_CHECK_LEASE_MS,
  type SkillRepositoryService,
} from "@werft-ai/platform";
import { errorOf } from "../../../../testing/api-error.ts";
import { REQUEST_DEADLINE_MS } from "../../../deadline.ts";
import { recordRouteErrors } from "../../../route-error-coverage.ts";
import { bearerFor } from "../../../test-support/bearer.ts";
import {
  checkBeyondRequest,
  githubBeyondRequest,
  listingBeyondRequest,
  registerSkillRepositoryRoutes,
} from "./skill-repositories.ts";

const createApiApp = recordRouteErrors(
  "routes/extensions/skills/skill-repositories.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const ADMIN = "019a0000-0000-7000-8000-00000000a0a1";
const ID = "019a0000-0000-7000-8000-00000000d0a1";
const owner = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};
const base = "/v1/workspace/skill-repositories";
const one = `${base}/${ID}`;

const DETAIL: SkillRepositoryDetail = {
  repository: {
    id: ID,
    repository_id: 7,
    repository: "acme/skills",
    source_name: "skills",
    ref: "main",
    generation: skillRepositoryGenerationSchema.parse(3),
    access: "public",
    connection_id: "019a0000-0000-7000-8000-0000000000b1",
    installation_id: 42,
    owner_id: 70,
    license: "MIT",
    state: "active",
    last_commit: "a".repeat(40),
    last_sync: {
      at: "2026-11-28T00:00:00.000Z",
      trigger: { kind: "register", user_id: ADMIN },
      commit: "a".repeat(40),
      result: "listed",
      issues: [],
    },
    checking: false,
    discovery: "folders",
    plugins: [],
    skill_count: 1,
    attention_count: 0,
    created_by: ADMIN,
    created_at: "2026-11-28T00:00:00.000Z",
    removed_by: null,
    removed_at: null,
  },
  skills: [
    {
      id: "019a0000-0000-7000-8000-00000000d0b1",
      path: "skills/pdf",
      name: "pdf",
      skill_name: "skills:pdf",
      description: "Reads PDFs.",
      license: null,
      status: "off",
      issues: [],
      name_owner: null,
      name_shared: false,
      present: true,
      enabled: false,
      current_version_id: null,
      notice: null,
      pending_version: null,
      last_check: null,
      tree_sha: "b".repeat(40),
      file_count: 2,
      size_bytes: 120,
      has_scripts: false,
    },
  ],
};

type Code = ConstructorParameters<typeof SessionServiceError>[0];
const fail = (code: Code, reasonCode?: string) => async (): Promise<never> => {
  throw new SessionServiceError(
    code,
    "no",
    undefined,
    reasonCode === undefined ? undefined : { reason_code: reasonCode },
  );
};

const send = async (
  service: Partial<SkillRepositoryService>,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> =>
  createApiApp({
    registerRoutes: (router) =>
      registerSkillRepositoryRoutes(router, service as SkillRepositoryService),
  }).request(path, {
    method,
    headers: { ...owner, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function status(
  response: Promise<Response>,
): Promise<[number, string, string | undefined]> {
  const answered = await response;
  const error = await errorOf(answered);
  return [
    answered.status,
    error.code,
    (error.details as { reason_code?: string } | undefined)?.reason_code,
  ];
}

describe("workspace skill repositories", () => {
  test("lists and reads one; a refusal is 403 and an unknown id 404", async () => {
    const listed = await send(
      { list: async () => ({ items: [DETAIL.repository] }) },
      "GET",
      base,
    );
    expect(listed.status).toBe(200);
    expect(
      skillRepositoryListSchema.parse(await listed.json()).items,
    ).toHaveLength(1);
    expect(
      await status(send({ list: fail("FORBIDDEN") }, "GET", base)),
    ).toEqual([403, "FORBIDDEN", undefined]);

    const read = await send(
      {
        get: async (_caller, id) => {
          expect(id).toBe(ID);
          return DETAIL;
        },
      },
      "GET",
      one,
    );
    expect(read.status).toBe(200);
    expect(skillRepositoryDetailSchema.parse(await read.json())).toEqual(
      DETAIL,
    );
    expect((await send({ get: fail("FORBIDDEN") }, "GET", one)).status).toBe(
      403,
    );
    expect((await send({ get: fail("NOT_FOUND") }, "GET", one)).status).toBe(
      404,
    );
    expect((await send({}, "GET", `${base}/not-a-uuid`)).status).toBe(404);
  });

  test("registers by a github.com address, with or without a ref", async () => {
    const seen: unknown[] = [];
    const register: SkillRepositoryService["register"] = async (
      _caller,
      request,
    ) => {
      seen.push(request);
      return { outcome: "registered", ...DETAIL, receipt_id: ID };
    };
    for (const body of [
      { url: "https://github.com/acme/skills" },
      { url: "https://github.com/acme/skills.git/", ref: "v1" },
    ]) {
      const created = await send({ register }, "POST", base, body);
      expect(created.status).toBe(201);
      registerSkillRepositoryResponseSchema.parse(await created.json());
    }
    expect(seen).toEqual([
      { url: "https://github.com/acme/skills" },
      { url: "https://github.com/acme/skills.git/", ref: "v1" },
    ]);
  });

  test("a registration's refusals", async () => {
    let reached = 0;
    const register: SkillRepositoryService["register"] = async () => {
      reached += 1;
      throw new Error("not reached");
    };
    for (const body of [
      {},
      { url: "http://github.com/acme/skills" },
      { url: "https://gitlab.com/acme/skills" },
      { url: "https://github.com/acme" },
      { url: "https://github.com/acme/skills/tree/main" },
      { url: "https://github.com/acme/skills", ref: "a..b" },
      { url: "https://github.com/acme/skills", connection_id: ID },
    ]) {
      expect((await send({ register }, "POST", base, body)).status).toBe(400);
    }
    expect(reached).toBe(0);
    const url = { url: "https://github.com/acme/skills" };
    for (const [code, reason, expected] of [
      ["BAD_REQUEST", "repository_not_public", 400],
      ["BAD_REQUEST", "listing_refused", 400],
      ["FORBIDDEN", "web_session_required", 403],
      ["ALREADY_EXISTS", "repository_already_registered", 409],
      ["GITHUB_UNAVAILABLE", "github_unreachable", 502],
    ] as const) {
      expect(
        await status(send({ register: fail(code, reason) }, "POST", base, url)),
      ).toEqual([expected, code, reason]);
    }
  });

  test("removes, and an unknown id is 404", async () => {
    const removed = await send(
      {
        remove: async (_caller, id) => {
          expect(id).toBe(ID);
          return {
            repository: {
              ...DETAIL.repository,
              state: "removed",
              removed_by: ADMIN,
              removed_at: "2026-11-28T01:00:00.000Z",
            },
            receipt_id: ID,
          };
        },
      },
      "DELETE",
      one,
    );
    expect(removed.status).toBe(200);
    expect(
      removeSkillRepositoryResponseSchema.parse(await removed.json()).repository
        .state,
    ).toBe("removed");
    expect(
      (await send({ remove: fail("NOT_FOUND") }, "DELETE", one)).status,
    ).toBe(404);
    expect(
      (await send({ remove: fail("FORBIDDEN") }, "DELETE", one)).status,
    ).toBe(403);
  });

  test("checks now; a removed repository is 400 and an unknown one 404", async () => {
    const check = `${one}/check`;
    const checked = await send(
      { checkNow: async () => ({ outcome: "queued", ...DETAIL }) },
      "POST",
      check,
    );
    expect(checked.status).toBe(200);
    expect(
      checkSkillRepositoryResponseSchema.parse(await checked.json()).outcome,
    ).toBe("queued");
    expect(
      await status(
        send(
          { checkNow: fail("BAD_REQUEST", "repository_removed") },
          "POST",
          check,
        ),
      ),
    ).toEqual([400, "BAD_REQUEST", "repository_removed"]);
    expect(
      (await send({ checkNow: fail("NOT_FOUND") }, "POST", check)).status,
    ).toBe(404);
  });

  test("changes the ref, and its refusals", async () => {
    const ref = `${one}/ref`;
    const changed = await send(
      {
        setRef: async (_caller, id, to) => {
          expect([id, to]).toEqual([ID, "v2"]);
          return { ...DETAIL, receipt_id: ID, check: "checked" };
        },
      },
      "PUT",
      ref,
      { ref: "v2" },
    );
    expect(changed.status).toBe(200);
    expect(
      putSkillRepositoryRefResponseSchema.parse(await changed.json()).check,
    ).toBe("checked");
    expect((await send({}, "PUT", ref, { ref: "" })).status).toBe(400);
    for (const [code, reason, expected] of [
      ["BAD_REQUEST", "ref_not_found", 400],
      ["NOT_FOUND", undefined, 404],
      ["REVISION_CONFLICT", "repository_changed", 409],
      ["GITHUB_UNAVAILABLE", "github_rejected", 502],
    ] as const) {
      expect(
        await status(
          send({ setRef: fail(code, reason) }, "PUT", ref, { ref: "v2" }),
        ),
      ).toEqual([expected, code, reason]);
    }
  });

  test("reads it through the App's installation, and its refusals", async () => {
    const access = `${one}/access`;
    const body = { access: "installation" };
    const moved = await send(
      {
        setAccess: async (_caller, id) => {
          expect(id).toBe(ID);
          return { ...DETAIL, receipt_id: ID, check: "checked" };
        },
      },
      "POST",
      access,
      body,
    );
    expect(moved.status).toBe(200);
    expect(
      setSkillRepositoryAccessResponseSchema.parse(await moved.json()).check,
    ).toBe("checked");
    expect((await send({}, "POST", access, { access: "public" })).status).toBe(
      400,
    );
    for (const [code, reason, expected] of [
      ["BAD_REQUEST", "repository_not_reachable", 400],
      ["NOT_FOUND", undefined, 404],
      ["REVISION_CONFLICT", "repository_changed", 409],
      ["GITHUB_UNAVAILABLE", "github_unreachable", 502],
    ] as const) {
      expect(
        await status(
          send({ setAccess: fail(code, reason) }, "POST", access, body),
        ),
      ).toEqual([expected, code, reason]);
    }
  });
});

describe("a skill's switch", () => {
  const SKILL = DETAIL.skills[0]?.id ?? "";
  const path = `${one}/skills/${SKILL}/switch`;

  test("turns on with what its check found, and off with no check", async () => {
    const seen: unknown[] = [];
    const setSwitch: SkillRepositoryService["setSwitch"] = async (
      _caller,
      id,
      skillId,
      enabled,
    ) => {
      seen.push([id, skillId, enabled]);
      const [skill] = DETAIL.skills;
      if (!skill) throw new Error("no skill");
      return {
        repository: DETAIL.repository,
        skills: [
          enabled
            ? {
                ...skill,
                enabled: true,
                status: "failed",
                last_check: {
                  at: "2026-11-28T00:00:00.000Z",
                  trigger: { kind: "enable", user_id: ADMIN },
                  commit: "a".repeat(40),
                  result: "blocked",
                  version_id: null,
                  issues: [],
                  blocks: [
                    {
                      rule: "secret",
                      paths: ["skills/pdf/a.md"],
                      samples: ["generic-api-key"],
                    },
                  ],
                  warnings: [],
                  notices: [],
                },
              }
            : skill,
        ],
        receipt_id: ID,
        check: enabled ? "checked" : null,
      };
    };
    const on = await send({ setSwitch }, "PUT", path, { enabled: true });
    expect(on.status).toBe(200);
    const answer = putSkillRepositorySkillSwitchResponseSchema.parse(
      await on.json(),
    );
    expect(answer.check).toBe("checked");
    expect(answer.skills[0]?.last_check?.blocks[0]?.rule).toBe("secret");
    const off = await send({ setSwitch }, "PUT", path, { enabled: false });
    expect(off.status).toBe(200);
    expect(
      putSkillRepositorySkillSwitchResponseSchema.parse(await off.json()).check,
    ).toBeNull();
    expect(seen).toEqual([
      [ID, SKILL, true],
      [ID, SKILL, false],
    ]);
  });

  test("its refusals", async () => {
    let reached = 0;
    const setSwitch: SkillRepositoryService["setSwitch"] = async () => {
      reached += 1;
      throw new Error("not reached");
    };
    for (const body of [{}, { enabled: "yes" }, { enabled: null }]) {
      expect((await send({ setSwitch }, "PUT", path, body)).status).toBe(400);
    }
    expect(
      (
        await send({ setSwitch }, "PUT", `${one}/skills/not-a-uuid/switch`, {
          enabled: true,
        })
      ).status,
    ).toBe(404);
    expect(reached).toBe(0);
    for (const [code, reason, expected] of [
      ["BAD_REQUEST", "skill_listing_refused", 400],
      ["BAD_REQUEST", "skill_missing", 400],
      ["BAD_REQUEST", "repository_removed", 400],
      ["FORBIDDEN", "web_session_required", 403],
      ["NOT_FOUND", undefined, 404],
      ["ALREADY_EXISTS", "skill_name_conflict", 409],
    ] as const) {
      expect(
        await status(
          send({ setSwitch: fail(code, reason) }, "PUT", path, {
            enabled: true,
          }),
        ),
      ).toEqual([expected, code, reason]);
    }
  });
});

describe("a skill's update notice", () => {
  test("is no longer acknowledged: the route is gone", async () => {
    const skill = DETAIL.skills[0]?.id ?? "";
    const answer = await send(
      {},
      "POST",
      `${one}/skills/${skill}/acknowledge`,
      {
        version_id: "019a0000-0000-7000-8000-00000000e0a1",
      },
    );
    expect(answer.status).toBe(404);
  });
});

describe("who uses a repository's skills", () => {
  const path = `${one}/usage`;

  test("in total and by skill; a refusal is 403 and an unknown id 404", async () => {
    const usage = {
      agents: 2,
      sessions: 1,
      skills: [
        { skill_id: DETAIL.skills[0]?.id ?? "", agents: 2, sessions: 1 },
      ],
    };
    const read = await send(
      {
        usage: async (_caller, id) => {
          expect(id).toBe(ID);
          return usage;
        },
      },
      "GET",
      path,
    );
    expect(read.status).toBe(200);
    expect(skillRepositoryUsageSchema.parse(await read.json())).toEqual(usage);
    expect(
      await status(send({ usage: fail("FORBIDDEN") }, "GET", path)),
    ).toEqual([403, "FORBIDDEN", undefined]);
    expect((await send({ usage: fail("NOT_FOUND") }, "GET", path)).status).toBe(
      404,
    );
  });
});

describe("a listing past its request's deadline", () => {
  test("reads the repository and its App, records and lets go under deadlines of their own", async () => {
    const left: Record<string, number> = {};
    const noting =
      <T>(name: string, value: T) =>
      async () => {
        left[name] = currentDeadline()?.remainingMs() ?? Number.NaN;
        return value;
      };
    const manual = { kind: "manual" as const, userId: ADMIN };
    const store = {
      find: noting("find", null),
      record: noting("record", true),
      finish: noting("finish", null),
      begin: noting("begin", { outcome: "not_found" as const }),
      setRef: noting("setRef", { outcome: "not_found" as const }),
      skills: noting("skills", []),
      extend: noting("extend", true),
      recordSkillCheck: noting("recordSkillCheck", true),
      moveInstallation: noting("moveInstallation", null),
    };
    const wired = listingBeyondRequest(store, noting("apps", []));
    // As the pool sees a request that already answered 503.
    await runWithDeadline(
      new RequestDeadline(performance.now() - 1),
      async () => {
        await wired.store.setRef();
        await wired.store.begin(WORKSPACE, ID, manual, 1);
        left["manual"] = left["begin"] ?? Number.NaN;
        await wired.store.begin(WORKSPACE, ID, { ...manual, kind: "ref" }, 1);
        left["ref"] = left["begin"] ?? Number.NaN;
        await wired.store.begin(
          WORKSPACE,
          ID,
          { ...manual, kind: "enable" },
          1,
        );
        await wired.store.skills(WORKSPACE, ID);
        await wired.store.extend(WORKSPACE, ID, 1, "t");
        await wired.store.recordSkillCheck({} as never);
        await wired.store.moveInstallation({} as never);
        await wired.store.find(WORKSPACE, ID);
        await wired.apps();
        await wired.store.record({} as never);
        await wired.store.finish(WORKSPACE, ID, 1, "t");
      },
    );
    // A change, and a check someone asks for, start only within the request.
    expect(left["setRef"]).toBeLessThanOrEqual(0);
    expect(left["manual"]).toBeLessThanOrEqual(0);
    for (const name of [
      "ref",
      // The check a switch turned on owes.
      "begin",
      "find",
      "apps",
      "record",
      "finish",
      "skills",
      "extend",
      "recordSkillCheck",
      "moveInstallation",
    ]) {
      expect(left[name]).toBeGreaterThan(0);
    }
  });

  test("registers a skill's version under a deadline as long as its check holds the repository", async () => {
    let left = Number.NaN;
    const bundles = checkBeyondRequest({
      register: async () => {
        left = currentDeadline()?.remainingMs() ?? Number.NaN;
        return { outcome: "stale" };
      },
    });
    await runWithDeadline(new RequestDeadline(performance.now() - 1), () =>
      bundles.register({} as never),
    );
    expect(left).toBeGreaterThan(REQUEST_DEADLINE_MS);
    expect(left).toBeLessThanOrEqual(SKILL_CHECK_LEASE_MS);
  });

  test("reads GitHub for a check under a deadline as long as it holds the repository", async () => {
    const left: Record<string, number> = {};
    const noting = (name: string) => async () => {
      left[name] = currentDeadline()?.remainingMs() ?? Number.NaN;
      return null as never;
    };
    const readerOf = (access: string) => ({
      repository: noting(`${access} repository`),
      repositoryById: noting(`${access} repositoryById`),
      resolve: noting(`${access} resolve`),
      read: noting(`${access} read`),
      tree: noting(`${access} tree`),
      blobs: noting(`${access} blobs`),
    });
    const reads = githubBeyondRequest({
      readers: {
        installation: readerOf("installation"),
        public: readerOf("public"),
      },
      installationFor: noting("installationFor"),
      installation: noting("installation"),
    });
    const { readers, installationFor, installation } = reads;
    const calls = [
      ...Object.values(readers.installation),
      ...Object.values(readers.public),
      installationFor,
      installation,
    ];
    await runWithDeadline(new RequestDeadline(performance.now() - 1), () =>
      Promise.all(calls.map((call) => (call as () => Promise<unknown>)())),
    );
    expect(Object.keys(left)).toHaveLength(14);
    for (const ms of Object.values(left)) {
      expect(ms).toBeGreaterThan(REQUEST_DEADLINE_MS);
      expect(ms).toBeLessThanOrEqual(SKILL_CHECK_LEASE_MS);
    }
  });

  test("hands the generation a check was asked under to the store", async () => {
    const seen: unknown[] = [];
    const noop = async () => null;
    const { store } = listingBeyondRequest(
      {
        begin: async (...args) => {
          seen.push(args[4]);
          return { outcome: "queued" };
        },
        find: noop,
        record: async () => false,
        finish: noop,
        skills: async () => [],
        extend: async () => false,
        recordSkillCheck: async () => false,
        moveInstallation: async () => null,
      },
      async () => [],
    );
    const generation = skillRepositoryGenerationSchema.parse(4);
    for (const kind of ["manual", "ref", "enable"] as const) {
      await store.begin(WORKSPACE, ID, { kind, userId: ADMIN }, 1, generation);
    }
    await store.begin(WORKSPACE, ID, { kind: "daily", userId: null }, 1);
    expect(seen).toEqual([generation, generation, generation, undefined]);
  });
});

describe("the generation a write was read at", () => {
  const SKILL = DETAIL.skills[0]?.id ?? "";
  const writes = [
    ["checkNow", "POST", `${one}/check`, undefined],
    ["setRef", "PUT", `${one}/ref`, { ref: "v2" }],
    ["setAccess", "POST", `${one}/access`, { access: "installation" }],
    ["setSwitch", "PUT", `${one}/skills/${SKILL}/switch`, { enabled: true }],
  ] as const;

  test("reaches the service as the If-Match header, or as nothing", async () => {
    for (const [name, method, path, body] of writes) {
      const seen: unknown[] = [];
      const service = {
        [name]: async (...args: unknown[]) => {
          seen.push(args.at(-1));
          if (name === "checkNow") return { outcome: "checked", ...DETAIL };
          return { ...DETAIL, receipt_id: ID, check: null };
        },
      } as Partial<SkillRepositoryService>;
      expect(
        (await send(service, method, path, body, { "If-Match": '"3"' })).status,
      ).toBe(200);
      expect((await send(service, method, path, body)).status).toBe(200);
      expect(seen).toEqual(['"3"', undefined]);
    }
  });

  test("another one than the repository's is 412 repository_changed", async () => {
    for (const [name, method, path, body] of writes) {
      const answered = await send(
        {
          [name]: async () => {
            throw new SessionServiceError("VERSION_MISMATCH", "no", undefined, {
              reason_code: "repository_changed",
              current_generation: 5,
            });
          },
        } as Partial<SkillRepositoryService>,
        method,
        path,
        body,
        { "If-Match": "3" },
      );
      const error = await errorOf(answered);
      expect([answered.status, error.code, error.details]).toEqual([
        412,
        "VERSION_MISMATCH",
        { reason_code: "repository_changed", current_generation: 5 },
      ]);
    }
  });
});
