import { createHash } from "node:crypto";
import type {
  Photo,
  PhotoSource,
  ProfileStore,
  RenameSelfInput,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { loginMethods, memberships, userPhotos, users } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeUserWorkspaceReceipt } from "./login-settings.ts";
import { findLiveMembership } from "./member-blocks.ts";
import { lockedRole } from "./people-locks.ts";

/**
 * The user row is locked for update before the membership is read, so two
 * renames of one person queue, and a suspension either waits for this write
 * or is seen by it.
 */
function renameSelf(
  db: Database,
  input: RenameSelfInput,
): ReturnType<ProfileStore["renameSelf"]> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    if (
      !user ||
      (await lockedRole(tx, input.workspaceId, input.userId)) === null
    ) {
      return { outcome: "not_member" as const };
    }
    if (user.displayName !== input.displayName) {
      const [saved] = await tx
        .update(users)
        .set({ displayName: input.displayName })
        .where(eq(users.id, input.userId))
        .returning({ displayName: users.displayName });
      await writeUserWorkspaceReceipt(tx, input, "rename_self", {
        from: user.displayName,
        to: saved?.displayName,
      });
    }
    return { outcome: "saved" as const };
  });
}

function fillBlankName(db: Database, input: RenameSelfInput): Promise<void> {
  return db.transaction(async (tx) => {
    const [filled] = await tx
      .update(users)
      .set({ displayName: input.displayName })
      .where(
        and(
          eq(users.id, input.userId),
          sql`${users.displayName} !~ '[^[:space:]]'`,
        ),
      )
      .returning({ displayName: users.displayName });
    if (!filled) return;
    await writeUserWorkspaceReceipt(tx, input, "rename_self", {
      from: "",
      to: filled.displayName,
      via: "login_provider",
    });
  });
}

/**
 * The user row is held first, as unlinking the account holds it: a photo
 * fetched before an unlink and stored after it finds no account here.
 */
function syncPhoto(
  db: Database,
  source: PhotoSource,
  photo: Photo | null,
): Promise<void> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, source.userId), isNull(users.disabledAt)))
      .for("update");
    if (!user || (await findLiveMembership(tx, user.id)) === null) return;
    const [method] = await tx
      .select({ id: loginMethods.id })
      .from(loginMethods)
      .where(
        and(
          eq(loginMethods.userId, user.id),
          eq(loginMethods.kind, "oidc"),
          eq(loginMethods.issuer, source.issuer),
          eq(loginMethods.subject, source.subject),
          notDeleted(loginMethods),
        ),
      );
    if (!method) return;
    if (photo === null) {
      await deletePhotoFrom(tx, method.id);
      return;
    }
    const stored = {
      loginMethodId: method.id,
      contentType: photo.contentType,
      bytes: photo.bytes,
      version: createHash("sha256")
        .update(photo.bytes)
        .digest("hex")
        .slice(0, 16),
    };
    await tx
      .insert(userPhotos)
      .values({ userId: user.id, ...stored })
      .onConflictDoUpdate({
        target: userPhotos.userId,
        set: { ...stored, updatedAt: DB_NOW },
        // The same photo at every sign-in writes nothing.
        setWhere: sql`${userPhotos.version} <> ${stored.version} OR ${userPhotos.loginMethodId} <> ${stored.loginMethodId}`,
      });
  });
}

/** Deletes the photo an external account gave; one from another stays. */
export async function deletePhotoFrom(
  tx: Database,
  loginMethodId: string,
): Promise<void> {
  await tx
    .delete(userPhotos)
    .where(eq(userPhotos.loginMethodId, loginMethodId));
}

export function createPostgresProfileStore(db: Database): ProfileStore {
  return {
    renameSelf: (input) => renameSelf(db, input),
    fillBlankName: (input) => fillBlankName(db, input),
    syncPhoto: (source, photo) => syncPhoto(db, source, photo),
    async photoVersions(workspaceId, userIds) {
      const rows = await db
        .select({ userId: userPhotos.userId, version: userPhotos.version })
        .from(userPhotos)
        .innerJoin(memberships, eq(memberships.userId, userPhotos.userId))
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            inArray(userPhotos.userId, [...userIds]),
          ),
        );
      return new Map(rows.map(({ userId, version }) => [userId, version]));
    },
    async readPhoto(workspaceId, userId) {
      const [row] = await db
        .select({
          contentType: userPhotos.contentType,
          bytes: userPhotos.bytes,
          version: userPhotos.version,
        })
        .from(userPhotos)
        .innerJoin(memberships, eq(memberships.userId, userPhotos.userId))
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(userPhotos.userId, userId),
          ),
        );
      return row ?? null;
    },
  };
}
