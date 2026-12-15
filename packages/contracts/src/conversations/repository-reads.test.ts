import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES,
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  conversationRepositoryReadArgsSchemas,
  conversationRepositoryReadSchema,
  REPOSITORY_PATH_CHARS,
  REPOSITORY_READ_KIND_VALUES,
  repositoryPathSchema,
  repositoryReadKindOf,
  repositoryReadLocationSchema,
} from "./repository-reads.ts";

const sha = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

describe("a repository path a read takes", () => {
  test("relative segments are taken", () => {
    for (const path of [
      "README.md",
      "src/a.ts",
      ".github/workflows/ci.yml",
      "a b/c",
    ]) {
      expect(repositoryPathSchema.safeParse(path).success).toBe(true);
    }
    expect(
      repositoryPathSchema.safeParse("a".repeat(REPOSITORY_PATH_CHARS)).success,
    ).toBe(true);
  });

  test("a path that climbs out, starts at the root or hides a character is not", () => {
    for (const path of [
      "",
      "/src/a.ts",
      "../outside",
      "src/../../x",
      "src/./a.ts",
      "src//a.ts",
      "src/",
      "src\\a.ts",
      "src/a\u0000.ts",
      "src/a\n.ts",
      "src/a\u007f.ts",
      "a".repeat(REPOSITORY_PATH_CHARS + 1),
    ]) {
      expect(repositoryPathSchema.safeParse(path).success).toBe(false);
    }
  });
});

describe("a repository read tool's arguments", () => {
  test("every tool has its own, and nothing else is taken", () => {
    expect(Object.keys(conversationRepositoryReadArgsSchemas).sort()).toEqual(
      [...CONVERSATION_REPOSITORY_READ_TOOL_VALUES].sort(),
    );
    const { read_repository_file: file, list_repositories: list } =
      conversationRepositoryReadArgsSchemas;
    expect(list.safeParse({}).success).toBe(true);
    expect(list.safeParse({ repository: "r" }).success).toBe(false);
    expect(file.safeParse({ repository: "r", path: "a.ts" }).success).toBe(
      true,
    );
    expect(
      file.safeParse({ repository: "r", path: "a.ts", from_line: 0 }).success,
    ).toBe(false);
    expect(
      file.safeParse({ repository: "r", path: "a.ts", ref: "main" }).success,
    ).toBe(false);
  });

  test("a repository id with a control character is no argument and no place", () => {
    const commit = sha();
    const { read_repository_file: file, read_pull_request: pull } =
      conversationRepositoryReadArgsSchemas;
    for (const repository of [
      "r\u0000",
      "\u0000",
      "r\ns",
      "r\u007f",
      "r\u001b",
    ]) {
      expect(file.safeParse({ repository, path: "a.ts" }).success).toBe(false);
      expect(pull.safeParse({ repository, number: 4 }).success).toBe(false);
      expect(
        repositoryReadLocationSchema.safeParse({
          kind: "file",
          repository,
          path: "a.ts",
          number: null,
          commit,
        }).success,
      ).toBe(false);
    }
    expect(file.safeParse({ repository: "r", path: "a.ts" }).success).toBe(
      true,
    );
  });

  test("a read the control host serves takes its tool's arguments and no other: a patch is read_pull_request_files', no foreign field", () => {
    const takes = (read: unknown) =>
      conversationRepositoryReadSchema.safeParse(read).success;
    for (const read of [
      { tool: "read_pull_request", args: { repository: "web", number: 7 } },
      {
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7 },
      },
      {
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7, page: 2 },
      },
      {
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7, path: "src/a.ts", from_line: 3 },
      },
      { tool: "read_ci_log", args: { repository: "web", run_id: 9 } },
      {
        tool: "read_ci_log",
        args: { repository: "web", run_id: 9, job_id: 4, before_line: 40 },
      },
    ]) {
      expect(takes(read)).toBe(true);
    }
    for (const read of [
      // A pull request's patch is read_pull_request_files'.
      {
        tool: "read_pull_request",
        args: { repository: "web", number: 7, path: "src/a.ts" },
      },
      {
        tool: "read_pull_request",
        args: { repository: "web", number: 7, from_line: 2 },
      },
      {
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7, path: "../a.ts" },
      },
      {
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7, page: 0 },
      },
      { tool: "read_ci_log", args: { repository: "web", run_id: 0 } },
      {
        tool: "read_ci_log",
        args: { repository: "web", run_id: 9, cursor: "x" },
      },
      // Names every object has.
      { tool: "toString", args: {} },
      { tool: "__proto__", args: {} },
      // Missing, another tool's, or a field the tool does not have.
      { tool: "read_repository_file" },
      { tool: "read_repository_file", args: { repository: "web" } },
      { tool: "list_repositories", args: { repository: "web" } },
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "a.ts", ref: "main" },
      },
      // A path that climbs out, and an id that hides a character.
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "../x" },
      },
      {
        tool: "read_repository_file",
        args: { repository: "web\u0000", path: "a.ts" },
      },
      { tool: "read_repository_tree", args: { repository: "\u0000" } },
    ]) {
      expect(takes(read)).toBe(false);
    }
  });

  test("a served read keeps its tool and arguments alone: the call's other fields are the protocol's", () => {
    expect(
      conversationRepositoryReadSchema.parse({
        runtime_id: "r",
        turn_id: "t",
        lease_id: "l",
        tool: "read_repository_file",
        args: { repository: "web", path: "src/a.ts", from_line: 3 },
      }),
    ).toEqual({
      tool: "read_repository_file",
      args: { repository: "web", path: "src/a.ts", from_line: 3 },
    });
  });

  test("a CI status read names a pull request or a commit, exactly one", () => {
    const ci = conversationRepositoryReadArgsSchemas.read_ci_status;
    const commit = sha();
    expect(
      ci.safeParse({ repository: "r", pull_request_number: 3 }).success,
    ).toBe(true);
    expect(ci.safeParse({ repository: "r", commit_sha: commit }).success).toBe(
      true,
    );
    expect(
      ci.safeParse({
        repository: "r",
        pull_request_number: 3,
        commit_sha: commit,
      }).success,
    ).toBe(false);
    expect(ci.safeParse({ repository: "r" }).success).toBe(false);
    expect(
      ci.safeParse({ repository: "r", commit_sha: commit.toUpperCase() })
        .success,
    ).toBe(false);
  });

  test("a CI log is read back from a line, never from an opaque cursor", () => {
    const log = conversationRepositoryReadArgsSchemas.read_ci_log;
    expect(
      log.safeParse({ repository: "r", run_id: 9, before_line: 40 }).success,
    ).toBe(true);
    expect(
      log.safeParse({ repository: "r", run_id: 9, cursor: "x" }).success,
    ).toBe(false);
  });
});

