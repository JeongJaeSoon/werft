import {
  getAssistantResponseSchema,
  saveAssistantResponseSchema,
  turnOnAssistantRequestSchema,
  updateAssistantRequestSchema,
} from "@werft-ai/contracts";
import type { AssistantService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";

export function registerAssistantRoutes(
  router: ApiRouter,
  service: AssistantService,
) {
  apiRoute(router, "getAssistant", async (context) =>
    jsonWithSchema(
      context,
      getAssistantResponseSchema,
      await service.getAssistant(context.get("caller")),
    ),
  );

  apiRoute(router, "turnOnAssistant", async (context) => {
    const body = await parseJsonBody(context, turnOnAssistantRequestSchema);
    return jsonWithSchema(
      context,
      saveAssistantResponseSchema,
      await service.turnOnAssistant(context.get("caller"), body),
      201,
    );
  });

  apiRoute(router, "updateAssistant", async (context) => {
    const body = await parseJsonBody(context, updateAssistantRequestSchema);
    return jsonWithSchema(
      context,
      saveAssistantResponseSchema,
      await service.updateAssistant(context.get("caller"), body),
    );
  });
}
