import {
  createPostgresExtensionBundleStore,
  createPostgresSkillDefaultInstallStore,
  createPostgresSkillGitSourceStore,
  type Database,
} from "@werft-ai/db";
import {
  createSkillService,
  type SessionExtensionsDeps,
  type SkillServiceDeps,
} from "@werft-ai/platform";
import { installedRuntimes } from "./catalog-config.ts";

/**
 * What resolves a session's bundles and checks an agent's bundles against the
 * runtime a release activates it on. Every service that creates sessions or
 * activates releases takes it, the operator CLIs included: a path without it
 * would activate what the API refuses.
 */
export function extensionDepsFor(db: Database): SessionExtensionsDeps {
  return {
    store: createPostgresExtensionBundleStore(db),
    skillCalling: (kind) => installedRuntimes.skillCalling(kind),
  };
}

/** The skills service; none without the object store the bundles are in. */
export function skillServiceOn(
  db: Database,
  {
    objects,
    repositories,
    ...deps
  }: Required<Pick<SkillServiceDeps, "authorization" | "gate" | "hosts">> & {
    objects: SkillServiceDeps["objects"] | undefined;
    repositories:
      | {
          readableForApproval: NonNullable<
            SkillServiceDeps["repositoryAccess"]
          >;
        }
      | undefined;
  },
) {
  if (objects === undefined) return undefined;
  const gitSources = createPostgresSkillGitSourceStore(db);
  return createSkillService({
    ...deps,
    objects,
    store: createPostgresExtensionBundleStore(db),
    defaultInstalls: createPostgresSkillDefaultInstallStore(db),
    gitSources: (workspaceId) => gitSources.list(workspaceId),
    ...(repositories === undefined
      ? {}
      : {
          repositoryAccess: (workspaceId, name) =>
            repositories.readableForApproval(workspaceId, name),
        }),
  });
}
