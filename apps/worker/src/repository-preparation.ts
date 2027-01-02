import {
  ENVIRONMENT_BUILD_ROUTES,
  ENVIRONMENT_LOG_MAX,
  type EnvironmentBuildFinish,
} from "@werft-ai/contracts";
import { commandEnvironment, trustVariables } from "@werft-ai/runtime-core";
import { killProcessGroup, SecretScrubber } from "@werft-ai/system";
import type { WorkerConfig } from "./config.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { CredentialRelay } from "./credential-relay.ts";
import { createEgressBind, egressProxyOf } from "./egress-bind.ts";
import { writeEgressTrust } from "./egress-trust.ts";
import { collectTail } from "./git-output.ts";
import { messageOf } from "./message-of.ts";
import { createWorkerObjectStore } from "./object-store.ts";
import {
  installedUv,
  packageManagerVariables,
  placePackageDirectories,
  temporaryDirectory,
  uvConfiguration,
  writePackageManagerConfig,
} from "./package-managers.ts";
import { packPrepared } from "./prepared-files.ts";
import { imageInstaller } from "./tools/mise-installer.ts";
import {
  imageVersions,
  sessionTools,
  toolCommandsFile,
} from "./tools/session-tools.ts";
import { GitWorkspace, runGit } from "./workspace.ts";

/** Under the scheduler's own limit, so that what was printed is still told. */
const WITHIN_MS = 25 * 60_000;
/** A pipe a daemon still holds open is not read for longer than this. */
const PIPE_GRACE_MS = 1_000;
/** An API that restarts takes the outcome once it is back. */
const TOLD_WITHIN_MS = 2 * 60_000;

type Routes = typeof ENVIRONMENT_BUILD_ROUTES;

/**
 * Runs a repository's setup commands once, away from any session, and leaves
 * what they made where the next sessions start from. It has no session's
 * token: the one it is given reads this one repository until the first
 * command starts, and public packages.
 *
 * Throws for a failure of Werft's own. The scheduler reads exit 1 as one, and
 * says nothing of the repository.
 */
