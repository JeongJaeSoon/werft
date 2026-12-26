import { afterAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BootstrapClaimRequest,
  BootstrapClaimResponse,
} from "@werft-ai/contracts";
import type { AgentInput, RuntimeStart } from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import { runtimeStart } from "./composition.ts";
import type { WorkerConfig, WorkerTimeouts } from "./config.ts";
import { writeEgressTrust } from "./egress-trust.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { WorkerHost } from "./worker-host.ts";

const claude = realRuntimeFor("claude_agent_sdk");

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories) {
    await rm(directory, { recursive: true, force: true });
  }
});

const HIDE_ASK = { locale: "ja", page: true, mention: true } as const;

/** A claim that hands `pem` as the one authority sessions trust. */
class TrustingGateway extends FakeWorkerGateway {
  readonly claims: BootstrapClaimRequest[] = [];

  constructor(private readonly pem: string | undefined) {
    super();
  }

  override async bootstrapClaim(
    request: BootstrapClaimRequest,
  ): Promise<BootstrapClaimResponse> {
    this.claims.push(request);
    const claim = {
      ...(await super.bootstrapClaim(request)),
      hide_ask: HIDE_ASK,
    };
    if (this.pem === undefined) return claim;
    const fingerprint = createHash("sha256").update(this.pem).digest("hex");
    return {
      ...claim,
      egress_trust: { certificates: [{ fingerprint, pem: this.pem }] },
    };
  }
}

function finish(run: ScriptedRun, input: AgentInput): void {
  run.push({
    type: "turn.ended",
    turn: {
      isError: false,
      abortedByStop: false,
      budgetExceeded: false,
      engineResult: { outcome: "done" },
      cost: { countRestarted: false, unknown: true },
      inputs: [input.uuid],
    },
  });
}

async function attempt(pem: string | undefined) {
  const home = await mkdtemp(join(tmpdir(), "egress-trust-host-"));
  directories.push(home);
  const systemRoots = join(home, "system-roots.crt");
  await writeFile(systemRoots, "-----BEGIN CERTIFICATE-----\nROOT\n");
  const config: Pick<WorkerConfig, "egressCredentialUrl" | "runtime"> = {
    egressCredentialUrl: "http://egress-proxy:3129",
    runtime: {
      claudeConfigDir: join(home, ".claude"),
      cwd: "/workspace",
      home,
      providerMaxRetries: 2,
    },
  };
  const gateway = new TrustingGateway(pem);
  const run = new ScriptedRun();
  run.onSend = (sent) => finish(run, sent);
  const starts: RuntimeStart[] = [];
  const worker = new WorkerHost({
    checkpoints: unwiredCheckpoints,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    egressTrust: (claim) =>
      writeEgressTrust(home, claim, () => {}, systemRoots),
    runtimes: {
      launcherFor: () => ({
        start: (launch) => {
          starts.push(runtimeStart(config, claude, launch));
          return run;
        },
      }),
    },
    timeouts,
    workspace: noWorkspace,
  });
  gateway.enqueue("hello");
  await worker.runLoop();
  return { home, gateway, starts };
}

describe("the claim's inspected-HTTPS authorities, through the worker host", () => {
  test("[보안] are written under home before the engine starts, and the engine is started on both files", async () => {
    const pem = `-----BEGIN CERTIFICATE-----\n${randomBytes(24).toString("base64")}\n-----END CERTIFICATE-----\n`;
    const { home, gateway, starts } = await attempt(pem);
    expect(gateway.claims[0]?.capabilities?.egress_trust).toBe(true);
    expect(starts).toHaveLength(1);
    const trust = starts[0]?.config.egressTrust;
    expect(trust).toEqual({
      authorities: join(home, ".werft", "egress-trust", "authorities.pem"),
      bundle: join(home, ".werft", "egress-trust", "bundle.pem"),
    });
    expect(await readFile(trust?.authorities ?? "", "utf8")).toBe(pem);
    expect(await readFile(trust?.bundle ?? "", "utf8")).toBe(
      `-----BEGIN CERTIFICATE-----\nROOT\n${pem}`,
    );
  });

  test("a claim that hands none starts the engine on neither", async () => {
    const { starts } = await attempt(undefined);
    expect(starts).toHaveLength(1);
    expect("egressTrust" in (starts[0]?.config ?? {})).toBe(false);
  });
});

test("the engine is started with how the claim says its person asks for a hide", async () => {
  const { starts } = await attempt(undefined);
  expect(starts.map(({ config }) => config.hideAsk)).toEqual([HIDE_ASK]);
});
