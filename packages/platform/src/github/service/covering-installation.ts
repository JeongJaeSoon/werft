import type {
  GitHubAppCredential,
  GitHubAppInstallationView,
} from "../ports/github-app-store.ts";

type AppKey = Pick<GitHubAppCredential, "appId" | "apiBase" | "privateKey">;

/** The App directory's two reads this asks. */
export type InstallationReads = {
  /** Which installation of the App covers `owner/name`; null when none does. */
  installationFor: (
    app: AppKey,
    repo: { owner: string; name: string },
  ) => Promise<{ id: number } | null>;
  /** One installation of the App as GitHub has it now; null when it is gone. */
  installation: (
    app: AppKey,
    installationId: number,
  ) => Promise<Pick<
    GitHubAppInstallationView,
    "id" | "suspendedAt" | "permissions"
  > | null>;
};

/**
 * The installation of `app` that covers `owner/name` and may read its
 * contents: not suspended, and granted contents. `denied`: one covers it but
 * may not read it; null: none covers it.
 */
export async function coveringInstallationOf(
  reads: InstallationReads,
  app: AppKey,
  repo: { owner: string; name: string },
): Promise<{ id: number } | "denied" | null> {
  const found = await reads.installationFor(app, repo);
  if (found === null) return null;
  const installation = await reads.installation(app, found.id);
  const contents = installation?.permissions.contents;
  if (
    installation === null ||
    installation.suspendedAt !== null ||
    (contents !== "read" && contents !== "write")
  ) {
    return "denied";
  }
  return { id: installation.id };
}
