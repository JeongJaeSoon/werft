import {
  type AuthorizationPolicy,
  NOT_FOUND,
  requireAllowedUnrecorded,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { keyRouteOf } from "./key-routes.ts";
import type { ApiOperationId } from "./openapi.ts";
import { refuseDeletedAgents } from "./routes/agents/agents.ts";

/**
 * The routes under `/v1/agents/{id}` open to people who may not read the
 * agent: their own DM with it, the stopped private channel they are in, and
 * the address a turn they asked for was refused. Each answers for itself as
 * for an agent that is not there.
 */
export const JUDGED_BY_ITSELF: ReadonlySet<ApiOperationId> = new Set([
  "readDmAgent",
  "listDmTopics",
  "readDmTopic",
  "listDmMessages",
  "readDmTalk",
  "listDmThreads",
  "postDmMessage",
  "resendDmMirror",
  "moveDmMessage",
  "startDmTaskDraft",
  "reenableSlackBinding",
  "createEgressAllowRequest",
]);

/**
 * The only routes under `/v1/agents/{id}` that know the assistant: a person's
 * own talk with it and what it remembers of them, and what a workspace owner
 * sets for everyone, its Slack app included. On every other route its id is no
 * agent's.
 */
export const ASSISTANT_OPERATIONS: ReadonlySet<ApiOperationId> = new Set([
  "readDmAgent",
  "listDmTopics",
  "readDmTopic",
  "listDmMessages",
  "readDmTalk",
  "listDmThreads",
  "postDmMessage",
  "resendDmMirror",
  "moveDmMessage",
  "startDmTaskDraft",
  "listMemoryFiles",
  "getMemoryFile",
  "editMemoryFile",
  "getMemoryFileChange",
  "revertMemoryFile",
  "deleteMemoryFileLines",
  "previewMemoryFiles",
  "deleteMemoryFiles",
  "getAgentUsage",
  "putAgentUsage",
  "getAgentBudgetLimit",
  "putAgentBudgetLimit",
  "previewAgentEmergencyStop",
  "emergencyStopAgent",
  "reenableAgent",
  "deleteAgent",
  "getSlackApp",
  "createSlackApp",
  "startSlackAppApproval",
  "recheckSlackAppEvents",
  "startSlackInstall",
  "listAgentIdentities",
  "revokeAgentIdentity",
]);

/**
 * What the assistant remembers of a person, who may use it without reading it
 * as an agent: these answer by whose memory it is, whatever the role.
 */
const OWN_MEMORY_OPERATIONS: ReadonlySet<ApiOperationId> = new Set([
  "listMemoryFiles",
  "getMemoryFile",
  "editMemoryFile",
  "getMemoryFileChange",
  "revertMemoryFile",
  "deleteMemoryFileLines",
  "previewMemoryFiles",
  "deleteMemoryFiles",
]);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Answers 404 on every other `/v1/agents/{id}` route to whoever `agent.read`
 * does not show the agent, ahead of the route: what the route would refuse
 * them for, or in what order, then tells no hidden agent from a missing one.
 * A deleted agent is missing from every route, those too.
 * Registered before any agent route.
 */
export function refuseUnseenAgents(
  router: ApiRouter,
  authorization: AuthorizationPolicy,
  is: Record<
    "deleted" | "assistant",
    (workspaceId: string, agentId: string) => Promise<boolean>
  >,
) {
  refuseDeletedAgents(router, is.deleted);
  router.use("/agents/:id/*", async (context, next) => {
    // `/agents/counts` and its like are no agent.
    const id = context.req.param("id") ?? "";
    const operation = keyRouteOf(context.req.method, context.req.path);
    const known = operation !== null && ASSISTANT_OPERATIONS.has(operation);
    const ownMemory = known && OWN_MEMORY_OPERATIONS.has(operation);
    const assistant =
      (!known || ownMemory) && (await is.assistant(context.get("ownerId"), id));
    if (assistant && !known) throw NOT_FOUND();
    if (
      UUID.test(id) &&
      !assistant &&
      (operation === null || !JUDGED_BY_ITSELF.has(operation))
    ) {
      await requireAllowedUnrecorded(
        authorization,
        context.get("caller"),
        "agent.read",
        { kind: "agent", id },
      );
    }
    await next();
  });
}
