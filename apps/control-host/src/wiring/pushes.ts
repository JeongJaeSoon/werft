import {
  createPostgresAgentPushedBranches,
  createPostgresPushLooks,
  createPostgresPushTargets,
  createPostgresRetiredPushes,
  createPostgresSessionOutcomes,
  createPostgresSessionPushes,
  type Database,
  sessionPushLendRefusal,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type CompanyMasking,
  createPushLooks,
  createPushSender,
  createRetiredPushes,
  createSessionPush,
  createSessionPushPolicy,
  createWrittenTextCheck,
  type SecretBox,
} from "@werft-ai/platform";
import { gitPushGrantKeyOf, routeGitPush } from "../api/egress/git-push.ts";
import { wireGitPusher } from "./github-api.ts";
import { pushSpaceFromEnv } from "./push-space.ts";
import { pushSecretScanner, textSecretScanner } from "./secret-scan.ts";
import { companyPushScanner } from "./secret-scan-company.ts";

/** The check of the text a tool call or the API writes on GitHub. */
export const wireWrittenTextCheck = (
  logger: StructuredLogger,
  rulesOf: CompanyMasking["rulesOf"],
) =>
  createWrittenTextCheck({
    scanner: companyPushScanner(textSecretScanner(), rulesOf, "text"),
    logger,
  });

type SenderDeps = Parameters<typeof createPushSender>[0];
type PolicyDeps = Parameters<typeof createSessionPushPolicy>[0];

/**
 * What takes a session's commits to GitHub: the session's own `git push`,
 * and the end of what an earlier version had left to push.
 */
export function wirePushes(
  deps: Pick<SenderDeps, "gate"> &
    Required<Pick<PolicyDeps, "catalog" | "installations">> & {
      db: Database;
      logger: StructuredLogger;
      rulesOf: CompanyMasking["rulesOf"];
      secretKey: SecretBox;
      sessions: Parameters<typeof createSessionPush>[0]["store"];
      tools: Parameters<typeof createSessionPush>[0]["tools"];
      git: Omit<Parameters<typeof wireGitPusher>[0], "roomOf" | "scanner">;
    },
) {
  const { db, logger, gate } = deps;
  const space = pushSpaceFromEnv(process.env);
  const pusher = wireGitPusher({
    ...deps.git,
    roomOf: space.roomOf,
    scanner: companyPushScanner(pushSecretScanner(), deps.rulesOf, "push"),
  });
  const branches = createPostgresAgentPushedBranches(db);
  const targets = createPostgresPushTargets(db);
  const records = createPostgresSessionPushes(db);
  const push = createSessionPush({
    store: deps.sessions,
    tools: deps.tools,
    policy: (authorization: AuthorizationPolicy) =>
      createSessionPushPolicy({
        authorization,
        targets,
        catalog: deps.catalog,
        installations: deps.installations,
      }),
    lendRefusal: (attempt) => sessionPushLendRefusal(db, attempt),
    records,
    sender: createPushSender({ gate, pusher, branches, logger }),
    receiver: pusher,
    logger,
    ...space,
  });
  const retired = createRetiredPushes({
    store: createPostgresRetiredPushes(db),
    gate,
    logger,
  }).start();
  const looks = createPostgresPushLooks(db);
  const looking = createPushLooks({
    store: looks,
    gate,
    quota: createPostgresSessionOutcomes(db),
    logger,
  }).start();
  const grantKey = gitPushGrantKeyOf(deps.secretKey);
  return {
    grantKey,
    records,
    looks,
    /** The authorizer's listener with a session's `git push` in front. */
    route: (rest: (request: Request) => Promise<Response>) =>
      routeGitPush({ push, grantKey, logger }, rest),
    loops: [
      { name: "retired-pushes", close: () => retired.stop() },
      { name: "push-looks", close: () => looking.stop() },
    ],
  };
}
