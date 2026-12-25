import {
  createPostgresAgentPushedBranches,
  createPostgresPullRequestDrain,
  createPostgresSessionPushes,
  type Database,
  sessionPushLendRefusal,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createPullRequestDrain,
  createPushExecutor,
  createPushIntentRunner,
  createPushSender,
  createSessionPush,
  type SecretKey,
} from "@werft-ai/platform";
import { gitPushGrantKeyOf, routeGitPush } from "../api/egress/git-push.ts";
import { wireGitPusher } from "./github-api.ts";
import { gitleaksPushScanner } from "./gitleaks.ts";

type ExecutorDeps = Parameters<typeof createPushExecutor>[0];
type RunnerDeps = Parameters<typeof createPushIntentRunner>[0];
type SessionPushDeps = Parameters<typeof createSessionPush>[0];
type DrainDeps = Parameters<typeof createPullRequestDrain>[0];

/**
 * What takes a session's commits to GitHub, started: the loops of the
 * control-host's action-broker, and the session's own `git push`.
 */
export function wirePushes(
  deps: Pick<ExecutorDeps, "store" | "catalog" | "gate" | "bundles"> &
    Required<Pick<ExecutorDeps, "attributions">> &
    Pick<SessionPushDeps, "pushRequests"> &
    Pick<DrainDeps, "opener"> & {
      db: Database;
      logger: StructuredLogger;
      secretKey: SecretKey;
      intents: RunnerDeps["store"];
      createFromIntent: RunnerDeps["createFromIntent"];
      sessions: SessionPushDeps["store"];
      git: Omit<Parameters<typeof wireGitPusher>[0], "scanner">;
    },
) {
  const { db, logger, gate, attributions } = deps;
  const pusher = wireGitPusher({ ...deps.git, scanner: gitleaksPushScanner() });
  const branches = createPostgresAgentPushedBranches(db);
  const executor = createPushExecutor({ ...deps, pusher, branches }).start();
  // Makes push requests as the stored actor and approves nothing.
  const intentRunner = createPushIntentRunner({
    store: deps.intents,
    createFromIntent: deps.createFromIntent,
    logger,
  }).start();
  // A stage left from before a restart is still finished.
  const drain = createPullRequestDrain({
    store: createPostgresPullRequestDrain(db),
    opener: deps.opener,
    logger,
  }).start();
  const push = createSessionPush({
    store: deps.sessions,
    pushRequests: deps.pushRequests,
    lendRefusal: (attempt) => sessionPushLendRefusal(db, attempt),
    records: createPostgresSessionPushes(db),
    sender: createPushSender({ gate, pusher, attributions, branches, logger }),
    receiver: pusher,
    logger,
  });
  const grantKey = gitPushGrantKeyOf(deps.secretKey);
  return {
    grantKey,
    /** The authorizer's listener with a session's `git push` in front. */
    route: (rest: (request: Request) => Promise<Response>) =>
      routeGitPush({ push, grantKey, logger }, rest),
    loops: [
      { name: "push-executor", close: () => executor.stop() },
      { name: "push-intent-runner", close: () => intentRunner.stop() },
      { name: "pull-request-drain", close: () => drain.stop() },
    ],
  };
}
