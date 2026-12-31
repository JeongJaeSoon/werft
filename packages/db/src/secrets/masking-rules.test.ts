import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationRequest,
  type MaskingFileState,
  type MaskingRuleInput,
  type ReceiptOperation,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createCompanyMasking,
  createMaskingRuleService,
  GitHubAppCheckError,
  type MaskingRuleReader,
  SessionServiceError,
} from "@werft-ai/platform";
import { maskForReader } from "@werft-ai/system";
import { ruleFileFinder } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  maskingRuleSets,
  maskingRules,
  memberships,
  users,
  workspaces,
} from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresMaskingRuleStore, moveSet } from "./masking-rules.ts";

let pool: PGlite;
let db: Database;
const ws = crypto.randomUUID();
const other = crypto.randomUUID();
const admin = crypto.randomUUID();
const second = crypto.randomUUID();
const member = crypto.randomUUID();

const callerOf = (
  userId: string,
  role: WorkspaceRole = "owner",
  surface: "web" | "api" = "web",
  workspaceId = ws,
): Caller =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: surface },
    crypto.randomUUID(),
  );

/** Allows as the role rule does; the policy's own tests cover the rest. */
const authorization = {
  authorize: async (request: AuthorizationRequest) => ({
    outcome:
      request.action === "workspace.manage" &&
      (request.subject.principal as { role?: string }).role === "owner"
        ? "allow"
        : "deny",
    reason_code: "role",
    effective_scopes: [],
  }),
} as unknown as AuthorizationPolicy;

/** Refuses what the test calls bad, as the filter refuses a broken pattern. */
const reader: MaskingRuleReader = {
  read: async (file) =>
    file.includes("BAD")
      ? {
          kind: "invalid",
          issues: [{ line: 4, message: "`regex` does not parse" }],
        }
      : { kind: "rules", rules: [] },
};

const service = (
  over: Partial<MaskingRuleReader> = {},
  repositorySeen: () => Promise<boolean> = async () => false,
) =>
  createMaskingRuleService({
    authorization,
    store: createPostgresMaskingRuleStore(db),
    reader: { ...reader, ...over },
    repositorySeen,
  });

/** What is stored of a company repository whose file has two rules. */
const COMPANY = {
  repositoryId: 1,
  repositoryOwnerId: 2,
  repositoryName: "hanbit/werft",
  branch: "main",
  state: "ok" as MaskingFileState,
  checkedAt: new Date(),
  file: [
    "version = 1",
    "[[rules]]",
    'id = "customer"',
    'description = "고객 번호"',
    "regex = '''HB-\\d{6}'''",
    'class = "personal"',
    "[[rules]]",
    'id = "employee"',
    "regex = '''EMP\\d{5}'''",
  ].join("\n"),
  fileCommit: "c".repeat(40),
  fileAppliedAt: new Date(),
};
const followed = (over: Partial<typeof COMPANY> = {}) =>
  db.update(maskingRuleSets).set({ ...COMPANY, ...over });

const CUSTOMER: MaskingRuleInput = {
  name: "고객 번호",
  regex: "HB-[0-9]{6}",
  blocks_push: false,
};

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "passed",
    (error: unknown) => {
      if (!(error instanceof SessionServiceError)) throw error;
      const reason = (error.details as { reason_code?: string } | undefined)
        ?.reason_code;
      return reason === undefined ? error.code : `${error.code} ${reason}`;
    },
  );

const receiptsOf = async (operation: ReceiptOperation) =>
  (
    await pool.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = $1 ORDER BY created_at",
      [operation],
    )
  ).rows.map(({ result }) => result);

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  await db.insert(workspaces).values([
    { id: ws, slug: "masking", name: "masking" },
    { id: other, slug: "other", name: "other" },
  ]);
  for (const [id, role, workspaceId] of [
    [admin, "owner", ws],
    [second, "owner", ws],
    [member, "member", ws],
  ] as const) {
    await db.insert(users).values({
      id,
      email: `${id}@example.com`,
      displayName: `person ${id.slice(0, 4)}`,
    });
    await db.insert(memberships).values({ workspaceId, userId: id, role });
  }
});

