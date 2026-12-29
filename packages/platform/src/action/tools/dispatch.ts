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
  GITHUB_WORK_SWITCHES,
  type GitHubCeiling,
  type GitHubMcpTool,
  type GitHubPolicySource,
  type GitHubSwitchesResponse,
  githubMcpTools,
  MCP_TOOL_PREFIX,
  type ReceiptActor,
} from "@werft-ai/contracts";
import { z } from "zod";
import {
  type AuthorizationPolicy,
  SessionServiceError,
  SHARED_TOOLS_HINTS,
  type SharedToolsRefusal,
} from "../../access-control/index.ts";
import type { GitHubMcpStore } from "../../github/ports/github-mcp.ts";
import {
  type AttemptRequesterRefusal,
  refusedCallActor,
} from "../../workers/index.ts";
import { refusalFromServiceError, refusalOf } from "../refusal.ts";
import { callApproved } from "./approval.ts";
import {
  type GitHubMcpServices,
  refused,
  type ToolContext,
  type ToolHandlers,
} from "./handler.ts";
import { withMergeHint } from "./merge-refusals.ts";
import { actorFor } from "./session-bound.ts";

/** The console's name of each switch a refusal names (apps/web agentGitHub.feature.*). */
const SWITCH_LABELS = {
  actions: {
    en: "Run workflows",
    ko: "workflow 실행",
    ja: "ワークフローの実行",
  },
  workflows: {
    en: "Edit workflow files and read CI results",
    ko: "workflow 파일 고치고 CI 결과 보기",
    ja: "ワークフローファイルの編集と CI 結果の確認",
  },
  review: {
    en: "Approve reviews",
    ko: "리뷰 승인",
    ja: "レビューの承認",
  },
  merge: {
    en: "Merge PRs",
    ko: "PR 병합",
    ja: "PR のマージ",
  },
} as const;
type Switch = keyof typeof SWITCH_LABELS;
const isSwitch = (feature: string | null): feature is Switch =>
  feature !== null && Object.hasOwn(SWITCH_LABELS, feature);

/** What the agent cannot do while a switch is off, and what it does instead. */
const CANNOT: Record<Switch, readonly [cannot: string, instead: string]> = {
  actions: [
    "run workflows",
    "Do not start the workflow another way, and do not push a commit only to make it run. Pushes the work itself needs are fine.",
  ],
  workflows: [
    "push workflow files or read CI results",
    "Do not do it another way.",
  ],
  review: ["approve reviews", "Do not approve it another way."],
  merge: [
    "merge pull requests",
    "Do not get it merged another way, such as with `git push` or `gh`.",
  ],
};

/**
 * Where a switch is off, and who turns it on: the agent's GitHub settings
 * (an agent manager or a workspace owner), the workspace ceiling (a workspace
 * owner only), or both, the ceiling first. A session on a release's settings
 * keeps the agent's side it started with.
 */
export function switchOffDetails(
  feature: Switch,
  offIn: "agent" | "ceiling" | "both",
  source: GitHubPolicySource = "agent",
) {
  const label = SWITCH_LABELS[feature];
  const [cannot, instead] = CANNOT[feature];
  const where =
    offIn === "agent"
      ? "Werft's settings stop it, not GitHub: it is off in this agent's GitHub settings, where an agent manager or a workspace owner turns it on."
      : offIn === "ceiling"
        ? "Werft's settings stop it, not GitHub: it is off for the whole workspace in App integrations > GitHub, where only a workspace owner turns it on."
        : "Werft's settings stop it, not GitHub: it is off for the whole workspace in App integrations > GitHub and in this agent's GitHub settings. A workspace owner turns it on for the workspace first, then an agent manager or a workspace owner for the agent.";
  const then =
    source === "release" && offIn !== "ceiling"
      ? "This session keeps the agent's settings it started with, so only a session started after the change can do it."
      : "Once it is on, it works in this same conversation from the person's next message: tell them to ask again here.";
  return {
    reason_code: `${feature}_off` as const,
    off_in: offIn,
    switch_labels: SWITCH_LABELS[feature],
    hint: `This agent cannot ${cannot}: "${label.en}" ("${label.ko}" in Korean, "${label.ja}" in Japanese) is off for it. Tell the person that this agent cannot do it, and where it is turned on. ${instead} ${where} ${then}`,
  };
}

const NEVER_MERGES = {
  reason_code: "package_updates_never_merge",
  hint: `This agent cannot merge pull requests in this session: it updates packages for a routine, or goes on from a session that does. No setting changes that. Tell the person that you cannot do it here, and that they can merge on GitHub, or ask in a new session that does not go on from this one. ${CANNOT.merge[1]}`,
} as const;

