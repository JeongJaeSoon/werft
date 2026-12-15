import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES,
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  conversationRepositoryReadArgsSchemas,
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
  test("each kind is one tool's, and listing repositories reads nothing", () => {
    const kinds =
      CONVERSATION_REPOSITORY_READ_TOOL_VALUES.map(repositoryReadKindOf);
    expect(repositoryReadKindOf("list_repositories")).toBeNull();
    expect(kinds.filter((kind) => kind !== null).sort()).toEqual(
      [...REPOSITORY_READ_KIND_VALUES].sort(),
    );
  });
});

describe("why a repository read is refused", () => {
  test("the refusal values are these, in this order", () => {
    expect(CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES).toEqual([
      "tool_not_allowed",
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
