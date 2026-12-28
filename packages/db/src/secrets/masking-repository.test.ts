import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createMaskingRepositoryCheck,
  GitHubAppCheckError,
  MASKING_DAILY_INTERVAL_MS,
  MASKING_RULE_FILE_MAX_BYTES,
  type MaskingRepositoryDeps,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { githubApps, maskingRuleSets, workspaces } from "../schema.ts";
import {
  createPostgresMaskingRepositoryStore,
  type TellMaskingFile,
} from "./masking-repository.ts";
import { createPostgresMaskingRuleStore } from "./masking-rules.ts";

let pool: PGlite;
let db: Database;
let told: string[];
const ws = crypto.randomUUID();
const PATH = ".werft/masking.toml";

const fileWith = (...ids: string[]) =>
  [
    "version = 1",
    ...ids.map((id) => `[[rules]]\nid = "${id}"\nregex = '''${id}-\\d{6}'''`),
  ].join("\n");

const sha = (of: string | Uint8Array) =>
  createHash("sha1").update(of).digest("hex");

type At = ReturnType<typeof github>["at"];

/** One company account on GitHub, its App installed, and what a push leaves. */
function github() {
  const at = {
    owner: "hanbit" as string | null,
    ownerId: 77,
    repositoryId: 7,
    fullName: "hanbit/werft",
    permissions: { contents: "read" } as Record<string, "read">,
    suspendedAt: null as Date | null,
    installed: true,
    branch: "main" as string,
    file: fileWith("HB") as string | Uint8Array | null,
    mode: "100644",
    truncated: false,
    down: false,
    /** Runs as a read is under way. */
    during: async () => {},
  };
  const asked: string[] = [];
  const answers = <T>(value: T): Promise<T> =>
    at.down
      ? Promise.reject(new GitHubAppCheckError("github_unreachable"))
      : Promise.resolve(value);
  const bytes = () =>
    typeof at.file === "string" ? new TextEncoder().encode(at.file) : at.file;
  const deps: Omit<MaskingRepositoryDeps, "store" | "rules" | "failed"> = {
    apps: async () => [
      { appId: 1, apiBase: "https://api.github.com", privateKey: "" },
    ],
    ownerOf: () =>
      answers(
        at.owner === null ? null : { login: at.owner, type: "organization" },
      ),
    installationFor: (_app, repo) => {
      asked.push(`${repo.owner}/${repo.name}`);
      return answers(at.installed ? { id: 60 } : null);
    },
    installation: () =>
      answers({
        id: 60,
        suspendedAt: at.suspendedAt,
        permissions: at.permissions,
      }),
    github: {
      repository: () =>
        answers({
          id: at.repositoryId,
          fullName: at.fullName,
          ownerId: at.ownerId,
          defaultBranch: at.branch,
        }),
      resolve: (_app, _installation, _repository, ref) => {
        asked.push(ref);
        const held = bytes();
        return answers(sha(held ?? "no file"));
      },
      tree: async () => {
        const held = bytes();
        const entries =
          held === null
            ? []
            : [
                {
                  path: PATH,
                  mode: at.mode,
                  type: "blob",
                  sha: sha(held),
                  size: held.length,
                },
              ];
        await at.during();
        return { entries, truncated: at.truncated };
      },
      blobs: async (_app, _installation, _repository, [wanted]) => {
        const held = bytes();
        return new Map(
          held === null || wanted === undefined ? [] : [[wanted, held]],
        );
      },
    },
  };
  return { at, asked, deps };
}

const tell: TellMaskingFile = async (_tx, { kind, repository }) => {
  told.push(`${kind} ${repository}`);
};

function checkOf(
  deps: ReturnType<typeof github>["deps"],
  over: Partial<MaskingRepositoryDeps> = {},
) {
  const failures: Record<string, unknown>[] = [];
  const check = createMaskingRepositoryCheck({
    ...deps,
    store: createPostgresMaskingRepositoryStore(db, tell),
    rules: {
      read: async (file) =>
        file.includes("BAD")
          ? {
              kind: "invalid",
              issues: [{ line: 3, message: "`regex` does not parse" }],
            }
          : { kind: "rules", rules: [] },
    },
    failed: (_error, fields) => failures.push(fields),
    ...over,
  });
  return { ...check, failures };
}

const set = () => createPostgresMaskingRuleStore(db).read(ws);
const applied = async () => (await set()).repository?.file?.text ?? null;
const stateOf = async () => (await set()).repository?.state ?? null;
const receipts = async () =>
  (
    await pool.query<{ result: Record<string, unknown>; actor: unknown }>(
      "SELECT result, actor FROM receipts WHERE operation = 'apply_masking_rule_file' ORDER BY created_at",
    )
  ).rows;

