import {
  type ListSlackAppApprovalsQuery,
  type ListSlackAppApprovalsResponse,
  missingSlackFeatures,
  SLACK_APP_APPROVALS_PAGE_SIZE,
  SLACK_FEATURE_ID_VALUES,
  type SlackAppApproval,
  type SlackAppApprovalState,
  type SlackAppApprovalStep,
  type SlackMissingFeature,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SECRET_STORE_OFF,
  type SurfaceAppApproval,
  type SurfaceAppApprovalStep,
  type SurfaceAppApprovalStore,
  wouldAllow,
} from "@werft-ai/platform";
import type { SlackConfigTokens } from "./slack-config-token.ts";
import { consoleUserOf } from "./slack-install-service.ts";

const ACTION = "binding.manage" as const;

const STATE_ORDER: Record<SlackAppApprovalState, number> = {
  needs_approval: 0,
  unfinished: 1,
  approved: 2,
};

const stepView = (
  step: SurfaceAppApprovalStep | null,
): SlackAppApprovalStep | null =>
  step && {
    at: step.at.toISOString(),
    by: step.by && {
      user_id: step.by.userId,
      display_name: step.by.displayName,
    },
  };

function stateOf(app: SurfaceAppApproval): SlackAppApprovalState {
  if (missingSlackFeatures(app).length === 0) return "approved";
  const started = app.lastStarted?.at.getTime() ?? 0;
  return started > (app.lastApproved?.at.getTime() ?? 0)
    ? "unfinished"
    : "needs_approval";
}

const approvalView = (app: SurfaceAppApproval): SlackAppApproval => ({
  slack_app_id: app.slackAppId,
  agent: app.agent,
  team_name: app.teamName,
  state: stateOf(app),
  missing_features: missingSlackFeatures(app),
  last_started: stepView(app.lastStarted),
  last_approved: stepView(app.lastApproved),
});

/** What is left first, the agent people used last at the top of each state. */
const byWhatToDoNext = (a: SurfaceAppApproval, b: SurfaceAppApproval) =>
  STATE_ORDER[stateOf(a)] - STATE_ORDER[stateOf(b)] ||
  (b.lastUsedAt?.getTime() ?? 0) - (a.lastUsedAt?.getTime() ?? 0) ||
  a.agent.name.localeCompare(b.agent.name) ||
  a.slackAppId.localeCompare(b.slackAppId);

function matches(
  item: SlackAppApproval,
  { q, state, feature }: ListSlackAppApprovalsQuery,
): boolean {
  const text = q?.toLowerCase() ?? "";
  return (
    [item.agent.name, item.team_name ?? ""].some((name) =>
      name.toLowerCase().includes(text),
    ) &&
    (state === undefined ||
      (state === "left" ? item.state !== "approved" : item.state === state)) &&
    (feature === undefined ||
      item.missing_features.some((missing) => missing.feature === feature))
  );
}

/** Each feature some app lacks, with every scope those apps lack for it. */
function missingOverAll(items: readonly SlackAppApproval[]) {
  return SLACK_FEATURE_ID_VALUES.flatMap((feature) => {
    const lacking = items.flatMap((item) =>
      item.missing_features.filter((missing) => missing.feature === feature),
    );
    return lacking.length === 0
      ? []
      : [
          {
            feature,
            scopes: [...new Set(lacking.flatMap(({ scopes }) => scopes))],
            apps: lacking.length,
          } satisfies SlackMissingFeature & { apps: number },
        ];
  });
}

export type SlackAppApprovalService = ReturnType<
  typeof createSlackAppApprovalService
>;

/** Which of the workspace's agent apps wait for a person's approval in Slack. */
export function createSlackAppApprovalService(deps: {
  authorization: AuthorizationPolicy;
  approvals: SurfaceAppApprovalStore;
  /** Null when the API runs without a master key. */
  tokens: SlackConfigTokens | null;
}) {
  const { authorization, approvals, tokens } = deps;
  return {
    /**
     * The apps the caller may approve: a workspace admin's are all of them,
     * anyone else's those of the agents they administer. The others are left
     * out of the counts and the search as well, so nothing here tells that
     * they exist. Someone who may approve none is refused.
     */
    async list(
      caller: Caller,
      workspaceId: string,
      query: ListSlackAppApprovalsQuery,
    ): Promise<ListSlackAppApprovalsResponse> {
      if (workspaceId !== caller.ownerId) throw NOT_FOUND();
      const userId = consoleUserOf(caller);
      if (tokens === null) throw SECRET_STORE_OFF();
      const workspace = { kind: "workspace", id: workspaceId } as const;
      const everyApp = await wouldAllow(
        authorization,
        caller,
        ACTION,
        workspace,
      );
      const apps = await approvals.listApprovals(
        workspaceId,
        everyApp ? null : userId,
      );
      if (apps === null) {
        await requirePermitted(authorization, caller, ACTION, workspace);
        throw NOT_FOUND();
      }
      const all = apps.sort(byWhatToDoNext).map(approvalView);
      const found = all.filter((item) => matches(item, query));
      const start = (query.page - 1) * SLACK_APP_APPROVALS_PAGE_SIZE;
      const count = (state: SlackAppApprovalState) =>
        all.filter((item) => item.state === state).length;
      return {
        items: found.slice(start, start + SLACK_APP_APPROVALS_PAGE_SIZE),
        total: found.length,
        counts: {
          needs_approval: count("needs_approval"),
          unfinished: count("unfinished"),
          approved: count("approved"),
        },
        missing_features: missingOverAll(all),
        next: all.find((item) => item.state !== "approved") ?? null,
        last_approved: all
          .map((item) => item.last_approved)
          .reduce(
            (last, step) => ((step?.at ?? "") > (last?.at ?? "") ? step : last),
            null,
          ),
        config_token: (await tokens.describe(workspaceId)).state,
      };
    },
  };
}
