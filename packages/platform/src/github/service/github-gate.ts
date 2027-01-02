import {
  GITHUB_AGENT_REF_PREFIX,
  GITHUB_FEATURES_NONE,
  type GitHubPurpose,
  type GitHubRefusal,
  githubAllowedBy,
  githubEffectiveFeatures,
  githubPermissionsFor,
  githubPolicyReceiptFields,
  newSessionGitHubPolicy,
  pushDecisionOf,
} from "@werft-ai/contracts";
import {
  catalogRepoRef,
  ForgeCredentialError,
  type GitCredential,
  isGitHubCom,
  type RepoRef,
  RepositoryReplacedError,
  repoKeyOf,
  repoRefOf,
} from "../../action/ports/forge.ts";
import {
  GITHUB_API_BASE,
  githubApiAddress,
  repositoryInCeiling,
  type SessionCatalog,
  usableRepositories,
} from "../../catalog/index.ts";
import {
  additionalContextOf,
  additionalRepositoriesOf,
  additionalRepositoryAllowed,
  ownRepositoryRevoked,
} from "../../sessions/index.ts";
import {
  CONVERSATION_CI_READ_KINDS,
  CONVERSATION_READ_PERMISSIONS,
  DEPENDABOT_ALERTS_READ_PERMISSIONS,
  type GitHubAgentContext,
  type GitHubAgentContextReader,
  GitHubCallError,
  type GitHubConfigRead,
  type GitHubConfigReadGate,
  type GitHubConnections,
  type GitHubConversationReadGate,
  type GitHubDependabotAlertsReadGate,
  type GitHubEnvironmentReadGate,
  type GitHubGate,
  GitHubGateError,
  type GitHubGateReceipt,
  type GitHubGateStore,
  type GitHubGrant,
  type GitHubLockfileReadGate,
  type GitHubMentionGate,
  GitHubPermissionError,
  type GitHubPermissions,
  type GitHubPullRequestChecksReadGate,
  type GitHubReleaseRead,
  type GitHubReleaseReadGate,
  type GitHubSessionContext,
  type GitHubSessionGrant,
  GitHubUnavailableError,
  type GitHubWork,
  githubRefusalMessage,
  LOCKFILE_READ_PERMISSIONS,
  MENTION_PERMISSIONS,
  type PrivateRepositories,
  PULL_REQUEST_CHECKS_READ_PERMISSIONS,
  RELEASE_INSTRUCTIONS_PERMISSIONS,
} from "../ports/github-gate.ts";
import {
  createGitHubConnectionResolver,
  type GitHubConnectionResolver,
} from "./github-connection-resolver.ts";
import {
  baseAsked,
  type Mention,
  mergeAsked,
  onlyItsOwn,
} from "./late-merge.ts";
import {
  knownVisibility,
  privateRepositoriesOf,
} from "./private-repositories.ts";

/**
 * How long a run may wait to be sent: its branch is held for a minute, and
 * the request itself may take 15 seconds of that.
 */
const RUN_SENT_WITHIN_MS = 30_000;

const GITHUB_COM_API = { host: new URL(GITHUB_API_BASE).host, port: 443 };

/** With more a session may still attach, none is asked about: not every one is known to be private. */
const TO_ATTACH_ASKED = 20;

/** How soon an App given the issues permission meanwhile is noticed. */
const ISSUES_ASKED_AGAIN_MS = 10 * 60_000;

const ANOTHER_REPOSITORY_PURPOSES: ReadonlySet<GitHubPurpose> = new Set([
  "clone",
  "push",
  "pull_request",
  "pull_request_read",
  "outcome_refresh",
  "actions_read",
]);

/** The reads a model may point at a repository by its `owner/name`. */
const NAMED_READ_PURPOSES: ReadonlySet<GitHubPurpose> = new Set([
  "actions_read",
  "pull_request_read",
]);

const NEEDS_SESSION_REPOSITORY_PURPOSES: ReadonlySet<GitHubPurpose> = new Set([
  "actions_read",
  "dispatch",
  "rerun",
  "review",
]);

/**
 * Why nothing of the session is written to GitHub now, whoever asks. An
 * owner's own close of a pull request goes through after an owner's end.
 */
const writeStopOf = (
  context: GitHubSessionContext,
  { adminClose, purpose }: GitHubWork,
): GitHubRefusal | null =>
  context.agent?.deleted
    ? "agent_deleted"
    : context.sourceDeleted ||
        context.writesStopped ||
        (context.adminEnded &&
          !(adminClose === true && purpose === "pull_request"))
      ? "session_stopped"
      : null;

/**
 * Whether the work is a merge or a close asked for in a comment on GitHub,
 * which is judged by who wrote it. An owner's own close is theirs.
 */
const mentionAsks = ({
  purpose,
  pullRequestUrl,
  closesOther,
  adminClose,
}: GitHubWork): boolean =>
  adminClose !== true &&
  (purpose === "merge" || pullRequestUrl !== undefined || closesOther === true);

/**
 * The one place a GitHub credential is issued: a session's work, a new
 * release's instructions, repository config and an agent's conversation read.
 * Every grant reads the session, its release and agent again, so a switch
 * turned off or a ceiling lowered refuses the next piece of work even when
 * the connection still caches a token for it.
 */
