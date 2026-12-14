import type { SessionRow } from "./fence.ts";

/** The repository a session works in; null for one that has none. */
export function sessionRepositoryOf(
  session: Pick<
    SessionRow,
    "id" | "repositoryMode" | "repositoryId" | "repoUrl" | "branch"
  >,
): { id: string | null; url: string; branch: string } | null {
  if (session.repositoryMode === "none") return null;
  // sessions_repository_mode_check rules this out.
  if (session.repoUrl === null || session.branch === null) {
    throw new Error(`Session ${session.id} has a repository but no URL`);
  }
  return {
    id: session.repositoryId,
    url: session.repoUrl,
    branch: session.branch,
  };
}
