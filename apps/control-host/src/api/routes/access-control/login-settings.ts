import {
  credentialLifetimesResponseSchema,
  loginSettingsResponseSchema,
  updateCredentialLifetimesRequestSchema,
  updateCredentialLifetimesResponseSchema,
  updateLoginSettingsRequestSchema,
  updateLoginSettingsResponseSchema,
} from "@werft-ai/contracts";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import type { LoginSettingsAdmin } from "../../login-settings.ts";

/**
 * The admins' password switch and emergency admin, and how long a sign-in
 * and each kind of API key may live.
 */
export function registerLoginSettingsRoutes(
  router: ApiRouter,
  admin: LoginSettingsAdmin,
) {
  apiRoute(router, "getLoginSettings", async (context) => {
    const read = await admin.read(context.get("caller"));
    return jsonWithSchema(context, loginSettingsResponseSchema, read);
  });

  apiRoute(router, "updateLoginSettings", async (context) => {
    const body = await parseJsonBody(context, updateLoginSettingsRequestSchema);
    const changed = await admin.change(context.get("caller"), body);
    return jsonWithSchema(context, updateLoginSettingsResponseSchema, changed);
  });

  apiRoute(router, "getCredentialLifetimes", async (context) => {
    const read = await admin.readLifetimes(context.get("caller"));
    return jsonWithSchema(context, credentialLifetimesResponseSchema, read);
  });

  apiRoute(router, "updateCredentialLifetimes", async (context) => {
    const body = await parseJsonBody(
      context,
      updateCredentialLifetimesRequestSchema,
    );
    const changed = await admin.changeLifetimes(context.get("caller"), body);
    return jsonWithSchema(
      context,
      updateCredentialLifetimesResponseSchema,
      changed,
    );
  });
}
