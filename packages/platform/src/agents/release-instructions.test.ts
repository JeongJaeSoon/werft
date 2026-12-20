import { describe, expect, test } from "bun:test";
import {
  JUDGMENT_INSTRUCTIONS_MAX_BYTES,
  SECRET_LINES_MAX,
} from "@werft-ai/contracts";
import type { CommittedTree } from "@werft-ai/runtime-core";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import {
  cutToBytes,
  type ReleaseInstructionsSource,
  snapshotReleaseInstructions,
} from "./release-instructions.ts";

const COMMIT = "c".repeat(40);
const READER = { ownerId: "workspace-1", agentId: "agent-1", actor: null };

const treeOf = (paths: Record<string, string>): CommittedTree => ({
  entry: async (path) =>
    paths[path] === undefined
      ? null
      : { mode: "100644", type: "blob", object: path },
  size: async (object) => new TextEncoder().encode(paths[object] ?? "").length,
  read: async (object) => paths[object] ?? "",
});

function sourceOf(
  paths: Record<string, string>,
  opened: string[] = [],
): ReleaseInstructionsSource {
  return {
    async open(repositoryId, runtime) {
      opened.push(`${repositoryId}:${runtime}`);
      return {
        kind: "tree",
        commit: COMMIT,
        files: ["AGENTS.md", "CLAUDE.md"],
        tree: treeOf(paths),
      };
    },
  };
}

const snapshotOf = async (
  ...args: Parameters<typeof snapshotReleaseInstructions>
) => (await snapshotReleaseInstructions(...args)).snapshot;

