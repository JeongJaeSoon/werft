import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decideUpgrade,
  notResumableOnPrevious,
  parseReleaseManifest,
  renderRefusal,
  upgradeImpact,
} from "../scripts/lib/test-ops.ts";

// The decisions of scripts/lib/test-ops.ts that scripts/test-ops.sh acts on:
// pure functions, and the gate's CLI, with no compose, bucket or database.
// tests/test-ops.test.ts runs the script itself.

const repoRoot = join(import.meta.dir, "..");
const EXAMPLE_MANIFEST = join(repoRoot, "infra/test-ops.release.example.json");
describe("compose's refusal of a render", () => {
  test("drops the port it quotes, on every line, and keeps anything else", () => {
    const refusal =
      "a TEST_OPS_*_PORT setting must be one port from 1 to 65535\n";
    expect(renderRefusal("invalid hostPort: bad-port-marker\n")).toBe(refusal);
    expect(renderRefusal("invalid IP address: 127.0.0.1:bad\n")).toBe(refusal);
    expect(renderRefusal("invalid hostPort: 4566\nsecond-line-marker\n")).toBe(
      refusal,
    );
    const required =
      "error while interpolating services.api: required variable API_IMAGE is missing a value: API_IMAGE must name the released control-host image\n";
    expect(renderRefusal(required)).toBe(required);
  });
});

