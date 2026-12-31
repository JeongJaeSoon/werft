import {
  AUDIT_TOOL_CALLS_MAX_CHARS,
  type AuditReadResponse,
  type AuditToolCallsRequest,
  type AuditToolCallsResponse,
  type AuthorizationSubject,
  type CountSessionsQuery,
  type CountSessionsResponse,
  eventToolCall,
  eventToolResult,
  INT4_MAX,
  type ListSessionsQuery,
  type ListSessionsResponse,
  type ListTurnsQuery,
  type ListTurnsResponse,
  PAGE_LIMIT_MAX,
  permissionModeOf,
  type ReceiptRead,
  type SessionDetail,
  type SessionRuntimeView,
  type SessionSummary,
  type SpecSource,
  type TurnDetail,
} from "@werft-ai/contracts";
import { checkedByRules } from "@werft-ai/system";
import {
  type AuthorizationPolicy,
  type Caller,
  hiddenFromAudit,
  NOT_FOUND,
  type OwnedName,
  refusalReasonOf,
  requirePermitted,
  requireSessionRead,
  routineNameFor,
  signedInUser,
  wouldAllow,
} from "../access-control/index.ts";
import { claimCatalogOf, placementRefusal } from "../catalog/index.ts";
import {
  budgetExceeded,
  InstallationConfigUnavailableError,
  limitsReached,
  readSetting,
  type SessionBudget,
  type SessionSpend,
  sessionBudgetOf,
} from "../limits/index.ts";
import { withheldFromAudit } from "./audit-withheld-results.ts";
import { budgetAccountAttention } from "./budget-account-attention.ts";
import {
  keepsBudgetAmounts,
  receiptKeepsBudget,
  seesBudgetAmounts,
  withoutBudgetAmounts,
  withoutReceiptBudget,
} from "./budget-amounts.ts";
import { egressAccessesAccess } from "./egress-access-read.ts";
import { egressDenialsAccess } from "./egress-denial-read.ts";
import { releasesNamedIn, withoutHiddenReleases } from "./event-agent-refs.ts";
import { fleetCounts } from "./fleet.ts";
import { launchRecordsAccess, levelOfRuntime } from "./launch-record-read.ts";
import { withOwnAccountReason } from "./own-accounts-read.ts";
import type {
  EventPage,
  ReadBy,
  ReadEventsQuery,
  SessionDetailRecord,
  SessionReader,
  StartingRoutine,
  TurnRecord,
} from "./ports/session-unit-of-work.ts";
import {
  agentRefsOf,
  agentRefsRowOf,
  maskAgentRefs,
  namesWorkspaceConnection,
  onAnothersKey,
  settingsAgentOf,
  targetRoutineOf,
  targetsHidden,
  withoutNames,
} from "./receipt-agent-refs.ts";
import { countsAllMemory, withoutMemoryCount } from "./receipt-memory-count.ts";
import { memoryFileIn, withMemoryFileShown } from "./receipt-memory-files.ts";
import { controlAccess } from "./session-control-access.ts";
import { renameAccess } from "./session-rename-access.ts";
import { attachedRepositoriesOf } from "./session-repository.ts";
import type { SessionServiceDeps } from "./session-service-deps.ts";
import { startChannelReads } from "./session-start-channel-reads.ts";
import { viewerFor, viewerOf } from "./session-viewer.ts";
import { withFileNamesShown } from "./shown-files.ts";
import { withRoutineNameShown, withRunWordsShown } from "./shown-run-words.ts";
import { turnRecordFields } from "./turn-record-fields.ts";

/**
 * What the caller may know of the routine that opened a session or a turn;
 * null when none did. That it was deleted is told only to who may read its
 * agent, so a hidden routine never reads as deleted.
 */
async function routineShown(
  startingRoutine: StartingRoutine | null | undefined,
  canReadAgent: (id: string) => Promise<boolean>,
) {
  if (startingRoutine === undefined) return null;
  if (
    startingRoutine === null ||
    !(await canReadAgent(startingRoutine.agentId))
  ) {
    return { withheld: true as const };
  }
  return startingRoutine.deleted ? { deleted: true as const } : startingRoutine;
}

