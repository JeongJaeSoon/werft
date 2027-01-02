// <session id>. Copied into the target checkout's scripts/lib and run there
// with the bucket's settings: writes one well-formed checkpoint with made-up
// content and prints "<manifest key> <sha256> <version>" for its row.
import { randomUUID } from "node:crypto";
import { manifestRefFor } from "@werft-ai/platform";
import {
  CLAUDE_RUNTIME_FINGERPRINT,
  ClaudeSessionStore,
  claudeCheckpointCodec,
} from "@werft-ai/runtime-claude";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
} from "@werft-ai/storage";
import { s3SettingsFromEnv } from "./object-store-cli.ts";

const sessionId = process.argv[2] ?? "";
const client = createStorageS3Client({ s3: s3SettingsFromEnv() });
const objects = createCheckpointObjectStore({
  bucket: process.env.S3_BUCKET ?? "",
  client,
});

const mirror = new ClaudeSessionStore({
  generation: 1,
  objects,
  prefix: `sessions/${sessionId}/mirror`,
});
const root = { projectKey: "-workspace", sessionId: "rehearsal" };
await mirror.append(root, [
  { type: "user", uuid: randomUUID(), message: { content: "hi" } },
]);
const captured = await mirror.captureTranscripts("rehearsal");
if (captured === null) throw new Error("not captured");
const parts = await Promise.all(
  captured.root.parts.map(async (ref) => ({
    ...ref,
    version: (await objects.head(ref.key))?.version,
  })),
);

const manifestRef = manifestRefFor(sessionId, 1, "attempt-rehearsal", randomUUID().replaceAll("-", ""));
const bundleKey = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1) + "workspace.bundle";
const bytes = new TextEncoder().encode("rehearsal");
const bundle = await objects.putImmutable(bundleKey, bytes);
if (bundle.outcome !== "created") throw new Error("bundle not created");

const sealed = claudeCheckpointCodec.encode({
  createdAt: new Date(0).toISOString(),
  cwd: "/workspace",
  engine: "claude",
  resume: "rehearsal",
  revision: 1,
  runtime: { ...CLAUDE_RUNTIME_FINGERPRINT, profileSha256: "0".repeat(64) },
  sessionId,
  transcripts: { root: { ...captured.root, parts }, subagents: {} },
  version: 2,
  workspace: {
    bundle: {
      bytes: bytes.byteLength,
      key: bundleKey,
      sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      version: bundle.version,
    },
    gitCommit: "0".repeat(40),
    untracked: [],
  },
});
const put = await objects.putImmutable(manifestRef, sealed.bytes);
if (put.outcome !== "created") throw new Error("manifest not created");
console.log(`${manifestRef} ${sealed.sha256} ${put.version}`);
client.destroy();
