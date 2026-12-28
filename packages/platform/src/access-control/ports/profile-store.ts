import type { PhotoContentType } from "@werft-ai/contracts";

export type Photo = {
  contentType: PhotoContentType;
  bytes: Uint8Array;
};

/** A person's own change of name, from their signed-in session. */
export type RenameSelfInput = {
  userId: string;
  workspaceId: string;
  displayName: string;
  receiptId: string;
  requestId: string;
};

/** The external account a person signed in with. */
export type PhotoSource = { userId: string; issuer: string; subject: string };

/** What the workspace shows of a person: their name and photo. */
export interface ProfileStore {
  /**
   * Writes the name and its receipt, or neither when the name is the one the
   * person has. `not_member`: they left the workspace or were suspended
   * before the write.
   */
  renameSelf(
    input: RenameSelfInput,
  ): Promise<{ outcome: "saved" | "not_member" }>;
  /**
   * Names a person who has no name. Any other name is taken as one the
   * person chose, and stays.
   */
  fillBlankName(input: RenameSelfInput): Promise<void>;
  /**
   * Stores the photo the account gives now, or deletes the one it gave
   * before when `photo` is null. Does nothing once the account is unlinked
   * or the person is no longer a live member anywhere.
   */
  syncPhoto(source: PhotoSource, photo: Photo | null): Promise<void>;
  /**
   * The versions of these people's photos, by user id. A person without one,
   * or of no membership of the workspace, has no entry.
   */
  photoVersions(
    workspaceId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  /** The photo of a member of the workspace, suspended ones included. */
  readPhoto(
    workspaceId: string,
    userId: string,
  ): Promise<(Photo & { version: string }) | null>;
}

/** `photo_url` as the API sends it: left out when the person has no photo. */
export function photoUrlOf(
  userId: string,
  version: string | null,
): { photo_url?: string } {
  return version === null
    ? {}
    : { photo_url: `/v1/members/${userId}/photo?v=${version}` };
}
