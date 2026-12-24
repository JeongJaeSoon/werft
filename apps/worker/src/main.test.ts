import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { workspaceEvidenceFromEnv } from "./config.ts";
import { exitCodeFor, measuredOnlyLimits, verifyWorkspace } from "./main.ts";
import { workspaceLimitMode } from "./workspace-limit-mode.ts";

test.each([
  undefined,
  "false",
  "",
  "TRUE",
  " true",
  "true ",
  "1",
  "on",
  "yes",
  "true",
])(
  "only the exact true storage declaration becomes worker evidence: %j",
  (value) => {
    const evidence = workspaceEvidenceFromEnv({
      WORKER_WORKSPACE_ENFORCED_BY_STORAGE: value,
      WORKER_WORKSPACE_QUOTA_BYTES: "1000",
      WORKER_WORKSPACE_PVC_CAPACITY_BYTES: "1000",
      WORKER_WORKSPACE_QUOTA_MODE: "off",
    });
    expect(evidence).toEqual({
      requestedBytes: 1000,
      pvcCapacityBytes: 1000,
      localQuota: "off",
      ...(value === "true" ? { enforcedByStorage: true } : {}),
    });
  },
);

test.each([
  ["yes", "unknown"],
  ["1", "unknown"],
  ["TRUE", "unknown"],
  ["true", "hard"],
] as const)(
  "a storage declaration env value %j classifies bytes as %s",
  (value, bytes) => {
    const evidence = workspaceEvidenceFromEnv({
      WORKER_WORKSPACE_ENFORCED_BY_STORAGE: value,
      WORKER_WORKSPACE_QUOTA_BYTES: "1000",
      WORKER_WORKSPACE_PVC_CAPACITY_BYTES: "2000",
    });
    expect(
      workspaceLimitMode({
        ...evidence,
        mount: {
          mountPoint: "/workspace",
          filesystem: "ext4",
          options: ["rw"],
        },
        filesystem: {
          totalBytes: 1000,
          freeBytes: 500,
          totalInodes: 100,
          freeInodes: 50,
        },
      }),
    ).toMatchObject({ bytes, inodes: "unknown" });
  },
);

// An entry point runs until it is stopped: read its output until the first
// JSON line shows, then stop it.
async function firstLine(script: string, env: Record<string, string>) {
  const child = Bun.spawn(
    [process.execPath, "run", join(import.meta.dir, script)],
    {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let seen = "";
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) seen += decoder.decode(chunk);
  };
  const readers = [drain(child.stdout), drain(child.stderr)];
  const deadline = Date.now() + 20_000;
  const lines = () => seen.split("\n").filter((line) => line.startsWith("{"));
  while (
    lines().length === 0 &&
    child.exitCode === null &&
    Date.now() < deadline
  ) {
    await Bun.sleep(100);
  }
  child.kill();
  await Promise.all([child.exited, ...readers]);
  const [first] = lines();
  if (first === undefined) throw new Error(`no JSON line:\n${seen}`);
  return JSON.parse(first) as Record<string, unknown>;
}

