import {
  confirmDirectoryRequestSchema,
  createDirectoryTokenResponseSchema,
  finishDirectoryConnectRequestSchema,
  LOGIN_FLOW_TTL_MINUTES,
  loginDirectoryResponseSchema,
  loginProviderParamsSchema,
  startProviderLoginResponseSchema,
} from "@werft-ai/contracts";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  DIRECTORY_FLOW_COOKIE_NAME,
  type LoginDirectoryAdmin,
} from "../../login-directory-admin.ts";
import { requireParams } from "../errors.ts";

const flowCookie = {
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  path: "/",
} as const;

/** Following a sign-in provider's accounts, as the owners set it. */
export function registerLoginDirectoryRoutes(
  router: ApiRouter,
  admin: LoginDirectoryAdmin,
) {
  apiRoute(router, "getLoginDirectory", async (context) => {
    const { id } = requireParams(context, loginProviderParamsSchema);
    const found = await admin.get(context.get("caller"), id);
    return jsonWithSchema(context, loginDirectoryResponseSchema, found);
  });

  apiRoute(router, "createLoginDirectoryToken", async (context) => {
    const { id } = requireParams(context, loginProviderParamsSchema);
    const made = await admin.createToken(context.get("caller"), id);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(
      context,
      createDirectoryTokenResponseSchema,
      made,
      201,
    );
  });

  apiRoute(router, "startLoginDirectoryConnect", async (context) => {
    const { id } = requireParams(context, loginProviderParamsSchema);
    const flow = await admin.startGoogle(
      context.get("caller"),
      id,
      context.get("webSession")?.sessionId,
    );
    setCookie(context, DIRECTORY_FLOW_COOKIE_NAME, flow.cookieValue, {
      ...flowCookie,
      maxAge: LOGIN_FLOW_TTL_MINUTES * 60,
    });
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, startProviderLoginResponseSchema, {
      authorization_url: flow.authorizationUrl,
    });
  });

  apiRoute(router, "finishLoginDirectoryConnect", async (context) => {
    const { id } = requireParams(context, loginProviderParamsSchema);
    const body = await parseJsonBody(
      context,
      finishDirectoryConnectRequestSchema,
    );
    const cookieValue = getCookie(context, DIRECTORY_FLOW_COOKIE_NAME);
    deleteCookie(context, DIRECTORY_FLOW_COOKIE_NAME, flowCookie);
    const connected = await admin.finishGoogle(context.get("caller"), id, {
      ...body,
      cookieValue,
      sessionId: context.get("webSession")?.sessionId,
    });
    return jsonWithSchema(context, loginDirectoryResponseSchema, connected);
  });

  apiRoute(router, "confirmLoginDirectory", async (context) => {
    const { id } = requireParams(context, loginProviderParamsSchema);
    const body = await parseJsonBody(context, confirmDirectoryRequestSchema);
    const confirmed = await admin.confirm(
      context.get("caller"),
      id,
      body.user_ids,
    );
    return jsonWithSchema(context, loginDirectoryResponseSchema, confirmed);
  });

  apiRoute(router, "disconnectLoginDirectory", async (context) => {
    const { id } = requireParams(context, loginProviderParamsSchema);
    await admin.disconnect(context.get("caller"), id);
    return context.body(null, 204);
  });
}
