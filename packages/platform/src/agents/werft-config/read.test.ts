import { afterEach, describe, expect, jest, test } from "bun:test";
import type { WerftConfig, WerftConfigReadOutcome } from "@werft-ai/contracts";
import {
  type FakeFile,
  fakeRepositoryReads,
} from "../../testing/repository-tree-fake.ts";
import type {
  RepositoryConfigRecord,
  WerftConfigKey,
  WerftConfigMemory,
  WerftConfigRepository,
} from "./ports.ts";
import {
  readWerftConfig,
  WERFT_CONFIG_READ_TIMEOUT_MS,
  type WerftConfigReadResult,
} from "./read.ts";

const KEY: WerftConfigKey = {
  workspaceId: crypto.randomUUID(),
  repositoryId: "web",
  branch: "main",
};
const PATH = ".werft/config.yaml";
const OK = { [PATH]: "version: 1\ndocker: true\n" };
const OTHER_OK = {
  [PATH]: 'version: 1\ndocker: false\ntools:\n  node: "22"\n',
};

/** What the memory keeps, with the rules the Postgres one is held to. */
function memoryFake() {
  const rows = new Map<string, RepositoryConfigRecord>();
  const at = (key: WerftConfigKey) =>
    JSON.stringify([key.workspaceId, key.repositoryId, key.branch]);
  const memory: WerftConfigMemory = {
    async read(key) {
      return rows.get(at(key)) ?? null;
    },
    async record(key, result) {
      const row = rows.get(at(key));
      if (row !== undefined && row.checkedAt >= result.startedAt) return;
      const good =
        result.good.kind === "keep"
          ? (row?.good ?? null)
          : result.good.kind === "clear"
            ? null
            : {
                commit: result.good.commit,
                config: result.good.config,
                at: result.good.at,
              };
      rows.set(at(key), {
        checkedAt: result.startedAt,
        outcome: result.outcome,
        reason: result.reason,
        line: result.line,
        headCommit: result.headCommit ?? row?.headCommit ?? null,
        good,
      });
    },
  };
  return { memory, rows, row: (key = KEY) => rows.get(at(key)) };
}

let worlds = 0;
/** A repository whose branch keeps its commit until the files move. */
function world(
  files: Record<string, FakeFile>,
  failing = {},
  defaultBranch = "main",
) {
  const fake = fakeRepositoryReads(files, { failing, defaultBranch });
  // Two repositories never share a commit, as the fake's own ids would.
  worlds += 1;
  const own = `w${worlds}-`;
  const heads = new Map<string, ReturnType<typeof fake.reads.getBranchHead>>();
  const repository: WerftConfigRepository = {
    getBranchHead(branch) {
      let head = heads.get(branch);
      if (head === undefined) {
        head = fake.reads
          .getBranchHead(branch)
          .then((read) => ({ ...read, commitSha: own + read.commitSha }));
        heads.set(branch, head);
      }
      return head;
    },
    readTree: fake.reads.readTree,
    readBlob: fake.reads.readBlob,
  };
  return {
    repository,
    calls: fake.calls,
    blobReads: () =>
      fake.calls.filter((call) => call.startsWith("blob")).length,
    move(next: Record<string, FakeFile>) {
      fake.move(next);
      heads.clear();
    },
  };
}

// One clock for every reader: a read started later has a later time.
const clock = { at: Date.parse("2026-12-21T00:00:00.000Z") };

function reader(repository: WerftConfigRepository, memory: WerftConfigMemory) {
  const warnings: { message: string; fields: unknown }[] = [];
  return {
    warnings,
    read: (key = KEY) =>
      readWerftConfig(
        {
          repository: async () => repository,
          memory,
          now: () => {
            clock.at += 1000;
            return new Date(clock.at);
          },
          logger: {
            warn: (message, fields) => warnings.push({ message, fields }),
          },
        },
        key,
      ),
  };
}

const DOCKER_TRUE: WerftConfig = {
  version: 1,
  tools: {},
  docker: true,
  env: {},
  setup: [],
  start: [],
};

