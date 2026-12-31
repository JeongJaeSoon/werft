import {
  type CheckedForWorkspace,
  checkedByWerft,
  markHidden,
  SecretFilterError,
  withheldTextFor,
} from "@werft-ai/system";
import type { Caller } from "./policy.ts";

/** A routine's name, and who alone reads it as it was written; null for nobody. */
export type OwnedName = { name: string; nameShownTo: string | null };

/** The person behind a signed-in caller; null for a key or anyone else. */
export const signedInUser = (caller: Caller): string | null =>
  caller.subject.principal?.kind === "user"
    ? (caller.actor?.userId ?? null)
    : null;

/**
 * The name as `userId` reads it, or as everyone does with none: with what the
 * workspace's masking rules find hidden, unless it is theirs.
 */
export async function routineNameFor(
  checked: CheckedForWorkspace = checkedByWerft,
  workspaceId: string,
  { name, nameShownTo }: OwnedName,
  userId: string | null,
): Promise<string> {
  if (userId !== null && userId === nameShownTo) return name;
  try {
    return await checked({ workspaceId }, () => markHidden(name).shown);
  } catch (error) {
    if (error instanceof SecretFilterError) return withheldTextFor(name);
    throw error;
  }
}
