import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpWorkerGatewayClient } from "./gateway-client.ts";
import {
  launchBearer,
  launchCredential,
  launchProofFromEnv,
  podTokenAt,
} from "./launch-proof.ts";
import { uncaughtLog } from "./main.ts";
import { SecretScrubber } from "./secret-scrubber.ts";

const fingerprint = "a".repeat(64);
/** Shaped as the cluster writes one; signed by nobody. */
const podToken = () => {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256", kid: "test" })}.${part({
    aud: ["werft-worker"],
    jti: crypto.randomUUID(),
  })}.${randomBytes(64).toString("base64url")}`;
};

let directory: string;
let tokenPath: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "launch-proof-"));
  tokenPath = join(directory, "token");
});
afterEach(() => rmSync(directory, { recursive: true }));

describe("what a worker registers with", () => {
  test("is where the chart looks for it in a worker image", () => {
    const check = readFileSync(
      "deploy/helm/werft/templates/upgrade-check-job.yaml",
      "utf8",
    );
    const [, path = ""] = check.match(/\[ -e \/app\/(\S+) \]/) ?? [];
    expect(path).toBe("apps/worker/src/launch-proof.ts");
    expect(existsSync(path)).toBe(true);
  });

  test("is its Pod's token where one is mounted, the nonce elsewhere", () => {
    const environment = {
      WORKER_BOOTSTRAP_NONCE: crypto.randomUUID(),
      WORKER_LAUNCH_FINGERPRINT: fingerprint,
    };
    const byNonce = launchProofFromEnv(environment, tokenPath);
    expect(launchCredential(byNonce)).toEqual({
      kind: "launch_nonce",
      nonce: environment.WORKER_BOOTSTRAP_NONCE,
    });
    expect(launchBearer(byNonce)).toBe(environment.WORKER_BOOTSTRAP_NONCE);

    writeFileSync(tokenPath, podToken());
    expect(
      launchCredential(launchProofFromEnv(environment, tokenPath)),
    ).toEqual({ kind: "workload_identity", launch: fingerprint });
  });

  test("names what is missing", () => {
    expect(() => launchProofFromEnv({}, tokenPath)).toThrow(
      "WORKER_BOOTSTRAP_NONCE is required",
    );
    writeFileSync(tokenPath, podToken());
    expect(() => launchProofFromEnv({}, tokenPath)).toThrow(
      "WORKER_LAUNCH_FINGERPRINT is required",
    );
  });

  test("is the token as the file holds it at each request, until the session credential", async () => {
    const [first, second, session] = [
      podToken(),
      podToken(),
      crypto.randomUUID(),
    ];
    const sent: unknown[] = [];
    writeFileSync(tokenPath, `${first}\n`);
    const proof = launchProofFromEnv(
      { WORKER_LAUNCH_FINGERPRINT: fingerprint },
      tokenPath,
    );
    const gateway = new HttpWorkerGatewayClient({
      baseUrl: "http://gateway.internal",
      credential: launchBearer(proof),
      requestTimeoutMs: 1_000,
      fetch: async (_url, init) => {
        sent.push((init.headers as Record<string, string>).Authorization);
        return new Response("{}", { status: 503 });
      },
    });
    const claim = () =>
      gateway
        .bootstrapClaim({
          execution_id: "exec-1",
          execution_generation: 1,
          credential: launchCredential(proof),
        })
        .catch(() => null);
    await claim();
    writeFileSync(tokenPath, `${second}\n`);
    await claim();
    gateway.useCredential(session);
    await claim();
    expect(sent).toEqual([
      `Bearer ${first}`,
      `Bearer ${second}`,
      `Bearer ${session}`,
    ]);
  });
});

test("a Pod's token is kept out of events and logs, one written since the start too", () => {
  const [first, second] = [podToken(), podToken()];
  const scrubber = new SecretScrubber([], podTokenAt(tokenPath));
  const shown = () =>
    JSON.stringify([
      scrubber.forReader({ output: `${first} then ${second}` }),
      scrubber.forLog({ reason: `refused ${first} then ${second}` }),
    ]);
  // No token is mounted yet: nothing to keep out, and no line is lost.
  expect(shown()).toContain(first);
  writeFileSync(tokenPath, first);
  expect(shown()).not.toContain(first);
  writeFileSync(tokenPath, second);
  expect(shown()).not.toContain(second);
  // The one before is still good for a while.
  expect(shown()).not.toContain(first);

  const written: string[] = [];
  const { error } = console;
  console.error = (line: string) => void written.push(line);
  try {
    uncaughtLog(
      {},
      () => undefined,
      tokenPath,
    )("stopped", {
      event: "worker.uncaught",
      error: new Error(`refused ${second}`),
    });
  } finally {
    console.error = error;
  }
  expect(written).toHaveLength(1);
  expect(written.join()).not.toContain(second);
});