async function sessionRoutine(
  startingRoutine: StartingRoutine | null | undefined,
  { canReadAgent, nameOf }: RoutineReader,
): Promise<
  Pick<
    SessionSummary,
    "routine_source" | "routine_schedule" | "routine_deleted"
  >
> {
  const shown = await routineShown(startingRoutine, canReadAgent);
  if (shown !== null && "id" in shown) {
    const { id, scheduleText, schedule, timeZone } = shown;
    return {
      routine_source: {
        id,
        name: await nameOf(shown),
        schedule_text: scheduleText,
      },
      routine_schedule: { schedule, time_zone: timeZone },
    };
  }
  if (shown === null || shown.withheld) return { routine_source: shown };
  // An older web reads no third shape in `routine_source`.
  return { routine_source: { withheld: true }, routine_deleted: true };
}

type RoutineReader = {
  /** Whether the caller may read a routine's agent, asked once per agent. */
  canReadAgent: (id: string) => Promise<boolean>;
  /** A routine's name as the caller reads it. */
  nameOf: (routine: OwnedName) => Promise<string>;
};

function routineReader(
  {
    authorization,
    rulesOf,
  }: Pick<SessionServiceDeps, "authorization" | "rulesOf">,
  actor: Caller,
): RoutineReader {
  const oneRead = authorization.forOneRead?.() ?? authorization;
  const asked = new Map<string, Promise<boolean>>();
  const canReadAgent = (id: string) => {
    let readable = asked.get(id);
    if (readable === undefined) {
      readable = wouldAllow(oneRead, actor, "agent.read", {
        kind: "agent",
        id,
      });
      asked.set(id, readable);
    }
    return readable;
  };
  const checked = checkedByRules(rulesOf);
  return {
    canReadAgent,
    nameOf: (routine) =>
      routineNameFor(checked, actor.ownerId, routine, signedInUser(actor)),
  };
}

async function withRoutine<T extends TurnRecord>(
  { startingRoutine, personRoutine, ...turn }: T,
  { canReadAgent, nameOf }: RoutineReader,
) {
  if (personRoutine !== undefined) {
    return {
      ...turn,
      routine: personRoutine.deleted
        ? { deleted: true as const }
        : { id: personRoutine.routineId, name: await nameOf(personRoutine) },
    };
  }
  const shown = await routineShown(startingRoutine, canReadAgent);
  return {
    ...turn,
    routine:
      shown !== null && "id" in shown
        ? { id: shown.id, name: await nameOf(shown) }
        : shown,
  };
}

