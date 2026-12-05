import {
  listLoginSessionsResponseSchema,
  loginSessionParamsSchema,
  revokeOtherLoginSessionsResponseSchema,
  type WebSessionId,
} from "@werft-ai/contracts";
import type { IdentityStore } from "@werft-ai/platform";
import type { Context } from "hono";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  isStorageUnavailable,
  jsonWithSchema,
  storageUnavailableError,
} from "../../app.ts";
import { clearWebSessionCookie } from "../../auth.ts";
import { requireParams } from "../errors.ts";

type LoginSessionStore = Pick<
  IdentityStore,
  "listLoginSessions" | "revokeLoginSession" | "revokeOtherLoginSessions"
>;

async function storageMapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isStorageUnavailable(error)) throw storageUnavailableError();
    throw error;
  }
}

/**
 * A person's own sign-ins, seen and ended from one of them. No receipt is
 * written, as for logout. No recent sign-in is asked for either: ending a
 * session somebody else holds is what these are for, and that must work from
 * a session made days ago.
 */
export function registerLoginSessionRoutes(
  router: ApiRouter,
  sessions: LoginSessionStore,
) {
  const ownSession = (context: Context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    if (principal.kind !== "user" || !session) {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "A user's sign-ins are seen and ended from their own session only",
      );
    }
    return { userId: session.userId, id: session.sessionId as WebSessionId };
  };

  apiRoute(router, "listLoginSessions", async (context) => {
    const own = ownSession(context);
    const rows = await storageMapped(() =>
      sessions.listLoginSessions(own.userId),
    );
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, listLoginSessionsResponseSchema, {
      sessions: rows.map((row) => ({
        id: row.id,
        current: row.id === own.id,
        user_agent: row.userAgent,
        login_method: row.loginMethod && {
          kind: row.loginMethod.kind,
          provider_display_name: row.loginMethod.providerDisplayName,
        },
        created_at: row.createdAt.toISOString(),
        last_seen_at: row.lastSeenAt?.toISOString() ?? null,
        expires_at: row.expiresAt.toISOString(),
      })),
    });
  });

  apiRoute(router, "revokeLoginSession", async (context) => {
    const own = ownSession(context);
    const { id } = requireParams(context, loginSessionParamsSchema);
    const revoked = await storageMapped(() =>
      sessions.revokeLoginSession(own.userId, id),
    );
    // Somebody else's session answers as one that does not exist.
    if (!revoked) {
      throw new ApiHttpError(404, "NOT_FOUND", "No such sign-in");
    }
    if (id === own.id) clearWebSessionCookie(context);
    return context.body(null, 204);
  });

  apiRoute(router, "revokeOtherLoginSessions", async (context) => {
    const own = ownSession(context);
    const count = await storageMapped(() =>
      sessions.revokeOtherLoginSessions(own.userId, own.id),
    );
    return jsonWithSchema(context, revokeOtherLoginSessionsResponseSchema, {
      sessions_revoked: count,
    });
  });
}
