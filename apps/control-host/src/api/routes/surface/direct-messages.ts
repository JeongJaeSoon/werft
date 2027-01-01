import {
  agentIdParamsSchema,
  dmTopicParamsSchema,
  listDmMessagesQuerySchema,
  listDmMessagesResponseSchema,
  listDmThreadsQuerySchema,
  listDmThreadsResponseSchema,
  listDmTopicsQuerySchema,
  listDmTopicsResponseSchema,
  readDmAgentResponseSchema,
  readDmTalkQuerySchema,
  readDmTalkResponseSchema,
  readDmTopicQuerySchema,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import type { DirectMessageReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerDirectMessageRoutes(
  router: ApiRouter,
  service: DirectMessageReadService,
) {
  apiRoute(router, "readDmAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const agent = await service.readAgent(context.get("caller"), params.id);
    return jsonWithSchema(context, readDmAgentResponseSchema, agent);
  });

  apiRoute(router, "readDmTalk", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, readDmTalkQuerySchema);
    const talk = await service.readTalk(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, readDmTalkResponseSchema, talk);
  });

  apiRoute(router, "listDmThreads", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listDmThreadsQuerySchema);
    const page = await service.listThreads(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, listDmThreadsResponseSchema, page);
  });

  apiRoute(router, "listDmMessages", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listDmMessagesQuerySchema);
    const page = await service.listMessages(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, listDmMessagesResponseSchema, page);
  });

  apiRoute(router, "listDmTopics", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listDmTopicsQuerySchema);
    const page = await service.listTopics(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, listDmTopicsResponseSchema, page);
  });

  apiRoute(router, "readDmTopic", async (context) => {
    const params = requireParams(context, dmTopicParamsSchema);
    const query = requireQuery(context, readDmTopicQuerySchema);
    const topic = await service.readTopic(
      context.get("caller"),
      params.id,
      params.topic_id,
      query,
    );
    return jsonWithSchema(context, readDmTopicResponseSchema, topic);
  });
}
