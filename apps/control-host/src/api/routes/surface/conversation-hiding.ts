import {
  conversationHidingQuerySchema,
  conversationHidingResponseSchema,
  hiddenConversationParamsSchema,
  hiddenConversationSchema,
  hideConversationRequestSchema,
  listConversationHideRequestsResponseSchema,
  listHiddenConversationsQuerySchema,
  listHiddenConversationsResponseSchema,
  previewConversationHidingQuerySchema,
  previewConversationHidingResponseSchema,
  requestConversationHidingRequestSchema,
  requestConversationHidingResponseSchema,
} from "@werft-ai/contracts";
import type { ConversationHidingService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerConversationHidingRoutes(
  router: ApiRouter,
  hiding: ConversationHidingService,
) {
  apiRoute(router, "previewConversationHiding", async (context) => {
    const query = requireQuery(context, previewConversationHidingQuerySchema);
    const preview = await mapped(() =>
      hiding.preview(context.get("caller"), query.conversation),
    );
    return jsonWithSchema(
      context,
      previewConversationHidingResponseSchema,
      preview,
    );
  });

  apiRoute(router, "hideConversation", async (context) => {
    const body = await parseJsonBody(context, hideConversationRequestSchema);
    const hidden = await mapped(() => hiding.hide(context.get("caller"), body));
    return jsonWithSchema(context, hiddenConversationSchema, hidden, 201);
  });

  apiRoute(router, "listHiddenConversations", async (context) => {
    const query = requireQuery(context, listHiddenConversationsQuerySchema);
    const page = await mapped(() => hiding.list(context.get("caller"), query));
    return jsonWithSchema(context, listHiddenConversationsResponseSchema, page);
  });

  apiRoute(router, "getHiddenConversation", async (context) => {
    const { id } = requireParams(context, hiddenConversationParamsSchema);
    const hidden = await mapped(() => hiding.get(context.get("caller"), id));
    return jsonWithSchema(context, hiddenConversationSchema, hidden);
  });

  apiRoute(router, "restoreHiddenConversation", async (context) => {
    const { id } = requireParams(context, hiddenConversationParamsSchema);
    await mapped(() => hiding.restore(context.get("caller"), id));
    return context.body(null, 204);
  });

  apiRoute(router, "cancelConversationDeletion", async (context) => {
    const { id } = requireParams(context, hiddenConversationParamsSchema);
    await mapped(() => hiding.cancelDeletion(context.get("caller"), id));
    return context.body(null, 204);
  });

  apiRoute(router, "listConversationHideRequests", async (context) => {
    const waiting = await mapped(() => hiding.requests(context.get("caller")));
    return jsonWithSchema(
      context,
      listConversationHideRequestsResponseSchema,
      waiting,
    );
  });

  apiRoute(router, "refuseConversationHideRequest", async (context) => {
    const { id } = requireParams(context, hiddenConversationParamsSchema);
    await mapped(() => hiding.refuse(context.get("caller"), id));
    return context.body(null, 204);
  });

  apiRoute(router, "getConversationHiding", async (context) => {
    const query = requireQuery(context, conversationHidingQuerySchema);
    const told = await mapped(() =>
      hiding.told(context.get("caller"), query.conversation_id),
    );
    return jsonWithSchema(context, conversationHidingResponseSchema, told);
  });

  apiRoute(router, "requestConversationHiding", async (context) => {
    const body = await parseJsonBody(
      context,
      requestConversationHidingRequestSchema,
    );
    const asked = await mapped(() =>
      hiding.request(context.get("caller"), body),
    );
    return jsonWithSchema(
      context,
      requestConversationHidingResponseSchema,
      asked,
      201,
    );
  });

  apiRoute(router, "withdrawConversationHideRequest", async (context) => {
    const { id } = requireParams(context, hiddenConversationParamsSchema);
    await mapped(() => hiding.withdraw(context.get("caller"), id));
    return context.body(null, 204);
  });
}