export function createGitHubGate(deps: {
  store: GitHubGateStore;
  catalog: SessionCatalog;
  connections: GitHubConnections;
  resolver?: GitHubConnectionResolver;
  /** Absent: every conversation read is unavailable. */
  agents?: GitHubAgentContextReader;
  /** For how long what GitHub said of a repository's visibility stands. */
  now?: () => number;
}): GitHubGate &
  GitHubReleaseReadGate &
  GitHubConversationReadGate &
  GitHubConfigReadGate &
  GitHubEnvironmentReadGate &
  GitHubLockfileReadGate &
  GitHubPullRequestChecksReadGate &
  GitHubDependabotAlertsReadGate &
  GitHubMentionGate {
  const { store, catalog, connections } = deps;
  const resolver =
    deps.resolver ??
    createGitHubConnectionResolver({ connections, pins: null });
  /** Installations that may not read issues, each until it is asked again. */
  const withoutIssues = new Map<string, number>();
  const isPrivate = knownVisibility(deps.now);

  const refuse = (reason: GitHubRefusal): never => {
    throw new GitHubGateError(reason, null);
  };
  async function contentsRead(
    read: GitHubReleaseRead | GitHubConfigRead,
    purpose:
      | "release_instructions"
      | "config_read"
      | "environment_read"
      | "lockfile_read"
      | "pull_request_checks_read"
      | "dependabot_alerts_read"
      | "visibility_read"
      | "mention",
    permissions = RELEASE_INSTRUCTIONS_PERMISSIONS,
  ) {
    const release = "ownerId" in read;
    const ownerId = release ? read.ownerId : read.workspaceId;
    const entry = Object.hasOwn(catalog.repositories, read.repositoryId)
      ? catalog.repositories[read.repositoryId]
      : undefined;
    const repo = entry === undefined ? null : catalogRepoRef(entry);
    if (repo === null) return null;
    const choice = await resolver.resolve(read.repositoryId, "author", repo, {
      pin: false,
    });
    if (choice.kind === "none") return null;
    const ofAlerts = purpose === "dependabot_alerts_read";
    if (choice.kind !== "connection") {
      if (
        ofAlerts &&
        choice.kind === "unreachable" &&
        choice.pinState === "none_unreachable"
      ) {
        return null;
      }
      throw new GitHubUnavailableError(`No author App to read: ${choice.kind}`);
    }
    const { connection, connectionId } = choice;
    if (ofAlerts) {
      // Most Apps were made without it: asking for the token instead would
      // log a refusal of each repository every day.
      const granted = await connection.grantedPermissions?.(repo);
      if (granted === null) return null;
      if (granted?.vulnerability_alerts === undefined) {
        throw new GitHubPermissionError(
          "The installation does not grant reading Dependabot alerts",
        );
      }
    }
    const issued = await connection.credential(repo, permissions, purpose);
    if (issued.fresh) {
      await store.recordReceipt({
        ownerId,
        sessionId: null,
        workspaceId: ownerId,
        actor: release ? read.actor : null,
        operation: "mint_github_token",
        status: "succeeded",
        result: {
          ...(release ? { agent_id: read.agentId } : {}),
          repository_id: read.repositoryId,
          purpose,
          role: "author",
          connection_id: connectionId,
          ...(choice.pinnedBy === null ? {} : { pinned_by: choice.pinnedBy }),
          app_id: connection.appId,
          permissions,
          expires_at: issued.credential.expiresAt?.toISOString() ?? null,
        },
        error: null,
      });
    }
    return {
      repo,
      api: connection.api(repo, issued.credential),
      connection,
      connectionId,
      issued,
    };
  }

  type AgentSettings = Exclude<
    ReturnType<typeof newSessionGitHubPolicy>["settings"],
    "invalid"
  >;
  // What an agent's conversation read is judged on, read now: its switch and
  // its settings as a session started now would run under them.
  async function conversationPolicy(read: {
    workspaceId: string;
    agentId: string;
  }) {
    if (deps.agents === undefined) {
      throw new GitHubUnavailableError("Conversation reads are not wired");
    }
    const agent = await deps.agents.agentContext(
      read.workspaceId,
      read.agentId,
    );
    if (agent === null) {
      throw new GitHubUnavailableError("The agent was not found");
    }
    if (!agent.githubEnabled) return refuse("github_disabled");
    const policy = newSessionGitHubPolicy(agent.settings, agent.releasePin);
    const { settings } = policy;
    if (settings === "invalid") return refuse("github_settings_unsupported");
    return { agent, policy, settings };
  }
  // The catalog repository an agent's turn may read, or undefined. No
  // settings and no pin list nothing; there is no session repository to fall
  // back on.
  const readableEntry = (
    agent: GitHubAgentContext,
    settings: AgentSettings,
    repositoryId: string,
  ) =>
    settings?.repositories.includes(repositoryId) === true &&
    Object.hasOwn(catalog.repositories, repositoryId) &&
    repositoryInCeiling(catalog, agent.repositoryCeiling, repositoryId)
      ? catalog.repositories[repositoryId]
      : undefined;
  // Why an agent's turn reads no CI, as a session's `actions_read` is judged.
  const ciReadOff = (
    agent: GitHubAgentContext,
    settings: NonNullable<AgentSettings>,
  ): GitHubRefusal | null =>
    !settings.features.workflows
      ? "feature_off"
      : !githubEffectiveFeatures(settings.features, agent.ceiling).workflows
        ? "over_workspace_ceiling"
        : null;
  // Its own first, unless the catalog no longer has it as it was pinned.
  const sessionRepositoryIds = (context: GitHubSessionContext): string[] => {
    const own = context.repositoryId;
    const others = additionalRepositoriesOf(
      catalog,
      additionalContextOf(context),
    ).map(({ id }) => id);
    return own !== null &&
      !ownRepositoryRevoked(catalog, context) &&
      Object.hasOwn(catalog.repositories, own) &&
      catalog.repositories[own]?.url === context.repository?.url
      ? [own, ...others]
      : others;
  };

  const gate: ReturnType<typeof createGitHubGate> = {
    async grant(work: GitHubWork): Promise<GitHubGrant | null> {
      const context = await store.context(work.sessionId);
      if (context === null) {
        throw new GitHubUnavailableError("The session was not found");
      }
      const operation: GitHubGateReceipt["operation"] =
        work.purpose === "dispatch"
          ? "dispatch_workflow"
          : work.purpose === "rerun"
            ? "rerun_workflow"
            : work.purpose === "review"
              ? "review_pull_request"
              : work.purpose === "merge"
                ? "merge_pull_request"
                : "mint_github_token";
      const named =
        work.repositoryName === undefined
          ? undefined
          : NAMED_READ_PURPOSES.has(work.purpose)
            ? namedReadRepositoryOf(catalog, context, work.repositoryName)
            : null;
      const requested = named ?? work.repositoryId;
      const own = requested === undefined || requested === context.repositoryId;
      const repositoryId = own ? context.repositoryId : (requested ?? null);
      const policyFields = githubPolicyReceiptFields(
        context.policy,
        context.ceilingRevision,
      );
      const fields: Record<string, unknown> = {
        session_id: context.sessionId,
        agent_id: context.agent?.id ?? null,
        agent_release_id: context.release?.id ?? null,
        ...policyFields,
        repository_id: repositoryId,
        purpose: work.purpose,
        ...(work.workflow === undefined
          ? {}
          : { workflow: work.workflow.file, ref: work.workflow.ref }),
        ...(work.runId === undefined ? {} : { run_id: work.runId }),
        ...(work.pullRequestUrl === undefined
          ? {}
          : { pull_request_url: work.pullRequestUrl }),
        ...(work.repositoryName === undefined
          ? {}
          : { repository: work.repositoryName }),
        ...(work.review === undefined
          ? {}
          : {
              number: work.review.number,
              commit_id: work.review.commitId,
              event: work.review.event,
            }),
      };
      const receipt = (
        status: GitHubGateReceipt["status"],
        result: Record<string, unknown>,
        refusal: GitHubRefusal | null,
        as: GitHubGateReceipt["operation"],
      ) =>
        store.recordReceipt({
          ownerId: context.ownerId,
          sessionId: context.sessionId,
          actor:
            work.actor !== undefined
              ? work.actor
              : context.startedBy === null
                ? null
                : {
                    principal: { kind: "user", id: context.startedBy },
                    actor_user_id: context.startedBy,
                    agent_id: null,
                  },
          requestId: work.requestId ?? null,
          operation: as,
          status,
          result: { ...fields, ...result },
          error:
            refusal === null
              ? null
              : {
                  code: "GITHUB_REFUSED",
                  message: githubRefusalMessage(refusal),
                },
        });
      const refuse = async (
        reason: GitHubRefusal,
        extra: Record<string, unknown> = {},
        judged: GitHubSessionContext | null = context,
      ): Promise<never> => {
        const doneWithout =
          work.optional === true &&
          (reason === "feature_off" || reason === "over_workspace_ceiling");
        const receiptId = doneWithout
          ? null
          : await receipt(
              "failed",
              { reason_code: reason, ...extra },
              reason,
              operation,
            );
        const { off_in: offIn } = extra;
        throw new GitHubGateError(
          reason,
          receiptId,
          offIn === "agent" || offIn === "ceiling" || offIn === "both"
            ? offIn
            : undefined,
          reason === "session_stopped" && judged?.emergencyStopped === true,
        );
      };

      // First, and by what the purpose asks GitHub for: every write of a
      // session passes here, one approved before the deletion too.
      const writes = Object.values(
        githubPermissionsFor(work.purpose, GITHUB_FEATURES_NONE).permissions,
      ).includes("write");
      if (writes) {
        const stopped = writeStopOf(context, work);
        if (stopped !== null) return await refuse(stopped);
      }
      if (context.mention?.permitted === false && mentionAsks(work)) {
        return await refuse("mention_not_permitted");
      }
      if (work.purpose === "merge" && context.mention !== undefined) {
        const { mention } = context;
        if (mergeAsked(mention.late, work, repositoryId) === "refused") {
          return await refuse("mention_late");
        }
        if (baseAsked(mention, work, repositoryId) === null) {
          return await refuse("mention_base_changed");
        }
      }
      if (named === null) return await refuse("repository_not_allowed");
      if (repositoryId === null) {
        return await refuse(
          NEEDS_SESSION_REPOSITORY_PURPOSES.has(work.purpose)
            ? "workflow_review_need_session_repository"
            : "repository_none",
        );
      }
      // Reading a pull request the platform recorded is not the agent's work:
      // no switch, scope, feature or ceiling applies.
      const platformRead = work.purpose === "outcome_refresh";
      const listed = Object.hasOwn(catalog.repositories, repositoryId)
        ? catalog.repositories[repositoryId]
        : undefined;
      // Another repository is fetched, pushed to, given pull requests and has
      // its CI read; running its workflows and reviews stay with the
      // session's own. A merge there needs both switches on, judged switches
      // first, then the repository lists.
      const attachedMerge = !own && work.purpose === "merge";
      if (attachedMerge) {
        // Before the switches, as for the session's own repository and the
        // MCP server; and the lists below drop every repository of an agent
        // with GitHub off, which is not a repository outside them.
        if (context.agent !== null && !context.agent.githubEnabled) {
          return await refuse("github_disabled");
        }
        if (context.policy.settings === "invalid") {
          return await refuse("github_settings_unsupported");
        }
        const offIn = mergeOffIn(context);
        if (offIn !== null) return await refuse("merge_off", { off_in: offIn });
      }
      if (
        !own &&
        !attachedMerge &&
        !ANOTHER_REPOSITORY_PURPOSES.has(work.purpose)
      ) {
        return await refuse("repository_not_allowed");
      }
      if (work.purpose === "push") {
        if (context.pushStopped) return await refuse("session_stopped");
        if (context.policy.settings === "invalid") {
          return await refuse("github_settings_unsupported");
        }
        if (pushDecisionOf(context.policy) === "deny") {
          return await refuse("repository_not_allowed");
        }
      }
      let entry: SessionCatalog["repositories"][string];
      if (own) {
        if (
          listed === undefined ||
          context.repository === null ||
          listed.url !== context.repository.url ||
          listed.branch !== context.repository.branch
        ) {
          throw new GitHubUnavailableError("The session's repository moved");
        }
        entry = listed;
      } else if (platformRead) {
        if (listed === undefined) {
          throw new GitHubUnavailableError("The repository left the catalog");
        }
        entry = listed;
      } else {
        if (context.policy.settings === "invalid") {
          return await refuse("github_settings_unsupported");
        }
        const allowed = additionalRepositoryAllowed(
          catalog,
          additionalContextOf(context),
          repositoryId,
        );
        if (allowed === null) return await refuse("repository_not_allowed");
        entry = allowed;
      }
      const { policy } = context;
      const settings = policy.settings;
      // Before any credential path: these limits hold on every host.
      if (!platformRead) {
        if (settings === "invalid") {
          return await refuse("github_settings_unsupported");
        }
        if (
          policy.source === "agent" &&
          !settings?.repositories.includes(repositoryId)
        ) {
          return await refuse("repository_not_allowed");
        }
        if (
          !repositoryInCeiling(catalog, context.repositoryCeiling, repositoryId)
        ) {
          return await refuse("repository_not_allowed");
        }
      }
      const source = connections(repositoryId, "author");
      // Console connections are all on github.com.
      const author = source?.kind === "fixed" ? source.connection : null;
      if (settings === "invalid") {
        return await refuse("github_settings_unsupported");
      }
      if (!platformRead) {
        if (context.agent !== null && !context.agent.githubEnabled) {
          return await refuse("github_disabled");
        }
        if (
          settings !== null &&
          !settings.repositories.includes(repositoryId)
        ) {
          return await refuse("repository_not_allowed");
        }
        // A release without a pin has no list of its own, but a person's
        // saved list still takes repositories away from it.
        if (
          policy.currentRepositories !== null &&
          !policy.currentRepositories.includes(repositoryId)
        ) {
          return await refuse("repository_not_allowed");
        }
      }
      const features = githubEffectiveFeatures(
        settings?.features ?? GITHUB_FEATURES_NONE,
        context.ceiling,
      );
      const needs = githubPermissionsFor(work.purpose, features);
      if (!platformRead && needs.ceilingFeature !== undefined) {
        const offIn = mergeOffIn(context);
        if (offIn !== null) return await refuse("merge_off", { off_in: offIn });
      }
      if (!platformRead && needs.feature !== null) {
        if (settings === null || !settings.features[needs.feature]) {
          // Running a workflow directly and approving a review each have
          // their own switch and code, never a person's approval: the token
          // is not asked for.
          return await refuse(
            needs.feature === "actions"
              ? "actions_off"
              : needs.feature === "review"
                ? "review_off"
                : "feature_off",
          );
        }
        if (!features[needs.feature]) {
          return await refuse("over_workspace_ceiling");
        }
        // Reading CI is the same on an Enterprise Server.
        if (
          author !== null &&
          !author.githubCom &&
          needs.feature !== "workflows"
        ) {
          return await refuse("github_host_unsupported");
        }
      }
      // A close of the session's own, in whichever repository.
      if (work.pullRequestUrl !== undefined) {
        const recorded = await store.ownPullRequest(
          context.sessionId,
          work.pullRequestUrl,
        );
        if (
          recorded?.opened !== true ||
          recorded.repositoryId !== repositoryId
        ) {
          return await refuse("not_own_pull_request");
        }
      }

      let branchToRun: string | null = null;
      let allowedBy: GitHubGrant["allowedBy"] = null;
      if (work.purpose === "dispatch" || work.purpose === "rerun") {
        let target = work.workflow;
        if (work.purpose === "rerun") {
          const recorded =
            work.runId === undefined
              ? null
              : await store.findDispatch(repositoryId, work.runId);
          if (recorded === null) return await refuse("run_ref_unprovable");
          target = { file: recorded.workflow, ref: recorded.ref };
          fields.workflow = recorded.workflow;
          fields.ref = recorded.ref;
        }
        if (target === undefined) return await refuse("workflow_not_allowed");
        if (target.ref.startsWith(GITHUB_AGENT_REF_PREFIX)) {
          return await refuse("agent_ref_refused");
        }
        allowedBy = githubAllowedBy(
          settings === null ? [] : settings.actions_allow,
          target.file,
          target.ref,
          entry.branch,
        );
        if (allowedBy === null) return await refuse("workflow_not_allowed");
        // Globs and default-branch meanings cannot be intersected, so the
        // list the session started with must allow the run as well.
        if (
          policy.startActionsAllow !== null &&
          githubAllowedBy(
            policy.startActionsAllow,
            target.file,
            target.ref,
            entry.branch,
          ) === null
        ) {
          return await refuse("workflow_not_allowed");
        }
        fields.allowed_by = allowedBy;
        branchToRun = target.ref;
      }

      const repo = catalogRepoRef(entry);
      if (repo === null) {
        throw new GitHubUnavailableError("The repository URL names no repo");
      }
      const choice = await resolver.resolve(repositoryId, needs.role, repo, {
        pin: true,
        ...(needs.role === "author" ? { source } : {}),
      });
      if (choice.kind === "none") {
        if (needs.role === "reviewer") return await refuse("no_reviewer_app");
        throw new GitHubUnavailableError(
          "The repository's GitHub App is not registered",
        );
      }
      if (choice.kind === "refused") {
        return await refuse(
          choice.reason,
          choice.reason === "ambiguous_app"
            ? {
                role: needs.role,
                candidate_connection_ids: choice.candidateConnectionIds,
              }
            : { role: needs.role },
        );
      }
      if (choice.kind === "unreachable") {
        const receiptId = await receipt(
          "failed",
          {
            role: needs.role,
            connection_id: choice.connectionId,
            pin_state: choice.pinState,
          },
          null,
          operation,
        );
        const message =
          choice.pinState === "lookup_failed"
            ? "GitHub could not say which App reaches the repository"
            : "No GitHub App connection reaches the repository";
        // The author's work keeps the not-installed answer it had with one
        // App (forge_failed, push_failed); a review has its own.
        if (work.purpose !== "review") {
          throw new ForgeCredentialError(
            message,
            receiptId,
            choice.retryable,
            choice.pinState === "none_unreachable",
          );
        }
        throw new GitHubUnavailableError(message, receiptId);
      }
      const { connection, connectionId } = choice;
      let gitCredential: GitCredential;
      let fresh: boolean;
      let workflowsUngranted = false;
      try {
        try {
          ({ credential: gitCredential, fresh } = await connection.credential(
            repo,
            needs.permissions,
            "session",
          ));
        } catch (error) {
          // An installation that has not granted Workflows still pushes what
          // changes no workflow file; GitHub refuses the one that does
          // (workflows_permission_missing). Judged on what the installation
          // grants, not on the refusal alone.
          if (
            !(error instanceof GitHubPermissionError) ||
            work.purpose !== "push" ||
            needs.permissions.workflows === undefined ||
            connection.grantedPermissions === undefined
          ) {
            throw error;
          }
          // Not installed there, another installation, or GitHub not
          // answering: nothing shows Workflows is missing, so the refusal stands.
          const granted = await connection
            .grantedPermissions(repo)
            .catch(() => null);
          if (granted === null || granted.workflows === "write") throw error;
          needs.permissions = { contents: "write" };
          workflowsUngranted = true;
          ({ credential: gitCredential, fresh } = await connection.credential(
            repo,
            needs.permissions,
            "session",
          ));
        }
      } catch (error) {
        if (error instanceof GitHubPermissionError) {
          return await refuse("app_permission_missing", {
            role: needs.role,
            connection_id: connectionId,
          });
        }
        // Not installed there, or GitHub failing: the attempt still leaves
        // its receipt, whatever kind of connection it is.
        if (error instanceof ForgeCredentialError) {
          const receiptId = await receipt(
            "failed",
            {
              role: needs.role,
              app_id: connection.appId,
              connection_id: connectionId,
              ...(connectionId === null
                ? {}
                : { pin_state: "pinned_unreachable" }),
            },
            null,
            operation,
          );
          if (work.purpose !== "review") {
            if (error instanceof RepositoryReplacedError) {
              throw new RepositoryReplacedError(
                error.repositories,
                receiptId,
                error.ownApp,
              );
            }
            throw new ForgeCredentialError(
              error.message,
              receiptId,
              error.retryable,
              error.noAccess,
            );
          }
          throw new GitHubUnavailableError(error.message, receiptId);
        }
        throw error;
      }
      if (fresh) {
        await receipt(
          "succeeded",
          {
            role: needs.role,
            connection_id: connectionId,
            ...(choice.pinnedBy === null ? {} : { pinned_by: choice.pinnedBy }),
            app_id: connection.appId,
            permissions: needs.permissions,
            expires_at: gitCredential.expiresAt?.toISOString() ?? null,
          },
          null,
          "mint_github_token",
        );
      }
      const asks = connection.mentionApi?.(async () => {}, repo, gitCredential);
      // By GitHub's number of the account, asked just before the write.
      const writesThere = async (accountId: number): Promise<boolean> => {
        const permission = await asks?.permissionOfAccount(accountId);
        return permission === "admin" || permission === "write";
      };
      // GitHub merges the commit named to it or nothing, so nothing pushed
      // after this is merged.
      const mergesLate = async ({
        mention,
      }: GitHubSessionContext): Promise<boolean> => {
        const late = mention?.late;
        const { purpose, merges } = work;
        if (purpose !== "merge" || late === undefined) return false;
        const stands = mergeAsked(late, work, repositoryId);
        if (stands !== "if_its_own") return stands === "refused";
        return (
          asks === undefined ||
          merges === undefined ||
          !(await onlyItsOwn(late, merges.sha, asks))
        );
      };
      const mergesElsewhere = async (mention: Mention): Promise<boolean> => {
        const { purpose, merges } = work;
        if (purpose !== "merge") return false;
        const base = baseAsked(mention, work, repositoryId);
        if (base === null || merges === undefined) return true;
        const now = await asks?.getPullRequest(merges.number);
        return now?.pullRequest.base !== base;
      };
      const api = writes
        ? connection.writeApi(
            async () => {
              const now = await store.context(work.sessionId);
              const stopped =
                now === null ? "session_stopped" : writeStopOf(now, work);
              if (stopped !== null) await refuse(stopped, {}, now);
              if (now?.mention === undefined || !mentionAsks(work)) return;
              const { authorId, permitted } = now.mention;
              if (!permitted || !(await writesThere(authorId))) {
                await refuse("mention_not_permitted", {}, now);
              }
              if (await mergesLate(now)) {
                await refuse("mention_late", {}, now);
              }
              if (await mergesElsewhere(now.mention)) {
                await refuse("mention_base_changed", {}, now);
              }
            },
            repo,
            gitCredential,
          )
        : connection.api(repo, gitCredential);
      let sendBefore: number | undefined;
      // Last, with nothing but the request that starts the run after it: a
      // push after an approval, and one side by side with this, count too.
      if (branchToRun !== null) {
        // The default branch as GitHub has it now: it may be run on after an
        // agent changed it, and a branch that no longer is one may not.
        const found = await api.getRepository().catch(async (error) => {
          if (!(error instanceof GitHubCallError)) throw error;
          throw new GitHubUnavailableError(
            "GitHub did not say which repository it is",
            await receipt(
              "failed",
              { role: needs.role, status: error.status },
              null,
              operation,
            ),
          );
        });
        // Counted from before the hold is asked for, so it never outlasts it.
        sendBefore = Date.now() + RUN_SENT_WITHIN_MS;
        const run = {
          name: branchToRun,
          kind:
            branchToRun === found.defaultBranch ? "default_branch" : "branch",
        } as const;
        if (!(await store.holdForRun(found.id, run))) {
          return await refuse("pushed_ref_refused");
        }
      }
      return {
        role: needs.role,
        repo,
        permissions: needs.permissions,
        gitCredential,
        api,
        unit: () => connection.quotaKey(repo),
        allowedBy,
        ...(sendBefore === undefined ? {} : { sendBefore }),
        ...(work.purpose !== "push" || features.workflows
          ? {}
          : {
              workflowsOff: settings?.features.workflows
                ? ("ceiling" as const)
                : context.ceiling.workflows
                  ? ("agent" as const)
                  : ("both" as const),
            }),
        ...(workflowsUngranted ? { workflowsUngranted: true as const } : {}),
        // A comment's merge is judged by who wrote it, which a push is not.
        ...(work.purpose === "push" &&
        (context.neverMerges ||
          context.unasked ||
          context.mention !== undefined ||
          mergeOffIn(context) !== null)
          ? { mergeOff: true as const }
          : {}),
        ...(work.purpose === "push" && context.neverMerges
          ? { neverMerges: true as const }
          : {}),
        ...(work.purpose === "push" && context.unasked
          ? { unasked: true as const }
          : {}),
        context: {
          ownerId: context.ownerId,
          sessionId: context.sessionId,
          agentId: context.agent?.id ?? null,
          agentReleaseId: context.release?.id ?? null,
          repositoryId,
          policy: policyFields,
        },
      };
    },

    releaseRead: (read) => contentsRead(read, "release_instructions"),
    async configRead({ workspaceId, repositoryId }) {
      const read = { workspaceId, repositoryId };
      return (await contentsRead(read, "config_read"))?.api ?? null;
    },
    async environmentRead({ workspaceId, repositoryId }) {
      const read = { workspaceId, repositoryId };
      const grant = await contentsRead(read, "environment_read");
      return grant?.issued.credential ?? null;
    },
    async lockfileRead({ workspaceId, repositoryId }) {
      const grant = await contentsRead(
        { workspaceId, repositoryId },
        "lockfile_read",
        LOCKFILE_READ_PERMISSIONS,
      );
      return grant?.api ?? null;
    },
    async pullRequestChecksRead({ workspaceId, repositoryId }) {
      const grant = await contentsRead(
        { workspaceId, repositoryId },
        "pull_request_checks_read",
        PULL_REQUEST_CHECKS_READ_PERMISSIONS,
      );
      return grant?.api ?? null;
    },
    async dependabotAlertsRead({ workspaceId, repositoryId }) {
      const grant = await contentsRead(
        { workspaceId, repositoryId },
        "dependabot_alerts_read",
        DEPENDABOT_ALERTS_READ_PERMISSIONS,
      );
      return grant?.api ?? null;
    },
    async mentionWork({ workspaceId, repositoryId }, beforeWrite) {
      const grant = await contentsRead(
        { workspaceId, repositoryId },
        "mention",
        MENTION_PERMISSIONS,
      );
      if (grant === null) return null;
      const { connection, connectionId, repo, issued } = grant;
      const api = connection.githubCom
        ? connection.mentionApi?.(beforeWrite, repo, issued.credential)
        : undefined;
      return api === undefined || connectionId === null
        ? null
        : { api, repo, connectionId };
    },

    // An agent's own turn has no session and no person: the agent's settings
    // as a session started now would read them, and the workspace's, judge
    // every read. A refusal leaves no receipt; the caller logs it.
    async conversationRead(read) {
      // An inherited key such as toString would yield a function, which JSON
      // drops: GitHub would then mint a token with every access the App has.
      if (
        deps.agents !== undefined &&
        !Object.hasOwn(CONVERSATION_READ_PERMISSIONS, read.kind)
      ) {
        throw new GitHubUnavailableError("Not a conversation read kind");
      }
      const { agent, policy, settings } = await conversationPolicy(read);
      const entry = readableEntry(agent, settings, read.repositoryId);
      if (entry === undefined || settings === null) {
        return refuse("repository_not_allowed");
      }
      if (CONVERSATION_CI_READ_KINDS.includes(read.kind)) {
        const off = ciReadOff(agent, settings);
        if (off !== null) return refuse(off);
      }
      const repo = catalogRepoRef(entry);
      if (repo === null) return null;
      // The App a session of the agent would use: the repository's pin.
      const choice = await resolver.resolve(read.repositoryId, "author", repo, {
        pin: true,
      });
      if (choice.kind === "none") return null;
      if (choice.kind === "refused") return refuse(choice.reason);
      if (choice.kind === "unreachable") {
        throw new GitHubUnavailableError(
          `No author App to read: ${choice.pinState}`,
        );
      }
      const { connection, connectionId } = choice;
      // github.com only until an installation needs Enterprise.
      if (!connection.githubCom) return refuse("github_host_unsupported");
      const permissions = CONVERSATION_READ_PERMISSIONS[read.kind];
      let issued: Awaited<ReturnType<typeof connection.credential>>;
      try {
        issued = await connection.credential(
          repo,
          permissions,
          "conversation_read",
        );
      } catch (error) {
        if (error instanceof GitHubPermissionError) {
          return refuse("app_permission_missing");
        }
        throw error;
      }
      if (issued.fresh) {
        await store.recordReceipt({
          ownerId: read.workspaceId,
          sessionId: null,
          workspaceId: read.workspaceId,
          actor: null,
          operation: "mint_github_token",
          status: "succeeded",
          result: {
            agent_id: read.agentId,
            ...githubPolicyReceiptFields(policy, agent.ceilingRevision),
            repository_id: read.repositoryId,
            purpose: "conversation_read",
            read: read.kind,
            role: "author",
            connection_id: connectionId,
            ...(choice.pinnedBy === null ? {} : { pinned_by: choice.pinnedBy }),
            app_id: connection.appId,
            permissions,
            expires_at: issued.credential.expiresAt?.toISOString() ?? null,
          },
          error: null,
        });
      }
      return {
        repo,
        permissions,
        api: connection.api(repo, issued.credential),
        unit: () => connection.quotaKey(repo),
      };
    },

    async conversationRepositories(read) {
      const { agent, settings } = await conversationPolicy(read);
      return {
        repositories: usableRepositories(
          catalog,
          settings,
          agent.repositoryCeiling,
        ),
        ci: settings !== null && ciReadOff(agent, settings) === null,
      };
    },

    async additionalRepositories(sessionId: string): Promise<string[]> {
      const context = await store.context(sessionId);
      if (context === null) return [];
      return additionalRepositoriesOf(catalog, additionalContextOf(context))
        .filter(
          ({ id, repository }) =>
            connections(id, "author") !== null ||
            repository.auth?.kind === "github_app",
        )
        .map(({ id }) => id);
    },

    async privateRepositories(
      sessionId: string,
      { toAttach } = { toAttach: false },
    ): Promise<PrivateRepositories> {
      const context = await store.context(sessionId);
      if (context === null) return { names: [], every: false };
      const held = sessionRepositoryIds(context);
      const others = toAttach
        ? additionalRepositoriesOf(catalog, {
            ...additionalContextOf(context),
            attached: null,
          })
            .map(({ id }) => id)
            .filter((id) => !held.includes(id))
        : [];
      const tooMany = others.length > TO_ATTACH_ASKED;
      const workspaceId = context.agent?.workspaceId ?? context.ownerId;
      const own = context.repositoryId;
      const read = (repositoryId: string) =>
        held.includes(repositoryId)
          ? gate.grant({
              sessionId,
              repositoryId,
              purpose: "clone",
              actor: null,
              optional: true,
            })
          : contentsRead({ workspaceId, repositoryId }, "visibility_read");
      const { names, every } = await privateRepositoriesOf(
        (repository) => isPrivate(sessionId, read, repository),
        [...held, ...(tooMany ? [] : others)].flatMap((id) => {
          const url = catalog.repositories[id]?.url;
          return url === undefined ? [] : [{ id, url }];
        }),
      );
      return {
        names,
        every: every && !tooMany && (own === null || held.includes(own)),
      };
    },

    async sessionGrant(
      sessionId: string,
      wanted: RepoRef | null,
      at: { host: string; port: number } = GITHUB_COM_API,
    ): Promise<GitHubSessionGrant | null> {
      const context = await store.context(sessionId);
      if (context === null) {
        throw new GitHubUnavailableError("The session was not found");
      }
      if (context.agent?.deleted) {
        throw new GitHubGateError("agent_deleted", null);
      }
      if (context.policy.settings === "invalid") {
        throw new GitHubGateError("github_settings_unsupported", null);
      }
      const needs = githubPermissionsFor(
        "session",
        githubEffectiveFeatures(
          context.policy.settings?.features ?? GITHUB_FEATURES_NONE,
          context.ceiling,
        ),
      );
      const record = (
        status: GitHubGateReceipt["status"],
        result: Record<string, unknown>,
        failure: string | null,
      ) =>
        store.recordReceipt({
          ownerId: context.ownerId,
          sessionId: context.sessionId,
          actor:
            context.startedBy === null
              ? null
              : {
                  principal: { kind: "user", id: context.startedBy },
                  actor_user_id: context.startedBy,
                  agent_id: null,
                },
          operation: "mint_github_token",
          status,
          result: {
            session_id: context.sessionId,
            purpose: "session",
            role: "author",
            ...result,
          },
          error:
            failure === null
              ? null
              : {
                  code: "GITHUB_REFUSED",
                  message: `GitHub work refused: ${failure}`,
                },
        });
      const ids = sessionRepositoryIds(context);
      const atGitHubCom = at.host === GITHUB_COM_API.host;
      // One server's token is never for another's API.
      const answersThere = (id: string) => {
        const auth = catalog.repositories[id]?.auth;
        const api = githubApiAddress(
          auth !== undefined && "api_base" in auth
            ? auth.api_base
            : GITHUB_API_BASE,
        );
        return api?.host === at.host && api.port === at.port;
      };
      const chosen = (
        await Promise.all(
          ids.filter(answersThere).flatMap((id) => {
            const repo = catalogRepoRef(
              catalog.repositories[id] ?? { url: "" },
            );
            return repo === null
              ? []
              : [
                  resolver
                    .resolve(id, "author", repo, { pin: true })
                    .then((choice) => ({ id, repo, choice })),
                ];
          }),
        )
      ).filter(
        ({ choice }) =>
          choice.kind !== "none" &&
          (choice.kind !== "connection" ||
            choice.connection.githubCom === atGitHubCom),
      );
      const target =
        (wanted === null
          ? undefined
          : chosen.find(({ repo }) => repoKeyOf(repo) === repoKeyOf(wanted))) ??
        chosen.find(({ choice }) => choice.kind === "connection") ??
        chosen[0];
      if (target === undefined || target.choice.kind === "none") return null;
      const { choice } = target;
      // The refusals and receipts of `grant`, which the console reads.
      if (choice.kind === "refused") {
        const receiptId = await record(
          "failed",
          {
            repository_id: target.id,
            reason_code: choice.reason,
            ...(choice.reason === "ambiguous_app"
              ? { candidate_connection_ids: choice.candidateConnectionIds }
              : {}),
          },
          choice.reason,
        );
        throw new GitHubGateError(choice.reason, receiptId);
      }
      if (choice.kind === "unreachable") {
        const message =
          choice.pinState === "lookup_failed"
            ? "GitHub could not say which App reaches the repository"
            : "No GitHub App connection reaches the repository";
        const receiptId = await record(
          "failed",
          {
            repository_id: target.id,
            connection_id: choice.connectionId,
            pin_state: choice.pinState,
          },
          null,
        );
        throw new ForgeCredentialError(message, receiptId);
      }
      const { connection, connectionId } = choice;
      if (connection.sessionCredential === undefined) {
        throw new GitHubUnavailableError(
          "The connection issues no session token",
        );
      }
      // A token is cut inside one installation. A repository whose own cannot
      // be looked up is left out, not a refusal of the others.
      const units = await Promise.all(
        chosen.map(({ repo, choice }) =>
          choice.kind === "connection"
            ? choice.connection.quotaKey(repo).catch(() => null)
            : null,
        ),
      );
      const unit = units[chosen.indexOf(target)] ?? null;
      let covered = chosen.filter(
        (one, index) =>
          one === target || (unit !== null && units[index] === unit),
      );
      const named = {
        connection_id: connectionId,
        app_id: connection.appId,
        repository_ids: covered.map(({ id }) => id),
      };
      const cut = connection.sessionCredential.bind(connection);
      const issue = (permissions: GitHubPermissions) => {
        const ask = () =>
          cut(
            covered.map(({ repo }) => repo) as [RepoRef, ...RepoRef[]],
            permissions,
          );
        return ask().catch((error: unknown) => {
          // One whose name is another repository's now is left out as well.
          const left =
            error instanceof RepositoryReplacedError
              ? covered.filter(
                  ({ repo }) => !error.repositories.includes(repoKeyOf(repo)),
                )
              : [];
          if (!left.includes(target)) throw error;
          covered = left;
          named.repository_ids = left.map(({ id }) => id);
          return ask();
        });
      };
      const { issues: _, ...least } = needs.permissions;
      let permissions: GitHubPermissions =
        unit !== null && (withoutIssues.get(unit) ?? 0) > Date.now()
          ? least
          : needs.permissions;
      const issued = await issue(permissions)
        .catch((error: unknown) => {
          if (
            !(error instanceof GitHubPermissionError) ||
            permissions === least
          ) {
            throw error;
          }
          if (unit !== null) {
            withoutIssues.set(unit, Date.now() + ISSUES_ASKED_AGAIN_MS);
          }
          permissions = least;
          return issue(least);
        })
        .catch(async (error: unknown) => {
          if (error instanceof GitHubPermissionError) {
            const receiptId = await record(
              "failed",
              {
                ...named,
                permissions,
                reason_code: "app_permission_missing",
              },
              "app_permission_missing",
            );
            throw new GitHubGateError("app_permission_missing", receiptId);
          }
          // Not installed there, or GitHub failing: the cause is not named.
          if (error instanceof ForgeCredentialError) {
            const receiptId = await record(
              "failed",
              {
                ...named,
                permissions,
                ...(connectionId === null
                  ? {}
                  : { pin_state: "pinned_unreachable" }),
              },
              null,
            );
            throw new ForgeCredentialError(error.message, receiptId);
          }
          throw error;
        });
      if (issued.fresh) {
        await record(
          "succeeded",
          {
            ...named,
            permissions,
            expires_at: issued.credential.expiresAt?.toISOString() ?? null,
          },
          null,
        );
      }
      return {
        repositoryIds: named.repository_ids,
        permissions,
        credential: issued.credential,
      };
    },
  };
  return gate;
}