describe("snapshotReleaseInstructions", () => {
  test("a release without a repository reads nothing", async () => {
    const opened: string[] = [];
    expect(
      await snapshotReleaseInstructions(
        sourceOf({}, opened),
        null,
        "claude_agent_sdk",
        READER,
      ),
    ).toEqual({ snapshot: { kind: "no_repository" }, length: null });
    expect(opened).toEqual([]);
  });

  test("the file is read once, at the branch's commit, by the runtime's names", async () => {
    const opened: string[] = [];
    expect(
      await snapshotReleaseInstructions(
        sourceOf({ "CLAUDE.md": "답은 한국어로.\n" }, opened),
        "app",
        "claude_agent_sdk",
        READER,
      ),
    ).toEqual({
      snapshot: {
        kind: "text",
        repository_id: "app",
        commit: COMMIT,
        file: "CLAUDE.md",
        text: "답은 한국어로.\n",
        bytes: 21,
        truncated: false,
      },
      length: 9,
    });
    expect(opened).toEqual(["app:claude_agent_sdk"]);
    expect(
      await snapshotReleaseInstructions(
        sourceOf({}),
        "app",
        "claude_agent_sdk",
        READER,
      ),
    ).toEqual({
      snapshot: { kind: "absent", repository_id: "app", commit: COMMIT },
      length: null,
    });
  });

  test("the length is the whole file's JS string length: an emoji outside the BMP counts 2", async () => {
    const read = await snapshotReleaseInstructions(
      sourceOf({ "AGENTS.md": `${"가".repeat(40_000)}👍` }),
      "app",
      "claude_agent_sdk",
      READER,
    );
    expect(read.length).toBe(40_002);
    // The judgment's 4 KB cut does not shorten what the length counts.
    expect(read.snapshot.kind === "text" && read.snapshot.truncated).toBe(true);
  });

  test("secret-looking lines of the whole file are kept as numbers, past the cut and at most 20", async () => {
    const secret = fakeSecrets()[0]?.value ?? "";
    const filler = "가".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES);
    const lines = [filler, `key ${secret}`, "plain", `key ${secret}`];
    const read = async (text: string) =>
      (
        await snapshotReleaseInstructions(
          sourceOf({ "AGENTS.md": text }),
          "app",
          "claude_agent_sdk",
          READER,
        )
      ).snapshot;
    const found = await read(lines.join("\n"));
    expect(found.kind === "text" && found.secret_lines).toEqual([2, 4]);
    expect(JSON.stringify(found)).not.toContain(secret);
    const many = await read(Array(30).fill(secret).join("\n"));
    expect(many.kind === "text" && many.secret_lines).toHaveLength(
      SECRET_LINES_MAX,
    );
    const none = await read("plain");
    expect(none.kind === "text" && "secret_lines" in none).toBe(false);
  });

  const readText = async (text: string) => {
    const snapshot = await snapshotOf(
      sourceOf({ "AGENTS.md": text }),
      "app",
      "claude_agent_sdk",
      READER,
    );
    if (snapshot.kind !== "text") throw new Error(snapshot.kind);
    return snapshot;
  };

  test("a secret-looking line inside the kept start is stored replaced, not as the file had it", async () => {
    const secret = fakeSecrets()[0]?.value ?? "";
    const file = `# Rules\nkey ${secret}\nBe kind.\n`;
    const stored = await readText(file);
    expect(stored).toMatchObject({
      text: "# Rules\n[REDACTED]\nBe kind.\n",
      bytes: new TextEncoder().encode(file).length,
      truncated: false,
      secret_lines: [2],
    });
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  test("a secret-looking line the cut runs through leaves no part of its value", async () => {
    const secret = fakeSecrets()[0]?.value ?? "";
    // The cut lands a few characters into the value.
    const filler = "a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES - 10);
    const stored = await readText(`${filler}\n${secret}\nafter`);
    expect(stored.text).toBe(`${filler}\n[REDACTED`);
    expect(stored.truncated).toBe(true);
  });

  test("every secret-looking line is replaced, past the 20 numbers kept", async () => {
    const secret = fakeSecrets()[0]?.value ?? "";
    const stored = await readText(
      Array(SECRET_LINES_MAX + 5)
        .fill(secret)
        .join("\n"),
    );
    expect(stored.text).toBe(
      Array(SECRET_LINES_MAX + 5)
        .fill("[REDACTED]")
        .join("\n"),
    );
    expect(stored.secret_lines).toHaveLength(SECRET_LINES_MAX);
  });

  test("truncated says whether the stored text was cut, after the replacing", async () => {
    // Short lines grow when replaced: the file fits, what is stored does not.
    const grown = Array(400).fill("token=1").join("\n");
    expect(grown.length).toBeLessThan(JUDGMENT_INSTRUCTIONS_MAX_BYTES);
    expect((await readText(grown)).truncated).toBe(true);
    // A long line shrinks: the file is past the share, what is stored is whole.
    const shrunk = `token=${"1".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES)}`;
    expect(await readText(shrunk)).toMatchObject({
      text: "[REDACTED]",
      bytes: shrunk.length,
      truncated: false,
    });
  });

  test("a file past the judgment's share keeps its start, whole characters only", async () => {
    // 3 bytes a character: the cut lands one byte short of the limit.
    const long = "가".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES);
    const snapshot = await snapshotOf(
      sourceOf({ "AGENTS.md": long }),
      "app",
      "claude_agent_sdk",
      READER,
    );
    if (snapshot.kind !== "text") throw new Error(snapshot.kind);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.bytes).toBe(JUDGMENT_INSTRUCTIONS_MAX_BYTES * 3);
    expect(snapshot.text).toBe("가".repeat(1365));
    // Exactly at the limit is whole.
    const fits = await snapshotOf(
      sourceOf({ "AGENTS.md": "a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES) }),
      "app",
      "claude_agent_sdk",
      READER,
    );
    expect(fits.kind === "text" && fits.truncated).toBe(false);
  });

  test("a cut never splits a character that takes more than one code point", () => {
    expect(cutToBytes("ab👍🏽", 9)).toBe("ab");
    expect(cutToBytes("ab👍🏽", 10)).toBe("ab👍🏽");
  });

  test("a file of 256 KiB is read; one byte more is recorded as refused, with no length", async () => {
    const floor = 256 * 1024;
    const whole = await snapshotReleaseInstructions(
      sourceOf({ "AGENTS.md": "a".repeat(floor) }),
      "app",
      "claude_agent_sdk",
      READER,
    );
    expect(whole.snapshot.kind).toBe("text");
    expect(whole.length).toBe(floor);
    expect(
      await snapshotReleaseInstructions(
        sourceOf({ "AGENTS.md": "a".repeat(floor + 1) }),
        "app",
        "claude_agent_sdk",
        READER,
      ),
    ).toEqual({
      snapshot: {
        kind: "refused",
        repository_id: "app",
        commit: COMMIT,
        reason: `it is larger than ${floor} bytes`,
      },
      length: null,
    });
  });

  test("a read that fails, throws or hangs is read_failed, never a throw", async () => {
    const said: ReleaseInstructionsSource = {
      open: async () => ({ kind: "read_failed", reason: "not_on_github" }),
    };
    expect(
      await snapshotReleaseInstructions(
        said,
        "app",
        "claude_agent_sdk",
        READER,
      ),
    ).toEqual({
      snapshot: {
        kind: "read_failed",
        repository_id: "app",
        reason: "not_on_github",
      },
      length: null,
    });
    const throwing: ReleaseInstructionsSource = {
      open: async () => ({
        kind: "tree",
        commit: COMMIT,
        files: ["AGENTS.md"],
        tree: {
          entry: async () => {
            throw new Error("GitHub tree read failed (502)");
          },
          size: async () => 0,
          read: async () => "",
        },
      }),
    };
    expect(
      await snapshotOf(throwing, "app", "claude_agent_sdk", READER),
    ).toEqual({
      kind: "read_failed",
      repository_id: "app",
      reason: "github_failed",
    });
    const hanging: ReleaseInstructionsSource = {
      open: () => new Promise(() => {}),
    };
    expect(
      await snapshotOf(hanging, "app", "claude_agent_sdk", READER, 10),
    ).toEqual({
      kind: "read_failed",
      repository_id: "app",
      reason: "github_failed",
    });
  });
});
