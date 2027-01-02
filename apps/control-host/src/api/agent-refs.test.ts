import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sseEventSchema } from "@werft-ai/contracts";
import { Hono } from "hono";
import { z } from "zod";
import {
  AGENT_REF_PATHS,
  type AgentRefPaths,
  withoutHiddenAgents,
} from "./agent-refs.ts";
import type { ApiEnvironment } from "./app.ts";
import { type ApiOperationId, buildOpenApiDocument } from "./openapi.ts";

/**
 * Every operation under `/v1/agents` takes a permission on the agent or gives
 * back the caller's own. The others that name one, by why `AGENT_REF_PATHS`
 * does not hold them.
 */
const NAMED_TO_THOSE_TOLD = {
  "the workspace's owners alone may call it": [
    "applyCredentialLifetimes",
    "assignAgentManager",
    "auditReadConversation",
    "completeSlackInstall",
    "createAchievementRule",
    "createAchievementRuleVersion",
    "createEgressDestination",
    "decideEgressAllowRequest",
    "deleteGitHubPackagesToken",
    "deleteSlackApp",
    "deleteWorkspaceSkillAttachment",
    "disableAchievementRule",
    "disableMember",
    "disableUser",
    "enableAchievementRule",
    "enableMember",
    "enableUser",
    "getExecutionQueueFlow",
    "getGitHubPackages",
    "getPackageBlock",
    "getPackageInstall",
    "getRepositoryUpdate",
    "getSkillRepositoryUsage",
    "getSlackOverduePurges",
    "getWorkspaceMcpImpact",
    "listAdminSessions",
    "listAgentBudgets",
    "listApiConnections",
    "listAuditTargets",
    "listConversationRuntimeTokens",
    "listEgressAllowRequests",
    "listEgressDestinations",
    "listFrozenSessions",
    "listMembers",
    "listAgentsWithoutManager",
    "listPackageAlerts",
    "listRepositoryUpdates",
    "listSessionCleanups",
    "listWorkspaceEgressAccesses",
    "listWorkspaceEgressDenials",
    "listWorkspaceEgressLog",
    "listWorkspaceEgressRequests",
    "listWorkspaceSlackApps",
    "previewCredentialLifetimeApply",
    "putGitHubPackagesAllowlist",
    "putGitHubPackagesToken",
    "putSkillRepositorySkillSwitch",
    "putWorkspaceSkillAttachment",
    "recheckDeletedSlackApp",
    "retrySlackEventsUpdates",
    "startRepositoryUpdate",
    "turnOnAssistant",
    "updateAssistant",
    "updateSlackSettings",
  ],
  "it takes audit_log.read, a right over the workspace's whole log": [
    "listAuditEvents",
  ],
  "it takes a permission on each agent it names": [
    "createApiKey",
    "editRoutine",
    "getRoutine",
    "getUsageAgentCosts",
    "getUsagePeople",
    "listAssignedAgents",
    "listAgentBudgetAlerts",
    "listApiKeys",
    "listRepositoryDockerNotices",
    "listSlackAppApprovals",
    "listTaskProposals",
    "listUsableAgents",
    "resumeRoutine",
    "revokeApiKey",
    "saveRoutineInstructions",
    "setRoutineChannels",
  ],
  "its reader leaves the others out": [
    "countSessions agents.*",
    "deleteConversation conversation.routines.*.agent_id",
    "getHiddenConversation conversation.routines.*.agent_id",
    "getModelCallSummary filters.agents.*",
    "getReceipt",
    "getRepositoryEnvironment agents.*",
    "getUsageAchievements",
    "getUsageToolCalls",
    "hideConversation conversation.routines.*.agent_id",
    "listAnswerablePendingRequests",
    "listConversationMemory",
    "listConversationReplies",
    "listHiddenConversations items.*.conversation.routines.*.agent_id",
    "previewConversationHiding conversation.routines.*.agent_id",
    "readOverview",
    "readTimeline",
    "streamConsoleEvents data.agent_id",
  ],
  "it is a browser's name": ["listLoginSessions"],
};

