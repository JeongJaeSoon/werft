import type {
  GitHubAppInstallationView,
  GitHubAppOwner,
  GitHubInstallationRepository,
} from "@werft-ai/platform";

/** `GET /app`'s permissions, keeping only the levels GitHub names. */
export function permissionsOf(
  raw: unknown,
): Record<string, "read" | "write" | "admin"> {
  if (typeof raw !== "object" || raw === null) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, "read" | "write" | "admin"] =>
        entry[1] === "read" || entry[1] === "write" || entry[1] === "admin",
    ),
  );
}

export function ownerOf(raw: unknown): GitHubAppOwner | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { login, type } = raw as { login?: unknown; type?: unknown };
  if (typeof login !== "string" || login === "") return null;
  return { login, type: type === "Organization" ? "organization" : "user" };
}

// An enterprise account has no type GitHub names; it reads as an organization.
function accountOf(raw: unknown): {
  accountType: "organization" | "user";
  accountId: number | null;
} {
  const { type, id } = (raw ?? {}) as { type?: unknown; id?: unknown };
  return {
    accountType: type === "User" ? "user" : "organization",
    accountId:
      typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null,
  };
}

export function installationRepositoryOf(repository: {
  id: number | bigint;
  owner: { login: string };
  name: string;
  html_url: string;
  default_branch?: string;
  private: boolean;
}): GitHubInstallationRepository {
  return {
    id: Number(repository.id),
    owner: repository.owner.login,
    name: repository.name,
    url: repository.html_url,
    defaultBranch: repository.default_branch ?? "main",
    private: repository.private,
  };
}

export function installationOf(installation: {
  id: number;
  account: unknown;
  repository_selection: "all" | "selected";
  html_url?: string | null;
  permissions?: unknown;
  created_at?: string;
  suspended_at?: string | null;
}): GitHubAppInstallationView {
  // A user or an organization has a login, an enterprise a slug.
  const account = installation.account as {
    login?: string;
    slug?: string;
  } | null;
  return {
    id: Number(installation.id),
    account: account?.login ?? account?.slug ?? String(installation.id),
    ...accountOf(installation.account),
    repositorySelection: installation.repository_selection,
    htmlUrl: installation.html_url ?? null,
    permissions: permissionsOf(installation.permissions),
    createdAt: dateOf(installation.created_at),
    suspendedAt: dateOf(installation.suspended_at),
  };
}

function dateOf(raw: unknown): Date | null {
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}
