import {
  listRoutineCardsQuerySchema,
  listRoutineCardsResponseSchema,
  pressRoutineCardRequestSchema,
  pressRoutineCardResponseSchema,
  routineCardIdParamsSchema,
} from "@werft-ai/contracts";
import type { RoutineCardViews } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerRoutineCardRoutes(
  router: ApiRouter,
  cards: RoutineCardViews,
) {
  apiRoute(router, "listRoutineCards", async (context) => {
    const query = requireQuery(context, listRoutineCardsQuerySchema);
    const listed = await cards.list(context.get("caller"), query);
    return jsonWithSchema(context, listRoutineCardsResponseSchema, listed);
  });

  apiRoute(router, "pressRoutineCard", async (context) => {
    const params = requireParams(context, routineCardIdParamsSchema);
    const body = await parseJsonBody(context, pressRoutineCardRequestSchema);
    const pressed = await cards.press(
      context.get("caller"),
      params.id,
      body.version,
    );
    return jsonWithSchema(context, pressRoutineCardResponseSchema, pressed);
  });
}