describe("what a read uses, keeps and says", () => {
  const AFTER: Record<
    WerftConfigReadOutcome,
    { files: Record<string, FakeFile> | null; failing?: object }
  > = {
    ok: { files: OTHER_OK },
    absent: { files: {} },
    unreachable: { files: OK, failing: { branch: 503 } },
    invalid: { files: { [PATH]: "version: 1\ndocker: ture\n" } },
    unknown_version: { files: { [PATH]: "version: 2\n" } },
  };
  const EXPECTED: Record<
    WerftConfigReadOutcome,
    { reason: string | null; line: number | null }
  > = {
    ok: { reason: null, line: null },
    absent: { reason: null, line: null },
    unreachable: { reason: "unreachable", line: null },
    invalid: { reason: "field_shape", line: 2 },
    unknown_version: { reason: "2", line: null },
  };

  for (const outcome of Object.keys(AFTER) as WerftConfigReadOutcome[]) {
    test(`${outcome} after a config that passed`, async () => {
      const { memory, row } = memoryFake();
      const before = world(OK);
      await reader(before.repository, memory).read();
      expect(row()?.good?.config).toEqual(DOCKER_TRUE);

      const { files, failing } = AFTER[outcome];
      const after = world(files ?? {}, failing);
      const result = await reader(after.repository, memory).read();

      const used: Partial<Record<WerftConfigReadOutcome, WerftConfig | null>> =
        {
          ok: {
            version: 1,
            tools: { node: "22" },
            docker: false,
            env: {},
            setup: [],
            start: [],
          },
          absent: null,
        };
      const config = outcome in used ? (used[outcome] ?? null) : DOCKER_TRUE;
      expect(result).toEqual({ config, outcome, ...EXPECTED[outcome] });
      // What is kept: a new config, none, or the one before.
      expect(row()?.good?.config ?? null).toEqual(config);
      expect(row()?.outcome).toBe(outcome);
    });

    test(`${outcome} with nothing remembered`, async () => {
      const { memory, row } = memoryFake();
      const { files, failing } = AFTER[outcome];
      const result = await reader(
        world(files ?? {}, failing).repository,
        memory,
      ).read();
      const config =
        outcome === "ok"
          ? { ...DOCKER_TRUE, tools: { node: "22" }, docker: false }
          : null;
      expect(result).toEqual({ outcome, config, ...EXPECTED[outcome] });
      expect(row()?.good?.config ?? null).toEqual(config);
      expect(row()).toMatchObject({ outcome, ...EXPECTED[outcome] });
    });
  }

  test.each([true, false])(
    "an invalid command cannot change docker from %s",
    async (docker) => {
      const { memory, row } = memoryFake();
      await reader(world(docker ? OK : OTHER_OK).repository, memory).read();
      const invalid = world({
        [PATH]: `version: 1\ndocker: ${!docker}\nsetup: [false]\n`,
      });
      const result = await reader(invalid.repository, memory).read();
      expect(result).toMatchObject({ outcome: "invalid", config: { docker } });
      expect(row()?.good?.config).toMatchObject({ docker });
    },
  );

  test("fields this version does not know are named, not their values", async () => {
    const { memory } = memoryFake();
    const secret = crypto.randomUUID();
    const files = { [PATH]: `version: 1\nfuture_field: ${secret}\n` };
    const result = await reader(world(files).repository, memory).read();
    expect(result).toMatchObject({ outcome: "ok", reason: "future_field" });
  });

  test("a config.yml beside no config.yaml is absent and says the name is wrong", async () => {
    const { memory } = memoryFake();
    const files = { ".werft/config.yml": "version: 1\n" };
    const result = await reader(world(files).repository, memory).read();
    expect(result).toEqual({
      config: null,
      outcome: "absent",
      reason: "wrong_name",
      line: null,
    });
  });
});

describe("a file that is not a file, or too big", () => {
  const cases: [string, Record<string, FakeFile>][] = [
    [
      "a symbolic link",
      { ".werft/config.yaml": { mode: "120000", content: "elsewhere" } },
    ],
    [
      "a submodule",
      { ".werft/config.yaml": { mode: "160000", type: "commit" } },
    ],
    ["a folder", { ".werft/config.yaml/inner": "version: 1\n" }],
    [
      "a link in place of the folder",
      { ".werft": { mode: "120000", content: "x" } },
    ],
  ];
  for (const [name, files] of cases) {
    test(`${name} is invalid, never followed`, async () => {
      const w = world(files);
      const result = await reader(w.repository, memoryFake().memory).read();
      expect(result).toEqual({
        config: null,
        outcome: "invalid",
        reason: "not_a_file",
        line: null,
      });
      expect(w.blobReads()).toBe(0);
    });
  }

  test("the size is judged on the tree's entry, before the content is fetched", async () => {
    const w = world({ [PATH]: "x".repeat(64 * 1024 + 1) });
    const result = await reader(w.repository, memoryFake().memory).read();
    expect(result).toMatchObject({ outcome: "invalid", reason: "too_large" });
    expect(w.blobReads()).toBe(0);
  });
});

