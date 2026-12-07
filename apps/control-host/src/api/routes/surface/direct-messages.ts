import {
  agentIdParamsSchema,
  dmTopicParamsSchema,
  listDmTopicsQuerySchema,
  listDmTopicsResponseSchema,
  readDmTopicQuerySchema,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import type { DirectMessageReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerDirectMessageRoutes(
  router: ApiRouter,
  service: Pick<DirectMessageReadService, "listTopics" | "readTopic">,
) {
  apiRoute(router, "listDmTopics", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listDmTopicsQuerySchema);
    const page = await mapped(() =>
      service.listTopics(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(context, listDmTopicsResponseSchema, page);
  });

  apiRoute(router, "readDmTopic", async (context) => {
    const params = requireParams(context, dmTopicParamsSchema);
    const query = requireQuery(context, readDmTopicQuerySchema);
    const topic = await mapped(() =>
      service.readTopic(
        context.get("caller"),
        params.id,
        params.topic_id,
        query,
      ),
    );
    return jsonWithSchema(context, readDmTopicResponseSchema, topic);
  });
}
