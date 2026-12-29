import {
  memberPhotoQuerySchema,
  memberUserParamsSchema,
} from "@werft-ai/contracts";
import { type ProfileStore, SessionServiceError } from "@werft-ai/platform";
import { type ApiRouter, apiRoute } from "../../app.ts";
import { requireParams, requireQuery, storageMapped } from "../errors.ts";
import { outsideImage } from "../outside-image.ts";

/** A member's photo, for people signed in to the same workspace. */
export function registerMemberPhotoRoute(
  router: ApiRouter,
  profiles: Pick<ProfileStore, "readPhoto"> | undefined,
) {
  apiRoute(router, "getMemberPhoto", async (context) => {
    const session = context.get("webSession");
    if (!session) {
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
    return outsideImage(context, photo);
  });
}
