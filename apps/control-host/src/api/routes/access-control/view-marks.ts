import {
  markViewSeenRequestSchema,
  type ViewMark,
  viewMarkParamsSchema,
  viewMarkResponseSchema,
} from "@werft-ai/contracts";
import {
  type IdentityStore,
  SessionServiceError,
  type ViewMarkOwner,
} from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, storageMapped } from "../errors.ts";

type ViewMarkStore = Pick<IdentityStore, "readViewMark" | "markViewSeen">;

/**
 * When a person last saw a console view, kept for the person and not for the
 * browser, so a second device starts from the same place. No receipt is
 * written: it records nothing but what the reader has looked at.
 */
export function registerViewMarkRoutes(
  router: ApiRouter,
  marks: ViewMarkStore,
) {
  const owner = (context: Context): ViewMarkOwner => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    if (principal.kind !== "user" || !session) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "A view is marked seen from the reader's own session only",
      );
    }
    return { workspaceId: session.workspaceId, userId: session.userId };
  };
  const answer = (context: Context, view: ViewMark, seenAt: Date | null) => {
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, viewMarkResponseSchema, {
      view,
      seen_at: seenAt?.toISOString() ?? null,
    });
  };

  apiRoute(router, "readViewMark", async (context) => {
    const who = owner(context);
    const { view } = requireParams(context, viewMarkParamsSchema);
    const seenAt = await storageMapped(() => marks.readViewMark(who, view));
    return answer(context, view, seenAt);
  });

  apiRoute(router, "markViewSeen", async (context) => {
    const who = owner(context);
    const { view } = requireParams(context, viewMarkParamsSchema);
    const body = await parseJsonBody(context, markViewSeenRequestSchema);
    const seenAt = await storageMapped(() =>
      marks.markViewSeen(who, view, new Date(body.seen_at)),
    );
    return answer(context, view, seenAt);
  });
}