const appOf = (workspaceId: string, role: "author" | "reviewer" = "author") =>
  db.insert(githubApps).values({
    id: crypto.randomUUID(),
    workspaceId,
    appId: 1,
    slug: "werft",
    name: "Werft",
    htmlUrl: "https://github.com/apps/werft",
    apiBase: "https://api.github.com",
    role,
  });

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  told = [];
  await db
    .insert(workspaces)
    .values({ id: ws, slug: "masking", name: "masking" });
});

afterEach(async () => {
  await pool.close();
});

describe("the company repository's rule file", () => {
  test("is applied from the default branch's tip, with a receipt of names and commit alone", async () => {
    const { at, asked, deps } = github();
    const { check } = checkOf(deps);
    at.branch = "trunk";
    await check(ws);
    expect(asked).toEqual(["hanbit/werft", "heads/trunk"]);
    expect(await applied()).toBe(fileWith("HB"));

    at.file = fileWith("HB", "EMP").replace("HB-\\d{6}", "HB-\\d{8}");
    await check(ws);
    expect((await set()).revision).toBe(3);
    expect(await receipts()).toEqual([
      {
        actor: null,
        result: {
          repository: "hanbit/werft",
          commit: sha(fileWith("HB")),
          deleted: false,
          added: ["HB"],
          changed: [],
          removed: [],
        },
      },
      {
        actor: null,
        result: {
          repository: "hanbit/werft",
          commit: sha(at.file),
          deleted: false,
          added: ["EMP"],
          changed: ["HB"],
          removed: [],
        },
      },
    ]);
    expect(told).toEqual([]);
  });

  test("read again as it was moves nothing", async () => {
    const { deps } = github();
    const { check } = checkOf(deps);
    await check(ws);
    await check(ws);
    expect((await set()).revision).toBe(2);
    expect(await receipts()).toHaveLength(1);
  });

  test.each<[string, Partial<At>]>([
    ["the filter refuses", { file: fileWith("BAD") }],
    ["is over 1 MiB", { file: "#".repeat(MASKING_RULE_FILE_MAX_BYTES + 1) }],
    ["is not UTF-8", { file: new Uint8Array([0xff, 0xfe]) }],
    ["is a link elsewhere", { mode: "120000" }],
  ])(
    "one that %s leaves the rules before it, tells once and says why",
    async (_name, spoiled) => {
      const { at, deps } = github();
      const { check } = checkOf(deps);
      await check(ws);
      Object.assign(at, spoiled);
      await check(ws);
      await check(ws);
      const { repository, revision } = await set();
      expect(repository?.file?.text).toBe(fileWith("HB"));
      expect(repository?.state).toBe("invalid");
      expect(repository?.issues).toHaveLength(1);
      expect(revision).toBe(2);
      expect(told).toEqual(["masking_file_refused hanbit/werft"]);

      at.mode = "100644";
      at.file = fileWith("HB");
      await check(ws);
      expect((await set()).repository).toMatchObject({
        state: "ok",
        issues: [],
      });
    },
  );

  test("a first one that cannot be used applies nothing and is told", async () => {
    const { at, deps } = github();
    at.file = fileWith("BAD");
    await checkOf(deps).check(ws);
    expect(await applied()).toBeNull();
    expect(told).toEqual(["masking_file_refused hanbit/werft"]);
  });

  test("a reader that cannot tell leaves the rules and says nothing of the file", async () => {
    const { at, deps } = github();
    await checkOf(deps).check(ws);
    at.file = fileWith("HB", "EMP");
    const broken = checkOf(deps, {
      rules: { read: () => Promise.reject(new Error("no answer")) },
    });
    await expect(broken.check(ws)).rejects.toThrow("no answer");
    expect(await applied()).toBe(fileWith("HB"));
    expect(await stateOf()).toBe("ok");
    expect(told).toEqual([]);
  });

  test("deleted, its rules go and the admins are told once", async () => {
    const { at, deps } = github();
    const { check } = checkOf(deps);
    await check(ws);
    at.file = null;
    await check(ws);
    await check(ws);
    expect(await applied()).toBeNull();
    expect(await stateOf()).toBe("absent");
    expect(told).toEqual(["masking_file_deleted hanbit/werft"]);
    expect((await receipts()).at(-1)?.result).toMatchObject({
      deleted: true,
      removed: ["HB"],
    });
  });

  test("one never there is told to nobody", async () => {
    const { at, deps } = github();
    at.file = null;
    await checkOf(deps).check(ws);
    expect(await stateOf()).toBe("absent");
    expect(told).toEqual([]);
    expect(await receipts()).toEqual([]);
  });
});

