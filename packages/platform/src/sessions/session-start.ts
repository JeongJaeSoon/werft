import {
  type AnswerChannelsRead,
  type ConversationId,
  type ConversationTurnId,
  type CreateSessionResponse,
  newSessionGitHubPolicy,
  normalizeSessionTitle,
  releaseModel,
  type SessionExtension,
  type SessionId,
  type SpecSource,
  startRepositoryOf,
} from "@werft-ai/contracts";
import {
  agentPrivateError,
  type Caller,
  decideReach,
  isAgentPrivate,
  NOT_FOUND,
  refusedUnlessUndecided,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  connectionModels,
  connectionOf,
  runtimeVersionAccepted,
} from "../catalog/index.ts";
import { sessionExtensionsOf } from "../extensions/index.ts";
import { operatorUnmetered } from "../limits/index.ts";
import { payloadHash } from "../payload-hash.ts";
import { deriveSessionTitle } from "../titles/index.ts";
import { carryRefused } from "./carry-refusals.ts";
import { namedRelease, type SessionStartRequest } from "./named-release.ts";
import { notRunnable } from "./not-runnable.ts";
import type {
  AcceptSessionInput,
  AcceptSessionTask,
  InputFiles,
  SessionInputOrigin,
  ToldChannels,
  WokenBy,
} from "./ports/session-unit-of-work.ts";
import { forkNotCopied } from "./session-forks.ts";
import {
  extensionRefusalError,
  type sessionRefusals,
} from "./session-refusals.ts";
import type {
  SessionServiceDeps,
  sessionServiceKit,
} from "./session-service-deps.ts";
import { startShareOf } from "./session-share-service.ts";
import { startRepositoryRefusal } from "./start-repositories.ts";

/** What a key stands for: sent again for anything else, it is a conflict. */
const startHash = (input: {
  body: SessionStartRequest;
  fork?: { id: string };
  carry?: AcceptSessionInput["carry"];
}) =>
  payloadHash(
    input.fork !== undefined
      ? { fork: input.fork.id }
      : input.carry !== undefined
        ? {
            ...input.body,
            carry: input.carry.thread?.askedOf ?? input.carry.sessionId,
          }
        : input.body,
  );

/** `carry.thread`: a thread they see goes on from it already, `sessionId`. */
export class ThreadContinued extends SessionServiceError {
  constructor(readonly sessionId: SessionId) {
    super(
      "REVISION_CONFLICT",
      "Another thread goes on from this one already",
      undefined,
      { reason_code: "thread_continued" },
    );
  }
}

/** Of a session whose Slack thread the speaker writes in from Slack alone. */
export const chatThreadRefused = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "This session is a thread of a Slack channel; say more in that thread",
    undefined,
    { reason_code: "slack_thread" },
  );

const talkClosed = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "This conversation takes no new work from you now",
    undefined,
    { reason_code: "talk_closed" },
  );

