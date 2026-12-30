import {
  type AuthorizationPolicy,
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
  deleted: Parameters<typeof refuseDeletedAgents>[1],
) {
  refuseDeletedAgents(router, deleted);
  router.use("/agents/:id/*", async (context, next) => {
    // `/agents/counts` and its like are no agent.
    const id = context.req.param("id") ?? "";
    const operation = keyRouteOf(context.req.method, context.req.path);
    if (
      UUID.test(id) &&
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