export async function prepareRepository(
  config: WorkerConfig,
  logger: Pick<WorkerLogger, "info" | "warn">,
): Promise<void> {
  const { cwd: root, home } = config.runtime;
  const nonce = config.bootstrapNonce;
  if (nonce === undefined) throw new Error("Started without a nonce");
  const warn = (message: string, fields: Record<string, unknown>) =>
    logger.warn(message, fields);
  const signal = AbortSignal.timeout(WITHIN_MS);

  async function call<Path extends keyof Routes>(
    path: Path,
    credential: string,
    body: Parameters<Routes[Path]["request"]["parse"]>[0],
  ): Promise<ReturnType<Routes[Path]["response"]["parse"]>> {
    const answer = await fetch(`${config.gatewayUrl}/internal/worker${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeouts.requestTimeoutMs),
    });
    if (!answer.ok) {
      throw new Error(`POST ${path} was answered ${answer.status}`, {
        cause: answer.status,
      });
    }
    return ENVIRONMENT_BUILD_ROUTES[path].response.parse(
      await answer.json(),
    ) as ReturnType<Routes[Path]["response"]["parse"]>;
  }

  const claim = await call("/environment-build/claim", nonce, {});
  const { token, egress_trace_id: traceId, repository } = claim;
  const bound = await createEgressBind({ proxy: egressProxyOf(process.env) })(
    traceId,
  );
  // Nobody could tell what the commands were refused.
  if (!bound.bound) throw new Error(`Not bound: ${bound.reason}`);

  const uv = uvConfiguration(home, await installedUv(process.env.PATH));
  const relay = new CredentialRelay(config.egressCredentialUrl, warn, (file) =>
    uv.downloaded(file),
  );
  await new GitWorkspace(
    root,
    [],
    relay.originFor,
    undefined,
    () => traceId,
  ).replace({
    descriptor: {
      repository: {
        id: repository.id,
        url: repository.url,
        branch: repository.branch,
        access: { kind: "egress_token", token },
      },
    },
    signal,
  });
  await checkedOutAt(root, repository.commit, signal);
  // Closed on the server: from here on the token reads no repository.
  await call("/environment-build/fetched", token, {});

  const scrubber = new SecretScrubber([nonce, token, traceId]);
  const log: string[] = [];
  const say = (text: string) => void log.push(scrubber.forLog(text));
  const finish = (outcome: Omit<EnvironmentBuildFinish, "arch" | "log">) => {
    const text = log.join("\n").slice(-ENVIRONMENT_LOG_MAX);
    return toldOnce(() =>
      call("/environment-build/finish", token, {
        ...outcome,
        arch: process.arch,
        log: text,
      }),
    );
  };

  const origin = relay.packagesOriginFor(token);
  await placePackageDirectories(home, root);
  await writePackageManagerConfig(home, origin);
  await uv.write(origin);
  const path = process.env.PATH ?? "";
  const tools = sessionTools({
    root,
    commandsFile: toolCommandsFile(home),
    installer: () => imageInstaller(home, root, origin),
    imageVersion: imageVersions(path, [home, root]),
    uvRuns: (version) => uv.runs(version),
    warn,
  });
  tools.turnStarts(({ note }) => {
    if (note !== null) say(note);
  });
  await tools.beforeCommand();

  // What the proxy reads each download inside of.
  const trust = await writeEgressTrust(
    home,
    { attempt_id: claim.object_key, egress_trust: claim.egress_trust },
    warn,
  );
  const environment = {
    ...claim.env,
    ...packageManagerVariables(home, origin),
    ...commandEnvironment(
      { home, tmpDir: temporaryDirectory(home), egressTraceId: traceId },
      process.env,
    ),
    ...trustVariables(trust ?? {}),
  };
  for (const [index, command] of claim.commands.entries()) {
    say(`$ ${command}`);
    const { code, said } = await run(command, {
      environment,
      home,
      root,
      signal,
    });
    if (said !== "") say(said);
    if (code === 0) continue;
    say(
      signal.aborted
        ? `Stopped after ${WITHIN_MS / 60_000} minutes`
        : `Exited with ${code ?? "a signal"}`,
    );
    return finish({ at: index + 1, exit_code: code });
  }

  const packed = await packPrepared({ root, home, signal }).catch(
    async (error: unknown) => {
      // Their size is the repository's own: no later try would fit either.
      say(`What the commands made could not be kept: ${messageOf(error)}`);
      await finish({});
      return null;
    },
  );
  if (packed === null) return;
  const { file, size } = packed;
  await createWorkerObjectStore(config.objectStore, () => token).putImmutable(
    claim.object_key,
    file,
  );
  await finish({ made: { sha256: file.sha256, size } });
  logger.info("worker.preparation.kept", { bytes: file.bytes, size });
}

/** Repeated while nobody answers. A refusal says it landed, or is over. */
async function toldOnce(tell: () => Promise<unknown>): Promise<void> {
  const until = performance.now() + TOLD_WITHIN_MS;
  for (;;) {
    try {
      await tell();
      return;
    } catch (error) {
      const status = error instanceof Error ? error.cause : null;
      if (typeof status === "number" && status < 500) return;
      if (performance.now() > until) throw error;
      await Bun.sleep(5_000);
    }
  }
}

/** The branch may have moved since the server read the commands. */
async function checkedOutAt(
  root: string,
  commit: string,
  signal: AbortSignal,
): Promise<void> {
  const { code, stderr } = await runGit(
    ["reset", "--quiet", "--hard", commit, "--"],
    {
      cwd: root,
      network: null,
      overrides: [],
      redact: (text: string) => text,
      signal,
    },
  );
  if (code !== 0) throw new Error(`git reset failed: ${stderr}`);
}

/** One command as the agent's shell would run it. */
async function run(
  command: string,
  of: {
    environment: Record<string, string>;
    home: string;
    root: string;
    signal: AbortSignal;
  },
): Promise<{ code: number | null; said: string }> {
  const file = toolCommandsFile(of.home);
  const child = Bun.spawn(
    [
      "bash",
      "-c",
      `exec 2>&1; [ -r "$1" ] && . "$1"; eval "$2"`,
      "bash",
      file,
      command,
    ],
    {
      cwd: of.root,
      // A group of its own, so that what it left running goes with it.
      detached: true,
      env: of.environment,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  const stop = () => killProcessGroup(child.pid);
  of.signal.addEventListener("abort", stop);
  try {
    const [said] = await Promise.all([
      collectTail(
        child.stdout,
        ENVIRONMENT_LOG_MAX,
        child.exited.then(() => Bun.sleep(PIPE_GRACE_MS)),
      ),
      child.exited,
    ]);
    return { code: child.exitCode, said: said.trimEnd() };
  } finally {
    of.signal.removeEventListener("abort", stop);
    stop();
  }
}