describe("no file is told from no answer", () => {
  test("a tree without the file clears what was remembered; a branch GitHub says 404 to keeps it", async () => {
    const { memory, row } = memoryFake();
    await reader(world(OK).repository, memory).read();

    // The repository has no branch `main` any more: GitHub's 404.
    const missing = await reader(
      world(OK, {}, "trunk").repository,
      memory,
    ).read();
    expect(missing).toMatchObject({ outcome: "unreachable" });
    expect(missing.config).toEqual(DOCKER_TRUE);
    expect(row()?.good?.config).toEqual(DOCKER_TRUE);

    const empty = await reader(
      world({ "README.md": "hi" }).repository,
      memory,
    ).read();
    expect(empty).toMatchObject({ config: null, outcome: "absent" });
    expect(row()?.good).toBeNull();
  });

  test("a repository that answers 404 to every call keeps what was remembered", async () => {
    const { memory, row } = memoryFake();
    await reader(world(OK).repository, memory).read();
    const result = await reader(
      world(OK, { branch: 404 }).repository,
      memory,
    ).read();
    expect(result).toMatchObject({
      outcome: "unreachable",
      config: DOCKER_TRUE,
    });
    expect(row()?.good?.config).toEqual(DOCKER_TRUE);
  });

  test("a tree listing GitHub cut is not an absent file", async () => {
    const fake = fakeRepositoryReads({ "a.txt": "x" }, { truncated: [""] });
    const result = await reader(fake.reads, memoryFake().memory).read();
    expect(result.outcome).toBe("unreachable");
  });
});

describe("a branch at the commit already read", () => {
  test("is not read again: no file content is asked for, the time is moved", async () => {
    const { memory, row } = memoryFake();
    const w = world(OK);
    const r = reader(w.repository, memory);
    await r.read();
    expect(w.blobReads()).toBe(1);
    const first = row()?.checkedAt;
    const again = await r.read();
    expect(w.blobReads()).toBe(1);
    expect(again).toEqual({
      config: DOCKER_TRUE,
      outcome: "ok",
      reason: null,
      line: null,
    });
    expect((row()?.checkedAt.getTime() ?? 0) > (first?.getTime() ?? 0)).toBe(
      true,
    );
    expect(row()?.good?.config).toEqual(DOCKER_TRUE);
  });

  test("a cached head keeps its own config if an older read finishes meanwhile", async () => {
    const { memory, row } = memoryFake();
    const w = world(OK);
    await reader(w.repository, memory).read();
    const cached = row()?.good;
    const racing = reader(
      {
        ...w.repository,
        async getBranchHead(branch) {
          await memory.record(KEY, {
            startedAt: new Date(clock.at - 1),
            outcome: "absent",
            reason: null,
            line: null,
            headCommit: "other",
            good: { kind: "clear" },
          });
          return w.repository.getBranchHead(branch);
        },
      },
      memory,
    );
    await racing.read();
    expect(row()?.good).toEqual(cached);
    expect(row()?.headCommit).toBe(cached?.commit);
    expect(w.blobReads()).toBe(1);
  });

  test("an absent file is not read again either", async () => {
    const { memory } = memoryFake();
    const w = world({ "README.md": "hi" });
    const r = reader(w.repository, memory);
    await r.read();
    const callsBefore = w.calls.length;
    expect(await r.read()).toMatchObject({ outcome: "absent" });
    expect(
      w.calls.slice(callsBefore).every((call) => call.startsWith("branch")),
    ).toBe(true);
  });

  for (const content of ["version: 2\n", "version: 1\ndocker: ture\n"]) {
    test(`is read again when it was judged ${content.includes("2") ? "unknown_version" : "invalid"}`, async () => {
      const w = world({ [PATH]: content });
      const r = reader(w.repository, memoryFake().memory);
      await r.read();
      await r.read();
      expect(w.blobReads()).toBe(2);
    });
  }

  test("is read again after an unreachable read at that commit", async () => {
    const { memory } = memoryFake();
    const w = world(OK);
    // The first read fails on the file's content.
    const failing = world(OK, { blob: 502 });
    await reader(failing.repository, memory).read();
    const result = await reader(w.repository, memory).read();
    expect(result).toMatchObject({ outcome: "ok", config: DOCKER_TRUE });
  });

  test.each([{ version: 9 }, { version: 1 }])(
    "is read again when the stored config no longer passes: %j",
    async (config) => {
      const { memory, rows } = memoryFake();
      const w = world(OK);
      const r = reader(w.repository, memory);
      await r.read();
      for (const [id, row] of rows) {
        const good = row.good as NonNullable<typeof row.good>;
        rows.set(id, { ...row, good: { ...good, config } });
      }
      const result = await r.read();
      expect(w.blobReads()).toBe(2);
      expect(result.config).toEqual(DOCKER_TRUE);
    },
  );
});

