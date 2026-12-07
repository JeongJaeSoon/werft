import {
  type CheckSkillRepositoryResponse,
  type GitHubAppPermissions,
  type PutSkillRepositoryRefResponse,
  type PutSkillRepositorySkillSwitchResponse,
  type RegisterSkillRepositoryRequest,
  type RegisterSkillRepositoryResponse,
  type RemoveSkillRepositoryResponse,
  type SetSkillRepositoryAccessResponse,
  SKILL_REPOSITORY_URL,
  type SkillRepositoryDetail,
  type SkillRepositoryGeneration,
  type SkillRepositoryList,
  type SkillRepositoryUsage as SkillRepositoryUsageView,
  skillRepositoryGenerationSchema,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
  sentIfMatchOf,
} from "../../access-control/index.ts";
import type { GitHubAppCredential } from "../../github/ports/github-app-store.ts";
import { GitHubAppCheckError } from "../../github/ports/github-app-store.ts";
import {
  type createExtensionBundleService,
  EXTENSION_MANAGER_ROLES,
} from "../bundles/bundle-service.ts";
import type {
  SkillRepository,
  SkillRepositoryStore,
} from "../ports/skill-repository-store.ts";
import {
  type GitHubSkillReader,
  type GitHubSkillRepository,
  publicReadingInstallation,
  SKILL_CHECK_LEASE_MS,
  SKILL_DAILY_CLAIM_MS,
  SKILL_DAILY_INTERVAL_MS,
} from "./skill-github-reader.ts";
import { refused, skillManager, unavailable } from "./skill-manage.ts";
import { sourceNamesFor } from "./skill-names.ts";
import {
  type AppKey,
  createSkillRepositoryCheck,
  MISMATCH,
} from "./skill-repository-check.ts";
import { skillRepositoryView, skillView } from "./skill-repository-views.ts";

// Skill repositories: an admin registers a GitHub repository by its address,
// a private one once the workspace's App is installed on it. Its SKILL.md
// directories are listed, each switched off.
// Registering, "지금 확인", a ref change and the daily pass all read the
// listing the same way, and then check the skills switched on: each one's
// files are read and judged by the gate, and what passes waits for a
// manager's approval before it becomes the current version.

export type SkillRepositoryServiceDeps = {
  authorization: AuthorizationPolicy;
  store: SkillRepositoryStore;
  reader: GitHubSkillReader;
  /** The workspace's author App connections, with their keys. */
  apps: (workspaceId: string) => Promise<GitHubAppCredential[]>;
  /** Every installation of an App; one of them reads public repositories. */
  installations: (
    app: AppKey,
  ) => Promise<Array<{ id: number; suspendedAt: Date | null }>>;
  /** Which installation of the App covers `owner/name`; null when none does. */
  installationFor: (
    app: AppKey,
    repo: { owner: string; name: string },
  ) => Promise<{ id: number } | null>;
  /** One installation of the App as GitHub has it now; null when it is gone. */
  installation: (
    app: AppKey,
    installationId: number,
  ) => Promise<{
    id: number;
    suspendedAt: Date | null;
    permissions: GitHubAppPermissions;
  } | null>;
  /** Registers a switched-on skill's content as a version once its gate passes it. */
  bundles: Pick<ReturnType<typeof createExtensionBundleService>, "register">;
  /** A check that failed outside GitHub, or a gate with no answer; never a secret or file content. */
  failed?: (error: unknown, fields: Record<string, unknown>) => void;
  /** Skills a check left unread because their tree is the one that passed. */
  skipped?: (fields: Record<string, unknown>) => void;
  /** A write sent without `If-Match`, so no generation was checked. */
  unguarded?: (fields: Record<string, unknown>) => void;
  now?: () => Date;
  /** How long a listing holds its repository; a replica that died lets go then. */
  leaseMs?: number;
  /** How long a request waits for its own check before it answers `running`. */
  answerMs?: number;
  newId?: () => string;
};

