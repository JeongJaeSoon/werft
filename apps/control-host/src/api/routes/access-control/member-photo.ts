import {
  memberPhotoQuerySchema,
  memberUserParamsSchema,
} from "@werft-ai/contracts";
import { type ProfileStore, SessionServiceError } from "@werft-ai/platform";
import { type ApiRouter, apiRoute } from "../../app.ts";
import { requireParams, requireQuery, storageMapped } from "../errors.ts";

/**
 * A member's photo, for people signed in to the same workspace. The bytes
 * came from outside, so the answer names the format they were checked to be
 * in and lets a browser do nothing with them but draw them.
 */
export function registerMemberPhotoRoute(
  router: ApiRouter,
  profiles: Pick<ProfileStore, "readPhoto"> | undefined,
) {
  apiRoute(router, "getMemberPhoto", async (context) => {
    const session = context.get("webSession");
    if (context.get("principal").kind !== "user" || !session) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "A member's photo is read from a web session only",
      );
    }
    const { user_id: userId } = requireParams(context, memberUserParamsSchema);
    requireQuery(context, memberPhotoQuerySchema);
    const photo = await storageMapped(async () =>
      profiles?.readPhoto(session.workspaceId, userId),
    );
    // One answer for no photo, no such person and another workspace's person.
    if (!photo) throw new SessionServiceError("NOT_FOUND", "No such photo");
    const etag = `"${photo.version}"`;
    const headers = {
      // Kept by the reader's own browser, which asks again before each use.
      "Cache-Control": "private, no-cache",
      ETag: etag,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    };
    if (context.req.header("If-None-Match") === etag) {
      return context.body(null, 304, headers);
    }
    return context.body(Uint8Array.from(photo.bytes), 200, {
      ...headers,
      "Content-Type": photo.contentType,
    });
  });
}
