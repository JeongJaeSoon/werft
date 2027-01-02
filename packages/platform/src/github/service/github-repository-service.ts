import { randomUUID } from "node:crypto";
import {
  type AgentGitHubRepositoryChoice,
  type AgentInstalledGitHubRepository,
  type CatalogGitHubRepository,
  catalogIdOfRef,
  type GetGitHubRepositoryAppPinsResponse,
  GITHUB_APP_ROLE_VALUES,
  type GitHubAppRole,
  type GitHubRepositoryPageQuery,
  type GitHubRepositoryPins,
  type GitHubRepositoryWriteResponse,
  type InstalledGitHubRepository,
  type ListAgentGitHubRepositoriesResponse,
  type ListGitHubRepositoriesResponse,
  type PatchGitHubRepositoryRequest,
  type PickAgentGitHubRepositoryRequest,
  type PickAgentGitHubRepositoryResponse,
  type PutGitHubRepositoryAppPinRequest,
  type PutGitHubRepositoryAppPinResponse,
  type RepositoryCeiling,
  repositoryRefOf,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  OUTRANKED,
  receiptActorOf,
  requirePermitted,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { AgentStore } from "../../agents/ports/agent-store.ts";
import type {
  CatalogRepositoryRow,
  CatalogRepositoryStore,
  HeldName,
  RepositoryNow,
} from "../../catalog/ports/catalog-repository-store.ts";
import {
  GitHubAppCheckError,
  type GitHubAppCredential,
  type GitHubAppDirectory,
  type GitHubAppInstallationView,
  type GitHubAppStore,
  type GitHubInstallationRepository,
  type GitHubPinStore,
  githubUnavailableOf,
} from "../ports/github-app-store.ts";

type Unavailable = NonNullable<ListGitHubRepositoriesResponse["unavailable"]>;
type InstallationPage = Pick<
  ListGitHubRepositoriesResponse,
  "installations" | "installation_id" | "page" | "per_page" | "total_count"
> & {
  repositories: GitHubInstallationRepository[];
  unavailable: Unavailable | null;
  role: GitHubAppRole;
};
type Credential = Pick<
  GitHubAppCredential,
  "id" | "appId" | "apiBase" | "privateKey"
>;

const cloneUrlOf = ({ owner, name }: { owner: string; name: string }) =>
  `https://github.com/${owner}/${name}.git`;

/** How many resolved rows the list asks GitHub about, one call each. */
export const CATALOG_INSTALLED_CHECK_MAX = 100;
export const INSTALLATION_COUNT_MAX = 20;

const refused = (reasonCode: string, message: string) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reasonCode,
  });

// What each refusal a catalog or pin store answers becomes. A kind the table
// lacks gets the method's own last word.
const REFUSALS: Record<string, () => SessionServiceError> = {
  not_found: NOT_FOUND,
  revision_conflict: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "The repository changed since it was read; read it again",
    ),
};

/** `stored` comes back, narrowed; any other outcome throws its error. */
function stored<R extends { outcome: string }>(
  result: R,
  last: () => SessionServiceError,
  own: { [K in R["outcome"]]?: () => SessionServiceError } = {},
): Extract<R, { outcome: "stored" }> {
  if (result.outcome === "stored") {
    return result as Extract<R, { outcome: "stored" }>;
  }
  const table: Record<string, () => SessionServiceError> = {
    ...REFUSALS,
    ...own,
  };
  const make = Object.hasOwn(table, result.outcome)
    ? table[result.outcome]
    : undefined;
  throw (make ?? last)();
}

const installationNotFound = () =>
  new SessionServiceError(
    "NOT_FOUND",
    "No registered GitHub App has an installation with that id",
    undefined,
    { reason_code: "installation_not_found" },
  );

/**
 * GitHub's failure as the API answers it. A 404 for an installation's own
 * token means the installation is gone; any other 401 or 404 is the App.
 */
function githubFailure(error: unknown, asked: "app" | "installation") {
  if (error instanceof SessionServiceError) return error;
  if (
    asked === "installation" &&
    error instanceof GitHubAppCheckError &&
    error.status === 404
  ) {
    return installationNotFound();
  }
  const reason = githubUnavailableOf(error);
  return new SessionServiceError(
    "GITHUB_UNAVAILABLE",
    reason === "github_app_auth_failed"
      ? "GitHub refused the App's key"
      : "GitHub could not be reached to read the App's repositories",
    undefined,
    { reason_code: reason },
  );
}