/** How many repositories one daily pass checks, one after another. */
const DAILY_BATCH = 10;

/**
 * How long a request waits for its own check: under the API's 30 s request
 * deadline, with room for the reads that build the answer.
 */
const SKILL_CHECK_ANSWER_MS = 20_000;

const NOT_REACHABLE = () =>
  refused(
    "repository_not_reachable",
    "No repository at that address can be read with the workspace's App: a private one needs the App installed on it",
  );

export function createSkillRepositoryService(deps: SkillRepositoryServiceDeps) {
  const { store, reader, authorization } = deps;
  const now = deps.now ?? (() => new Date());
  const leaseMs = deps.leaseMs ?? SKILL_CHECK_LEASE_MS;
  const answerMs = deps.answerMs ?? SKILL_CHECK_ANSWER_MS;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  const manager = (caller: Caller) => skillManager(authorization, caller);
  const reads = (caller: Caller) =>
    requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });

  /**
   * The generation a write names in `If-Match`. A write that names none is
   * not checked; each one is logged, as the ground for requiring it later.
   */
  function sentGeneration(
    header: string | undefined,
    operation: string,
    caller: Caller,
    id: string,
  ): SkillRepositoryGeneration | undefined {
    const sent = sentIfMatchOf(header);
    if (sent === undefined) {
      deps.unguarded?.({
        operation,
        workspace_id: caller.ownerId,
        skill_repository_id: id,
      });
      return undefined;
    }
    const generation = skillRepositoryGenerationSchema.safeParse(sent);
    if (!generation.success) {
      throw new SessionServiceError(
        "BAD_REQUEST",
        "If-Match must be a generation the repository showed",
      );
    }
    return generation.data;
  }

  async function detail(
    repository: SkillRepository,
  ): Promise<SkillRepositoryDetail> {
    const skills = await store.skills(repository.workspaceId, repository.id);
    return {
      repository: skillRepositoryView(repository, skills),
      skills: skills.map((skill) => skillView(skill, repository)),
    };
  }

  /** The repository a change is made to: there, and not removed. */
  async function active(caller: Caller, id: string): Promise<SkillRepository> {
    const repository = await store.find(caller.ownerId, id);
    if (repository === null) throw NOT_FOUND();
    if (repository.removedAt !== null) {
      throw refused(
        "repository_removed",
        "The repository is removed; register it again to bring it back",
      );
    }
    return repository;
  }

  const { check, coveringInstallation, listingOf, reach } =
    createSkillRepositoryCheck({ ...deps, now, leaseMs, answerMs });

  return {
    check,

    /** Checks the repositories whose last check is a day old; returns how many. */
    async daily(): Promise<number> {
      const due = await store.due(
        new Date(now().getTime() - SKILL_DAILY_INTERVAL_MS),
        DAILY_BATCH,
        SKILL_DAILY_CLAIM_MS,
      );
      for (const { workspaceId, id } of due) {
        await check(workspaceId, id, { kind: "daily", userId: null }).catch(
          (error) =>
            deps.failed?.(error, {
              workspace_id: workspaceId,
              skill_repository_id: id,
            }),
        );
      }
      return due.length;
    },

    /**
     * A push the webhook delivered, signed with the secret of one of
     * `connectionIds`. Only which repositories to check is taken from it:
     * each check asks GitHub again whether it may read, at the ref it
     * follows, and pushes that arrive while one runs fold into one more run.
     * Returns how many repositories it woke; their checks run after this.
     */
    async pushed(push: {
      connectionIds: readonly string[];
      installationId: number;
      repositoryId: number;
      ref: string;
    }): Promise<number> {
      const targets = await store.pushTargets(push);
      for (const { workspaceId, id } of targets) {
        void check(workspaceId, id, { kind: "push", userId: null }).catch(
          (error) =>
            deps.failed?.(error, {
              workspace_id: workspaceId,
              skill_repository_id: id,
            }),
        );
      }
      return targets.length;
    },

    /**
     * Turns a skill's switch on or off. On, its content is checked at once:
     * the answer carries what the check found. Off, the skill is hidden from
     * new sessions; its versions stay for the sessions that run them.
     */
    async setSwitch(
      caller: Caller,
      id: string,
      skillId: string,
      enabled: boolean,
      ifMatch?: string,
    ): Promise<PutSkillRepositorySkillSwitchResponse> {
      const userId = await manager(caller);
      const sent = sentGeneration(
        ifMatch,
        "putSkillRepositorySkillSwitch",
        caller,
        id,
      );
      const result = await store.setSwitch({
        workspaceId: caller.ownerId,
        id,
        skillId,
        enabled,
        ifMatch: sent,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "removed":
          throw refused(
            "repository_removed",
            "The repository is removed; register it again to bring it back",
          );
        case "mismatch":
          throw MISMATCH(result.current);
        case "unavailable":
          throw refused(
            "skill_listing_refused",
            "The listing check refuses this directory; its issues say why",
          );
        case "missing":
          throw refused(
            "skill_missing",
            "The directory is gone from the repository",
          );
        case "name_conflict":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            "Another skill of the workspace holds this name; the one that had a version first keeps it",
            undefined,
            { reason_code: "skill_name_conflict", name_owner: result.owner },
          );
        case "unchanged":
        case "updated": {
          let ran: Awaited<ReturnType<typeof check>> | null = null;
          if (result.outcome === "updated" && enabled) {
            try {
              ran = await check(
                caller.ownerId,
                id,
                { kind: "enable", userId },
                skillId,
                undefined,
                "after",
              );
            } catch (error) {
              // A move that took the skill from agents stands: the answer
              // tells them, and the daily check tries again.
              if (result.detached.length === 0) throw error;
              deps.failed?.(error, {
                workspace_id: caller.ownerId,
                skill_repository_id: id,
              });
            }
          }
          const repository = await store.find(caller.ownerId, id);
          if (repository === null) throw NOT_FOUND();
          return {
            ...(await detail(repository)),
            receipt_id: result.outcome === "updated" ? result.receiptId : null,
            check: ran === "not_found" ? null : ran,
            ...(result.outcome === "updated" && result.detached.length > 0
              ? {
                  detached_agents: result.detached.map((one) => ({
                    agent_id: one.agentId,
                    mode: one.mode,
                  })),
                }
              : {}),
          };
        }
      }
    },

    /**
     * Asked right before a manager approves a version of the skill `name`:
     * whether GitHub still answers for its repository as its checks read it:
     * through the installation it is read with, or public and covered by no
     * installation of its App, and under the owner it was registered with.
     * An App installed again reads only once a check moved the repository to
     * the new installation. `not_repository`
     * for a name no registered repository's skill holds.
     */
    async readableForApproval(
      workspaceId: string,
      name: string,
    ): Promise<"readable" | "unreadable" | "not_repository"> {
      const id = await store.repositoryOf(workspaceId, name);
      if (id === null) return "not_repository";
      const repository = await store.find(workspaceId, id);
      if (repository === null || repository.removedAt !== null) {
        return "unreadable";
      }
      const app = (await deps.apps(workspaceId)).find(
        (one) => one.id === repository.connectionId,
      );
      if (app === undefined) return "unreadable";
      const reached = await reach(app, repository);
      return reached.kind === "readable" &&
        reached.installationId === repository.installationId
        ? "readable"
        : "unreadable";
    },

    /** Who uses the repository's skills now, removed or not. */
    async usage(caller: Caller, id: string): Promise<SkillRepositoryUsageView> {
      await reads(caller);
      const usage = await store.usage(caller.ownerId, id);
      if (usage === null) throw NOT_FOUND();
      return {
        agents: usage.agents,
        sessions: usage.sessions,
        skills: usage.skills.map((skill) => ({
          skill_id: skill.skillId,
          agents: skill.agents,
          sessions: skill.sessions,
        })),
      };
    },

    /** Every repository the workspace registered, removed ones too. */
    async list(caller: Caller): Promise<SkillRepositoryList> {
      await reads(caller);
      const repositories = await store.list(caller.ownerId);
      return {
        items: await Promise.all(
          repositories.map(async (repository) =>
            skillRepositoryView(
              repository,
              repository.removedAt === null
                ? await store.skills(caller.ownerId, repository.id)
                : [],
            ),
          ),
        ),
      };
    },

    async get(caller: Caller, id: string): Promise<SkillRepositoryDetail> {
      await reads(caller);
      const repository = await store.find(caller.ownerId, id);
      if (repository === null) throw NOT_FOUND();
      return detail(repository);
    },

    /**
     * Registers the repository at `url`, which approves it: its listing is
     * read and written with the row. A removed row of the same GitHub
     * repository is brought back instead. An installation of an author App
     * that covers it reads it (`installation`), public or private; with
     * none, a public repository is read with any installation (`public`).
     * One that covers it but may not read it is not passed over for the
     * public path.
     */
    async register(
      caller: Caller,
      request: RegisterSkillRepositoryRequest,
    ): Promise<RegisterSkillRepositoryResponse> {
      await manager(caller);
      const [, owner = "", name = ""] =
        SKILL_REPOSITORY_URL.exec(request.url) ?? [];
      let reading: {
        app: GitHubAppCredential;
        installationId: number;
        access: SkillRepository["access"];
      } | null = null;
      let denied = false;
      let github: GitHubSkillRepository | null = null;
      try {
        const apps = await deps.apps(caller.ownerId);
        // The oldest author connection installed on the repository.
        for (const app of apps) {
          const covering = await coveringInstallation(app, { owner, name });
          if (covering === "denied") {
            denied = true;
          } else if (covering !== null) {
            reading = {
              app,
              installationId: covering.id,
              access: "installation",
            };
            break;
          }
        }
        // Else the oldest author connection with an installation to read with.
        for (const app of reading === null && !denied ? apps : []) {
          const installation = publicReadingInstallation(
            await deps.installations(app),
          );
          if (installation !== null) {
            reading = {
              app,
              installationId: installation.id,
              access: "public",
            };
            break;
          }
        }
        if (reading !== null) {
          github = await reader.repository(
            reading.app,
            reading.installationId,
            owner,
            name,
          );
        }
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw unavailable(error);
      }
      if (reading === null) {
        if (denied) throw NOT_REACHABLE();
        throw refused(
          "no_installation",
          "No author App of the workspace has an installation to read GitHub with",
        );
      }
      // GitHub answers a repository that is not there and a private one the
      // token may not read alike.
      if (github === null) throw NOT_REACHABLE();
      const notPublic = () =>
        refused(
          "repository_not_public",
          "A repository no installation of the workspace's App covers must be public",
        );
      if (reading.access === "public" && !github.public) throw notPublic();
      const ref = request.ref ?? github.defaultBranch;
      const listing = await listingOf(
        reading.app,
        reading.access,
        reading.installationId,
        github.id,
        ref,
      );
      switch (listing.kind) {
        case "unavailable":
          throw unavailable(listing.error);
        case "missing":
          throw listing.what === "ref"
            ? refused("ref_not_found", "The ref names no commit")
            : reading.access === "public"
              ? notPublic()
              : NOT_REACHABLE();
        case "refused":
          throw refused(
            "listing_refused",
            "The repository is past what a listing reads",
            { issues: listing.issues },
          );
      }
      const result = await store.register({
        workspaceId: caller.ownerId,
        id: newId(),
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
        url: request.url,
        github: {
          repositoryId: listing.github.id,
          repository: listing.github.fullName,
          ownerId: listing.github.ownerId,
        },
        sourceNames: sourceNamesFor(listing.github.fullName),
        ref,
        connectionId: reading.app.id,
        installationId: reading.installationId,
        access: reading.access,
        read: listing.read,
        at: now(),
      });
      switch (result.outcome) {
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "already_registered":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            "The workspace already follows that repository; change its ref instead",
            undefined,
            {
              reason_code: "repository_already_registered",
              skill_repository_id: result.repository.id,
            },
          );
        case "source_name_taken":
          throw new SessionServiceError(
            "ALREADY_EXISTS",
            [
              "Other repositories of the workspace hold both names this one's skills could start with",
              ...(result.holders.length === 0
                ? []
                : [
                    result.holders
                      .map((one) => `${one.repository} (${one.sourceName})`)
                      .join(", "),
                  ]),
            ].join(": "),
            undefined,
            {
              reason_code: "source_name_taken",
              holders: result.holders.map((one) => ({
                skill_repository_id: one.id,
                repository: one.repository,
                source_name: one.sourceName,
              })),
            },
          );
        case "registered":
        case "restored":
          return {
            outcome: result.outcome,
            ...(await detail(result.repository)),
            receipt_id: result.receiptId,
          };
      }
    },

    /** Removes the repository: its skills are withdrawn, nothing is deleted. */
    async remove(
      caller: Caller,
      id: string,
    ): Promise<RemoveSkillRepositoryResponse> {
      await manager(caller);
      const result = await store.remove({
        workspaceId: caller.ownerId,
        id,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "unchanged":
          return {
            repository: skillRepositoryView(result.repository),
            receipt_id: null,
          };
        case "removed":
          return {
            repository: skillRepositoryView(result.repository),
            receipt_id: result.receiptId,
          };
      }
    },

    /**
     * "지금 확인": reads the listing again, and waits for that read; what
     * arrived meanwhile is read after the answer.
     */
    async checkNow(
      caller: Caller,
      id: string,
      ifMatch?: string,
    ): Promise<CheckSkillRepositoryResponse> {
      const userId = await manager(caller);
      await active(caller, id);
      const sent = sentGeneration(ifMatch, "checkSkillRepository", caller, id);
      const outcome = await check(
        caller.ownerId,
        id,
        { kind: "manual", userId },
        null,
        sent,
        "after",
      );
      const repository = await store.find(caller.ownerId, id);
      if (outcome === "not_found" || repository === null) throw NOT_FOUND();
      return { outcome, ...(await detail(repository)) };
    },

    /**
     * Points the repository at another ref, once GitHub resolves it to a
     * commit, and reads the listing there.
     */
    async setRef(
      caller: Caller,
      id: string,
      ref: string,
      ifMatch?: string,
    ): Promise<PutSkillRepositoryRefResponse> {
      const userId = await manager(caller);
      const before = await active(caller, id);
      const sent = sentGeneration(ifMatch, "putSkillRepositoryRef", caller, id);
      // Told before GitHub is asked; the store decides again under its lock.
      if (sent !== undefined && before.generation !== sent) {
        throw MISMATCH(before.generation);
      }
      // Nothing to follow, and nothing written: every ref the store takes
      // below is one this call resolved.
      if (before.ref === ref) {
        return { ...(await detail(before)), receipt_id: null, check: null };
      }
      const app = (await deps.apps(caller.ownerId)).find(
        (one) => one.id === before.connectionId,
      );
      if (app === undefined) {
        throw unavailable(new GitHubAppCheckError("github_rejected"));
      }
      // Asked as a check asks, before the ref is resolved.
      const reached = await reach(app, before);
      switch (reached.kind) {
        case "unavailable":
          throw unavailable(reached.error);
        case "access_lost":
          throw NOT_REACHABLE();
        case "access_changed":
          throw refused(
            "access_changed",
            "An installation of the App covers the repository now; read it with that installation first",
          );
        case "source_missing":
          throw refused(
            "repository_not_public",
            "The repository is no longer public",
          );
        case "owner_changed":
          throw refused(
            "owner_changed",
            "Another account owns the repository than when it was registered; remove it and register it again",
          );
      }
      let commit: string | null;
      try {
        commit = await reader.resolve(
          app,
          reached.installationId,
          before.repositoryId,
          ref,
        );
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw unavailable(error);
      }
      if (commit === null) {
        throw refused("ref_not_found", "The ref names no commit");
      }
      const result = await store.setRef({
        workspaceId: caller.ownerId,
        id,
        ref,
        generation: before.generation,
        ifMatch: sent,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "mismatch":
          throw MISMATCH(result.current);
        case "changed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The repository changed while its ref was checked; send the change again",
            undefined,
            { reason_code: "repository_changed" },
          );
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "unchanged":
          return {
            ...(await detail(result.repository)),
            receipt_id: null,
            check: null,
          };
        case "updated": {
          const ran = await check(
            caller.ownerId,
            id,
            { kind: "ref", userId },
            null,
            undefined,
            "after",
          );
          const repository =
            (await store.find(caller.ownerId, id)) ?? result.repository;
          return {
            ...(await detail(repository)),
            receipt_id: result.receiptId,
            check: ran === "not_found" ? null : ran,
          };
        }
      }
    },

    /**
     * "App 설치로 읽기": a repository read as public that an installation of an
     * author App covers now is read with that installation from now on, and
     * checked with it. Its skills' versions stay; content the check reads
     * waits for a manager's approval as any new version does.
     */
    async setAccess(
      caller: Caller,
      id: string,
      ifMatch?: string,
    ): Promise<SetSkillRepositoryAccessResponse> {
      const userId = await manager(caller);
      const before = await active(caller, id);
      const sent = sentGeneration(
        ifMatch,
        "setSkillRepositoryAccess",
        caller,
        id,
      );
      if (sent !== undefined && before.generation !== sent) {
        throw MISMATCH(before.generation);
      }
      if (before.access === "installation") {
        return { ...(await detail(before)), receipt_id: null, check: null };
      }
      const [owner = "", name = ""] = before.repository.split("/");
      let reading: { app: GitHubAppCredential; installationId: number } | null =
        null;
      let github: GitHubSkillRepository | null = null;
      try {
        for (const app of await deps.apps(caller.ownerId)) {
          const covering = await coveringInstallation(app, { owner, name });
          if (covering !== null && covering !== "denied") {
            reading = { app, installationId: covering.id };
            break;
          }
        }
        if (reading !== null) {
          github = await reader.repositoryById(
            reading.app,
            reading.installationId,
            before.repositoryId,
          );
        }
      } catch (error) {
        if (!(error instanceof GitHubAppCheckError)) throw error;
        throw unavailable(error);
      }
      if (reading === null || github === null) throw NOT_REACHABLE();
      if (github.ownerId !== before.ownerId) {
        throw refused(
          "owner_changed",
          "Another account owns the repository than when it was registered; remove it and register it again",
        );
      }
      const result = await store.setAccess({
        workspaceId: caller.ownerId,
        id,
        generation: before.generation,
        ifMatch: sent,
        connectionId: reading.app.id,
        installationId: reading.installationId,
        receiptId: newId(),
        principal: caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      switch (result.outcome) {
        case "mismatch":
          throw MISMATCH(result.current);
        case "changed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The repository changed while its installation was looked up; send the change again",
            undefined,
            { reason_code: "repository_changed" },
          );
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "unchanged":
          return {
            ...(await detail(result.repository)),
            receipt_id: null,
            check: null,
          };
        case "updated": {
          const ran = await check(
            caller.ownerId,
            id,
            { kind: "manual", userId },
            null,
            undefined,
            "after",
          );
          const repository =
            (await store.find(caller.ownerId, id)) ?? result.repository;
          return {
            ...(await detail(repository)),
            receipt_id: result.receiptId,
            check: ran === "not_found" ? null : ran,
          };
        }
      }
    },
  };
}

export type SkillRepositoryService = ReturnType<
  typeof createSkillRepositoryService
>;