afterEach(async () => {
  await pool.close();
});

describe("a masking rule on the settings screen", () => {
  test("is added, changed and deleted, each with a receipt that holds no pattern", async () => {
    const rules = service();
    const added = await rules.add(callerOf(admin), CUSTOMER);
    expect(added.rule).toMatchObject({
      ...CUSTOMER,
      revision: 1,
      overridden: false,
      updated_by: { user_id: admin },
    });
    const changed = await rules.update(
      callerOf(second),
      added.rule.id,
      { ...CUSTOMER, regex: "HB-[0-9]{8}", blocks_push: true },
      "1",
    );
    expect(changed.rule).toMatchObject({
      regex: "HB-[0-9]{8}",
      revision: 2,
      updated_by: { user_id: second },
    });
    await rules.remove(callerOf(admin), added.rule.id, "2");
    expect((await rules.list(callerOf(admin))).items).toEqual([]);

    const id = added.rule.id;
    expect(await receiptsOf("create_masking_rule")).toEqual([
      { masking_rule_id: id, name: "고객 번호", blocks_push: false },
    ]);
    expect(await receiptsOf("update_masking_rule")).toEqual([
      {
        masking_rule_id: id,
        name: "고객 번호",
        blocks_push: true,
        changed: ["regex", "blocks_push"],
      },
    ]);
    expect(await receiptsOf("delete_masking_rule")).toEqual([
      { masking_rule_id: id, name: "고객 번호" },
    ]);
  });

  test("saved as it was leaves no receipt and moves nothing", async () => {
    const rules = service();
    const { rule } = await rules.add(callerOf(admin), CUSTOMER);
    const again = await rules.update(callerOf(admin), rule.id, CUSTOMER, '"1"');
    expect(again).toMatchObject({ receipt_id: null, rule: { revision: 1 } });
    expect(await receiptsOf("update_masking_rule")).toEqual([]);
  });

  test("another owner's change in between refuses the save and the delete", async () => {
    const rules = service();
    const { rule } = await rules.add(callerOf(admin), CUSTOMER);
    await rules.update(
      callerOf(second),
      rule.id,
      { ...CUSTOMER, regex: "HB-[0-9]{7}" },
      "1",
    );
    expect(
      await codeOf(
        rules.update(
          callerOf(admin),
          rule.id,
          { ...CUSTOMER, regex: "HB-[0-9]{9}" },
          "1",
        ),
      ),
    ).toBe("VERSION_MISMATCH");
    expect(await codeOf(rules.remove(callerOf(admin), rule.id, "1"))).toBe(
      "VERSION_MISMATCH",
    );
    expect((await rules.list(callerOf(admin))).items[0]?.regex).toBe(
      "HB-[0-9]{7}",
    );
  });

  test("a change that lands while this one is judged is judged beside it", async () => {
    const seen: string[] = [];
    let raced = false;
    const rules = service({
      read: async (file) => {
        seen.push(file);
        if (!raced) {
          raced = true;
          await service().add(callerOf(second), {
            ...CUSTOMER,
            name: "사번",
            regex: "EMP[0-9]{5}",
          });
        }
        return { kind: "rules", rules: [] };
      },
    });
    await rules.add(callerOf(admin), CUSTOMER);
    expect(seen.map((file) => file.includes("EMP[0-9]{5}"))).toEqual([
      false,
      true,
    ]);
    expect((await rules.list(callerOf(admin))).items).toHaveLength(2);
  });

  test("a save is judged again beside a new rule, and gives way to a change of its own", async () => {
    const { rule } = await service().add(callerOf(admin), CUSTOMER);
    const seen: string[] = [];
    let meanwhile = async (): Promise<unknown> =>
      service().add(callerOf(second), { ...CUSTOMER, name: "사번" });
    const rules = service({
      read: async (file) => {
        seen.push(file);
        const run = meanwhile;
        meanwhile = async () => {};
        await run();
        return { kind: "rules", rules: [] };
      },
    });
    const saved = { ...CUSTOMER, regex: "HB-[0-9]{7}" };
    await rules.update(callerOf(admin), rule.id, saved, "1");
    expect(seen.map((file) => file.includes("사번"))).toEqual([false, true]);

    meanwhile = () =>
      service().update(callerOf(second), rule.id, CUSTOMER, "2");
    expect(
      await codeOf(
        rules.update(
          callerOf(admin),
          rule.id,
          { ...CUSTOMER, regex: "HB-[0-9]{8}" },
          "2",
        ),
      ),
    ).toBe("VERSION_MISMATCH");
  });

  test("one name is one rule, however its letters are encoded", async () => {
    const rules = service();
    await rules.add(callerOf(admin), CUSTOMER);
    expect(await codeOf(rules.add(callerOf(admin), CUSTOMER))).toBe(
      "ALREADY_EXISTS masking_rule_name_taken",
    );
  });

  test("one the filter refuses is not saved, and the reasons come back", async () => {
    const rules = service();
    const bad = rules.add(callerOf(admin), { ...CUSTOMER, regex: "BAD[" });
    const error = await bad.then(
      () => null,
      (thrown: SessionServiceError) => thrown,
    );
    expect(error?.details).toEqual({
      reason_code: "regex_invalid",
      issues: ["`regex` does not parse"],
    });
    expect((await rules.list(callerOf(admin))).items).toEqual([]);
  });

  test("a reader that cannot tell saves nothing", async () => {
    const rules = service({
      read: () => Promise.reject(new Error("no answer")),
    });
    await expect(rules.add(callerOf(admin), CUSTOMER)).rejects.toThrow(
      "no answer",
    );
    expect((await service().list(callerOf(admin))).items).toEqual([]);
  });
});

