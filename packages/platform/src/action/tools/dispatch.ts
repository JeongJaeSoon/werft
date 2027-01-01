import {
  type ActionResult,
  type AgentGitHubSettings,
  GITHUB_MCP_FIXED_TOOLS,
  GITHUB_MCP_SERVER,
  GITHUB_MCP_TOOL_ARGUMENTS,
  GITHUB_MCP_TOOL_CLASSES,
  GITHUB_MCP_TOOL_DESCRIPTIONS,
  GITHUB_MCP_TOOL_FEATURES,
  GITHUB_MCP_TOOL_FOR_ANY_REQUESTER,
  GITHUB_MCP_TOOL_OUTPUTS,
  GITHUB_MCP_TOOL_SWITCHES,
  GITHUB_MCP_TOOL_WRITES_AT_ONCE,
  type GitHubCeiling,
  type GitHubMcpTool,
  type GitHubPolicySource,
  MCP_TOOL_PREFIX,
  type ReceiptActor,
} from "@werft-ai/contracts";
import {
  type AgentError,
  type AgentPlace,
  agentError,
  type PlainAgentErrorCode,
  withoutType,
  wrongInputError,
} from "@werft-ai/contracts/agent-error";
import { z } from "zod";
import {
  type AuthorizationPolicy,
  SHARED_TOOLS_ERRORS,
  type SharedToolsRefusal,
} from "../../access-control/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import {
  type AttemptRequesterRefusal,
  refusedCallActor,
} from "../../workers/index.ts";
import { callApproved } from "./approval.ts";
import type {
  GitHubMcpServices,
  ToolContext,
  ToolHandlers,
} from "./handler.ts";
import { actorFor } from "./session-bound.ts";
import {
  type GitHubSwitch,
  switchOffError,
  toolErrorOf,
} from "./tool-error.ts";

const SWITCHES = ["actions", "workflows", "review", "merge"] as const;
const isSwitch = (feature: string | null): feature is GitHubSwitch =>
  (SWITCHES as readonly (string | null)[]).includes(feature);

type SwitchState = {
  github: AgentGitHubSettings;
  ceiling?: GitHubCeiling | undefined;
  neverMerges: boolean;
  unasked?: boolean | undefined;
};

/** Why no pull request is merged now, whatever the switches say, or null. */
function mergesNot(
  state: Pick<SwitchState, "neverMerges" | "unasked">,
): AgentError | null {
  if (state.neverMerges) return agentError("MERGES_NOT_HERE");
  return state.unasked ? agentError("MERGE_NOT_ASKED") : null;
}

/** Why a switch is off now; null while it is on. */
function switchOff(
  feature: GitHubSwitch,
  state: SwitchState,
  place: AgentPlace,
): AgentError | null {
  const never = feature === "merge" ? mergesNot(state) : null;
  if (never !== null) return never;
  const agentOff = state.github.features[feature] !== true;
  // A ceiling that was not read says nothing: the gate reads it again.
  const ceilingOff = state.ceiling?.[feature] === false;
  if (!agentOff && !ceilingOff) return null;
  return switchOffError(
    feature,
    agentOff && ceilingOff ? "both" : agentOff ? "agent" : "ceiling",
    place,
  );
}

/** The switch each tool is refused without, by engine name. */
const SWITCHED_TOOLS = new Map<string, GitHubSwitch>(
  Object.entries(GITHUB_MCP_TOOL_SWITCHES).flatMap(([tool, needs]) =>
    isSwitch(needs)
      ? [[`${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__${tool}`, needs] as const]
      : [],
  ),
);

/**
 * What a call of `tool`, an engine name, would be refused with because its
 * switch is off, or null. Asked before a person is: nobody approves a call
 * that is refused all the same.
 */
export async function switchedOff(
  store: Pick<GitHubMcpStore, "sessionState">,
  call: { sessionId: string; attemptId: string; tool: string },
  consoleOrigin: string | null,
): Promise<AgentError | null> {
  const feature = SWITCHED_TOOLS.get(call.tool);
  if (feature === undefined) return null;
  const state = await store.sessionState(call.sessionId, call.attemptId);
  if (state === null || state.github === null) return null;
  const { github, ceiling, neverMerges, unasked, agentId } = state;
  return switchOff(
    feature,
    { github, ceiling, neverMerges, unasked },
    { consoleOrigin, agentId },
  );
}

/**
 * A tool's answer: the envelope as `structuredContent`, and the same JSON as
 * `text` for a client that reads only content. `isError` is for a call that
 * was wrong or a server fault; any other error is a normal result.
 */