/**
 * Where merging is off, or null when it is on. Off by default on both sides,
 * and no pin holds it: a session on a release's pin, or one that started
 * with it off, does not merge.
 */
function mergeOffIn(
  context: GitHubSessionContext,
): "agent" | "ceiling" | "both" | null {
  const { settings } = context.policy;
  const agentOn = settings !== "invalid" && settings?.features.merge === true;
  const ceilingOn = context.ceiling.merge;
  if (agentOn && ceilingOn) return null;
  return agentOn ? "ceiling" : ceilingOn ? "agent" : "both";
}

/**
 * The catalog repository on github.com a read names by `owner/name`
 * (lowercase, as the tool argument parses it): the session's own when it is
 * that one, else the first other repository the session may work on. A
 * GitHub Enterprise host is never matched by name, so a same-named
 * repository there cannot stand in for one on github.com. A read may name a
 * repository besides the session's own one; null for one it may not, which is
 * refused as `repository_not_allowed`.
 */
function namedReadRepositoryOf(
  catalog: SessionCatalog,
  context: GitHubSessionContext,
  name: string,
): string | null {
  const matches = (id: string) => {
    const entry = Object.hasOwn(catalog.repositories, id)
      ? catalog.repositories[id]
      : undefined;
    if (entry === undefined || !isGitHubCom(entry.url)) return false;
    const ref = repoRefOf(entry.url);
    // A catalog URL ending in `.GIT` keeps it in its key, and the token and
    // API would carry it too: such a name is not read rather than misread.
    return ref !== null && repoKeyOf(ref) === name;
  };
  if (context.repositoryId !== null && matches(context.repositoryId)) {
    return context.repositoryId;
  }
  return (
    additionalRepositoriesOf(catalog, additionalContextOf(context)).find(
      ({ id }) => matches(id),
    )?.id ?? null
  );
}