describe("who reads and changes masking rules", () => {
  test("nobody but an owner, and only from the console", async () => {
    const rules = service();
    const { rule } = await rules.add(callerOf(admin), CUSTOMER);
    // Managing a team, and its agents, is no part of this.
    await joinFixtureTeam(db, ws, member, "manager");
    for (const caller of [
      callerOf(member, "member"),
      callerOf(admin, "owner", "api"),
    ]) {
      for (const work of [
        rules.list(caller),
        rules.add(caller, { ...CUSTOMER, name: "다른 이름" }),
        rules.update(caller, rule.id, CUSTOMER, "1"),
        rules.remove(caller, rule.id, "1"),
      ]) {
        expect(await codeOf(work)).toStartWith("FORBIDDEN");
      }
    }
  });

  test("an owner demoted since the decision writes nothing", async () => {
    const rules = service();
    const { rule } = await rules.add(callerOf(admin), CUSTOMER);
    await pool.query(
      "UPDATE memberships SET role = 'member' WHERE user_id = $1",
      [admin],
    );
    for (const work of [
      rules.add(callerOf(admin), { ...CUSTOMER, name: "다른 이름" }),
      rules.update(
        callerOf(admin),
        rule.id,
        { ...CUSTOMER, blocks_push: true },
        "1",
      ),
      rules.remove(callerOf(admin), rule.id, "1"),
    ]) {
      expect(await codeOf(work)).toStartWith("FORBIDDEN");
    }
    expect((await rules.list(callerOf(admin))).items).toHaveLength(1);
  });

  test("another workspace's rule is not found", async () => {
    const rules = service();
    const { rule } = await rules.add(callerOf(admin), CUSTOMER);
    await db
      .insert(memberships)
      .values({ workspaceId: other, userId: admin, role: "owner" });
    const elsewhere = callerOf(admin, "owner", "web", other);
    expect((await rules.list(elsewhere)).items).toEqual([]);
    expect(await codeOf(rules.update(elsewhere, rule.id, CUSTOMER, "1"))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(rules.remove(elsewhere, rule.id, "1"))).toBe(
      "NOT_FOUND",
    );
  });
});