describe("release manifest", () => {
  test("the example parses", async () => {
    const manifest = parseReleaseManifest(
      JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8")),
    );
    expect(manifest.images.worker).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  const base = async () =>
    JSON.parse(await readFile(EXAMPLE_MANIFEST, "utf8")) as {
      images: Record<string, unknown>;
      [key: string]: unknown;
    };

  // The running release's manifest was once read with `catalog_revision`
  // in place of the digest; no release since wrote one.
  test("a manifest from before settings documents is refused, running or not", async () => {
    const { settings_digest: _digest, ...rest } = await base();
    const old = { ...rest, catalog_revision: "sha256:abc" };
    expect(() => parseReleaseManifest(old)).toThrow(
      "manifest has unknown key catalog_revision",
    );
    expect(() => parseReleaseManifest(rest)).toThrow(
      "settings_digest must be sha256:<64 hex>",
    );
  });

  test.each([
    ["control_host", "ghcr.io/jeongjaesoon/werft-control-host:latest"],
    ["worker", "ghcr.io/jeongjaesoon/werft-worker"],
    ["egress_proxy", `ghcr.io/x/egress-proxy@sha256:${"a".repeat(63)}`],
    ["worker", `ghcr.io/x/worker@sha512:${"a".repeat(64)}`],
    ["worker", 7],
  ])("refuses images.%s = %p", async (key, value) => {
    const manifest = await base();
    manifest.images[key] = value;
    expect(() => parseReleaseManifest(manifest)).toThrow(
      `images.${key} must be <name>@sha256:<64 hex>`,
    );
  });

  test.each([
    ["source_commit", "main", "source_commit must be a full 40-hex commit"],
    ["source_commit", "0123456", "source_commit must be a full 40-hex commit"],
    ["settings_digest", "v3", "settings_digest must be sha256:<64 hex>"],
    ["tag", "v1", "manifest has unknown key tag"],
  ])("refuses %s = %p", async (key, value, message) => {
    const manifest = await base();
    manifest[key] = value;
    expect(() => parseReleaseManifest(manifest)).toThrow(message);
  });
});

describe("upgrade gate", () => {
  const from = `ghcr.io/x/worker@sha256:${"a".repeat(64)}`;
  const to = `ghcr.io/x/worker@sha256:${"b".repeat(64)}`;
  const verifyOutput = "";

  test("the same worker image affects nothing", () => {
    expect(
      decideUpgrade({
        affected: ["s1"],
        fromWorker: from,
        toWorker: from,
        verifyOutput,
      }),
    ).toEqual({ approved: [], proceed: true });
  });

  test("a new worker image with no uncollected checkpoint goes ahead", () => {
    expect(
      decideUpgrade({
        affected: [],
        fromWorker: from,
        toWorker: to,
        verifyOutput,
      }),
    ).toEqual({ approved: [], proceed: true });
  });

  describe("on what verify-restore found", () => {
    const file =
      "FAIL archive model-call-archive/w/2026-06-01/1.jsonl.gz: model-call-archive/w/2026-06-01/1.jsonl.gz version v1 does not read back";
    const checkpoint =
      "FAIL s2@2 plan: incompatible with the target image (checkpoint → image): cliVersion 2.1.270 → 2.1.271";
    const decide = (failures: string[], approved?: string[]) => {
      const verifyOutput = [
        ...failures,
        `checkpoints=2 passed=2 failed=${failures.length}`,
      ].join("\n");
      const { affected } = upgradeImpact({
        exitCode: 5,
        output: verifyOutput,
        uncollected: ["s1", "s2"],
      });
      return decideUpgrade({
        affected,
        ...(approved && { approved }),
        fromWorker: from,
        toWorker: to,
        verifyOutput,
      });
    };
    const reasonOf = (verdict: ReturnType<typeof decide>) =>
      verdict.proceed ? "" : verdict.reason;

    test("a file of moved model calls alone names no session and no approval passes it", () => {
      const reason = reasonOf(decide([file]));
      expect(reason).toContain("1 file(s) of moved model calls");
      expect(reason).toContain(file);
      expect(reason).toContain("scripts/test-ops.sh repin-moved-calls");
      expect(reason).toContain("#moved-calls-unreadable");
      expect(reason).not.toContain("checkpoints it cannot restore");
      expect(decide([file], []).proceed).toBe(false);
      expect(decide([file], ["s1", "s2"]).proceed).toBe(false);
    });

    test("a checkpoint alone is for approval and says nothing of model calls", () => {
      const reason = reasonOf(decide([checkpoint]));
      expect(reason).toContain("1 session(s) have checkpoints");
      expect(reason).toContain("approve exactly this list");
      expect(reason).not.toContain("moved model calls");
      expect(decide([checkpoint], ["s2"]).proceed).toBe(true);
    });

    test("both name both, and approving the session does not pass the file", () => {
      const verdict = decide([checkpoint, file], ["s2"]);
      expect(verdict.proceed).toBe(false);
      const reason = reasonOf(verdict);
      expect(reason).toContain("1 file(s) of moved model calls");
      expect(reason).toContain("1 session(s) have checkpoints");
      expect(reason).toEndWith("\ns2");
      expect(reason).not.toContain("approve exactly this list");
    });
  });

  test("refuses without approval, listing every affected session", () => {
    const verdict = decideUpgrade({
      affected: ["s2", "s1"],
      fromWorker: from,
      toWorker: to,
      verifyOutput,
    });
    expect(verdict.proceed).toBe(false);
    if (verdict.proceed) return;
    expect(verdict.reason).toContain("2 session(s)");
    expect(verdict.reason).toContain("s1\ns2");
  });

  test("goes ahead on exactly the affected sessions, in any order", () => {
    expect(
      decideUpgrade({
        affected: ["s2", "s1"],
        approved: ["s1", "s2", "s1"],
        fromWorker: from,
        toWorker: to,
        verifyOutput,
      }),
    ).toEqual({ approved: ["s1", "s2"], proceed: true });
  });

  test.each([
    [["s1"], "not approved: s2"],
    [["s1", "s2", "s3"], "no longer affected: s3"],
  ])("refuses an approval of %j", (approved, message) => {
    const verdict = decideUpgrade({
      affected: ["s1", "s2"],
      approved,
      fromWorker: from,
      toWorker: to,
      verifyOutput,
    });
    expect(verdict.proceed).toBe(false);
    if (!verdict.proceed) expect(verdict.reason).toContain(message);
  });

  test("the CLI exits 3 on a refusal and says how to approve", async () => {
    const dir = await mkdtemp(join(tmpdir(), "test-ops-gate-"));
    try {
      await writeFile(join(dir, "verified"), "");
      await writeFile(join(dir, "affected"), "s1\n");
      const result = Bun.spawnSync([
        "bun",
        "run",
        join(repoRoot, "scripts/lib/test-ops.ts"),
        "upgrade-gate",
        from,
        to,
        join(dir, "verified"),
        join(dir, "affected"),
      ]);
      expect(result.exitCode).toBe(3);
      expect(result.stderr.toString()).toContain("upgrade refused");
      expect(result.stderr.toString()).toContain("--approve-sessions");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("worker image upgrade impact", () => {
  const uncollected = ["s1", "s2"];

  test("needs no approval when the target runtime and profile stay compatible", () => {
    expect(
      upgradeImpact({
        exitCode: 0,
        output: [
          "PASS s1@1 plan: ready under locked",
          "PASS s2@2 plan: ready under locked",
          "checkpoints=2 passed=2 failed=0",
        ].join("\n"),
        uncollected,
      }),
    ).toEqual({ affected: [], failClosed: false });
  });

  test("lists only sessions incompatible with the target runtime", () => {
    expect(
      upgradeImpact({
        exitCode: 5,
        output: [
          "PASS s1@1 plan: ready under locked",
          "FAIL s2@2 plan: incompatible with the target image (checkpoint → image): cliVersion 2.1.270 → 2.1.271",
          "checkpoints=2 passed=2 failed=1",
        ].join("\n"),
        uncollected,
      }),
    ).toEqual({ affected: ["s2"], failClosed: false });
  });

  test.each([
    [
      5,
      "FAIL bucket b: Object Lock not configured\ncheckpoints=2 passed=0 failed=1",
    ],
    [1, "verify stopped before plans"],
  ])(
    "falls back to every uncollected session when verification fails",
    (exitCode, output) => {
      expect(upgradeImpact({ exitCode, output, uncollected })).toMatchObject({
        affected: uncollected,
        failClosed: true,
      });
    },
  );

  test("leaves out sessions the replaced image, kept as the previous one, restores", () => {
    // s1 and s2 cannot move to the target; s1 resumes on the image it ran on.
    const target = upgradeImpact({
      exitCode: 5,
      output: [
        "FAIL s1@1 plan: incompatible with the target image (checkpoint → image): sdkVersion 0.3.270 → 0.3.280",
        "FAIL s2@2 plan: incompatible with the target image (checkpoint → image): sdkVersion 0.3.260 → 0.3.280",
        "checkpoints=2 passed=0 failed=2",
      ].join("\n"),
      uncollected,
    });
    const previous = upgradeImpact({
      exitCode: 5,
      output: [
        "PASS s1@1 plan: ready under locked",
        "FAIL s2@2 plan: incompatible with the target image (checkpoint → image): sdkVersion 0.3.260 → 0.3.270",
        "checkpoints=2 passed=1 failed=1",
      ].join("\n"),
      uncollected,
    });
    expect(notResumableOnPrevious({ target, previous })).toEqual(["s2"]);
  });

  test("keeps a session the target computes another profile digest for, though the previous image restores it", () => {
    // s1 shares the target's build and differs only in its digest, so the
    // scheduler launches it on the target; s2 is of another build and
    // launches on the previous image.
    const sealed = randomUUID();
    const computed = randomUUID();
    const target = upgradeImpact({
      exitCode: 5,
      output: [
        `FAIL s1@1 plan: incompatible with the target image (checkpoint → image): profileSha256 ${sealed} → ${computed}`,
        "FAIL s2@2 plan: incompatible with the target image (checkpoint → image): sdkVersion 0.3.270 → 0.3.280",
        "checkpoints=2 passed=0 failed=2",
      ].join("\n"),
      uncollected,
    });
    const previous = upgradeImpact({
      exitCode: 0,
      output: [
        "PASS s1@1 plan: ready under locked",
        "PASS s2@2 plan: ready under locked",
        "checkpoints=2 passed=2 failed=0",
      ].join("\n"),
      uncollected,
    });
    expect(notResumableOnPrevious({ target, previous })).toEqual(["s1"]);
  });

  test("leaves out a session that differs in a build field too, whichever order the mismatches come in", () => {
    // Only s1 differs in the digest alone; s2 and s3 also differ in the SDK,
    // so they have another combination and resume on the previous image.
    const sealed = randomUUID();
    const computed = randomUUID();
    const digest = `profileSha256 ${sealed} → ${computed}`;
    const sessions = ["s1", "s2", "s3"];
    const target = upgradeImpact({
      exitCode: 5,
      output: [
        `FAIL s1@1 plan: incompatible with the target image (checkpoint → image): ${digest}`,
        `FAIL s2@2 plan: incompatible with the target image (checkpoint → image): sdkVersion 0.3.270 → 0.3.280, ${digest}`,
        `FAIL s3@3 plan: incompatible with the target image (checkpoint → image): ${digest}, sdkVersion 0.3.270 → 0.3.280`,
        "checkpoints=3 passed=0 failed=3",
      ].join("\n"),
      uncollected: sessions,
    });
    expect(target.digestMismatched).toEqual(["s1"]);
    const previous = upgradeImpact({
      exitCode: 0,
      output: [
        "PASS s1@1 plan: ready under locked",
        "PASS s2@2 plan: ready under locked",
        "PASS s3@3 plan: ready under locked",
        "checkpoints=3 passed=3 failed=0",
      ].join("\n"),
      uncollected: sessions,
    });
    expect(notResumableOnPrevious({ target, previous })).toEqual(["s1"]);
  });

  test("a check of the previous image that could not finish leaves the target's list whole", () => {
    const previous = upgradeImpact({
      exitCode: 1,
      output: "verify stopped before plans",
      uncollected,
    });
    expect(previous.failClosed).toBe(true);
    expect(
      notResumableOnPrevious({
        target: { affected: ["s2"], failClosed: false },
        previous,
      }),
    ).toEqual(["s2"]);
  });

  test("a target check that failed closed stays whole even where the previous image restores", () => {
    // A same-combination rebuild launches on the target, so a session the
    // target could not be shown to restore must stay on the list.
    const target = upgradeImpact({
      exitCode: 5,
      output: [
        "FAIL s1@1 plan: profile digest could not be computed",
        "checkpoints=1 passed=0 failed=1",
      ].join("\n"),
      uncollected: ["s1"],
    });
    expect(target.failClosed).toBe(true);
    const previous = upgradeImpact({
      exitCode: 0,
      output: [
        "PASS s1@1 plan: ready under locked",
        "checkpoints=1 passed=1 failed=0",
      ].join("\n"),
      uncollected: ["s1"],
    });
    expect(previous.failClosed).toBe(false);
    expect(notResumableOnPrevious({ target, previous })).toEqual(["s1"]);
  });
});
