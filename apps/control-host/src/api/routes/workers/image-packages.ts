import { imagePackageListSchema } from "@werft-ai/contracts";
import type { ImagePackagesReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped } from "../errors.ts";

export function registerImagePackageRoutes(
  router: ApiRouter,
  service: ImagePackagesReadService,
) {
  apiRoute(router, "listImagePackages", async (context) => {
    const list = await mapped(() => service.list(context.get("caller")));
    return jsonWithSchema(context, imagePackageListSchema, list);
  });
}