describe("deleting the rules of a repository that can't be seen", () => {
  /** The added rule of a name the file has, and the list's revision then. */
  const unseen = async () => {
    const { rule } = await service().add(callerOf(admin), CUSTOMER);
    await followed({ state: "unreachable" });
    const { revision } = await service().list(callerOf(admin));
    return { rule, revision: String(revision) };
  };
  const inUse = async () => {
    const { repository, items } = await service().list(callerOf(admin));
    return {
      file: repository?.rules.map(({ name }) => name) ?? [],
      added: items
        .filter(({ overridden }) => !overridden)
        .map(({ name }) => name),
    };
  };
  const KEPT = { file: ["고객 번호", "employee"], added: [] };

  test("ends them, uses the added rule of the same name again, and leaves a receipt of names and commit", async () => {
    const { revision } = await unseen();
    expect(await inUse()).toEqual(KEPT);
    const deleted = await service().removeFile(callerOf(admin), revision);
    expect(deleted.names).toEqual(["고객 번호", "employee"]);
    expect(await inUse()).toEqual({ file: [], added: ["고객 번호"] });
    const listed = await service().list(callerOf(admin));
    expect(listed.repository).toBeNull();
    expect(listed.revision).toBe(Number(revision) + 1);
    expect(await receiptsOf("delete_masking_rule_file")).toEqual([
      {
        repository: "hanbit/werft",
        commit: COMPANY.fileCommit,
        removed: ["고객 번호", "employee"],
      },
    ]);
    expect(await codeOf(service().removeFile(callerOf(admin), revision))).toBe(
      "NOT_FOUND",
    );
  });

  test("deletes nothing when it can be seen again", async () => {
    const { revision } = await unseen();
    const rules = service({}, async () => true);
    expect(await codeOf(rules.removeFile(callerOf(admin), revision))).toBe(
      "REVISION_CONFLICT masking_repository_visible",
    );
    expect(await inUse()).toEqual(KEPT);
  });

  test("deletes nothing when another read saw it just after this one did not", async () => {
    const { revision } = await unseen();
    const rules = service({}, async () => {
      await followed({ state: "ok" });
      return false;
    });
    expect(await codeOf(rules.removeFile(callerOf(admin), revision))).toBe(
      "REVISION_CONFLICT masking_repository_visible",
    );
    expect(await inUse()).toEqual(KEPT);
  });

  test("deletes nothing when GitHub does not say, or was never asked", async () => {
    const { revision } = await unseen();
    const unsure = service({}, () =>
      Promise.reject(new GitHubAppCheckError("github_unreachable")),
    );
    expect(await codeOf(unsure.removeFile(callerOf(admin), revision))).toBe(
      "BACKEND_UNAVAILABLE github_unreachable",
    );
    expect(await inUse()).toEqual(KEPT);
    for (const state of ["ok", "invalid"] as const) {
      await followed({ state });
      const rules = service({}, () => Promise.reject(new Error("asked")));
      expect(await codeOf(rules.removeFile(callerOf(admin), revision))).toBe(
        "REVISION_CONFLICT masking_repository_visible",
      );
      expect(await inUse()).toEqual(KEPT);
    }
  });

  test("is held to the rules that were shown", async () => {
    const { revision } = await unseen();
    await service().add(callerOf(second), { ...CUSTOMER, name: "employee" });
    expect(await codeOf(service().removeFile(callerOf(admin), revision))).toBe(
      "VERSION_MISMATCH",
    );
    expect(await codeOf(service().removeFile(callerOf(admin), undefined))).toBe(
      "PRECONDITION_REQUIRED",
    );
    expect(await inUse()).toEqual(KEPT);
  });

  test("is an owner's, from the console, and GitHub is not asked for anyone else", async () => {
    const { revision } = await unseen();
    let asked = 0;
    const rules = service({}, async () => {
      asked += 1;
      return false;
    });
    for (const caller of [
      callerOf(member, "member"),
      callerOf(admin, "owner", "api"),
    ]) {
      expect(await codeOf(rules.removeFile(caller, revision))).toStartWith(
        "FORBIDDEN",
      );
    }
    expect(asked).toBe(0);
    await pool.query(
      "UPDATE memberships SET role = 'member' WHERE user_id = $1",
      [admin],
    );
    expect(
      await codeOf(rules.removeFile(callerOf(admin), revision)),
    ).toStartWith("FORBIDDEN");
    expect(await inUse()).toEqual(KEPT);
  });
});

