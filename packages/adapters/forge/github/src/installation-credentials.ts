import {
  ForgeCredentialError,
  type GitCredential,
  type GitHubPermissions,
  type GitHubTokenUse,
  type RepoBundle,
  type RepoRef,
  repoKeyOf,
} from "@werft-ai/platform";

/**
 * A cached token is re-issued once it has less than this left, so a
 * request the proxy starts with it has time to finish.
 */
export const REFRESH_BEFORE_EXPIRY_MS = 10 * 60_000;

export function createInstallationCredentials(deps: {
  issue: (
    installationId: number,
    repos: RepoBundle,
    permissions: GitHubPermissions,
    numbered: (repo: Required<RepoRef>) => void,
  ) => Promise<GitCredential>;
  /** Told GitHub's number of each repository asked for without one. */
  numbered?: ((repo: Required<RepoRef>) => void) | undefined;
  findInstallation: (repo: RepoRef) => Promise<{
    id: number;
    suspended: boolean;
    updatedAt?: string | undefined;
  } | null>;
  now: () => Date;
  lookupFailure: (error: unknown) => Error;
}) {
  const { issue, findInstallation, now } = deps;
  type CachedToken = { ready: Promise<GitCredential>; issued?: GitCredential };
  const tokens = new Map<number, Map<string, CachedToken>>();
  const changes = new Map<number, { revision: number; blocked: boolean }>();
  let revision = 0;
  const repositoryInstallations = new Map<string, number>();
  const updates = new Map<number, string>();

  function installationChanged(installationId: number, blocked: boolean) {
    changes.set(installationId, { revision: ++revision, blocked });
    tokens.delete(installationId);
  }

  async function installationOf(repo: RepoRef): Promise<number | null> {
    const checkedAt = revision;
    const found = await findInstallation(repo);
    if (found === null) return null;
    const change = changes.get(found.id);
    if (
      change !== undefined &&
      (change.blocked || change.revision > checkedAt)
    ) {
      throw new ForgeCredentialError("GitHub installation access changed");
    }
    // A suspension ends the tokens issued before it, and no webhook has to
    // say so: a connection may have none, and a check may be all that saw it.
    const { updatedAt = "" } = found;
    const known = updates.get(found.id) ?? updatedAt;
    if (updatedAt > known) tokens.delete(found.id);
    if (updatedAt >= known) updates.set(found.id, updatedAt);
    if (found.suspended) {
      tokens.delete(found.id);
      throw new ForgeCredentialError(
        "GitHub installation is suspended",
        null,
        false,
        true,
      );
    }
    return found.id;
  }

  async function credentialFor(
    repos: RepoBundle,
    permissions: GitHubPermissions,
    use: GitHubTokenUse,
  ): Promise<{ credential: GitCredential; fresh: boolean }> {
    const [repo] = repos;
    // GitHub takes the repositories of a token by name alone, inside the one
    // account the installation belongs to.
    const stray = repos.find(
      ({ owner }) => owner.toLowerCase() !== repo.owner.toLowerCase(),
    );
    if (stray !== undefined) {
      throw new ForgeCredentialError(
        `${stray.owner}/${stray.name} is not in the installation's account`,
      );
    }
    const repositoryKey = repoKeyOf(repo);
    const installation = await installationOf(repo)
      .then((found) => {
        if (found === null) {
          throw new ForgeCredentialError(
            `GitHub App is not installed on ${repo.owner}/${repo.name}`,
            null,
            false,
            true,
          );
        }
        return found;
      })
      .catch((error: unknown) => {
        const previous = repositoryInstallations.get(repositoryKey);
        if (previous !== undefined) tokens.delete(previous);
        throw deps.lookupFailure(error);
      });
    const previous = repositoryInstallations.get(repositoryKey);
    if (previous !== undefined && previous !== installation)
      tokens.delete(previous);
    repositoryInstallations.set(repositoryKey, installation);
    const numbers = new Map<string, number>();
    const keyNow = () =>
      `${repos.map((one) => `${repoKeyOf(one)}#${one.githubId ?? numbers.get(repoKeyOf(one)) ?? ""}`).sort()}|${Object.entries(
        permissions,
      )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, level]) => `${name}:${level}`)
        .join(",")}|${use}`;
    const key = keyNow();
    const cache = tokens.get(installation) ?? new Map<string, CachedToken>();
    tokens.set(installation, cache);

    function assertCurrent() {
      if (tokens.get(installation) !== cache) {
        throw new ForgeCredentialError("GitHub installation access changed");
      }
    }

    const held = cache.get(key);
    if (
      held !== undefined &&
      (held.issued?.expiresAt === undefined ||
        held.issued.expiresAt.getTime() - now().getTime() >
          REFRESH_BEFORE_EXPIRY_MS)
    ) {
      const credential = await held.ready;
      assertCurrent();
      return { credential, fresh: false };
    }

    const pending: CachedToken = {
      ready: issue(installation, repos, permissions, (one) => {
        numbers.set(repoKeyOf(one), one.githubId);
        deps.numbered?.(one);
      }),
    };
    cache.set(key, pending);
    try {
      pending.issued = await pending.ready;
      assertCurrent();
      // Asked for by the numbers GitHub told from now on.
      cache.set(keyNow(), pending);
      return { credential: pending.issued, fresh: true };
    } catch (error) {
      if (cache.get(key) === pending) cache.delete(key);
      throw error;
    }
  }

  return { installationChanged, installationOf, credentialFor };
}