type SwitchState = {
  github: AgentGitHubSettings;
  source: GitHubPolicySource;
  ceiling?: GitHubCeiling | undefined;
  neverMerges: boolean;
};

/** Why a switch is off now; null while it is on. */
function switchOff(
  feature: Switch,
  state: SwitchState,
): { hint: string } | null {
  if (state.neverMerges && feature === "merge") return NEVER_MERGES;
  const agentOff = state.github.features[feature] !== true;
  // A ceiling that was not read says nothing: the gate reads it again.
  const ceilingOff = state.ceiling?.[feature] === false;
  if (!agentOff && !ceilingOff) return null;
  return switchOffDetails(
    feature,
    agentOff && ceilingOff ? "both" : agentOff ? "agent" : "ceiling",
    state.source,
  );
}

function switchesOf(state: SwitchState): GitHubSwitchesResponse {
  const of = (feature: Switch) => {
    const off = switchOff(feature, state);
    return { on: off === null, hint: off?.hint ?? null };
  };
  return {
    approve_reviews: of(GITHUB_WORK_SWITCHES.approve_reviews),
    run_workflows: of(GITHUB_WORK_SWITCHES.run_workflows),
    merge_pull_requests: of(GITHUB_WORK_SWITCHES.merge_pull_requests),
  };
}

/** The switch each tool is refused without, by engine name. */
const SWITCHED_TOOLS = new Map<string, Switch>(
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
): Promise<string | null> {
  const feature = SWITCHED_TOOLS.get(call.tool);
  if (feature === undefined) return null;
  const state = await store.sessionState(call.sessionId, call.attemptId);
  if (state === null || state.github === null) return null;
  const { github, source, ceiling, neverMerges } = state;
  return (
    switchOff(feature, { github, source, ceiling, neverMerges })?.hint ?? null
  );
}

/**
 * A tool's answer: the envelope as `structuredContent`, and the same JSON as
 * `text` for a client that reads only content. `isError` is for a call that
 * was wrong (`validation_error`) or a server fault; any other refusal is a
 * normal result.
 */