/** A catalog id from a GitHub repository name: `My.Repo` → `my.repo`. */
export function repositoryIdBase(name: string): string {
  const id = name
    .toLowerCase()
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 90);
  return id === "" ? "repository" : id;
}

const fullNameOf = (owner: string, name: string) =>
  `${owner}/${name}`.toLowerCase();

const emptyPage = (
  query: GitHubRepositoryPageQuery,
  unavailable: Unavailable | null,
): InstallationPage => ({
  installations: [],
  installation_id: null,
  page: query.page,
  per_page: query.per_page,
  total_count: 0,
  repositories: [],
  unavailable,
  role: "author",
});

/**
 * The console's GitHub App repositories: read from the author App's installations a page at a time, never
 * registered. A pick resolves one to a catalog row, which a release names.
 */
export function createGitHubRepositoryService(deps: {
  authorization: AuthorizationPolicy;
  store: CatalogRepositoryStore;
  /** Null when the API runs without a master key. */
  apps: GitHubAppStore | null;
  /** Null when the API runs without a master key: no App, so no pin. */
  pins: GitHubPinStore | null;
  directory: GitHubAppDirectory;
  agents: Pick<AgentStore, "get">;
  /** The workspace's repository ceiling; null allows none. */
  repositoryCeiling: (workspaceId: string) => Promise<RepositoryCeiling | null>;
  /** Called after a write commits, so this replica's catalog picks it up. */
  changed: () => Promise<void>;
  newId?: () => string;
}) {
  const { authorization, directory, store } = deps;
  const newId = deps.newId ?? randomUUID;

  /** A signed-in console user: picks and branch changes are not for keys. */
  function writer(caller: Caller) {
    const actor = receiptActorOf(caller);
    const userId = actor?.actor_user_id ?? null;
    if (consoleUserOf(caller) === null || actor === null || userId === null) {
      throw consoleSessionRequired(
        "Repositories are chosen from a signed-in console session, not with an API key",
      );
    }
    return {
      workspaceId: caller.ownerId,
      userId,
      actor,
      requestId: caller.requestId,
    };
  }

  async function managed(caller: Caller, workspaceId: string) {
    if (workspaceId !== caller.ownerId) throw NOT_FOUND();
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: workspaceId,
    });
    return writer(caller);
  }

  const manageAgent = (caller: Caller, agentId: string) =>
    requirePermitted(authorization, caller, "agent.manage", {
      kind: "agent",
      id: agentId,
    });

  // After a write has committed, a failed reload must not report it failed;
  // the periodic one catches up.
  const reload = () => deps.changed().catch(() => undefined);

  const credentials = async (
    workspaceId: string,
    role: GitHubAppRole = "author",
  ): Promise<Credential[]> =>
    deps.apps === null ? [] : await deps.apps.credentials(role, workspaceId);

  const repositoryCount = (
    app: Credential,
    installation: GitHubAppInstallationView,
  ): Promise<number | null> =>
    installation.suspendedAt !== null
      ? Promise.resolve(null)
      : directory
          .installationRepositoriesPage(app, installation.id, {
            page: 1,
            perPage: 1,
          })
          .then(
            (page) => page.totalCount,
            () => null,
          );

  // An App GitHub does not answer for leaves its installations out; the
  // request fails only when that may hide the installation asked for.
  async function installationPage(
    workspaceId: string,
    query: GitHubRepositoryPageQuery,
    roles: readonly GitHubAppRole[],
  ): Promise<InstallationPage> {
    const apps =
      deps.apps === null
        ? []
        : (
            await Promise.all(
              roles.map(
                async (role) =>
                  (
                    await deps.apps?.credentials(role, workspaceId)
                  )?.map((app) => ({ role, app })) ?? [],
              ),
            )
          ).flat();
    if (apps.length === 0) return emptyPage(query, "no_author_app");
    const defaultRole = apps[0]?.role;
    if (
      query.installation_id === undefined &&
      apps.filter(({ role }) => role === defaultRole).length > 1
    ) {
      throw refused(
        "installation_required",
        "Several GitHub Apps of the role are registered; name the installation to read",
      );
    }
    const failures: { role: GitHubAppRole; error: unknown }[] = [];
    const held = (
      await Promise.all(
        apps.map(async ({ role, app }) => {
          try {
            return (await directory.installations(app)).map((installation) => ({
              role,
              app,
              installation,
            }));
          } catch (error) {
            failures.push({ role, error });
            return [];
          }
        }),
      )
    )
      .flat()
      .sort(
        (a, b) =>
          roles.indexOf(a.role) - roles.indexOf(b.role) ||
          a.installation.account.localeCompare(b.installation.account) ||
          a.installation.id - b.installation.id,
      );
    const named = query.installation_id !== undefined;
    const summaries = (counts: readonly (number | null)[] = []) =>
      held.map(({ role, app, installation }, index) => ({
        id: installation.id,
        account: installation.account,
        connection_id: app.id,
        role,
        permissions: installation.permissions,
        repository_count: counts[index] ?? null,
      }));
    // The default page answers why it is empty rather than failing, so the
    // catalog beside it still shows and another installation can be named.
    const degraded = (unavailable: Unavailable): InstallationPage => ({
      ...emptyPage(query, unavailable),
      installations: summaries(),
    });
    // It is the author App's when it has one: its failure is not hidden
    // behind the reviewer App's page.
    const defaultFailure =
      failures.find(({ role }) => role === "author") ?? failures[0];
    if (
      !named &&
      defaultFailure !== undefined &&
      (held.length === 0 || defaultFailure.role === "author")
    ) {
      return degraded(githubUnavailableOf(defaultFailure.error));
    }
    const chosen = named
      ? held.find(
          ({ installation }) => installation.id === query.installation_id,
        )
      : (held.find(({ installation }) => installation.suspendedAt === null) ??
        held[0]);
    if (chosen === undefined) {
      const failure = failures[0];
      if (failure !== undefined) throw githubFailure(failure.error, "app");
      if (named) throw installationNotFound();
      return emptyPage(query, "no_installation");
    }
    if (chosen.installation.suspendedAt !== null) {
      if (!named) return degraded("installation_suspended");
      throw new SessionServiceError(
        "INSTALLATION_SUSPENDED",
        "GitHub has suspended this installation of the App",
        undefined,
        { reason_code: "installation_suspended" },
      );
    }
    const page = await directory
      .installationRepositoriesPage(chosen.app, chosen.installation.id, {
        page: query.page,
        perPage: query.per_page,
      })
      .catch((error: unknown) => {
        const failure = githubFailure(error, "installation");
        if (named || failure.code !== "GITHUB_UNAVAILABLE") throw failure;
        return githubUnavailableOf(error);
      });
    if (typeof page === "string") return degraded(page);
    const counts = await Promise.all(
      held.map((entry, index) =>
        entry === chosen
          ? Promise.resolve(page.totalCount)
          : index < INSTALLATION_COUNT_MAX
            ? repositoryCount(entry.app, entry.installation)
            : Promise.resolve(null),
      ),
    );
    return {
      installations: summaries(counts),
      installation_id: chosen.installation.id,
      role: chosen.role,
      page: query.page,
      per_page: query.per_page,
      total_count: page.totalCount,
      repositories: page.repositories,
      unavailable: null,
    };
  }

  const pickedOf = (
    repository: GitHubInstallationRepository,
    rows: readonly CatalogRepositoryRow[],
  ): InstalledGitHubRepository => ({
    github_repository_id: repository.id,
    full_name: `${repository.owner}/${repository.name}`,
    default_branch: repository.defaultBranch,
    private: repository.private,
    catalog_id: rowOfRepository(repository, rows)?.id ?? null,
  });

  /**
   * The row of that GitHub repository: by its id, and by name only a row
   * not yet tied to an id (another repository may hold a name this one had).
   */
  const rowOfRepository = (
    repository: GitHubInstallationRepository,
    rows: readonly CatalogRepositoryRow[],
  ) =>
    rows.find((row) => row.github_repository_id === repository.id) ??
    rows.find(
      (row) =>
        row.github_repository_id === null &&
        fullNameOf(row.owner, row.name) ===
          fullNameOf(repository.owner, repository.name),
    );

  /**
   * The catalog rows the workspace ceiling allows for an agent, together
   * with the installation page's repositories: one entry per repository,
   * the page's answer for its name and visibility winning. `choosable` are
   * the console App's rows and those with an App of their own. A PAT
   * repository the ceiling names cannot be chosen for an agent
   * (`app_required`), so it is no choice here. As in `ceilingHolds`, an
   * `installed` ceiling opens every row a GitHub App reaches, the console
   * App's or one of its own; a `listed` one opens only the rows it names.
   */
  const choicesOf = (
    page: readonly GitHubInstallationRepository[],
    choosable: readonly CatalogRepositoryRow[],
    ceiling: RepositoryCeiling | null,
  ): AgentGitHubRepositoryChoice[] => {
    const opened =
      ceiling === null || ceiling.github_app_repositories === "installed";
    const allowed = choosable.filter(
      (row) => opened || ceiling?.repository_ids.includes(row.id) === true,
    );
    const choices: AgentGitHubRepositoryChoice[] = [];
    // The same GitHub id is one repository. A name settles it only where an
    // id is missing: two ids sharing a name are two repositories, the older
    // one renamed away.
    const held = (githubId: number | null, name: string) =>
      choices.some((choice) =>
        githubId !== null && choice.github_repository_id !== null
          ? choice.github_repository_id === githubId
          : choice.repository.toLowerCase() === name.toLowerCase(),
      );
    for (const repository of page) {
      const row = rowOfRepository(repository, allowed);
      const name = `${repository.owner}/${repository.name}`;
      choices.push({
        github_repository_id: repository.id,
        repository: name,
        full_name: name,
        private: repository.private,
        ref: row === undefined ? null : repositoryRefOf(row.id),
      });
    }
    // Rows with an id go first: a row without one is folded by name, and
    // placed first it would swallow every differently numbered row of that name.
    const idFirst = [
      ...allowed.filter((row) => row.github_repository_id !== null),
      ...allowed.filter((row) => row.github_repository_id === null),
    ];
    for (const row of idFirst) {
      const name = `${row.owner}/${row.name}`;
      if (held(row.github_repository_id, name)) continue;
      choices.push({
        github_repository_id: row.github_repository_id,
        repository: name,
        full_name: name,
        private: null,
        ref: repositoryRefOf(row.id),
      });
    }
    return choices.sort((a, b) =>
      a.repository.toLowerCase().localeCompare(b.repository.toLowerCase()),
    );
  };

  const agentRepositoryOf = (
    repository: GitHubInstallationRepository,
    rows: readonly CatalogRepositoryRow[],
  ): AgentInstalledGitHubRepository => {
    const picked = pickedOf(repository, rows);
    const name = fullNameOf(repository.owner, repository.name);
    const holder = rows.find(
      (row) =>
        row.id !== picked.catalog_id &&
        fullNameOf(row.owner, row.name) === name,
    );
    return {
      ...picked,
      repository: picked.full_name,
      ref:
        picked.catalog_id === null ? null : repositoryRefOf(picked.catalog_id),
      name_held_by: holder === undefined ? null : repositoryRefOf(holder.id),
      name_holder_unnumbered: holder?.github_repository_id === null,
    };
  };

  const rowView = (
    row: CatalogRepositoryRow,
    installed: boolean | null,
  ): CatalogGitHubRepository => ({
    id: row.id,
    github_repository_id: row.github_repository_id,
    full_name: `${row.owner}/${row.name}`,
    url: row.url,
    branch: row.branch,
    source: row.source,
    version: row.version,
    installed,
    updated_at: row.updated_at,
  });

  /** Whether an installation of the App covers the row; null when unknown. */
  async function installedNow(
    app: Credential,
    row: { owner: string; name: string },
  ): Promise<boolean | null> {
    try {
      return (
        (await directory.installationFor(app, {
          owner: row.owner,
          name: row.name,
        })) !== null
      );
    } catch {
      return null;
    }
  }

  async function reaches(
    app: Credential,
    row: { owner: string; name: string },
  ): Promise<boolean> {
    const found = await directory.installationFor(app, {
      owner: row.owner,
      name: row.name,
    });
    if (found === null) return false;
    const installation = (await directory.installations(app)).find(
      ({ id }) => id === found.id,
    );
    return installation !== undefined && installation.suspendedAt === null;
  }

  /** Refuses a branch GitHub does not say the repository has. */
  async function requireBranch(
    workspaceId: string,
    row: CatalogRepositoryRow,
    branch: string,
  ): Promise<void> {
    let failure: unknown = null;
    for (const app of await credentials(workspaceId)) {
      const exists = await directory
        .branchExists(app, row, branch)
        .catch((error: unknown) => {
          failure = error;
          return null;
        });
      if (exists === true) return;
      if (exists === false) {
        throw refused(
          "branch_not_found",
          "The repository has no branch of that name on GitHub",
        );
      }
    }
    if (failure !== null) throw githubFailure(failure, "app");
    throw refused(
      "not_installed",
      "No installation of an author App covers the repository, so its branches cannot be read",
    );
  }

  async function installedByAny(
    apps: readonly Credential[],
    row: CatalogRepositoryRow,
  ): Promise<boolean | null> {
    if (apps.length === 0) return null;
    const answers = await Promise.all(
      apps.map((app) => installedNow(app, row)),
    );
    if (answers.includes(true)) return true;
    return answers.includes(null) ? null : false;
  }

  async function pinsOf(repositoryId: string): Promise<GitHubRepositoryPins> {
    const [author, reviewer] = await Promise.all([
      deps.pins?.get(repositoryId, "author"),
      deps.pins?.get(repositoryId, "reviewer"),
    ]);
    return {
      author: author?.connectionId ?? null,
      reviewer: reviewer?.connectionId ?? null,
    };
  }

  async function rowViews(
    workspaceId: string,
    rows: readonly CatalogRepositoryRow[],
  ): Promise<CatalogGitHubRepository[]> {
    const apps = await credentials(workspaceId);
    return Promise.all(
      rows.map(async (row, index) =>
        rowView(
          row,
          index < CATALOG_INSTALLED_CHECK_MAX
            ? await installedByAny(apps, row)
            : null,
        ),
      ),
    );
  }

  async function ownRow(repositoryId: string): Promise<CatalogRepositoryRow> {
    const row = (await store.listActive()).find(
      (held) => held.id === repositoryId,
    );
    if (row === undefined) throw NOT_FOUND();
    return row;
  }

  async function pinTable() {
    const pins = (await deps.pins?.list()) ?? [];
    return (id: string): GitHubRepositoryPins => {
      const of = (role: GitHubAppRole) =>
        pins.find((pin) => pin.repositoryId === id && pin.role === role)
          ?.connectionId ?? null;
      return { author: of("author"), reviewer: of("reviewer") };
    };
  }

  /**
   * An agent's repositories may be picked among the App's when the workspace's
   * ceiling says `installed`.
   */
  async function installedCeiling(workspaceId: string, agentId: string) {
    const detail = await deps.agents.get(workspaceId, agentId);
    if (detail === null) throw NOT_FOUND();
    const ceiling = await deps.repositoryCeiling(workspaceId);
    // No ceiling yet: the first save writes the default ("installed"), so
    // the picker shows what that save will allow. Reading writes nothing.
    return ceiling === null || ceiling.github_app_repositories === "installed"
      ? null
      : ("ceiling_listed" as const);
  }

  /**
   * The repository with that id, only when the installation named covers
   * it: a public repository reads by id from any installation's token, so
   * the App's own answer for its name decides.
   */
  async function coveredRepository(
    app: Credential,
    installationId: number,
    repositoryId: number,
  ): Promise<GitHubInstallationRepository | null> {
    // GitHub refuses a token for an installation of another App as it does
    // when it is down; only the App's own list tells the two apart.
    const installations = await directory
      .installations(app)
      .catch((error: unknown) => {
        throw githubFailure(error, "app");
      });
    if (!installations.some(({ id }) => id === installationId)) return null;
    const repository = await directory.repositoryById(
      app,
      installationId,
      repositoryId,
    );
    if (repository === null) return null;
    const found = await directory.installationFor(app, {
      owner: repository.owner,
      name: repository.name,
    });
    return found?.id === installationId ? repository : null;
  }

  /**
   * GitHub's own answer for a pick: the repository, read by its id, only when
   * the installation named covers it, with the author App that holds the
   * installation. The URL and branch to store come from here, never from the
   * request. Reads GitHub and writes nothing.
   */
  async function verifiedPick(
    workspaceId: string,
    agentId: string,
    body: PickAgentGitHubRepositoryRequest,
  ): Promise<{
    repository: GitHubInstallationRepository;
    app: Credential;
    replaces?: HeldName | undefined;
  }> {
    if ((await installedCeiling(workspaceId, agentId)) !== null) {
      throw refused(
        "repository_not_allowed",
        "The ceiling in the agent's settings does not run on the App's repositories",
      );
    }
    const apps = await credentials(workspaceId);
    if (apps.length === 0) {
      throw refused(
        "no_author_app",
        "Register the author GitHub App before choosing repositories",
      );
    }
    // The installation belongs to one App; the others answer null.
    let picked: {
      repository: GitHubInstallationRepository;
      app: Credential;
    } | null = null;
    let failure: unknown = null;
    for (const app of apps) {
      try {
        // A rename between the two reads makes the name miss once.
        const repository =
          (await coveredRepository(
            app,
            body.installation_id,
            body.github_repository_id,
          )) ??
          (await coveredRepository(
            app,
            body.installation_id,
            body.github_repository_id,
          ));
        if (repository !== null) {
          picked = { repository, app };
          break;
        }
      } catch (error) {
        failure = error;
      }
    }
    if (picked === null && failure !== null) {
      throw githubFailure(failure, "installation");
    }
    if (picked === null) {
      throw refused(
        "not_installed",
        "That installation of the author App does not cover the repository",
      );
    }
    return body.replaces === undefined
      ? picked
      : {
          ...picked,
          replaces: await heldName(picked, body.installation_id, body.replaces),
        };
  }

  /**
   * The row a person chose `picked` in the place of, with the name GitHub has
   * for its repository now. Undefined while GitHub still gives that one the
   * picked name: the two answers disagree, and the pick is refused.
   */
  async function heldName(
    picked: { repository: GitHubInstallationRepository; app: Credential },
    installationId: number,
    ref: string,
  ): Promise<HeldName | undefined> {
    const id = catalogIdOfRef(ref);
    if (id === null) {
      throw refused("invalid_ref", "`replaces` names no catalog repository");
    }
    const rows = await store.listActive();
    const row = rows.find((one) => one.id === id);
    if (row === undefined || row.github_repository_id === null) {
      return { id, now: null };
    }
    /** What GitHub calls the row's repository now; null when it has none. */
    const nameNow = async (number: number): Promise<RepositoryNow | null> => {
      const found = await directory
        .repositoryById(picked.app, installationId, number)
        .catch((error: unknown) => {
          throw githubFailure(error, "installation");
        });
      return found === null
        ? null
        : { owner: found.owner, name: found.name, url: cloneUrlOf(found) };
    };
    const now = await nameNow(row.github_repository_id);
    if (now === null) return { id, now };
    const taken = new Set([
      fullNameOf(picked.repository.owner, picked.repository.name),
    ]);
    if (taken.has(fullNameOf(now.owner, now.name))) return undefined;
    // The name it takes can be one a third row has, whose repository was
    // renamed as well. One that is gone, or has the name still, is left.
    const moved = new Set([
      id,
      rows.find((one) => one.github_repository_id === picked.repository.id)?.id,
    ]);
    const next: { id: string; now: RepositoryNow }[] = [];
    for (let last = now; ; ) {
      const wanted = fullNameOf(last.owner, last.name);
      taken.add(wanted);
      const held = rows.find(
        (one) =>
          !moved.has(one.id) && fullNameOf(one.owner, one.name) === wanted,
      );
      if (held === undefined || held.github_repository_id === null) break;
      const its = await nameNow(held.github_repository_id);
      if (its === null || taken.has(fullNameOf(its.owner, its.name))) break;
      moved.add(held.id);
      next.push({ id: held.id, now: its });
      last = its;
    }
    return { id, now, ...(next.length === 0 ? {} : { next }) };
  }

  return {
    /**
     * What an agent's repository toggle needs of a pick (the same checks
     * `pick` makes) and the catalog reload after a write that changed it.
     * The agent's manager only; the caller's right is read again under locks
     * by the write.
     */
    async selection(
      caller: Caller,
      agentId: string,
      body: PickAgentGitHubRepositoryRequest,
    ) {
      await manageAgent(caller, agentId);
      const picked = await verifiedPick(caller.ownerId, agentId, body);
      return {
        ...picked,
        base: repositoryIdBase(picked.repository.name),
        url: cloneUrlOf(picked.repository),
        pinning: deps.pins !== null,
        reload,
        newId,
      };
    },

    async list(
      caller: Caller,
      workspaceId: string,
      query: GitHubRepositoryPageQuery,
    ): Promise<ListGitHubRepositoriesResponse> {
      const { userId } = await managed(caller, workspaceId);
      const [{ role, ...page }, rows, using, lastUses, pinsOf] =
        await Promise.all([
          installationPage(workspaceId, query, ["author", "reviewer"]),
          store.listActive(),
          store.agentsUsing(workspaceId, userId),
          store.lastUses(workspaceId),
          pinTable(),
        ]);
      const views = (await rowViews(workspaceId, rows)).map((row) =>
        deps.pins === null ? row : { ...row, pins: pinsOf(row.id) },
      );
      return {
        ...page,
        repositories: page.repositories.map((repository) => {
          const picked = pickedOf(repository, rows);
          return {
            ...picked,
            agent_count:
              picked.catalog_id === null
                ? 0
                : (using.get(picked.catalog_id)?.[role].length ?? 0),
          };
        }),
        catalog: views.map((row) => {
          const agents = using.get(row.id)?.author ?? [];
          return {
            ...row,
            agent_count: agents.length,
            agents,
            last_used_at: lastUses.get(row.id)?.toISOString() ?? null,
          };
        }),
      };
    },

    async setBranch(
      caller: Caller,
      workspaceId: string,
      repositoryId: string,
      readBody: () => Promise<PatchGitHubRepositoryRequest>,
    ): Promise<GitHubRepositoryWriteResponse> {
      const write = await managed(caller, workspaceId);
      const body = await readBody();
      await requireBranch(workspaceId, await ownRow(repositoryId), body.branch);
      const receiptId = newId();
      const result = stored(
        await store.setBranch({
          ...write,
          receiptId,
          id: repositoryId,
          branch: body.branch,
          version: body.version,
        }),
        ACTOR_INACTIVE,
      );
      await reload();
      const [repository] = await rowViews(workspaceId, [result.repository]);
      if (repository === undefined) throw NOT_FOUND();
      return { repository, receipt_id: receiptId };
    },

    async agentPage(
      caller: Caller,
      agentId: string,
      query: GitHubRepositoryPageQuery,
    ): Promise<ListAgentGitHubRepositoriesResponse> {
      await manageAgent(caller, agentId);
      const workspaceId = caller.ownerId;
      const blocked = await installedCeiling(workspaceId, agentId);
      const [rows, choosable, ceiling] = await Promise.all([
        store.listActive(),
        store.listAgentChoosable(),
        deps.repositoryCeiling(workspaceId),
      ]);
      if (blocked !== null) {
        const { role: _author, ...empty } = emptyPage(query, null);
        return {
          ...empty,
          repositories: [],
          all_repositories: choicesOf([], choosable, ceiling),
          unavailable: blocked,
        };
      }
      const { role: _author, ...page } = await installationPage(
        workspaceId,
        query,
        ["author"],
      );
      return {
        ...page,
        repositories: page.repositories.map((repository) =>
          agentRepositoryOf(repository, rows),
        ),
        all_repositories: choicesOf(page.repositories, choosable, ceiling),
      };
    },

    /**
     * `readBody` runs only once the caller is allowed, so a refused caller
     * learns nothing about the request body.
     */
    async pick(
      caller: Caller,
      agentId: string,
      readBody: () => Promise<PickAgentGitHubRepositoryRequest>,
    ): Promise<PickAgentGitHubRepositoryResponse> {
      await manageAgent(caller, agentId);
      const write = writer(caller);
      const body = await readBody();
      const { repository, app, replaces } = await verifiedPick(
        write.workspaceId,
        agentId,
        body,
      );
      const receiptId = newId();
      // The URL and branch come from GitHub's answer, never from the body.
      const result = await store.resolve({
        ...write,
        agentId,
        receiptId,
        base: repositoryIdBase(repository.name),
        githubRepositoryId: repository.id,
        owner: repository.owner,
        name: repository.name,
        url: cloneUrlOf(repository),
        branch: repository.defaultBranch,
        replaces,
      });
      if (result.outcome === "name_held") {
        throw refused(
          "name_held",
          `Catalog row ${result.id} holds that name, for another GitHub repository or not yet tied to one; name it in \`replaces\` to pick this repository in its place`,
        );
      }
      if (result.outcome === "outranked") throw OUTRANKED();
      if (result.outcome !== "resolved") throw ACTOR_INACTIVE();
      if (result.changed) await reload();
      const pinned = await deps.pins?.pinFirst({
        repositoryId: result.repository.id,
        role: "author",
        connectionId: app.id,
        appId: app.appId,
        pinnedBy: "selection",
        audit: {
          ownerId: write.workspaceId,
          actor: write.actor,
          requestId: write.requestId,
          receiptId: newId(),
        },
      });
      const connectionId = pinned?.pin?.connectionId;
      return {
        catalog_id: result.repository.id,
        receipt_id: result.changed ? receiptId : null,
        ...(connectionId == null ? {} : { connection_id: connectionId }),
      };
    },

    async pinCandidates(
      caller: Caller,
      workspaceId: string,
      repositoryId: string,
    ): Promise<GetGitHubRepositoryAppPinsResponse> {
      await managed(caller, workspaceId);
      const row = await ownRow(repositoryId);
      const records =
        deps.apps === null ? [] : await deps.apps.list(workspaceId);
      const keys = new Map(
        (
          await Promise.all(
            GITHUB_APP_ROLE_VALUES.map((role) =>
              credentials(workspaceId, role),
            ),
          )
        )
          .flat()
          .map((app) => [app.id, app]),
      );
      const candidates = await Promise.all(
        records.map(async (record) => {
          const app = keys.get(record.id);
          return {
            connection_id: record.id,
            role: record.role,
            name: record.name,
            app_id: record.appId,
            installed:
              app === undefined
                ? null
                : await reaches(app, row).catch(() => null),
          };
        }),
      );
      return {
        catalog_id: row.id,
        pins: await pinsOf(row.id),
        candidates,
      };
    },

    async setPin(
      caller: Caller,
      workspaceId: string,
      repositoryId: string,
      role: GitHubAppRole,
      readBody: () => Promise<PutGitHubRepositoryAppPinRequest>,
    ): Promise<PutGitHubRepositoryAppPinResponse> {
      const write = await managed(caller, workspaceId);
      const row = await ownRow(repositoryId);
      const body = await readBody();
      if (deps.pins === null || deps.apps === null) {
        throw SECRET_STORE_OFF();
      }
      const connectionId = body.connection_id.toLowerCase();
      const notOfRole = () =>
        refused("role_mismatch", `That connection is not a ${role} GitHub App`);
      const app = (await credentials(workspaceId, role)).find(
        (held) => held.id === connectionId,
      );
      if (app === undefined) {
        if ((await deps.apps.get(workspaceId, connectionId)) === null) {
          throw NOT_FOUND();
        }
        throw notOfRole();
      }
      let reached: boolean;
      try {
        reached = await reaches(app, row);
      } catch (error) {
        throw githubFailure(error, "app");
      }
      if (!reached) {
        throw refused(
          "not_installed",
          "No installation of that App, not suspended, covers the repository",
        );
      }
      const receiptId = newId();
      const result = stored(
        await deps.pins.set({
          workspaceId,
          repositoryId: row.id,
          role,
          connectionId,
          actor: write.actor,
          requestId: write.requestId,
          receiptId,
        }),
        NOT_FOUND,
        { role_mismatch: notOfRole },
      );
      return {
        catalog_id: row.id,
        role,
        connection_id: connectionId,
        receipt_id: result.changed ? receiptId : null,
      };
    },
  };
}

export type GitHubRepositoryService = ReturnType<
  typeof createGitHubRepositoryService
>;
