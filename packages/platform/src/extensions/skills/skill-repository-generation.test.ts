import { describe, expect, test } from "bun:test";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import type {
  SkillRepository,
  SkillRepositoryStore,
} from "../ports/skill-repository-store.ts";
import type { GitHubSkillReader } from "./skill-github-reader.ts";
import { createSkillRepositoryService } from "./skill-repositories.ts";

// What the service makes of the `If-Match` a repository write sends, over a
// store that answers as told. The store's own comparison, under its locks,
// is in packages/db's skill-repositories.test.ts.

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USER = "019a0000-0000-7000-8000-0000000000d1";
const CONNECTION = "019a0000-0000-7000-8000-0000000000b1";
const ID = "019a0000-0000-7000-8000-0000000000c1";
const SKILL = "019a0000-0000-7000-8000-0000000000c2";

const caller = (role: "owner" | "member" = "owner") =>
  callerFor(
    {
      kind: "user",
      id: USER,
      workspace_id: WORKSPACE,
      role,
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const REPOSITORY: SkillRepository = {
  workspaceId: WORKSPACE,
  id: ID,
  repositoryId: 7,
  repository: "anthropics/skills",
  sourceName: "skills",
  ref: "main",
  access: "public",
  connectionId: CONNECTION,
  installationId: 40,
  ownerId: 70,
  license: null,
  generation: 3,
  lastCommit: null,
  lastSync: null,
  checking: false,
  listing: null,
  skillCount: 0,
  createdBy: USER,
  createdAt: new Date(0),
  removedBy: null,
  removedAt: null,
};

/** A store that answers every write `mismatch` (at generation 5), or lets it through. */
function setup(answer: "mismatch" | "through") {
  let covered = false;
  const handed: unknown[] = [];
  const unguarded: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const told =
    answer === "mismatch"
      ? ({ outcome: "mismatch", current: 5 } as const)
      : null;
  const store: Partial<SkillRepositoryStore> = {
    find: async () => REPOSITORY,
    skills: async () => [],
    setSwitch: async (input) => {
      handed.push(input.ifMatch);
      return told ?? { outcome: "unchanged" };
    },
    setRef: async (input) => {
      handed.push(input.ifMatch);
      return told ?? { outcome: "unchanged", repository: REPOSITORY };
    },
    setAccess: async (input) => {
      handed.push(input.ifMatch);
      return told ?? { outcome: "unchanged", repository: REPOSITORY };
    },
    begin: async (_workspaceId, _id, _trigger, _leaseMs, ifMatch) => {
      handed.push(ifMatch);
      return told ?? { outcome: "queued" };
    },
  };
  const reader: Partial<GitHubSkillReader> = {
    repositoryById: async () => {
      asked.push("repository");
      return { public: true, ownerId: 70 } as never;
    },
    resolve: async () => {
      asked.push("resolve");
      return "a".repeat(40);
    },
  };
  const service = createSkillRepositoryService({
    authorization: createAuthorizationPolicy({}),
    store: store as SkillRepositoryStore,
    readers: {
      installation: reader as GitHubSkillReader,
      public: reader as GitHubSkillReader,
    },
    apps: async () => [{ id: CONNECTION } as never],
    installations: async () => [],
    // Covered only while "App 설치로 읽기" runs; else read as public.
    installationFor: async () => {
      asked.push("installation");
      return covered ? { id: 41 } : null;
    },
    installation: async () => ({
      id: 41,
      suspendedAt: null,
      permissions: { contents: "read" },
    }),
    bundles: {
      register: async () => {
        throw new Error("no version is written here");
      },
    },
    unguarded: (fields) => unguarded.push(fields),
  });
  // Each write once, sent with `ifMatch` as the header's raw value.
  const writes = (ifMatch?: string, who = caller()) => [
    () => service.setSwitch(who, ID, SKILL, true, ifMatch),
    () => service.checkNow(who, ID, ifMatch),
    () => service.setRef(who, ID, "v2", ifMatch),
    () => {
      covered = true;
      return service.setAccess(who, ID, ifMatch).finally(() => {
        covered = false;
      });
    },
  ];
  return { service, handed, unguarded, asked, writes };
}

const refusal = async (run: Promise<unknown>) => {
  const error = (await run.then(
    () => null,
    (caught: unknown) => caught,
  )) as { code?: string; details?: unknown } | null;
  return [error?.code, error?.details];
};

describe("the generation a repository write was read at", () => {
  test("reaches the store as the generation its If-Match names", async () => {
    const { handed, writes } = setup("through");
    for (const write of writes('"3"')) await write();
    for (const write of writes("3")) await write();
    expect(handed).toEqual([3, 3, 3, 3, 3, 3, 3, 3]);
  });

  test("one the repository has left is 412 repository_changed, with the generation now", async () => {
    const { writes } = setup("mismatch");
    for (const write of writes("3")) {
      expect(await refusal(write())).toEqual([
        "VERSION_MISMATCH",
        { reason_code: "repository_changed", current_generation: 5 },
      ]);
    }
  });

  test("a header that names no generation is refused before the store is asked", async () => {
    const { handed, writes } = setup("through");
    for (const header of ['W/"3"', "three", "0", ""]) {
      for (const write of writes(header)) {
        expect((await refusal(write()))[0]).toBe("BAD_REQUEST");
      }
    }
    expect(handed).toEqual([]);
  });

  test("a write without one is not checked against a generation, and is logged as such", async () => {
    const { handed, unguarded, writes } = setup("through");
    for (const write of writes()) await write();
    expect(handed).toEqual([undefined, undefined, undefined, undefined]);
    expect(unguarded).toEqual(
      [
        "putSkillRepositorySkillSwitch",
        "checkSkillRepository",
        "putSkillRepositoryRef",
        "setSkillRepositoryAccess",
      ].map((operation) => ({
        operation,
        workspace_id: WORKSPACE,
        skill_repository_id: ID,
      })),
    );
  });

  test("a ref change from an older read asks GitHub nothing, even for the ref it follows", async () => {
    const { service, handed, asked } = setup("through");
    for (const ref of ["v2", "main"]) {
      expect(await refusal(service.setRef(caller(), ID, ref, "2"))).toEqual([
        "VERSION_MISMATCH",
        { reason_code: "repository_changed", current_generation: 3 },
      ]);
    }
    expect([handed, asked]).toEqual([[], []]);
  });

  test("a member is refused before any generation is told", async () => {
    const { handed, unguarded, writes } = setup("mismatch");
    for (const write of writes("2", caller("member"))) {
      expect((await refusal(write()))[0]).toBe("FORBIDDEN");
    }
    expect([handed, unguarded]).toEqual([[], []]);
  });
});