export function toolAnswer(envelope: ActionResult<unknown>) {
  const isError =
    !envelope.ok &&
    (envelope.refusal.code === "validation_error" ||
      envelope.refusal.code === "internal_error");
  return {
    content: [{ type: "text", text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    ...(isError ? { isError: true } : {}),
  };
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
    /** Why the tools are refused for who asked; null when they are not. */
    requesterRefusal: AttemptRequesterRefusal | null;
    /** Why they are refused in the session's channel, `list_repositories` too. */
    channelRefusal: SharedToolsRefusal | null;
    /** The turn `requesterRefusal` was judged on; null between turns. */
    turnId: string | null;
  };
};

const OUTSIDE_REQUESTER_HINT =
  "The GitHub tools (pull requests, issues, reviews, CI, pushes, workflow runs), reading included, are off for now, because a guest or someone who could not be confirmed took part in this work. Attaching an allowed repository, cloning and fetching still work. A member of the workspace can ask to go on with this work.";
/** What the agent is told of a refused call. It never says who took part. */
export const REQUESTER_REFUSAL_HINTS: Record<AttemptRequesterRefusal, string> =
  {
    mcp_place_external: OUTSIDE_REQUESTER_HINT,
    mcp_place_unconfirmed: OUTSIDE_REQUESTER_HINT,
    attempt_outside_requester: OUTSIDE_REQUESTER_HINT,
    session_outside_requester:
      "The GitHub tools (pull requests, issues, reviews, CI, pushes, workflow runs), reading included, are off while you carry on by yourself, because a guest or someone who could not be confirmed took part in this work. Attaching an allowed repository, cloning and fetching still work. They are on again once a member of the workspace writes in this session.",
    attempt_no_turn: "The GitHub tools are off before a turn has started.",
  };

/**
 * Why the GitHub tools and a push are refused now, and what the agent is told
 * of it: for who asked (`requester`), or for the session's `channel`.
 */
export function gitHubCallRefusal(
  requester: AttemptRequesterRefusal | null,
  channel: SharedToolsRefusal | null,
): {
  reason: AttemptRequesterRefusal | SharedToolsRefusal;
  message: string;
} | null {
  if (requester !== null) {
    return { reason: requester, message: REQUESTER_REFUSAL_HINTS[requester] };
  }
  return channel === null
    ? null
    : { reason: channel, message: SHARED_TOOLS_HINTS[channel] };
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
}) {
  return async function dispatch(call: ToolCall) {
    const { grant, tool, args, requestId, startedAt, github, state } = call;
    // A run started directly and approving a review each have their own switch; the code names it, and where it is off. The agent's
    // side is off here (its settings are why the tool is refused); the
    // ceiling may be off too.
    const off = () => {
      const feature = GITHUB_MCP_TOOL_FEATURES[tool];
      return refusalOf(
        tool,
        "feature_off",
        isSwitch(feature)
          ? switchOffDetails(
              feature,
              state.ceiling?.[feature] === false ? "both" : "agent",
              state.source,
            )
          : undefined,
      );
    };
    if (state.source === "release") {
      if (!githubMcpTools(github).includes(tool)) {
        return toolAnswer(refused(off()));
      }
    } else {
      // The tool stays listed so the session's config never moves: its
      // refusal is the answer, in the model's turn.
      const feature = GITHUB_MCP_TOOL_FEATURES[tool];
      const code = !state.enabled
        ? "github_disabled"
        : feature !== null && !github.features[feature]
          ? "feature_off"
          : null;
      if (code === "feature_off") return toolAnswer(refused(off()));
      if (code !== null) return toolAnswer(refused(refusalOf(tool, code)));
    }
    // On for the agent, off in the ceiling: the same code, naming the
    // ceiling, before the gate would refuse it as over_workspace_ceiling.
    const switched = GITHUB_MCP_TOOL_FEATURES[tool];
    if (isSwitch(switched) && state.ceiling?.[switched] === false) {
      return toolAnswer(
        refused(
          refusalOf(tool, "feature_off", switchOffDetails(switched, "ceiling")),
        ),
      );
    }
    if (state.readsOnly && GITHUB_MCP_TOOL_WRITES_AT_ONCE[tool]) {
      return toolAnswer(
        refused(
          refusalOf(tool, "forbidden", {
            reason_code: "look_around_reads_only",
          }),
        ),
      );
    }
    if (state.neverMerges && GITHUB_MCP_TOOL_SWITCHES[tool] === "merge") {
      return toolAnswer(refused(refusalOf(tool, "forbidden", NEVER_MERGES)));
    }
    const lent = gitHubCallRefusal(
      GITHUB_MCP_TOOL_FOR_ANY_REQUESTER[tool] ? null : state.requesterRefusal,
      state.channelRefusal,
    );
    if (lent !== null) {
      const { reason, message } = lent;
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
          message,
        });
      } catch (error) {
        // Refused all the same: only the record is missing.
        deps.onRecordError?.(error, {
          tool,
          sessionId: grant.sessionId,
          requestId,
        });
      }
      return toolAnswer(
        refused(
          refusalOf(tool, "forbidden", {
            reason_code: reason,
            hint: message,
          }),
        ),
      );
    }
    const parsed = GITHUB_MCP_TOOL_ARGUMENTS[tool].safeParse(args ?? {});
    if (!parsed.success) {
      return toolAnswer(
        refused(
          refusalOf(tool, "validation_error", {
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          }),
        ),
      );
    }
    const unapproved = await callApproved(deps, {
      grant,
      tool,
      // An object: every tool's schema, which it just passed, is one.
      args: (args ?? {}) as Record<string, unknown>,
      requestId,
    });
    if (unapproved !== null) {
      return toolAnswer(refused(refusalOf(tool, "forbidden", unapproved)));
    }
    const actor = actorFor(state.ownerId, state.actor, requestId);
    const { sessionId } = grant;
    const context: ToolContext = {
      services: deps.services(sessionId),
      actor,
      receiptActor: state.actor,
      sessionId,
      attemptId: grant.attemptId,
      switches: switchesOf({
        github,
        source: state.source,
        ceiling: state.ceiling,
        neverMerges: state.neverMerges,
      }),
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
        return toolAnswer(refused(refusalOf(tool, "lease_expired")));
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
      if (error instanceof SessionServiceError) {
        const refusal = refusalFromServiceError(tool, error);
        // The gate says where merging is off; the switch's name and who
        // turns it on are added here, as for the switches judged above.
        const offIn = refusal.details?.off_in;
        if (
          refusal.details?.reason_code === "merge_off" &&
          (offIn === "agent" || offIn === "ceiling" || offIn === "both")
        ) {
          return toolAnswer(
            refused({
              ...refusal,
              details: {
                ...refusal.details,
                ...switchOffDetails("merge", offIn, state.source),
              },
            }),
          );
        }
        return toolAnswer(
          refused(
            GITHUB_MCP_TOOL_SWITCHES[tool] === "merge"
              ? withMergeHint(refusal)
              : refusal,
          ),
        );
      }
      throw error;
    }
  };
}