/** Starting a session: the release it pins, who may start it, and on what. */
export function sessionStart(
  deps: SessionServiceDeps,
  { inputLimits, observePlace }: ReturnType<typeof sessionServiceKit>,
  { accepted, sourceDeleted }: ReturnType<typeof sessionRefusals>,
) {
  const { authorization, inputs, catalog } = deps;

  // The release a start pins, in this order: the release, its
  // agent, whether the requester may see a private agent, and only then
  // what would tell them it exists (a release that fails its integrity
  // check, a paused agent). A requester outside the agent, or outside a
  // private agent's usage, gets `hidden`, which the start answers as it
  // answers a release that is not there.
  async function pinnedRelease(
    actor: Caller,
    body: SessionStartRequest,
  ): Promise<
    | {
        hidden: false;
        release: Awaited<
          ReturnType<NonNullable<typeof deps.releases>["resolveRelease"]>
        >;
      }
    | { hidden: true; agentId: string; releaseId: string }
  > {
    if (!deps.releases) {
      throw new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        "This deployment does not pin sessions to agent releases",
      );
    }
    // A key from before workspaces has no agents to name.
    if ((actor.subject.principal?.workspace_id ?? null) === null) {
      throw NOT_FOUND();
    }
    const named = await namedRelease(deps.releases, actor.ownerId, body);
    if (named == null) throw NOT_FOUND();
    const seen = await authorization.usageOfRelease?.(
      actor.subject,
      actor.ownerId,
      named,
    );
    if (
      seen &&
      !decideReach({ relation: seen.relation, place: "web", act: "start" })
        .allowed
    ) {
      return { hidden: true, agentId: seen.agentId, releaseId: named };
    }
    // The release sent names the agent; only a preview runs it as named.
    const id =
      body.preview === true || body.agent_id !== undefined
        ? named
        : ((await deps.releases.activeReleaseOf(actor.ownerId, named)) ??
          named);
    const release = await deps.releases.resolveRelease(actor.ownerId, id);
    return { hidden: false, release };
  }

  function signedInPerson(actor: Caller): boolean {
    return (
      actor.subject.principal?.kind === "user" &&
      actor.subject.surface.kind === "web"
    );
  }

  // A start by someone outside the agent: nothing else is judged,
  // so nothing else can differ from a release that is not there. The policy
  // still decides, to keep its reason in the log (a scope or ceiling refusal
  // keeps its own), and its answer changes nothing. Only a replay of an
  // earlier acceptance of the same key is answered otherwise.
  async function hiddenStart(
    actor: Caller,
    input: {
      idempotencyKey: string;
      body: SessionStartRequest;
      carry?: AcceptSessionInput["carry"];
    },
    target: { agentId: string; releaseId: string },
  ): Promise<CreateSessionResponse> {
    await requirePermitted(authorization, actor, "session.submit", {
      kind: "session",
      id: null,
      agent_id: target.agentId,
      release_id: target.releaseId,
    }).catch(refusedUnlessUndecided);
    const result = await inputs.acceptInputAtomic({
      principal: actor,
      idempotencyKey: input.idempotencyKey,
      payloadHash: startHash(input),
      // The write refuses before it reads it.
      repository: null,
      agentReleaseId: target.releaseId,
      agentPrivate: true,
      message: input.body.message,
      limits: await inputLimits(),
    });
    if (result.outcome === "replayed") return result.response;
    // They were shown the session, so its agent's being there is no news.
    if (input.carry !== undefined) throw agentPrivateError();
    // Whatever else the write found (a key reused for another body, a key
    // that does not reach this agent, a requester gone) is something a missing
    // release never reaches, so it says what a missing release says.
    throw NOT_FOUND();
  }

  return {
    async createSession(
      actor: Caller,
      input: {
        idempotencyKey: string;
        body: SessionStartRequest;
        /** As `AcceptSessionInput.files`; absent, `body.file_ids`. */
        files?: InputFiles;
        /** What a derived title is cut from; absent, `body.message`. */
        titleFrom?: string;
        /** private_channel needs the channel's conversation as the parent. */
        shareScope?: "private" | "private_channel";
        parentConversationId?: ConversationId;
        /** As `AcceptSessionInput.talkId`. */
        talkId?: ConversationId;
        /** As `AcceptSessionInput.closedToGuests`. */
        closedToGuests?: ToldChannels;
        /** As `AcceptSessionInput.foundBySearch`. */
        foundBySearch?: AnswerChannelsRead;
        /** As `AcceptSessionInput.staysPrivate`. */
        staysPrivate?: true;
        origin?: SessionInputOrigin;
        /** As `AcceptSessionInput.readBefore`. */
        readBefore?: unknown;
        wokenBy?: WokenBy;
        traceContext?: string;
        /** As `AppendMessageInput.timeZone`. */
        timeZone?: string;
        task?: AcceptSessionTask;
        /** As `appendMessage`'s: channels already asked about as it came. */
        placeObserved?: readonly string[];
        /**
         * As `AcceptSessionInput.fork`. The fork is the request, whatever
         * `body.message` says by the time it is sent again.
         */
        fork?: { id: string; linkId?: string };
        /** As `AcceptSessionInput.carry`: the request is that session's id. */
        carry?: AcceptSessionInput["carry"];
        /** As `AcceptSessionInput.threadLinkId`. */
        threadLinkId?: string;
        /** As `AcceptSessionInput.taskTurnId`. */
        taskTurnId?: ConversationTurnId;
        /** As `AcceptSessionInput.accountAskId`; needs `private`. */
        accountAskId?: string;
        /** As `AcceptSessionInput.handoffId`. */
        handoffId?: string;
        /** Of handed work: whose channel the conversation is. */
        giverAgentId?: string;
      },
    ): Promise<CreateSessionResponse> {
      if (input.accountAskId !== undefined && input.shareScope !== "private") {
        throw new Error("a session on a person's own account is theirs alone");
      }
      if (
        input.shareScope === "private_channel" &&
        input.parentConversationId === undefined
      ) {
        throw new Error("a private_channel session needs its channel");
      }
      if (
        input.task !== undefined &&
        ((input.parentConversationId ?? input.talkId) === undefined ||
          (input.origin === undefined && input.readBefore === undefined))
      ) {
        throw new Error("a task session needs its conversation and its input");
      }
      const preview = input.body.preview === true;
      if (preview && !signedInPerson(actor)) {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "Only a person signed in to the console starts a preview session",
          undefined,
          { reason_code: "preview_web_only" },
        );
      }
      const pinned = await pinnedRelease(actor, input.body);
      if (pinned.hidden) return hiddenStart(actor, input, pinned);
      const { release } = pinned;
      // After the hidden answer: someone outside the agent learns nothing
      // more of it from a preview than from any start.
      if (preview) {
        await requirePermitted(authorization, actor, "agent.manage", {
          kind: "agent",
          id: release.agent_id,
        });
        if (await deps.releases?.activeReleaseOf(actor.ownerId, release.id)) {
          throw new SessionServiceError(
            "BAD_REQUEST",
            "This agent is published, so saved settings apply at once; start a session without `preview`",
            undefined,
            { reason_code: "agent_published" },
          );
        }
      }
      // Judged here but refused by the acceptance, after it finds no earlier
      // acceptance of this key: a retry of a session made before the agent
      // was paused still gets its original answer. A preview runs a release
      // its manager has not activated yet.
      const judged = deps.releases
        ? await deps.releases.notRunnableReason(actor.ownerId, release)
        : null;
      const notRunnableReason =
        preview && judged === "settings_unapproved" ? null : judged;
      const hidden = await requirePermitted(
        authorization,
        actor,
        "session.submit",
        {
          kind: "session",
          id: null,
          agent_id: release.agent_id,
          release_id: release.id,
        },
      ).then(
        () => false,
        (error: unknown) => {
          // The agent turned private since the release was read above.
          if (isAgentPrivate(error)) return true;
          throw error;
        },
      );
      if (hidden) {
        return hiddenStart(actor, input, {
          agentId: release.agent_id,
          releaseId: release.id,
        });
      }
      const policy = newSessionGitHubPolicy(
        (await deps.releases?.agentGitHubSettings(release.agent_id)) ?? null,
        release.policy_pins.github,
      );
      // Cloning is one of the connected tools: where the channel keeps those
      // off, a session starts with no repository.
      const cloned =
        deps.tools === undefined ||
        input.parentConversationId === undefined ||
        (
          await deps.tools({
            agentId: input.giverAgentId ?? release.agent_id,
            parentConversationId: input.parentConversationId,
          })
        ).refused === null;
      const repositoryId = cloned
        ? startRepositoryOf(
            input.body.repository_id,
            policy,
            release.repository_id,
          )
        : null;
      const sent = cloned ? input.body.attached_repository_ids : [];
      const refusal = await startRepositoryRefusal(catalog, {
        policy,
        repositoryId,
        sent,
        repositoryCeiling: async () =>
          (await deps.releases?.repositoryCeiling(actor.ownerId)) ?? null,
      });
      if (refusal !== null) {
        throw new SessionServiceError("GITHUB_REFUSED", refusal, undefined, {
          reason_code: "repository_not_allowed",
          receipt_id: null,
        });
      }
      // Omitted, a session starts with none attached and attaches what it
      // needs.
      const attached = sent ?? [];
      // A model the connection does not offer, or a repository the catalog
      // no longer holds, is refused; a replay of an earlier acceptance still
      // succeeds.
      const connection = connectionOf(catalog, release.connection_id);
      const repository =
        repositoryId === null
          ? null
          : Object.hasOwn(catalog.repositories, repositoryId)
            ? catalog.repositories[repositoryId]
            : undefined;
      const wantedModel = input.body.model ?? releaseModel(release);
      const offered =
        connection !== undefined &&
        wantedModel !== undefined &&
        connectionModels(connection).includes(wantedModel);
      const model = offered ? wantedModel : undefined;
      const runtime = release.runtime_config_snapshot.runtime as
        | { kind: SpecSource["runtime"]["kind"]; version: string }
        | undefined;
      const staleRuntime =
        runtime === undefined || !runtimeVersionAccepted(catalog, runtime);
      const runnable =
        connection !== undefined &&
        model !== undefined &&
        repository !== undefined &&
        !staleRuntime;
      // `input.body.extensions` is accepted and ignored: a skill is on or off
      // for the agent, the same for every session.
      let extensions: SessionExtension[] | undefined;
      let extensionPlugins: { name: string; plugin_name: string }[] = [];
      let extensionRefusal: SessionServiceError | null = null;
      if (deps.extensions && runtime !== undefined) {
        const resolved = await sessionExtensionsOf(deps.extensions, {
          workspaceId: actor.ownerId,
          agentId: release.agent_id,
          runtimeKind: runtime.kind,
          tools: release.effective_tools.tools,
        });
        if (resolved.ok) {
          extensions = resolved.extensions;
          extensionPlugins = resolved.plugins;
        } else {
          extensionRefusal = extensionRefusalError(resolved.refusal);
        }
      }
      const callerLimited =
        release && deps.callerLimits
          ? await deps.callerLimits.startRefusal({
              workspaceId: actor.ownerId,
              agentId: release.agent_id,
              releaseId: release.id,
              userId: actor.actor?.userId ?? null,
              channelId:
                actor.subject.surface.channel_id ??
                input.carry?.thread?.inChat?.channelId ??
                null,
              subject: actor.subject,
              requestId: actor.requestId,
              githubPolicySource: policy.source,
              repositoryIds: [
                ...(repositoryId === null ? [] : [repositoryId]),
                ...(attached ?? []),
              ],
            })
          : null;
      // A session made under a conversation answers in its channel, which
      // may have been shared since with no event to say so. Handed work
      // answers its giver, and the agent it names may not be in the channel.
      if (
        input.parentConversationId !== undefined &&
        input.handoffId === undefined
      ) {
        await observePlace(
          {
            agentId: release.agent_id,
            parentConversationId: input.parentConversationId,
          },
          input.placeObserved,
        );
      }
      const result = await inputs.acceptInputAtomic({
        principal: actor,
        idempotencyKey: input.idempotencyKey,
        payloadHash: startHash(input),
        ...(input.fork === undefined ? {} : { fork: input.fork }),
        ...(input.carry === undefined ? {} : { carry: input.carry }),
        callerSubject: actor.subject,
        ...(callerLimited === null ? {} : { callerLimited }),
        ...(extensions === undefined ? {} : { extensions }),
        ...(extensionPlugins.length === 0 ? {} : { extensionPlugins }),
        ...(extensionRefusal === null
          ? {}
          : { extensionsRefused: true as const }),
        // Handed work came in on no surface, and a routine's run on none either.
        ...(input.handoffId !== undefined
          ? { handoffId: input.handoffId }
          : input.wokenBy?.method === "person_routine" ||
              input.wokenBy?.method === "github_mention"
            ? {}
            : { channel: actor.subject.surface.kind }),
        title:
          input.body.title === undefined
            ? deriveSessionTitle(input.titleFrom ?? input.body.message)
            : normalizeSessionTitle(input.body.title),
        titleSource: input.body.title === undefined ? "derived" : "user",
        repository: !runnable
          ? null
          : repository === null || repositoryId === null
            ? "none"
            : {
                id: repositoryId,
                url: repository.url,
                branch: repository.branch,
              },
        attachedRepositoryIds: attached,
        ...(runnable
          ? {
              // A session asked for no model runs the release's own.
              model,
              // The operator's word for the session's model as it is now:
              // what the session shows and pauses on, while each call reads
              // its own model's again.
              unmetered: operatorUnmetered(model ?? "", {
                billing: connection.provider.billing,
                billingOverrides: connection.billingOverrides,
              }),
            }
          : {}),
        agentReleaseId: release.id,
        githubPolicySource: policy.source,
        ...(policy.source === "agent"
          ? { captureGitHubPolicyStart: true as const }
          : {}),
        ...(notRunnableReason === null ? {} : { notRunnableReason }),
        ...(preview
          ? { preview: true as const, shareScope: "private" as const }
          : startShareOf(
              input,
              signedInPerson(actor),
              actor.actor?.userId ?? null,
            )),
        ...(input.parentConversationId === undefined
          ? {}
          : { parentConversationId: input.parentConversationId }),
        ...(input.talkId && { talkId: input.talkId }),
        ...(input.closedToGuests && { closedToGuests: input.closedToGuests }),
        ...(input.foundBySearch && { foundBySearch: input.foundBySearch }),
        ...(input.staysPrivate && { staysPrivate: input.staysPrivate }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        ...(input.readBefore === undefined
          ? {}
          : { readBefore: input.readBefore }),
        ...(input.wokenBy && { wokenBy: input.wokenBy }),
        ...(input.traceContext === undefined
          ? {}
          : { traceContext: input.traceContext }),
        ...(input.timeZone && { timeZone: input.timeZone }),
        ...(input.body.permission_wait === undefined
          ? {}
          : { permissionWait: input.body.permission_wait }),
        ...(input.task === undefined ? {} : { task: input.task }),
        ...(input.threadLinkId === undefined
          ? {}
          : { threadLinkId: input.threadLinkId }),
        ...(input.taskTurnId && { taskTurnId: input.taskTurnId }),
        ...(input.accountAskId && { accountAskId: input.accountAskId }),
        message: input.body.message,
        ...(input.files
          ? { files: input.files }
          : input.body.file_ids && { files: { ids: input.body.file_ids } }),
        limits: await inputLimits(),
      });
      if (result.outcome === "not_runnable") {
        throw notRunnable(result.reason, release);
      }
      if (result.outcome === "fork_not_copied") {
        throw forkNotCopied(result.status);
      }
      if (result.outcome === "carry_refused") {
        throw carryRefused(result.reason, sourceDeleted);
      }
      if (result.outcome === "continued") {
        throw new ThreadContinued(result.sessionId);
      }
      if (result.outcome === "chat_thread_gone") throw chatThreadRefused();
      if (result.outcome === "chat_thread_busy") {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "This session's Slack thread is still taking its last messages; try again in a moment",
        );
      }
      if (result.outcome === "talk_closed") throw talkClosed();
      return accepted(result, {
        // The agent turned private since the policy decided: a start answers
        // it as a release that is not there, as it does a requester who left.
        agent_private:
          input.carry === undefined ? NOT_FOUND : agentPrivateError,
        source_deleted: sourceDeleted,
        unsupported: () =>
          extensionRefusal ??
          new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            connection === undefined
              ? `Connection ${release.connection_id} of this agent is disabled or not in this host's settings`
              : staleRuntime
                ? `The agent runs ${runtime?.kind ?? "an unknown runtime"} ${runtime?.version ?? ""}, which the current worker images do not ship; save a change to the agent's settings to move it to one they do`
                : model === undefined
                  ? `Model ${wantedModel} is not on the model list of connection ${release.connection_id}; ${input.body.model === undefined ? "choose a model the connection offers in the agent's settings and save" : "name a model the connection offers"}`
                  : `Repository ${repositoryId} is not in this host's catalog`,
          ),
      }).response;
    },
  };
}