/** A session's detail as its reader is shown it, attention included. */
export function sessionDetails(
  deps: Pick<
    SessionServiceDeps,
    | "authorization"
    | "reader"
    | "catalog"
    | "launchable"
    | "limits"
    | "rulesOf"
    | "slackChannels"
  >,
) {
  const { reader, catalog } = deps;
  const { startChannelOf } = startChannelReads(deps.slackChannels);
  // Names only the limits reached: an unmetered session spends no dollars,
  // so its message never shows a dollar limit it cannot reach.
  function reachedLimits(spend: SessionSpend, budget: SessionBudget): string {
    const at = limitsReached(spend, budget);
    const reached: string[] = [];
    if (at.cost) reached.push(`${budget.costUsd} USD cost limit`);
    if (at.tokens) reached.push(`${budget.tokens} token limit`);
    return reached.join(" and its ");
  }

  /**
   * Why no worker of this host would take the session, in words the reader
   * can act on; null when one would.
   */
  function catalogMismatch(record: SessionDetailRecord): string | null {
    const spec = record.spec;
    if (spec === null) {
      return "This session has no spec to run; start a new session, which runs the agent's current settings";
    }
    const refusal = placementRefusal(
      {
        connectionId: spec.connection.id,
        model: spec.model,
        runtime: spec.runtime,
        repository:
          record.repository_mode === "none"
            ? null
            : {
                id: record.repository_id,
                url: record.repo_url,
                branch: record.branch,
              },
      },
      claimCatalogOf(catalog).runnable,
    );
    switch (refusal) {
      case null:
        return null;
      case "connection_missing":
        return `Connection ${spec.connection.id}, which served model ${spec.model}, is disabled or no longer in this host's settings; messages will not run until an operator restores it, or you start a new session once the agent's settings name another connection`;
      case "model_removed":
        return `Model ${spec.model} was taken off the model list of connection ${spec.connection.id}; the messages sent wait, and run once an operator adds it back and one more message is sent, or you start a new session on another model`;
      case "runtime_unshipped":
        return `The session runs ${spec.runtime.kind} ${spec.runtime.version}, which the worker images no longer ship; start a new session, which runs the agent's current settings`;
      case "repository_moved":
        return "The session's repository is no longer in this host's catalog as the session was created on it; messages will not run until an operator restores it";
    }
  }

  // A launch is what it waits for: a worker that is already up keeps
  // serving it until it is drained.
  function waitsWithoutImage(record: SessionDetailRecord): boolean {
    return (
      deps.launchable !== undefined &&
      record.spec !== null &&
      (record.admission_state === "active" ||
        record.admission_state === "resuming") &&
      !record.holds_execution &&
      !deps.launchable(record.spec)
    );
  }

  function runtimeFor(spec: SpecSource | null): SessionRuntimeView | null {
    if (spec === null) return null;
    return {
      kind: spec.runtime.kind,
      version: spec.runtime.version,
      connection_id: spec.connection.id,
      model: spec.model,
      permission_mode: permissionModeOf(spec),
    };
  }

  async function detailOf(
    actor: Caller,
    sessionId: string,
    authorization: AuthorizationPolicy = deps.authorization,
  ): Promise<SessionDetail> {
    const { viewer } = await viewerFor(authorization, actor);
    const record = await reader.getSession(actor.ownerId, sessionId, viewer);
    if (!record) {
      throw NOT_FOUND();
    }
    const {
      spec,
      startingRoutine,
      spent_usd,
      provider_tokens,
      repo_url,
      branch,
      repository_mode,
      github_policy_source,
      holds_execution,
      budget_account_refused,
      session_limit_refused,
      slackPlace,
      stoppedPlace,
      running_runtime,
      ...detail
    } = record;
    const spend = { costUsd: spent_usd, providerTokens: provider_tokens };
    // A detail only reports; a limit that cannot be read leaves its line
    // out, while dispatch refuses on its own read.
    const budget = await readSetting(deps.limits).then(
      sessionBudgetOf,
      (error) => {
        if (error instanceof InstallationConfigUnavailableError) return null;
        throw error;
      },
    );
    // A session paused at its own limits is not resumed until they are raised.
    const heldPaused =
      detail.pause_reason === "heavy_token_use" &&
      (budget === null || budgetExceeded(spend, budget));
    const attached = attachedRepositoriesOf(
      detail.attached_repository_ids,
      catalog.repositories,
    );
    const mismatch = detail.attention == null ? catalogMismatch(record) : null;
    return {
      ...detail,
      ...(heldPaused &&
        detail.available_actions && {
          available_actions: detail.available_actions.filter(
            (action) => action !== "resume",
          ),
        }),
      ...(await sessionRoutine(startingRoutine, routineReader(deps, actor))),
      // Who stopped the agent and why are the agent's to show (GET
      // /v1/agents/{id}); a reader of the session alone learns when.
      ...(detail.agent_emergency_stop &&
        !(
          detail.agent &&
          (await wouldAllow(authorization, actor, "agent.settings_read", {
            kind: "agent",
            id: detail.agent.id,
          }))
        ) && {
          agent_emergency_stop: {
            stopped_at: detail.agent_emergency_stop.stopped_at,
            stopped_by: null,
            reason: null,
          },
        }),
      slack_channel: await startChannelOf(actor, slackPlace),
      emergency_stop_channel: await startChannelOf(actor, stoppedPlace),
      ...(await egressDenialsAccess(authorization, actor, detail)),
      ...(await egressAccessesAccess(authorization, actor, detail)),
      ...(await launchRecordsAccess(authorization, actor, detail)),
      isolation_level: running_runtime ? levelOfRuntime(running_runtime) : null,
      ...(await renameAccess(authorization, actor, sessionId)),
      ...(await controlAccess(authorization, actor, sessionId)),
      ...(attached === undefined ? {} : { attached_repositories: attached }),
      attention:
        detail.attention ??
        (mismatch === null
          ? null
          : { code: "CATALOG_MISMATCH", reason: mismatch }) ??
        // A session waiting for a launch that no listed image may take. One
        // whose checkpoint only a retracted image restores is stopped by the
        // scheduler instead, and shows RESTORE_FAILED above.
        (waitsWithoutImage(record)
          ? { code: "NO_WORKER_IMAGE", reason: "runtime_retired" }
          : null) ??
        // Dispatch stops at the same predicate (nextInputAtomic), so what
        // this says and what the gateway does come from one comparison.
        (budget !== null && budgetExceeded(spend, budget)
          ? {
              code: "BUDGET_EXCEEDED",
              reason: `The session has reached its ${reachedLimits(spend, budget)}; queued messages will not run and a pending resume will not launch`,
            }
          : null) ??
        (budget_account_refused == null
          ? null
          : budgetAccountAttention(
              budget_account_refused,
              budget_account_refused.reserveCostUsd !== null &&
                (await seesBudgetAmounts(
                  authorization,
                  actor,
                  detail.agent?.id,
                )),
            )) ??
        // A call its own limit refused at its open, with what is stored
        // still under it: the reserve tipped it over.
        (session_limit_refused === null
          ? null
          : {
              code: "BUDGET_EXCEEDED",
              reason:
                session_limit_refused === "unknown_price_tokens"
                  ? "The call's model has no known price, or an earlier call of the session had a cost that could not be counted, so a model call was refused"
                  : "With a model call's expected usage the session would pass its cost or token limit, so the call was refused",
              session_limit: session_limit_refused,
            }),
      runtime: runtimeFor(spec),
    };
  }

  return { detailOf, runtimeFor };
}