test("a rule that passes from the screen to the file is read in one of them", async () => {
  const store = createPostgresMaskingRuleStore(db);
  const seen: number[] = [];
  // The change lands a little later each time, so between the two reads too.
  for (let ticks = 0; ticks < 40; ticks += 1) {
    await db.delete(maskingRuleSets);
    await service().add(callerOf(admin), CUSTOMER);
    const reading = store.read(ws);
    for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.update(maskingRuleSets).set(COMPANY);
      await tx.delete(maskingRules);
    });
    const { rules, repository } = await reading;
    seen.push(rules.length + (repository === null ? 0 : 1));
  }
  expect(new Set(seen)).toEqual(new Set([1]));
});

describe("the rules a text is checked by", () => {
  const TEXT = "고객 HB-123456, 담당 EMP00001";
  const masking = (over: Partial<Parameters<typeof createCompanyMasking>[0]>) =>
    createCompanyMasking({
      store: createPostgresMaskingRuleStore(db),
      finder: ruleFileFinder,
      ...over,
    });
  const shownBy = ({ checked }: ReturnType<typeof masking>, workspaceId = ws) =>
    checked({ workspaceId }, () => maskForReader(TEXT));

  test("are both sources', and each change counts from the next text", async () => {
    const company = masking({});
    expect(await shownBy(company)).toBe(TEXT);
    await service().add(callerOf(admin), CUSTOMER);
    expect(await shownBy(company)).toBe(
      "고객 [가린 값: 고객 번호], 담당 EMP00001",
    );
    await followed();
    await db.transaction((tx) => moveSet(tx as unknown as Database, ws));
    expect(await shownBy(company)).toBe(
      "고객 [가린 값: 고객 번호], 담당 [가린 값: employee]",
    );
    expect(await shownBy(company, other)).toBe(TEXT);
  });

  test("hold for every text sent while they change", async () => {
    const company = masking({});
    const rules = service();
    let { rule } = await rules.add(callerOf(admin), CUSTOMER);
    const shown: string[] = [];
    let changing = true;
    const sending = (async () => {
      while (changing) {
        shown.push(await shownBy(company));
        // The database here answers without leaving the changes a turn.
        await Bun.sleep(0);
      }
    })();
    /** Between two changes, so that texts go before, during and after each. */
    const moreSent = async () => {
      const before = shown.length;
      while (shown.length < before + 2) await Bun.sleep(1);
    };
    try {
      await moreSent();
      for (const regex of ["HB-\\d{6}", "HB-[0-9]+", "HB-[0-9]{6}"]) {
        const saved = await rules.update(
          callerOf(admin),
          rule.id,
          { ...CUSTOMER, regex },
          String(rule.revision),
        );
        rule = saved.rule;
        await moreSent();
      }
      // From the screen to the company file, and back.
      await db.transaction(async (tx) => {
        await tx.update(maskingRuleSets).set(COMPANY);
        await tx.delete(maskingRules);
        await moveSet(tx as unknown as Database, ws);
      });
      await moreSent();
      await rules.add(callerOf(admin), CUSTOMER);
      await followed({ file: "version = 1" });
      await db.transaction((tx) => moveSet(tx as unknown as Database, ws));
      await moreSent();
    } finally {
      changing = false;
      await sending;
    }
    expect(
      shown.filter((text) => !text.startsWith("고객 [가린 값: 고객 번호],")),
    ).toEqual([]);
  });

  test("have one of a name, the company file's", async () => {
    await service().add(callerOf(admin), { ...CUSTOMER, regex: "담당" });
    await followed();
    expect(await shownBy(masking({}))).toBe(
      "고객 [가린 값: 고객 번호], 담당 [가린 값: employee]",
    );
  });

  test("are a session's own workspace's, and none for a session of none", async () => {
    await service().add(callerOf(admin), CUSTOMER);
    const [mine, foreign] = [ws, other].map((workspaceId) => ({
      id: crypto.randomUUID(),
      workspaceId,
    }));
    for (const session of [mine, foreign]) {
      await db.insert(schema.sessions).values({
        id: session?.id ?? "",
        ownerId: ws,
        workspaceId: session?.workspaceId ?? null,
        repositoryMode: "none",
      });
    }
    const { checked } = masking({});
    const shown = (sessionId = "") =>
      checked({ sessionId }, () => maskForReader("HB-123456", "en"));
    expect(await shown(mine?.id)).not.toContain("HB-");
    expect(await shown(foreign?.id)).toBe("HB-123456");
    expect(await shown(crypto.randomUUID())).toBe("HB-123456");
  });

  test("are read again only once one changed", async () => {
    const store = createPostgresMaskingRuleStore(db);
    let reads = 0;
    const company = masking({
      store: {
        revisionOf: store.revisionOf,
        read: (workspaceId) => {
          reads += 1;
          return store.read(workspaceId);
        },
      },
    });
    await service().add(callerOf(admin), CUSTOMER);
    await shownBy(company);
    await shownBy(company);
    expect(reads).toBe(1);
    await service().add(callerOf(admin), {
      ...CUSTOMER,
      name: "담당",
      regex: "EMP[0-9]{5}",
    });
    expect(await shownBy(company)).not.toContain("EMP");
    expect(reads).toBe(2);
  });

  test("that cannot be read or tell nothing leave no text shown", async () => {
    await service().add(callerOf(admin), CUSTOMER);
    const failing = () => Promise.reject(new Error("no answer"));
    const store = createPostgresMaskingRuleStore(db);
    for (const company of [
      masking({ store: { ...store, revisionOf: failing } }),
      masking({ store: { ...store, read: failing } }),
      masking({ finder: { find: failing } }),
      masking({ finder: { find: async () => [] } }),
    ]) {
      await expect(shownBy(company)).rejects.toThrow();
    }
  });
});

test("a rule the company file names too is shown as set aside, by id or description", async () => {
  const rules = service();
  for (const name of ["고객 번호", "employee", "화면에만"]) {
    await rules.add(callerOf(admin), { ...CUSTOMER, name });
  }
  await followed({ state: "invalid" });
  await db.update(maskingRuleSets).set({
    issues: [{ line: 7, message: "`regex` does not parse" }],
  });
  const listed = await rules.list(callerOf(admin));
  expect(
    Object.fromEntries(
      listed.items.map(({ name, overridden }) => [name, overridden]),
    ),
  ).toEqual({ "고객 번호": true, employee: true, 화면에만: false });
  expect(listed.repository).toMatchObject({
    full_name: "hanbit/werft",
    state: "invalid",
    issues: [{ line: 7, message: "`regex` does not parse" }],
    rules: [
      { name: "고객 번호", regex: "HB-\\d{6}", blocks_push: false },
      { name: "employee", regex: "EMP\\d{5}", blocks_push: true },
    ],
  });
});
