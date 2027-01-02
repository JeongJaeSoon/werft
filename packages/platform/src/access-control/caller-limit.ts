import { createHash } from "node:crypto";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  AuthorizationSubject,
  CALLER_LIMIT_DIMENSION_VALUES,
} from "@werft-ai/contracts";
import { POLICY_VERSION } from "./policy.ts";
import type { CallerLimitRuleFacts } from "./ports/agent-caller-limits-store.ts";

export type CallerLimitDimension =
  (typeof CALLER_LIMIT_DIMENSION_VALUES)[number];

// Names the kind that was blocked and nothing else: not the rule, the team it
// came from or the value, which the caller may not be shown.
export function callerLimitedMessage(dimension: CallerLimitDimension): string {
  return `A limit set on the people who use this agent does not allow this ${dimension.replace("_", " ")}`;
}

export type CallerLimit = {
  v: 1;
  tools_deny: string[];
  repositories: string[] | null;
  /**
   * Both retired: always null and always empty. Earlier releases cannot read a
   * pinned limit without them and would run the session with no limit.
   */
  mcp_servers: null;
  credentials_deny: string[];
  revision: number;
};

export type CallerLimitSubject = {
  teamIds: readonly string[];
  channelId: string | null;
};

export type SessionReach = {
  tools: readonly string[];
  repositories: readonly string[];
};

const sortedUnique = (list: readonly string[]) => [...new Set(list)].sort();

function intersect(lists: readonly (readonly string[])[]): string[] | null {
  if (lists.length === 0) return null;
  const [first, ...rest] = lists as [
    readonly string[],
    ...(readonly string[])[],
  ];
  return sortedUnique(first).filter((item) =>
    rest.every((list) => list.includes(item)),
  );
}

export function withLiveRepositories(
  rules: readonly CallerLimitRuleFacts[],
  isLive: (repositoryId: string) => boolean,
): CallerLimitRuleFacts[] {
  return rules.map((rule) =>
    rule.repositories === null
      ? rule
      : { ...rule, repositories: rule.repositories.filter(isLive) },
  );
}

export function mergeCallerLimit(
  rules: readonly CallerLimitRuleFacts[],
  subject: CallerLimitSubject,
  revision: number,
): CallerLimit | null {
  const teams = new Set(subject.teamIds.map((id) => id.toLowerCase()));
  const channel = subject.channelId?.toLowerCase() ?? null;
  const matching = rules.filter((rule) => {
    switch (rule.target.kind) {
      case "workspace":
        return true;
      case "team":
        return teams.has(rule.target.id.toLowerCase());
      case "channel":
        return channel !== null && rule.target.id.toLowerCase() === channel;
      default:
        return false;
    }
  });
  if (matching.length === 0) return null;
  return {
    v: 1,
    tools_deny: sortedUnique(matching.flatMap((rule) => rule.tools_deny)),
    repositories: intersect(
      matching.flatMap(({ repositories }) =>
        repositories === null ? [] : [repositories],
      ),
    ),
    mcp_servers: null,
    credentials_deny: [],
    revision,
  };
}

export function callerLimitDigest(limit: CallerLimit): string {
  const canonical = JSON.stringify({
    tools_deny: limit.tools_deny,
    repositories: limit.repositories,
    mcp_servers: null,
    credentials_deny: [],
  });
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

export function narrowReach(
  reach: SessionReach,
  pinned: CallerLimit | null,
): SessionReach {
  if (pinned === null) return reach;
  const { repositories } = pinned;
  return {
    tools: reach.tools.filter((tool) => !pinned.tools_deny.includes(tool)),
    repositories:
      repositories === null
        ? reach.repositories
        : reach.repositories.filter((id) => repositories.includes(id)),
  };
}

export function callerLimitRefusal(
  limit: CallerLimit | null,
  reach: SessionReach,
): CallerLimitDimension | null {
  if (limit === null) return null;
  const { repositories } = limit;
  if (
    repositories !== null &&
    reach.repositories.some((id) => !repositories.includes(id))
  ) {
    return "repository";
  }
  if (reach.tools.some((tool) => limit.tools_deny.includes(tool))) {
    return "tool";
  }
  return null;
}

export function callerLimitedEntry(input: {
  subject: AuthorizationSubject;
  ownerId: string;
  requestId: string;
  agentId: string;
  releaseId: string;
  sessionId: string | null;
  decisionId: string;
}): { request: AuthorizationRequest; decision: AuthorizationDecision } {
  return {
    request: {
      subject: input.subject,
      action: "session.submit",
      resource: {
        kind: "session",
        id: input.sessionId,
        owner_scope: input.ownerId,
        agent_id: input.agentId,
        release_id: input.releaseId,
      },
      request_id: input.requestId,
    },
    decision: {
      outcome: "deny",
      reason_code: "caller_limited",
      effective_scopes: [],
      policy_version: POLICY_VERSION,
      decision_id: input.decisionId,
    },
  };
}