/** The session service's reads: sessions, their turns, events and receipts. */
export function sessionReads(
  deps: Pick<
    SessionServiceDeps,
    | "authorization"
    | "reader"
    | "catalog"
    | "fleet"
    | "rulesOf"
    | "slackChannels"
  >,
  { detailOf, runtimeFor }: ReturnType<typeof sessionDetails>,
) {
  const { authorization, reader, catalog } = deps;
  const { startChannelsOf, shownTurnsOf } = startChannelReads(
    deps.slackChannels,
  );
  const readBy =
    (actor: Caller): ReadBy =>
    async () =>
      (await viewerFor(authorization, actor)).viewer;
  async function shownTurns(
    actor: Caller,
    page: { items: TurnRecord[]; next_cursor: string | null },
  ) {
    const routines = routineReader(deps, actor);
    const items = await Promise.all(
      page.items.map((item) => withRoutine(item, routines)),
    );
    return {
      ...page,
      items: await shownTurnsOf(actor, items),
    };
  }
  /**
   * Those of the ids given, and of the agent `sessionId` runs, that the caller
   * is not told of: what every answer that names an agent leaves out.
   */
  async function hiddenAgentRefs(
    actor: Caller,
    refs: {
      agentIds: readonly string[];
      releaseIds: readonly string[];
      sessionId?: string | null;
      routineId?: string;
    },
  ) {
    const { viewer } = await viewerFor(authorization, actor);
    return reader.hiddenAgentRefs(actor.ownerId, viewer, {
      sessionId: null,
      ...refs,
    });
  }
  /** The page without the releases of an agent the caller is not told of. */
  async function withAgentsShown(
    actor: Caller,
    page: EventPage,
  ): Promise<EventPage> {
    const releaseIds = releasesNamedIn(page.items);
    if (releaseIds.length === 0) return page;
    const hidden = await hiddenAgentRefs(actor, { agentIds: [], releaseIds });
    return {
      ...page,
      items: page.items.map((event) =>
        withoutHiddenReleases(event, hidden.releaseIds),
      ),
    };
  }
  return {
    hiddenAgentRefs,

    async listSessions(
      actor: Caller,
      query: ListSessionsQuery,
    ): Promise<ListSessionsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
      const { viewer } = await viewerFor(authorization, actor);
      const page = await reader.listSessions(actor.ownerId, query, viewer);
      const channels = await startChannelsOf(
        actor,
        page.items.map((item) => item.slackPlace),
      );
      const routines = routineReader(deps, actor);
      return {
        items: await Promise.all(
          page.items.map(
            async ({ spec, slackPlace, startingRoutine, ...item }, index) => {
              const attached = attachedRepositoriesOf(
                item.attached_repository_ids,
                catalog.repositories,
              );
              return {
                ...item,
                ...(await sessionRoutine(startingRoutine, routines)),
                slack_channel: channels[index] ?? null,
                ...(attached === undefined
                  ? {}
                  : { attached_repositories: attached }),
                runtime: runtimeFor(spec),
              };
            },
          ),
        ),
        next_cursor: page.next_cursor,
      };
    },

    async countSessions(
      actor: Caller,
      query: CountSessionsQuery,
    ): Promise<CountSessionsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
      const { viewer } = await viewerFor(authorization, actor);
      // Not with `q`: a count of unreadable sessions matching it would tell
      // whether their titles hold it. Nor of a day's results: the overview
      // says nothing of work the reader may not see.
      const outOfView =
        deps.fleet !== undefined &&
        query.q === undefined &&
        query.finished_since === undefined &&
        query.failed_since === undefined &&
        query.long_wait === undefined &&
        (await wouldAllow(authorization, actor, "session.workspace_list", {
          kind: "workspace",
          id: actor.ownerId,
        }))
          ? await deps.fleet.outOfViewCounts(actor.ownerId, query, viewer)
          : undefined;
      return {
        ...(await reader.countSessions(actor.ownerId, query, viewer)),
        ...outOfView,
        ...(deps.fleet &&
          (await fleetCounts(authorization, deps.fleet, actor, query, viewer))),
      };
    },

    async getSession(actor: Caller, sessionId: string): Promise<SessionDetail> {
      // The detail asks what else its reader may do, each time of the same
      // person and session.
      const oneRead = authorization.forOneRead?.() ?? authorization;
      await requirePermitted(oneRead, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      return detailOf(actor, sessionId, oneRead);
    },

    // Read through the events the session screen is sent, so an audit read
    // shows no more of a call than that screen does, and less where a result
    // is a person's own (`withheldFromAudit`).
    async auditReadToolCalls(
      actor: Caller,
      sessionId: string,
      turnId: string,
      reason: AuditToolCallsRequest,
    ): Promise<AuditToolCallsResponse> {
      const sequence = Number(turnId);
      // A decision that cannot name the turn would not be recorded.
      if (!/^[1-9]\d*$/.test(turnId) || sequence > INT4_MAX) throw NOT_FOUND();
      await requirePermitted(
        authorization,
        { ...actor, subject: { ...actor.subject, ...reason } },
        "session.audit_read",
        { kind: "session", id: sessionId, turn_id: sequence },
      );
      const withheldResult = withheldFromAudit(
        await reader.auditMcpAccounts(actor.ownerId, sessionId, turnId),
      );
      const calls = new Map<string, AuditToolCallsResponse["calls"][number]>();
      let chars = 0;
      let withheld = false;
      let truncated = false;
      let after: string | undefined;
      for (;;) {
        const page = await reader.readEvents(actor.ownerId, sessionId, {
          ...(after === undefined ? {} : { after }),
          limit: PAGE_LIMIT_MAX,
          maxBytes: AUDIT_TOOL_CALLS_MAX_CHARS,
          turnId,
        });
        if (page === null) throw NOT_FOUND();
        for (const frame of page.items) {
          const deleted =
            frame.data.source_deleted_at !== undefined ||
            frame.data.files_withheld !== undefined;
          if (frame.event === "assistant" || frame.event === "tool_use") {
            const call = eventToolCall(frame.data.data);
            if (call === null || calls.has(call.id)) continue;
            truncated = chars > AUDIT_TOOL_CALLS_MAX_CHARS;
            if (truncated) break;
            withheld ||= deleted;
            chars += deleted ? 0 : (JSON.stringify(call.input)?.length ?? 0);
            calls.set(call.id, {
              tool_call_id: call.id,
              name: call.name,
              ...(deleted ? {} : { input: call.input }),
              result: null,
            });
          } else if (frame.event === "tool_result" && !deleted) {
            const result = eventToolResult(frame.data.data);
            const call = result && calls.get(result.tool_call_id);
            if (!result || !call) continue;
            const { tool_call_id: _, ...shown } = result;
            const why = withheldResult(call.name);
            if (why !== null) {
              call.result_withheld = {
                reason: why,
                is_error: shown.is_error,
                at: frame.data.occurred_at,
              };
              continue;
            }
            chars += shown.text.length;
            call.result = shown;
          }
        }
        const last = page.items.at(-1);
        if (truncated || !page.more || last === undefined) break;
        after = last.id;
      }
      return { calls: [...calls.values()], withheld, truncated };
    },

    // Read-only by construction: it reads through the same reader as
    // getSession and listTurns and allows nothing else on the session.
    async auditRead(
      actor: Caller,
      sessionId: string,
      input: Pick<
        AuthorizationSubject,
        "justification" | "justification_category" | "justification_reference"
      > &
        ListTurnsQuery,
    ): Promise<AuditReadResponse> {
      const { cursor, limit, ...reason } = input;
      await requirePermitted(
        authorization,
        { ...actor, subject: { ...actor.subject, ...reason } },
        "session.audit_read",
        { kind: "session", id: sessionId },
      );
      const session = await detailOf(actor, sessionId);
      const turns = await reader.listTurns(actor.ownerId, sessionId, {
        cursor,
        limit,
      });
      if (!turns) {
        throw NOT_FOUND();
      }
      const page = await shownTurns(actor, turns);
      const hiddenTitles = await reader.auditHiddenTitles(actor.ownerId, [
        sessionId,
        ...[session.forked_from, ...(session.forks ?? [])].flatMap(
          (fork) => (fork && ("id" in fork ? fork.id : fork.session_id)) ?? [],
        ),
      ]);
      // What Slack deleted stays on record, and an audit read shows it.
      const stored = await reader.auditStoredTexts(
        actor.ownerId,
        sessionId,
        page.items.map((turn) => turn.turn_id),
      );
      const tools = await reader.auditToolCalls(
        actor.ownerId,
        sessionId,
        page.items.map((turn) => turn.turn_id),
      );
      // A turn that carries answers on holds what was typed where they were
      // given, whatever channel its request came from.
      const answeredInSlack =
        hiddenTitles === null
          ? new Map<string, boolean>()
          : await reader.auditAnsweredInSlack(
              actor.ownerId,
              sessionId,
              page.items.map((turn) => turn.turn_id),
            );
      const shownTitle = (id: string | null, title: string | null) =>
        id !== null && hiddenTitles?.has(id) ? null : title;
      return {
        session: {
          ...session,
          title: shownTitle(sessionId, session.title),
          ...(session.forked_from && {
            forked_from: {
              ...session.forked_from,
              title: shownTitle(
                session.forked_from.session_id,
                session.forked_from.title,
              ),
            },
          }),
          ...(session.forks && {
            forks: session.forks.map((fork) => ({
              ...fork,
              title: shownTitle(fork.id, fork.title),
            })),
          }),
        },
        turns: {
          ...page,
          items: (
            await withRunWordsShown(
              deps.rulesOf,
              sessionId,
              page.items.map((turn) => ({
                ...turn,
                message: stored.get(turn.turn_id)?.message ?? turn.message,
              })),
            )
          ).map((turn) => {
            // A platform rerun keeps the channel and drops the link.
            const fromSlack =
              answeredInSlack.get(turn.turn_id) ??
              (turn.channel === "slack" || turn.slack_permalink !== null);
            const hidden = hiddenFromAudit(
              hiddenTitles !== null,
              fromSlack ? "slack_instruction" : "web_text",
            );
            const kept = stored.get(turn.turn_id);
            return {
              // The setting wins over what was deleted. The answer is the
              // agent's own words, which the setting does not cover.
              ...(hidden ? turnRecordFields(turn) : turn),
              terminal_reason: kept?.terminal_reason ?? turn.terminal_reason,
              message_hidden: hidden,
              author_kind: hidden ? null : (kept?.author_kind ?? null),
              answer: kept?.answer ?? null,
              answer_archived: kept?.answer_archived ?? false,
              tools: tools.get(turn.turn_id) ?? [],
            };
          }),
        },
        title_hidden: hiddenTitles?.has(sessionId) === true,
      };
    },

    async listTurns(
      actor: Caller,
      sessionId: string,
      query: ListTurnsQuery,
    ): Promise<ListTurnsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const page = await reader.listTurns(
        actor.ownerId,
        sessionId,
        query,
        readBy(actor),
      );
      if (!page) {
        throw NOT_FOUND();
      }
      const shown = await shownTurns(actor, page);
      return {
        ...shown,
        items: await withRunWordsShown(
          deps.rulesOf,
          sessionId,
          await withFileNamesShown(deps.rulesOf, sessionId, shown.items),
        ),
      };
    },

    async getTurn(
      actor: Caller,
      sessionId: string,
      turnId: string,
    ): Promise<TurnDetail> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const turn = await reader.getTurn(
        actor.ownerId,
        sessionId,
        turnId,
        readBy(actor),
      );
      if (!turn) {
        throw NOT_FOUND();
      }
      const [shown] = await withRunWordsShown(
        deps.rulesOf,
        sessionId,
        await withFileNamesShown(
          deps.rulesOf,
          sessionId,
          await shownTurnsOf(actor, [
            await withRoutine(turn, routineReader(deps, actor)),
          ]),
        ),
      );
      if (!shown) throw NOT_FOUND();
      return shown;
    },

    async readEvents(
      actor: Caller,
      sessionId: string,
      query: ReadEventsQuery,
      again = false,
    ): Promise<EventPage> {
      await requireSessionRead(authorization, actor, sessionId, again);
      const read = await reader.readEvents(
        actor.ownerId,
        sessionId,
        query,
        readBy(actor),
      );
      if (!read) {
        throw NOT_FOUND();
      }
      const page = await withAgentsShown(actor, read);
      if (!page.items.some(keepsBudgetAmounts)) return page;
      const session = await reader.getSession(actor.ownerId, sessionId);
      return (await seesBudgetAmounts(authorization, actor, session?.agent?.id))
        ? page
        : { ...page, items: page.items.map(withoutBudgetAmounts) };
    },

    // Any principal of the issuing owner's partition may read a receipt,
    // not only the one that issued the command; another owner sees the same
    // 404 as for a receipt that never existed, and so does anyone outside
    // the share of the session it names.
    async getReceipt(actor: Caller, receiptId: string): Promise<ReceiptRead> {
      // Resolve only within the caller's partition. A null session would
      // incorrectly require an agent key to read across all agents.
      const receipt = await reader.getReceipt(actor.ownerId, receiptId);
      // A receipt names an agent or release only to those who may use it:
      // one aimed at a private agent they may not use is not
      // there for them, and one on a session they see is shown without the
      // ids the table in receipt-agent-refs.ts lists. This comes before the
      // permission check, so a refusal never tells a hidden receipt from a
      // missing one.
      let hidden: Awaited<ReturnType<SessionReader["hiddenAgentRefs"]>> | null =
        null;
      // The one answer for a receipt that is not there and one the caller may
      // not read, by who asks alone: a key without the scope or whose
      // creator is gone is refused, whatever it asked for. A key of one agent
      // reads no receipt outside it, so for it no session at all is no
      // refusal.
      const notThere = async (): Promise<never> => {
        await requirePermitted(authorization, actor, "session.read", {
          kind: "session",
          id: null,
        }).catch((error: unknown) => {
          if (refusalReasonOf(error) !== "agent_ceiling") throw error;
        });
        throw NOT_FOUND();
      };
      if (receipt === null) return notThere();
      const onWorkspace = { kind: "workspace", id: actor.ownerId } as const;
      // As GET /v1/members/{user_id}/api-keys: a person's key is there for
      // them and for who manages members.
      if (
        onAnothersKey(receipt, viewerOf(actor).userId) &&
        !(await wouldAllow(authorization, actor, "member.manage", onWorkspace))
      ) {
        return notThere();
      }
      // Asked apart from the ids below: the receipt's actor may be another
      // agent, whose being hidden does not hide the routine.
      const routineId = targetRoutineOf(receipt);
      if (routineId !== null) {
        const of = { agentIds: [], releaseIds: [], routineId };
        const { agentIds } = await hiddenAgentRefs(actor, of);
        if (agentIds.size > 0) return notThere();
      }
      const refs = agentRefsOf(receipt);
      const sessionId =
        "session_id" in receipt.target_ref
          ? receipt.target_ref.session_id
          : null;
      if (
        refs.agentIds.length > 0 ||
        refs.releaseIds.length > 0 ||
        (sessionId !== null && agentRefsRowOf(receipt) !== undefined)
      ) {
        hidden = await hiddenAgentRefs(actor, { ...refs, sessionId });
        if (targetsHidden(receipt, hidden)) return notThere();
      }
      const agentId = settingsAgentOf(receipt);
      // A binding receipt is read as its agent's settings, so it hides with it.
      if (agentId !== null && hidden?.agentIds.has(agentId.toLowerCase())) {
        return notThere();
      }
      try {
        await (agentId === null
          ? requirePermitted(authorization, actor, "session.read", {
              kind: "session",
              id: sessionId,
            })
          : requirePermitted(authorization, actor, "agent.settings_read", {
              kind: "agent",
              id: agentId,
            }));
      } catch (error) {
        // A session cleaned up or hidden keeps its own words.
        if (refusalReasonOf(error) === null) throw error;
        return notThere();
      }
      const named = await withOwnAccountReason(
        await withRoutineNameShown(
          deps.rulesOf,
          actor.ownerId,
          hidden === null ? receipt : maskAgentRefs(receipt, hidden),
        ),
        actor,
        (sessionId, turnId) => reader.getTurn(actor.ownerId, sessionId, turnId),
      );
      const file = memoryFileIn(receipt);
      const masked =
        file === null
          ? named
          : withMemoryFileShown(
              named,
              await reader.memoryFileShown(
                {
                  ...(await viewerFor(authorization, actor)),
                  manages:
                    agentId !== null &&
                    (await wouldAllow(authorization, actor, "agent.manage", {
                      kind: "agent",
                      id: agentId,
                    })),
                },
                file,
              ),
            );
      // As GET /v1/workspace/api-connections: who manages them lists them.
      const shown =
        namesWorkspaceConnection(receipt) &&
        !(await wouldAllow(
          authorization,
          actor,
          "api_connection.manage",
          onWorkspace,
        ))
          ? withoutNames(masked)
          : masked;
      if (countsAllMemory(receipt)) {
        return (await wouldAllow(
          authorization,
          actor,
          // The primary owner's alone, as this number is.
          "audit_retention.manage",
          onWorkspace,
        ))
          ? shown
          : withoutMemoryCount(shown);
      }
      return receiptKeepsBudget(receipt) &&
        !(await seesBudgetAmounts(authorization, actor, agentId))
        ? withoutReceiptBudget(shown)
        : shown;
    },
  };
}