describe("what does not say the file is gone", () => {
  test.each<[string, Partial<At>]>([
    ["the App uninstalled", { installed: false }],
    ["the App suspended", { suspendedAt: new Date() }],
    ["no leave to read contents", { permissions: {} }],
    ["the repository renamed", { fullName: "hanbit/other" }],
    ["the account another one", { ownerId: 78 }],
    ["the App's owner unnamed", { owner: null }],
    ["a file list cut short", { file: null, truncated: true }],
  ])("%s", async (_name, lost) => {
    const { at, deps } = github();
    const { check } = checkOf(deps);
    await check(ws);
    Object.assign(at, lost);
    await check(ws);
    expect(await applied()).toBe(fileWith("HB"));
    expect(await stateOf()).toBe("unreachable");
    expect((await set()).revision).toBe(2);
    expect(told).toEqual([]);
  });

  test("GitHub not answering", async () => {
    const { at, deps } = github();
    const { check } = checkOf(deps);
    await check(ws);
    at.down = true;
    await expect(check(ws)).rejects.toThrow(GitHubAppCheckError);
    expect(await applied()).toBe(fileWith("HB"));
    expect(await stateOf()).toBe("unreachable");
    at.down = false;
    await check(ws);
    expect(await stateOf()).toBe("ok");
  });
});

test.each<[string, Partial<At>]>([
  ["no installation covers it", { installed: false }],
  ["the App names no owner", { owner: null }],
  ["another repository answers to its name", { fullName: "x/y" }],
])(
  "a company whose repository was never found has none: %s",
  async (_name, lost) => {
    const { at, deps } = github();
    Object.assign(at, lost);
    await checkOf(deps).check(ws);
    expect((await set()).repository).toBeNull();
  },
);

test("a read begun before the last one written changes nothing", async () => {
  const { at, deps } = github();
  const { check } = checkOf(deps);
  let raced = false;
  at.during = async () => {
    if (raced) return;
    raced = true;
    // PGlite's clock counts milliseconds, so the two reads need one between.
    await Bun.sleep(2);
    at.file = fileWith("HB", "EMP");
    await check(ws);
    at.file = fileWith("HB");
  };
  await check(ws);
  expect(await applied()).toBe(fileWith("HB", "EMP"));
});

describe("when it is read", () => {
  const backdate = (ms: number) =>
    db.update(maskingRuleSets).set({
      checkedAt: sql`clock_timestamp() - ${ms}::double precision * interval '1 millisecond'`,
      claimedUntil: null,
    });

  test("about once a day, by one replica", async () => {
    await appOf(ws);
    const { asked, deps } = github();
    const { daily } = checkOf(deps);
    expect(await daily()).toBe(1);
    expect(await daily()).toBe(0);
    await backdate(MASKING_DAILY_INTERVAL_MS - 60_000);
    expect(await daily()).toBe(0);
    await backdate(MASKING_DAILY_INTERVAL_MS + 60_000);
    const claims = await Promise.all([daily(), daily()]);
    expect([...claims].sort()).toEqual([0, 1]);
    expect(asked.filter((ref) => ref.startsWith("heads/"))).toHaveLength(2);
  });

  test("again soon after one that did not reach it, once the claim is over", async () => {
    await appOf(ws);
    const { at, deps } = github();
    const { daily, failures } = checkOf(deps);
    await daily();
    at.down = true;
    await backdate(MASKING_DAILY_INTERVAL_MS + 60_000);
    expect(await daily()).toBe(1);
    expect(failures).toEqual([{ workspace_id: ws }]);
    at.down = false;
    expect(await daily()).toBe(0);
    await db
      .update(maskingRuleSets)
      .set({ claimedUntil: sql`clock_timestamp()` })
      .where(eq(maskingRuleSets.workspaceId, ws));
    expect(await daily()).toBe(1);
    expect(await stateOf()).toBe("ok");
  });

  test("not of a workspace with no author App", async () => {
    await appOf(ws, "reviewer");
    expect(await checkOf(github().deps).daily()).toBe(0);
  });

  test("on a push to a branch of a repository of its name, and no other", async () => {
    const { asked, deps } = github();
    const { pushed } = checkOf(deps);
    const main = "refs/heads/main";
    for (const push of [
      { repository: "hanbit/web", ref: main },
      { repository: null, ref: main },
      { repository: "hanbit/werft", ref: "refs/tags/v1" },
    ]) {
      await pushed({ workspaceIds: [ws], ...push });
    }
    expect(asked).toEqual([]);
    await pushed({ workspaceIds: [ws], repository: "hanbit/werft", ref: main });
    expect(await applied()).toBe(fileWith("HB"));
  });

  test("once more after however many pushes came meanwhile", async () => {
    const { at, asked, deps } = github();
    const { pushed } = checkOf(deps);
    const push = {
      workspaceIds: [ws],
      repository: "hanbit/werft",
      ref: "refs/heads/main",
    };
    let more = 20;
    at.during = async () => {
      at.file = fileWith("HB", "EMP");
      while (more > 0) {
        more -= 1;
        await pushed(push);
      }
    };
    await pushed(push);
    expect(asked.filter((ref) => ref.startsWith("heads/"))).toHaveLength(2);
    expect(await applied()).toBe(fileWith("HB", "EMP"));
  });
});
