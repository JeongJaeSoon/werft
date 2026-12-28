import {
  deleteMaskingRuleFileResponseSchema,
  deleteMaskingRuleResponseSchema,
  maskingRuleInputSchema,
  maskingRuleListSchema,
  maskingRuleParamsSchema,
  maskingRulePreviewSchema,
  maskingRuleResponseSchema,
  previewMaskingRuleRequestSchema,
} from "@werft-ai/contracts";
import type {
  createMaskingRulePreview,
  MaskingRuleService,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export type MaskingRuleRoutes = MaskingRuleService & {
  preview: ReturnType<typeof createMaskingRulePreview>;
};

export function registerMaskingRuleRoutes(
  router: ApiRouter,
  service: MaskingRuleRoutes,
) {
  apiRoute(router, "listMaskingRules", async (context) => {
    const listed = await service.list(context.get("caller"));
    return jsonWithSchema(context, maskingRuleListSchema, listed);
  });

  apiRoute(router, "createMaskingRule", async (context) => {
    const body = await parseJsonBody(context, maskingRuleInputSchema);
    const added = await service.add(context.get("caller"), body);
    return jsonWithSchema(context, maskingRuleResponseSchema, added, 201);
  });

  apiRoute(router, "previewMaskingRule", async (context) => {
    const body = await parseJsonBody(context, previewMaskingRuleRequestSchema);
    const found = await service.preview(context.get("caller"), body);
    return jsonWithSchema(context, maskingRulePreviewSchema, found);
  });

  apiRoute(router, "updateMaskingRule", async (context) => {
    const params = requireParams(context, maskingRuleParamsSchema);
    const body = await parseJsonBody(context, maskingRuleInputSchema);
    const saved = await service.update(
      context.get("caller"),
      params.id,
      body,
      context.req.header("If-Match"),
    );
    return jsonWithSchema(context, maskingRuleResponseSchema, saved);
  });

  apiRoute(router, "deleteMaskingRuleFile", async (context) => {
    const deleted = await service.removeFile(
      context.get("caller"),
      context.req.header("If-Match"),
    );
    return jsonWithSchema(
      context,
      deleteMaskingRuleFileResponseSchema,
      deleted,
    );
  });

  apiRoute(router, "deleteMaskingRule", async (context) => {
    const params = requireParams(context, maskingRuleParamsSchema);
    const deleted = await service.remove(
      context.get("caller"),
      params.id,
      context.req.header("If-Match"),
    );
    return jsonWithSchema(context, deleteMaskingRuleResponseSchema, deleted);
  });
}
