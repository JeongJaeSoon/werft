import {
  markCutTurnRetrySince,
  markPostAuthorsSince,
  takeFreshDatabase,
} from "@werft-ai/db";
import {
  clearMentions,
  dropMentionsSince,
  markMentionsSince,
} from "@werft-ai/db/github-work";
import { createLogger } from "@werft-ai/observability";
import { UsageError } from "@werft-ai/platform";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";
import { kubeRequest } from "./kube-request.ts";

/**
 * Writes the time from which a cut-off turn that left no trace is run again
 * by itself: every control-host is then of a release that marks what a turn
 * lets out. Written over whatever was there, so running it again later only
 * narrows what is run again. Beside it, and only when none is written yet, the
 * times from which every Slack post a turn is given has its author kept, and
 * from which calls on GitHub become turns. `--before-older-release` undoes that
 * last one, with what is left of such calls, ahead of a rollback. With
 * `--after-rollout` (the chart's hook) they are written only once each named
 * Deployment has rolled out and the old Pods' grace has passed; a rollout not
 * over in time writes nothing and exits 0, and the command is run by hand
 * once it is. The first rollout on a database migrate found empty has no old
 * Pods, and waits no grace.
 */

const NAME = "cut-turn-retry-since";

export const USAGE = `Usage: bun run apps/control-host/src/cli/cut-turn-retry-since.ts [--before-older-release | --after-older-release] [--after-rollout --namespace <namespace> --deployment <name>... --wait-seconds <n> --grace-seconds <n>]
  Writes now as the time from which a cut-off turn that left no trace of reaching outside is run
  again by itself. Run it once every control-host runs this release or later. Running it again
  moves the time to then. Until it is written, no cut-off turn is run again by itself.
  Also writes the time from which the authors of the Slack posts a turn is given are kept, which
  stays as first written, and lets calls on GitHub start work. Until it is run once, such calls
  wait; one that waits a day is told to call again.
  --before-older-release
                    writes nothing. Run it before going back to a release that takes no calls on
                    GitHub: calls start no work from then on, those in line are taken out, and what
                    their work waits for is ended. Run it again until sessions_at_work is empty.
  --after-older-release
                    writes that second time again too: for an installation that went back to a
                    release that kept no authors and was upgraded again.
  --after-rollout   first waits until each --deployment has rolled out (every replica updated and
                    available), checking again for --wait-seconds, then waits --grace-seconds for
                    the old Pods to end, unless this is the first rollout on a new database. A
                    rollout not over in time writes nothing and exits 0.
Environment: DATABASE_URL (required); with --after-rollout, the Pod's ServiceAccount or KUBECONFIG
Output: one line of JSON on stdout.
Exit codes: 0 written, or not written as the rollout was not over in time; 1 unexpected error; 2 usage`;

const EXIT = { usage: 2, unexpected: 1 };
const CHECK_INTERVAL_MS = 5_000;

type Rollout = {
  namespace: string;
  deployments: string[];
  waitMs: number;
  graceMs: number;
};

type Command =
  | "before_older_release"
  | { rollout: Rollout | null; afterOlderRelease: boolean };

/** For a call that was being begun as they were stopped to have its turn. */
const BEGUN_BY_MS = 30_000;

function seconds(value: string | undefined, option: string): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new UsageError(withUsage(USAGE, `${option} takes whole seconds`));
  }
  return Number(value) * 1_000;
}

export function parseCutTurnRetrySince(argv: string[]): Command {
  const { values } = readArgs(
    argv,
    {
      "before-older-release": { type: "boolean" },
      "after-older-release": { type: "boolean" },
      "after-rollout": { type: "boolean" },
      namespace: { type: "string" },
      deployment: { type: "string", multiple: true },
      "wait-seconds": { type: "string" },
      "grace-seconds": { type: "string" },
    },
    () => new UsageError(withUsage(USAGE, UNREADABLE_ARGS)),
    { positionals: false },
  );
  if (values["before-older-release"]) {
    if (Object.keys(values).length > 1) {
      throw new UsageError(
        withUsage(USAGE, "--before-older-release takes no other option"),
      );
    }
    return "before_older_release";
  }
  const afterOlderRelease = values["after-older-release"] === true;
  const rolloutOptions = [
    values.namespace,
    values.deployment,
    values["wait-seconds"],
    values["grace-seconds"],
  ];
  if (!values["after-rollout"]) {
    if (rolloutOptions.some((value) => value !== undefined)) {
      throw new UsageError(
        withUsage(USAGE, "those options are for --after-rollout"),
      );
    }
    return { rollout: null, afterOlderRelease };
  }
  const deployments = values.deployment ?? [];
  if (!values.namespace || deployments.length === 0) {
    throw new UsageError(
      withUsage(
        USAGE,
        "--after-rollout needs --namespace and at least one --deployment",
      ),
    );
  }
  return {
    afterOlderRelease,
    rollout: {
      namespace: values.namespace,
      deployments,
      waitMs: seconds(values["wait-seconds"], "--wait-seconds"),
      graceMs: seconds(values["grace-seconds"], "--grace-seconds"),
    },
  };
}

