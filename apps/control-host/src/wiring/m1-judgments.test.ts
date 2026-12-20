import { describe, expect, test } from "bun:test";
import {
  type AgentVersion,
  JUDGMENT_INSTRUCTIONS_MAX_BYTES,
  type ReleaseInstructions,
} from "@werft-ai/contracts";
import type { SessionCatalog } from "@werft-ai/platform";
import { m1ReleaseOf } from "./m1-judgments.ts";

const MODEL = "claude-haiku-4-5";
const COMMIT = "c".repeat(40);
const catalog = {
  connections: {
    "conn-anthropic": {
      provider: {
        kind: "anthropic",
        endpoint: "https://api.example.invalid",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [MODEL],
    },
  },
} as unknown as Pick<SessionCatalog, "connections">;

const KINDS = ["claude_agent_sdk"];

const release = (
  instructions_snapshot: ReleaseInstructions | null,
  connection_id = "conn-anthropic",
  runtime_config_snapshot: Record<string, unknown> = { model: MODEL },
) => ({
  id: "sha256:release",
  version_id: "released" as AgentVersion["id"],
  connection_id,
  runtime_config_snapshot,
  instructions_snapshot,
});

describe("m1ReleaseOf", () => {
  test("a release's instruction snapshot is what the judgment reads, cut as it was stored", () => {
    expect(
      m1ReleaseOf(
        catalog,
        release({
          kind: "text",
          repository_id: "app",
          commit: COMMIT,
          file: "AGENTS.md",
          text: "Answer only billing questions.",
          bytes: 6_000,
          truncated: true,
        }),
        [],
        KINDS,
      ),
    ).toEqual({
      outcome: "ready",
      releaseId: "sha256:release",
      connectionId: "conn-anthropic",
      model: MODEL,
      instructions: "Answer only billing questions.",
    });
  });

  test("without a text snapshot the judgment has the fixed rules alone", () => {
    const snapshots: (ReleaseInstructions | null)[] = [
      null,
      { kind: "no_repository" },
      { kind: "absent", repository_id: "app", commit: COMMIT },
      { kind: "refused", repository_id: "app", commit: COMMIT, reason: "x" },
      { kind: "read_failed", repository_id: "app", reason: "github_failed" },
    ];
    for (const snapshot of snapshots) {
      expect(m1ReleaseOf(catalog, release(snapshot), [], KINDS)).toMatchObject({
        outcome: "ready",
        instructions: "",
      });
    }
  });

  test("the agent_md of the release's own version goes first, the snapshot in what is left of the judgment's size", () => {
    const version = (id: string, agents_md?: string) =>
      ({ id, card: { agents_md } }) as unknown as AgentVersion;
    const snapshot: ReleaseInstructions = {
      kind: "text",
      repository_id: "app",
      commit: COMMIT,
      file: "AGENTS.md",
      text: "r".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES),
      bytes: JUDGMENT_INSTRUCTIONS_MAX_BYTES,
      truncated: false,
    };
    const judged = (agentsMd: string | undefined) => {
      const ready = m1ReleaseOf(
        catalog,
        release(snapshot),
        // A draft's version is after the released one.
        [version("released", agentsMd), version("draft", "draft")],
        KINDS,
      );
      if (ready.outcome !== "ready") throw new Error(ready.outcome);
      return ready.instructions;
    };
    const own = "a".repeat(3 * 1024);
    expect(judged(own)).toBe(`${own}\n\n${"r".repeat(1024 - 2)}`);
    expect(judged("a".repeat(5 * 1024))).toBe(
      "a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES),
    );
    // Cut short of a whole character: the room it left stays empty.
    expect(judged("가".repeat(2_000))).toBe("가".repeat(1365));
    const short = "a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES - 3);
    expect(judged(`${short}😀 and more`)).toBe(short);
    expect(judged("a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES - 2))).toBe(
      "a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES - 2),
    );
    expect(judged("a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES - 3))).toBe(
      `${"a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES - 3)}\n\nr`,
    );
    for (const none of [undefined, "", "  \n"]) {
      expect(judged(none)).toBe(snapshot.text);
    }
  });

  test("a release whose connection is gone is unavailable", () => {
    expect(m1ReleaseOf(catalog, release(null, "conn-gone"), [], KINDS)).toEqual(
      {
        outcome: "unavailable",
        releaseId: "sha256:release",
      },
    );
  });

  test("a release a removed runtime made is unavailable, though a current connection took its connection's id", () => {
    const on = (kind: string) =>
      m1ReleaseOf(
        catalog,
        release(null, "conn-anthropic", {
          model: MODEL,
          runtime: { kind, version: "0.9.0" },
        }),
        [],
        KINDS,
      );
    expect(on("codex_app_server")).toEqual({
      outcome: "unavailable",
      releaseId: "sha256:release",
    });
    expect(on("claude_agent_sdk")).toMatchObject({
      outcome: "ready",
      connectionId: "conn-anthropic",
    });
  });
});