describe("the kind of a tool's read", () => {
  test("every kind is some tool's, and listing repositories reads nothing", () => {
    const kinds =
      CONVERSATION_REPOSITORY_READ_TOOL_VALUES.map(repositoryReadKindOf);
    expect(repositoryReadKindOf("list_repositories")).toBeNull();
    expect([...new Set(kinds.filter((kind) => kind !== null))].sort()).toEqual(
      [...REPOSITORY_READ_KIND_VALUES].sort(),
    );
  });

  test("a pull request's files are read as the pull request is, a CI log as its own kind", () => {
    expect(repositoryReadKindOf("read_pull_request_files")).toBe(
      "pull_request",
    );
    expect(repositoryReadKindOf("read_ci_log")).toBe("ci_log");
  });
});

describe("why a repository read is refused", () => {
  test("the refusal values are these, in this order", () => {
    expect(CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES).toEqual([
      "tool_not_allowed",
      "channel_not_bound",
      "external_shared_channel",
      "audience_unconfirmed",
      "private_repository",
      "blocked_path",
      "repository_not_allowed",
      "github_disabled",
      "ci_read_disabled",
      "not_found",
      "unavailable",
    ]);
  });
});

describe("where a turn read", () => {
  test("each kind takes its own fields", () => {
    const commit = sha();
    for (const place of [
      { kind: "tree", repository: "r", path: "", number: null, commit },
      { kind: "tree", repository: "r", path: "src", number: null, commit },
      { kind: "file", repository: "r", path: "src/a.ts", number: null, commit },
      {
        kind: "pull_request",
        repository: "r",
        path: null,
        number: 4,
        commit: null,
      },
      {
        kind: "pull_request",
        repository: "r",
        path: "a.ts",
        number: 4,
        commit: null,
      },
      {
        kind: "ci_status",
        repository: "r",
        path: null,
        number: 4,
        commit: null,
      },
      { kind: "ci_status", repository: "r", path: null, number: null, commit },
      { kind: "ci_log", repository: "r", path: null, number: 77, commit: null },
    ]) {
      expect(repositoryReadLocationSchema.safeParse(place).success).toBe(true);
    }
  });

  test("a field its kind does not have, or a line window, is not taken", () => {
    const commit = sha();
    for (const place of [
      { kind: "file", repository: "r", path: "a.ts", number: 1, commit },
      { kind: "file", repository: "r", path: "", number: null, commit },
      {
        kind: "file",
        repository: "r",
        path: "a.ts",
        number: null,
        commit: null,
      },
      {
        kind: "file",
        repository: "r",
        path: "a.ts",
        number: null,
        commit,
        from_line: 1,
      },
      { kind: "ci_status", repository: "r", path: null, number: 4, commit },
      {
        kind: "ci_status",
        repository: "r",
        path: null,
        number: null,
        commit: null,
      },
      {
        kind: "ci_log",
        repository: "r",
        path: "a.ts",
        number: 7,
        commit: null,
      },
      { kind: "pull_request", repository: "r", path: null, number: 4, commit },
    ]) {
      expect(repositoryReadLocationSchema.safeParse(place).success).toBe(false);
    }
  });
});