/** What is read of a Deployment; a field the API server left out is absent. */
export type DeploymentRead = {
  metadata?: { generation?: number };
  spec?: { replicas?: number };
  status?: {
    observedGeneration?: number;
    replicas?: number;
    updatedReplicas?: number;
    availableReplicas?: number;
  };
};

/**
 * Rolled out: the controller has seen the newest spec, and every replica it
 * wants is updated and available with none of an older one left.
 */
export function rolledOut(deployment: DeploymentRead): boolean {
  const generation = deployment.metadata?.generation;
  const observed = deployment.status?.observedGeneration;
  if (generation === undefined || observed === undefined) return false;
  // The API server's default when a spec names no count.
  const wanted = deployment.spec?.replicas ?? 1;
  const status = deployment.status ?? {};
  return (
    observed >= generation &&
    (status.updatedReplicas ?? 0) === wanted &&
    (status.replicas ?? 0) === wanted &&
    (status.availableReplicas ?? 0) === wanted
  );
}

/**
 * Waits until every Deployment has rolled out, checking again for `waitMs`,
 * then for `graceMs` unless `firstRollout` says no older Pod can be there.
 * Pending: those not rolled out, or not read, at the last check.
 */
export async function awaitRollout(deps: {
  rollout: Rollout;
  firstRollout?: () => Promise<boolean>;
  read: (name: string) => Promise<DeploymentRead | null>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  intervalMs?: number;
}): Promise<{ done: true } | { done: false; pending: string[] }> {
  const { rollout } = deps;
  const until = deps.now() + rollout.waitMs;
  for (;;) {
    const pending: string[] = [];
    for (const name of rollout.deployments) {
      const read = await deps.read(name).catch(() => null);
      if (read === null || !rolledOut(read)) pending.push(name);
    }
    if (pending.length === 0) break;
    if (deps.now() >= until) return { done: false, pending };
    await deps.sleep(deps.intervalMs ?? CHECK_INTERVAL_MS);
  }
  if (!(await deps.firstRollout?.())) await deps.sleep(rollout.graceMs);
  return { done: true };
}

/** Whether no older Pod served this database; one that does not answer says no. */
async function firstRollout(io: DatabaseCommandIo): Promise<boolean> {
  const url = io.env.DATABASE_URL;
  if (!url) return false;
  try {
    const { db, close } = await io.openDatabase(url);
    try {
      return await takeFreshDatabase(db);
    } finally {
      await close();
    }
  } catch {
    return false;
  }
}

type Io = DatabaseCommandIo & {
  readDeployment: (
    namespace: string,
    name: string,
  ) => Promise<DeploymentRead | null>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  warn: (message: string, fields: Record<string, unknown>) => void;
};

export async function cutTurnRetrySinceMain(
  argv: string[],
  io: Io,
): Promise<number> {
  let command: Command;
  try {
    command = parseCutTurnRetrySince(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${NAME}: ${error.message}`);
      return EXIT.usage;
    }
    throw error;
  }
  if (command === "before_older_release") {
    return runDatabaseCommand([], io, {
      name: NAME,
      exit: EXIT,
      parse: () => null,
      run: async (_command, db) => {
        if (await dropMentionsSince(db)) await io.sleep(BEGUN_BY_MS);
        const left = await clearMentions(db);
        return {
          exit: 0,
          line: {
            github_mentions_since: null,
            turns_withdrawn: left.turnsWithdrawn,
            waits_ended: left.waitsEnded,
            sessions_at_work: left.sessionsAtWork,
          },
        };
      },
    });
  }
  const { rollout, afterOlderRelease } = command;
  if (rollout !== null) {
    const waited = await awaitRollout({
      rollout,
      firstRollout: () => firstRollout(io),
      read: (name) => io.readDeployment(rollout.namespace, name),
      sleep: io.sleep,
      now: io.now,
    });
    if (!waited.done) {
      io.warn(
        "Cut-off turns are not run again by themselves yet: the rollout was not over in time, so no time was written; run cut-turn-retry-since once it is",
        { namespace: rollout.namespace, pending: waited.pending },
      );
      io.out(
        JSON.stringify({
          cut_turn_retry_since: null,
          post_authors_since: null,
          github_mentions_since: null,
          pending: waited.pending,
        }),
      );
      return 0;
    }
  }
  return runDatabaseCommand([], io, {
    name: NAME,
    exit: EXIT,
    parse: () => null,
    run: async (_command, db) => ({
      exit: 0,
      line: {
        cut_turn_retry_since: await markCutTurnRetrySince(db),
        post_authors_since: await markPostAuthorsSince(db, afterOlderRelease),
        github_mentions_since: await markMentionsSince(db),
      },
    }),
  });
}

if (import.meta.main) {
  const logger = createLogger();
  await runIoCommand(NAME, cutTurnRetrySinceMain, {
    async readDeployment(namespace: string, name: string) {
      try {
        const response = await kubeRequest({
          method: "GET",
          path: `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}`,
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as DeploymentRead;
      } catch (error) {
        logger.warn("A Deployment could not be read", {
          name,
          error,
        });
        return null;
      }
    },
    sleep: (ms: number) => Bun.sleep(ms),
    now: () => performance.now(),
    warn: (message: string, fields: Record<string, unknown>) =>
      logger.warn(message, fields),
  });
}