describe("each entry point names its lines", () => {
  test("the session worker's are werft-worker, at the image's version", async () => {
    const root = await mkdtemp(join(tmpdir(), "worker-main-"));
    try {
      const line = await firstLine("main.ts", {
        HOME: root,
        WORKER_BOOTSTRAP_NONCE: "wln_entry",
        WORKER_EXECUTION_GENERATION: "1",
        WORKER_EXECUTION_ID: "exec-entry",
        WORKER_EGRESS_CREDENTIAL_URL: "http://127.0.0.1:1/",
        WORKER_GATEWAY_URL: "http://127.0.0.1:1/",
        WORKER_WORKSPACE_DIR: root,
        AWS_REGION: "ap-northeast-1",
        S3_BUCKET: "claude-sessions",
        WORKER_OBJECT_PREFIX: "sessions/entry/",
        WORKER_PROVIDER_MAX_RETRIES: "0",
        WORKER_CLAIM_TIMEOUT_SEC: "1",
        WERFT_VERSION: "v7.7.7",
      });
      expect(line).toMatchObject({
        service: "werft-worker",
        version: "v7.7.7",
        message: "Ignored removed settings: WORKER_CLAIM_TIMEOUT_SEC",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  test("the conversation runtime's are werft-conversation-runtime, at the image's version", async () => {
    const root = await mkdtemp(join(tmpdir(), "conversation-main-"));
    try {
      const line = await firstLine("conversation/main.ts", {
        HOME: root,
        CONVERSATION_RUNTIME_TOKEN: "entry",
        WORKER_GATEWAY_URL: "http://127.0.0.1:1/",
        WORKER_EGRESS_CREDENTIAL_URL: "http://127.0.0.1:1/",
        CONVERSATION_TOPICS_DIR: root,
        CONVERSATION_STATUS_FILE: join(root, "status.json"),
        WERFT_VERSION: "v7.7.7",
      });
      expect(line).toMatchObject({
        service: "werft-conversation-runtime",
        version: "v7.7.7",
        message: "Ignored removed settings: CONVERSATION_RUNTIME_TOKEN",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

test("without a kernel quota the measurement stops the turn, at most once a minute", () => {
  expect(measuredOnlyLimits({ localQuota: "off" })).toEqual({
    observer: { minimumIntervalMs: 60_000 },
    host: { enforce: "fail" },
  });
  for (const evidence of [{ localQuota: "enforced" as const }, {}])
    expect(measuredOnlyLimits(evidence)).toEqual({ observer: {}, host: {} });
});

describe("exitCodeFor", () => {
  test.each([
    ["drained", 0],
    ["idle", 0],
    ["paused", 0],
    ["unclaimed", 0],
    ["lease_lost", 75],
    ["failed", 1],
  ] as const)("reports %s as exit code %d", (outcome, code) => {
    expect(exitCodeFor({ outcome, reason: "because", turns: [] })).toBe(code);
  });
});

describe("verifyWorkspace", () => {
  test("accepts the directory the execution backend mounted, empty or not", async () => {
    const directory = await mkdtemp(join(tmpdir(), "94s-122-"));
    try {
      // What belongs in it is the claim's to say, so an empty mount passes.
      await expect(verifyWorkspace(directory)).resolves.toBeUndefined();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("makes the checkout directory in the mount above it", async () => {
    const mount = await mkdtemp(join(tmpdir(), "94s-634-"));
    try {
      await expect(
        verifyWorkspace(join(mount, "repo")),
      ).resolves.toBeUndefined();
      expect((await stat(join(mount, "repo"))).isDirectory()).toBe(true);
    } finally {
      await rm(mount, { recursive: true, force: true });
    }
  });

  test("refuses a link where the checkout directory goes", async () => {
    // A link the last engine left on the volume would move the checkout off it.
    const mount = await mkdtemp(join(tmpdir(), "94s-634-"));
    try {
      await mkdir(join(mount, "elsewhere"));
      await symlink(join(mount, "elsewhere"), join(mount, "repo"));
      await expect(verifyWorkspace(join(mount, "repo"))).rejects.toThrow(
        "WORKER_WORKSPACE_DIR",
      );
    } finally {
      await rm(mount, { recursive: true, force: true });
    }
  });

  test("refuses to claim a session it has nowhere to run", async () => {
    await expect(
      verifyWorkspace(join(tmpdir(), "94s-122-does-not-exist", "repo")),
    ).rejects.toThrow("WORKER_WORKSPACE_DIR");
  });

  test("refuses a path that is not a directory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "94s-122-"));
    const file = join(directory, "workspace");
    try {
      await writeFile(file, "not a directory");
      await expect(verifyWorkspace(file)).rejects.toThrow("does not exist");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