describe("the read deadline", () => {
  afterEach(() => jest.useRealTimers());

  test("a stalled memory does not hold up the session or start a late GitHub read", async () => {
    jest.useFakeTimers();
    const w = world(OK);
    const pending = reader(w.repository, {
      read: () => new Promise(() => {}),
      record: async () => {},
    }).read();
    jest.advanceTimersByTime(WERFT_CONFIG_READ_TIMEOUT_MS);
    expect(await pending).toEqual({
      config: null,
      outcome: "unreachable",
      reason: "unreachable",
      line: null,
    });
    expect(w.blobReads()).toBe(0);
  });

  test("is unreachable after the limit, not thrown, and the config before stays", async () => {
    const { memory, row } = memoryFake();
    await reader(world(OK).repository, memory).read();

    jest.useFakeTimers();
    const slow: WerftConfigRepository = {
      getBranchHead: () => new Promise(() => {}),
      readTree: () => new Promise(() => {}),
      readBlob: () => new Promise(() => {}),
    };
    let settled: WerftConfigReadResult | undefined;
    const pending = reader(slow, memory)
      .read()
      .then((result) => {
        settled = result;
      });
    await Promise.resolve();
    jest.advanceTimersByTime(WERFT_CONFIG_READ_TIMEOUT_MS - 1);
    await Promise.resolve();
    expect(settled).toBeUndefined();
    jest.advanceTimersByTime(1);
    await pending;
    expect(settled).toEqual({
      config: DOCKER_TRUE,
      outcome: "unreachable",
      reason: "unreachable",
      line: null,
    });
    expect(row()?.good?.config).toEqual(DOCKER_TRUE);
  });
});

describe("what is remembered per workspace and repository", () => {
  test("two repositories and two workspaces do not mix", async () => {
    const { memory, row } = memoryFake();
    const other = { ...KEY, repositoryId: "api" };
    const elsewhere = { ...KEY, workspaceId: crypto.randomUUID() };
    await reader(world(OK).repository, memory).read(KEY);
    await reader(world(OTHER_OK).repository, memory).read(other);
    await reader(world({}).repository, memory).read(elsewhere);

    expect(row(KEY)?.good?.config).toEqual(DOCKER_TRUE);
    expect(row(other)?.good?.config).toMatchObject({ docker: false });
    expect(row(elsewhere)?.good).toBeNull();
    // Clearing one's memory leaves the others.
    await reader(world({}).repository, memory).read(other);
    expect(row(other)?.good).toBeNull();
    expect(row(KEY)?.good?.config).toEqual(DOCKER_TRUE);
  });
});

describe("what is written down", () => {
  test("neither the log nor the memory holds a value from the file", async () => {
    const { memory, rows } = memoryFake();
    const secret = crypto.randomUUID();
    const files = {
      [PATH]: `version: 1\nenv:\n  TOKEN: ${secret}\ndocker: ${secret}\n`,
    };
    const r = reader(world(files).repository, memory);
    const result = await r.read();
    expect(result.outcome).toBe("invalid");
    expect(r.warnings).toHaveLength(1);
    const written = JSON.stringify([r.warnings, [...rows.values()], result]);
    expect(written).not.toContain(secret);
  });

  test("a memory that fails is logged, and the read still answers", async () => {
    const broken: WerftConfigMemory = {
      read: () => Promise.reject(new Error("db down")),
      record: () => Promise.reject(new Error("db down")),
    };
    const r = reader(world(OK).repository, broken);
    expect(await r.read()).toMatchObject({
      outcome: "ok",
      config: DOCKER_TRUE,
    });
    expect(r.warnings.map((w) => w.message)).toEqual([
      "Werft config memory not read",
      "Werft config memory not written",
    ]);
  });
});
