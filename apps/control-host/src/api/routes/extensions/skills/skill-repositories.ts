import {
  checkSkillRepositoryResponseSchema,
  putSkillRepositoryRefRequestSchema,
  putSkillRepositoryRefResponseSchema,
  putSkillRepositorySkillSwitchRequestSchema,
  putSkillRepositorySkillSwitchResponseSchema,
  registerSkillRepositoryRequestSchema,
  registerSkillRepositoryResponseSchema,
  removeSkillRepositoryResponseSchema,
  setSkillRepositoryAccessRequestSchema,
  setSkillRepositoryAccessResponseSchema,
  skillRepositoryDetailSchema,
  skillRepositoryListSchema,
  skillRepositoryParamsSchema,
  skillRepositorySkillParamsSchema,
  skillRepositoryUsageSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubSkillReader,
  SKILL_CHECK_LEASE_MS,
  type SkillRepositoryService,
  type SkillRepositoryServiceDeps,
  type SkillRepositoryStore,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { beyondRequest } from "../../../deadline.ts";
import { requireParams } from "../../errors.ts";

/**
 * The store and the App lookup as a check uses them, each call under a
 * deadline of its own: a check whose request timed out while it read GitHub
 * or ran the gate still records what it found, runs the check queued behind
 * it and lets the repository go, and the check a ref change or a switch
 * turned on owes still starts. A check someone asked for starts only within
 * its request.
 */
export function listingBeyondRequest<
  S extends Pick<
    SkillRepositoryStore,
    | "begin"
    | "find"
    | "record"
    | "finish"
    | "skills"
    | "extend"
    | "recordSkillCheck"
    | "moveInstallation"
  >,
  A extends unknown[],
  T,
>(store: S, apps: (...args: A) => Promise<T>) {
  return {
    store: {
      ...store,
      begin: ((workspaceId, id, trigger, leaseMs, ifMatch) =>
        (trigger.kind === "ref" || trigger.kind === "enable"
          ? beyondRequest(store.begin)
          : store.begin)(
          workspaceId,
          id,
          trigger,
          leaseMs,
          ifMatch,
        )) as SkillRepositoryStore["begin"],
      find: beyondRequest(store.find),
      record: beyondRequest(store.record),
      finish: beyondRequest(store.finish),
      skills: beyondRequest(store.skills),
      extend: beyondRequest(store.extend),
      recordSkillCheck: beyondRequest(store.recordSkillCheck),
      moveInstallation: beyondRequest(store.moveInstallation),
    },
    apps: beyondRequest(apps),
  };
}

/**
 * A skill's version as a check registers it, under a deadline as long as the
 * check holds the repository for one skill: reading the version before it,
 * the gate, the secret scan and the write together outlast a request.
 */
export function checkBeyondRequest(
  bundles: SkillRepositoryServiceDeps["bundles"],
): SkillRepositoryServiceDeps["bundles"] {
  return { register: beyondRequest(bundles.register, SKILL_CHECK_LEASE_MS) };
}

/**
 * What a check asks of GitHub, each call under a deadline as long as the
 * check holds the repository, so a check goes on past the request it began in.
 */
export function githubBeyondRequest<
  D extends Pick<
    SkillRepositoryServiceDeps,
    "readers" | "installationFor" | "installation"
  >,
>({ readers, installationFor, installation }: D) {
  const own = <A extends unknown[], T>(read: (...args: A) => Promise<T>) =>
    beyondRequest(read, SKILL_CHECK_LEASE_MS);
  const readerOf = (reader: GitHubSkillReader): GitHubSkillReader => ({
    repository: own(reader.repository),
    repositoryById: own(reader.repositoryById),
    resolve: own(reader.resolve),
    read: own(reader.read),
    tree: own(reader.tree),
    blobs: own(reader.blobs),
  });
  return {
    readers: {
      installation: readerOf(readers.installation),
      public: readerOf(readers.public),
    },
    installationFor: own(installationFor),
    installation: own(installation),
  };
}

export function registerSkillRepositoryRoutes(
  router: ApiRouter,
  service: SkillRepositoryService,
) {
  apiRoute(router, "listSkillRepositories", async (context) => {
    const listed = await service.list(context.get("caller"));
    return jsonWithSchema(context, skillRepositoryListSchema, listed);
  });

  apiRoute(router, "registerSkillRepository", async (context) => {
    const body = await parseJsonBody(
      context,
      registerSkillRepositoryRequestSchema,
    );
    const registered = await service.register(context.get("caller"), body);
    return jsonWithSchema(
      context,
      registerSkillRepositoryResponseSchema,
      registered,
      201,
    );
  });

  apiRoute(router, "getSkillRepository", async (context) => {
    const params = requireParams(context, skillRepositoryParamsSchema);
    const found = await service.get(context.get("caller"), params.id);
    return jsonWithSchema(context, skillRepositoryDetailSchema, found);
  });

  apiRoute(router, "removeSkillRepository", async (context) => {
    const params = requireParams(context, skillRepositoryParamsSchema);
    const removed = await service.remove(context.get("caller"), params.id);
    return jsonWithSchema(
      context,
      removeSkillRepositoryResponseSchema,
      removed,
    );
  });

  apiRoute(router, "checkSkillRepository", async (context) => {
    const params = requireParams(context, skillRepositoryParamsSchema);
    const checked = await service.checkNow(
      context.get("caller"),
      params.id,
      context.req.header("If-Match"),
    );
    return jsonWithSchema(context, checkSkillRepositoryResponseSchema, checked);
  });

  apiRoute(router, "putSkillRepositoryRef", async (context) => {
    const params = requireParams(context, skillRepositoryParamsSchema);
    const body = await parseJsonBody(
      context,
      putSkillRepositoryRefRequestSchema,
    );
    const changed = await service.setRef(
      context.get("caller"),
      params.id,
      body.ref,
      context.req.header("If-Match"),
    );
    return jsonWithSchema(
      context,
      putSkillRepositoryRefResponseSchema,
      changed,
    );
  });

  apiRoute(router, "setSkillRepositoryAccess", async (context) => {
    const params = requireParams(context, skillRepositoryParamsSchema);
    await parseJsonBody(context, setSkillRepositoryAccessRequestSchema);
    const changed = await service.setAccess(
      context.get("caller"),
      params.id,
      context.req.header("If-Match"),
    );
    return jsonWithSchema(
      context,
      setSkillRepositoryAccessResponseSchema,
      changed,
    );
  });

  apiRoute(router, "putSkillRepositorySkillSwitch", async (context) => {
    const params = requireParams(context, skillRepositorySkillParamsSchema);
    const body = await parseJsonBody(
      context,
      putSkillRepositorySkillSwitchRequestSchema,
    );
    const changed = await service.setSwitch(
      context.get("caller"),
      params.id,
      params.skill_id,
      body.enabled,
      context.req.header("If-Match"),
    );
    return jsonWithSchema(
      context,
      putSkillRepositorySkillSwitchResponseSchema,
      changed,
    );
  });

  apiRoute(router, "getSkillRepositoryUsage", async (context) => {
    const params = requireParams(context, skillRepositoryParamsSchema);
    const usage = await service.usage(context.get("caller"), params.id);
    return jsonWithSchema(context, skillRepositoryUsageSchema, usage);
  });
}

/** What a check of a skill repository leaves in the log. */
export const skillCheckLogs = (
  logger: Pick<StructuredLogger, "info" | "warn">,
) =>
  ({
    // No error message: a store's can quote what a check found in a file.
    failed: (error, fields) =>
      logger.warn("A skill repository check failed", {
        ...fields,
        error_name: error instanceof Error ? error.name : typeof error,
      }),
    skipped: (fields) =>
      logger.info(
        "A skill repository check skipped skills whose tree already passed",
        fields,
      ),
    unguarded: (fields) =>
      logger.info(
        "A skill repository write came without If-Match, so no generation was checked",
        fields,
      ),
  }) satisfies Partial<SkillRepositoryServiceDeps>;
