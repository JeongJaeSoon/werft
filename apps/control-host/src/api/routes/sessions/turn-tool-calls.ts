import {
  listTurnToolCallsResponseSchema,
  parseSessionId,
  turnIdParamsSchema,
} from "@werft-ai/contracts";
import {
  createToolCallDescriber,
  createTurnToolCallService,
} from "@werft-ai/platform";
import { installedEventCodecs } from "@werft-ai/runtime-codecs";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams } from "../errors.ts";

// Lines are told by the installed codecs, as the session reader neutralizes
// the events they come from.
export function registerTurnToolCallRoutes(
  router: ApiRouter,
  deps: Omit<Parameters<typeof createTurnToolCallService>[0], "describe">,
) {
  const service = createTurnToolCallService({
    ...deps,
    describe: createToolCallDescriber(installedEventCodecs),
  });
  apiRoute(router, "listSessionTurnToolCalls", async (context) => {
    const params = requireParams(context, turnIdParamsSchema);
    const listed = await mapped(() =>
      service.listToolCalls(
        context.get("caller"),
        parseSessionId(params.id),
        params.turn_id,
      ),
    );
    return jsonWithSchema(context, listTurnToolCallsResponseSchema, listed);
  });
}