export function toolAnswer(envelope: ActionResult<unknown>) {
  const isError =
    "error" in envelope &&
    (envelope.error.code === "bad_request" ||
      envelope.error.code === "internal_error");
  return {
    content: [{ type: "text", text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    ...(isError ? { isError: true } : {}),
  };
}

/** The same answer, for a worker whose schema of it names no `type`. */
export function withoutErrorType(
  answered: ReturnType<typeof toolAnswer>,
): ReturnType<typeof toolAnswer> {
  const envelope = answered.structuredContent;
  return "error" in envelope
    ? toolAnswer({ error: withoutType(envelope.error) })
    : answered;
}

/** A name the contracts define a tool under, listed or not. */
export function definedTool(name: unknown): GitHubMcpTool | null {
  return typeof name === "string" &&
    Object.hasOwn(GITHUB_MCP_TOOL_ARGUMENTS, name)
    ? (name as GitHubMcpTool)
    : null;
}

/** A defined tool that this server can ever list. */
export function servedTool(name: unknown): GitHubMcpTool | null {
  const tool = definedTool(name);
  return tool !== null &&
    (GITHUB_MCP_FIXED_TOOLS as readonly string[]).includes(tool)
    ? tool
    : null;
}

/** `outputSchema` must be an object schema at its root. */
function outputSchemaOf(tool: GitHubMcpTool) {
  return {
    type: "object",
    ...z.toJSONSchema(GITHUB_MCP_TOOL_OUTPUTS[tool], {
      io: "output",
      unrepresentable: "any",
    }),
  };
}

/** The `tools/list` entries for these tools. */
export function describeTools(tools: readonly GitHubMcpTool[]) {
  return tools.map((name) => ({
    name,
    description: GITHUB_MCP_TOOL_DESCRIPTIONS[name],
    inputSchema: z.toJSONSchema(GITHUB_MCP_TOOL_ARGUMENTS[name], {
      io: "input",
      unrepresentable: "any",
    }),
    outputSchema: outputSchemaOf(name),
    // The policy unit the tool is judged under; `_meta` is MCP's slot for
    // fields a client need not understand.
    _meta: { class: GITHUB_MCP_TOOL_CLASSES[name] },
  }));
}

/** What one `tools/call` is, once the session behind it has been read. */
export type ToolCall = {
  grant: { sessionId: string; attemptId: string };
  tool: GitHubMcpTool;
  args: unknown;
  requestId: string;
  /** `performance.now()` at the start of the whole call. */
  startedAt: number;
  github: AgentGitHubSettings;
  state: {
    ownerId: string;
    agentId: string;
    actor: ReceiptActor;
    source: GitHubPolicySource;
    enabled: boolean;
    /** The workspace ceiling now; absent when it was not read. */
    ceiling?: GitHubCeiling;
    /** A look-around run's turn: only tools that read are served. */
    readsOnly: boolean;
    /** A session a routine opened to update packages: a person merges. */
    neverMerges: boolean;
    /** A turn no person asked for: nothing is merged in it. */
    unasked?: boolean;
    /** Why the tools are refused for who asked; null when they are not. */
    requesterRefusal: AttemptRequesterRefusal | null;
    /** Why they are refused in the session's channel, `list_repositories` too. */
    channelRefusal: SharedToolsRefusal | null;
    /** The turn `requesterRefusal` was judged on; null between turns. */
    turnId: string | null;
  };
};

/** What the agent is told of a refused call. It never says who took part. */
export const REQUESTER_ERRORS = {
  mcp_place_external: "GUEST_TOOK_PART",
  mcp_place_unconfirmed: "GUEST_TOOK_PART",
  attempt_outside_requester: "GUEST_TOOK_PART",
  session_outside_requester: "GUEST_TOOK_PART",
  attempt_no_turn: "NO_TURN_YET",
} as const satisfies Record<AttemptRequesterRefusal, PlainAgentErrorCode>;

/**
 * Why the GitHub tools and a push are refused now, and what the agent is told
 * of it: for who asked (`requester`), or for the session's `channel`.
 */
export function gitHubCallRefusal(
  requester: AttemptRequesterRefusal | null,
  channel: SharedToolsRefusal | null,
): {
  reason: AttemptRequesterRefusal | SharedToolsRefusal;
  error: AgentError;
} | null {
  if (requester !== null) {
    return {
      reason: requester,
      error: agentError(REQUESTER_ERRORS[requester]),
    };
  }
  return channel === null
    ? null
    : { reason: channel, error: agentError(SHARED_TOOLS_ERRORS[channel]) };
}

/**
 * The pipeline every tool shares: the feature gate, argument validation, the
 * tool's handler, and the envelope. Authorization, credentials and receipts
 * stay with the services the handlers call.
 */
export function createToolDispatcher(deps: {
  handlers: ToolHandlers;
  store: Pick<
    GitHubMcpStore,
    "recordToolCall" | "recordRequesterRefusal" | "spendApproval"
  >;
  /** Told when the receipt of a `gitHubCallRefusal` could not be written. */
  onRecordError?: (
    error: unknown,
    context: { tool: GitHubMcpTool; sessionId: string; requestId: string },
  ) => void;
  /** What a kept allow is judged again on (`callApproved`). */
  authorization: AuthorizationPolicy;
  /** Where a policy that throws while judging a kept allow is logged. */
  onJudgeError?: (
    error: unknown,
    context: { sessionId: string; requestId: string },
  ) => void;
  /** The session services for a call bound to this session. */
  services: (sessionId: string) => GitHubMcpServices;
  consoleOrigin: string | null;
}) {
  return async function dispatch(call: ToolCall) {
    const { grant, tool, args, requestId, startedAt, github, state } = call;
    const { agentId, ceiling, neverMerges, unasked } = state;
    const place = { consoleOrigin: deps.consoleOrigin, agentId };
    const switches = { github, ceiling, neverMerges, unasked };
    const failed = (error: AgentError) => toolAnswer({ error });
    // The tool stays listed so the session's config never moves: its refusal
    // is the answer, in the model's turn.
    const feature = GITHUB_MCP_TOOL_FEATURES[tool];
    if (state.source !== "release" && !state.enabled) {
      return failed(agentError("GITHUB_DISABLED", { place }));
    }
    if (isSwitch(feature)) {
      // Named here with where it is off, before the gate would refuse it.
      const off = switchOff(feature, switches, place);
      if (off !== null) return failed(off);
    } else if (feature !== null && !github.features[feature]) {
      return failed(agentError("FEATURE_OFF", { place }));
    }
    if (state.readsOnly && GITHUB_MCP_TOOL_WRITES_AT_ONCE[tool]) {
      return failed(agentError("LOOK_AROUND_READS_ONLY"));
    }
    const never =
      GITHUB_MCP_TOOL_SWITCHES[tool] === "merge" ? mergesNot(state) : null;
    if (never !== null) return failed(never);
    const lent = gitHubCallRefusal(
      GITHUB_MCP_TOOL_FOR_ANY_REQUESTER[tool] ? null : state.requesterRefusal,
      state.channelRefusal,
    );
    if (lent !== null) {
      const { reason, error } = lent;
      try {
        await deps.store.recordRequesterRefusal({
          ownerId: state.ownerId,
          sessionId: grant.sessionId,
          attemptId: grant.attemptId,
          tool,
          turnId: state.turnId,
          agentId: state.agentId,
          actor: refusedCallActor(reason, state.actor),
          reason,
          message: error.message,
        });
      } catch (fault) {
        // Refused all the same: only the record is missing.
        deps.onRecordError?.(fault, {
          tool,
          sessionId: grant.sessionId,
          requestId,
        });
      }
      return failed(error);
    }
    const parsed = GITHUB_MCP_TOOL_ARGUMENTS[tool].safeParse(args ?? {});
    if (!parsed.success) return failed(wrongInputError(parsed.error.issues));
    const unapproved = await callApproved(deps, {
      grant,
      tool,
      // An object: every tool's schema, which it just passed, is one.
      args: (args ?? {}) as Record<string, unknown>,
      requestId,
    });
    if (unapproved !== null) return failed(unapproved);
    const actor = actorFor(state.ownerId, state.actor, requestId);
    const { sessionId } = grant;
    const mergeOff = switchOff("merge", switches, place);
    const context: ToolContext = {
      services: deps.services(sessionId),
      actor,
      receiptActor: state.actor,
      sessionId,
      attemptId: grant.attemptId,
      mergingHere: {
        on: mergeOff === null,
        ...(mergeOff?.who && { who: mergeOff.who }),
        ...(mergeOff?.where && { where: mergeOff.where }),
      },
      // The state read and the validation above are inside the wait. No wait
      // asked for (omitted or 0) leaves the option out; a spent budget is
      // `waitMs: 0`, which the services treat as a deadline already passed.
      waitLeft: (seconds) =>
        seconds === undefined || seconds === 0
          ? {}
          : {
              waitMs: Math.max(
                0,
                seconds * 1000 - (performance.now() - startedAt),
              ),
            },
    };
    // Recorded before the handler runs, so a turn cut off mid-call never
    // reads as one that wrote nothing.
    if (GITHUB_MCP_TOOL_WRITES_AT_ONCE[tool]) {
      const recorded = await deps.store.recordToolCall({
        ownerId: state.ownerId,
        sessionId,
        attemptId: grant.attemptId,
        tool,
        requestId,
        actor: state.actor,
      });
      // Fenced out: nothing was recorded, and GitHub is not called.
      if (recorded.outcome !== "recorded") {
        return failed(agentError("LEASE_EXPIRED"));
      }
    }
    try {
      // The table pairs each tool with its own argument type; the lookup by a
      // runtime name cannot, so the pairing is asserted here, once.
      const handler = deps.handlers[tool] as (
        context: ToolContext,
        args: unknown,
      ) => ReturnType<ToolHandlers[GitHubMcpTool]>;
      return toolAnswer(await handler(context, parsed.data));
    } catch (error) {
      const told = toolErrorOf(error, place);
      if (told === null) throw error;
      return failed(told);
    }
  };
}