type Schema = {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Operation = {
  operationId: ApiOperationId;
  responses?: Record<string, { content?: Record<string, { schema: Schema }> }>;
};

const NAMES_AN_AGENT =
  /(^|_)(agents?|releases?)(_(ids?|names?|identity))?$|^agents_left|(^|_)settings_id$/;

/** The fields that hold an agent, a release or a name of one, by path. */
function namingFields(schema: Schema, root: unknown = schema): string[] {
  const found = new Set<string>();
  const walk = (node: Schema, path: string[], seen: string[]): void => {
    if (node.$ref !== undefined) {
      if (seen.includes(node.$ref)) return;
      const target = node.$ref
        .slice(2)
        .split("/")
        .reduce((at, key) => (at as Record<string, unknown>)[key], root);
      walk(target as Schema, path, [...seen, node.$ref]);
      return;
    }
    for (const one of [
      ...(node.anyOf ?? []),
      ...(node.oneOf ?? []),
      ...(node.allOf ?? []),
    ]) {
      walk(one, path, seen);
    }
    if (node.items) walk(node.items, [...path, "*"], seen);
    const properties = node.properties ?? {};
    for (const [key, child] of Object.entries(properties)) {
      // Beside `agent_hidden`, the reader says itself which it left out. A yes
      // or no, as `by_agent`, says that there is one and not which, and a
      // count says how many.
      if (
        NAMES_AN_AGENT.test(key) &&
        child.type !== "boolean" &&
        child.type !== "integer" &&
        !("agent_hidden" in properties)
      ) {
        const list = [child, ...(child.anyOf ?? [])].some(
          ({ type }) => type === "array",
        );
        found.add([...path, key, ...(list ? ["*"] : [])].join("."));
      }
      walk(child, [...path, key], seen);
    }
  };
  walk(schema, [], []);
  return [...found];
}

describe("an answer names an agent only to those told of it", () => {
  test("every field of the API that may hold one is taken out here, or no one reads it who is not told", () => {
    const told = new Set<string>(Object.values(NAMED_TO_THOSE_TOLD).flat());
    const document = buildOpenApiDocument();
    const paths = document.paths as unknown as Record<
      string,
      Record<string, Operation>
    >;
    const open = Object.entries(paths)
      .filter(([path]) => !/^\/v1\/agents(\/|$)/.test(path))
      .flatMap(([, methods]) => Object.values(methods))
      .flatMap(({ operationId, responses = {} }) => {
        const { agents = [], releases = [] } =
          AGENT_REF_PATHS[operationId] ?? {};
        return Object.entries(responses)
          .filter(([status]) => status.startsWith("2"))
          .flatMap(([, { content = {} }]) => Object.values(content))
          .flatMap(({ schema }) => namingFields(schema, document))
          .filter((field) => ![...agents, ...releases].includes(field))
          .map((field) => ({ operationId, field }));
      })
      .filter(
        ({ operationId, field }) =>
          !told.has(operationId) && !told.has(`${operationId} ${field}`),
      );
    expect(open).toEqual([]);
  });

  test("a session's event has no field for one outside its payload", () => {
    expect(namingFields(z.toJSONSchema(sseEventSchema) as Schema)).toEqual([]);
  });

  /** A body with `leaf(path)` at each path, each list holding one item. */
  const bodyWith = (
    paths: readonly string[],
    leaf: (path: string) => unknown,
  ) =>
    paths.reduce<unknown>((body, path) => {
      const put = (node: unknown, [key, ...rest]: string[]): unknown => {
        if (key === undefined) return leaf(path);
        if (key === "*") return [put((node as unknown[])?.[0], rest)];
        const record = (node ?? {}) as Record<string, unknown>;
        return { ...record, [key]: put(record[key], rest) };
      };
      return put(body, path.split("."));
    }, undefined);

  test.each(Object.entries(AGENT_REF_PATHS))(
    "%s: gone for who is not told, whole for who is",
    async (_, refs: AgentRefPaths) => {
      const { agents = [], releases = [] } = refs;
      const ids = new Map(
        [...agents, ...releases].map((path) => [path, randomUUID()]),
      );
      const idAt = (path: string) => ids.get(path) ?? "";
      const body = bodyWith([...ids.keys()], (path) =>
        path.endsWith("agents.*")
          ? { id: idAt(path), name: `Agent ${idAt(path)}` }
          : idAt(path),
      );
      const read = async (told: boolean) => {
        const app = new Hono<ApiEnvironment>();
        app.use(async (context, next) => {
          context.set("hiddenAgentRefs", async (_, asked) => {
            expect([...asked.agentIds].sort()).toEqual(agents.map(idAt).sort());
            expect([...asked.releaseIds].sort()).toEqual(
              releases.map(idAt).sort(),
            );
            return {
              agentIds: new Set(told ? [] : asked.agentIds),
              releaseIds: new Set(told ? [] : asked.releaseIds),
            };
          });
          await next();
        });
        app.get("/", withoutHiddenAgents(refs), (context) =>
          context.json(body as object, 200),
        );
        return (await app.request("/")).text();
      };
      expect(JSON.parse(await read(true))).toEqual(body);
      const without = await read(false);
      for (const id of ids.values()) expect(without).not.toContain(id);
    },
  );

  test("a list of agents loses the one not told of, name and all, and counts the rest", async () => {
    const [told, hidden] = [randomUUID(), randomUUID()];
    const app = new Hono<ApiEnvironment>();
    app.use(async (context, next) => {
      context.set("hiddenAgentRefs", async () => ({
        agentIds: new Set([hidden]),
        releaseIds: new Set<string>(),
      }));
      await next();
    });
    app.get(
      "/",
      withoutHiddenAgents(AGENT_REF_PATHS.listGitHubRepositories ?? {}),
      (context) =>
        context.json({
          repositories: [{ agent_count: 1 }],
          catalog: [
            {
              id: "app",
              agent_count: 2,
              agents: [
                { id: hidden, name: "Secret" },
                { id: told, name: "Open" },
              ],
            },
            { id: "docs", agent_count: 0, agents: [] },
          ],
        }),
    );
    expect(await (await app.request("/")).json()).toEqual({
      repositories: [{ agent_count: 1 }],
      catalog: [
        { id: "app", agent_count: 1, agents: [{ id: told, name: "Open" }] },
        { id: "docs", agent_count: 0, agents: [] },
      ],
    });
  });
});
