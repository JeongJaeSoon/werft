import type { AdvisoryList } from "@werft-ai/system/package-advisories";
import {
  ecosystemOf,
  type PackageAllowance,
  type PackageVersion,
} from "../package-security/index.ts";
import { environmentObjectKey } from "./objects.ts";
import type {
  SessionEnvironment,
  SessionEnvironmentStore,
} from "./ports/environment-access.ts";

type OfSession = { sessionId: string; attemptId: string };

/** What a session may start a repository from, judged as it is asked. */
export function createSessionEnvironments(deps: {
  store: SessionEnvironmentStore;
  /** Null while no list of malicious packages is in use. */
  advisories(): Promise<{ list: AdvisoryList } | null>;
  allowances(workspaceId: string): Promise<readonly PackageAllowance[]>;
  minReleaseAgeDays(): Promise<number>;
  /** What follows from a session having taken these versions. */
  tookPackages(sessionId: string, packages: readonly PackageVersion[]): void;
}) {
  const { store } = deps;

  /**
   * One package the session would be refused now lets go of the whole
   * preparation: what it left in the files cannot be told apart.
   */
  async function allowed(
    of: OfSession & { repositoryId: string; arch?: string },
  ): Promise<SessionEnvironment | null> {
    const found = await store.find({
      ...of,
      minReleaseAgeDays: await deps.minReleaseAgeDays(),
    });
    const list = found && (await deps.advisories())?.list;
    if (!list) return found;
    const malicious = found.packages.filter(({ registry, name, version }) => {
      const ecosystem = ecosystemOf(registry);
      return ecosystem !== null && list.malicious(ecosystem, name, version);
    });
    if (malicious.length === 0) return found;
    const let_in = await deps.allowances(found.workspaceId);
    return malicious.every((bad) =>
      let_in.some(
        (one) =>
          one.reason === "known_malware" &&
          one.registry === bad.registry &&
          one.package === bad.name &&
          [bad.version, "*"].includes(one.version),
      ),
    )
      ? found
      : null;
  }

  return {
    /** What the session's repository starts from; null is from scratch. */
    async start(
      of: OfSession & { repositoryId: string; arch: string },
    ): Promise<{ object_key: string; sha256: string; size: number } | null> {
      await store.wanted(of);
      const environment = await allowed(of);
      if (environment === null) return null;
      await store.used(of.sessionId, environment);
      deps.tookPackages(of.sessionId, environment.packages);
      const { id, sha256, size } = environment;
      return { object_key: environmentObjectKey(id), sha256, size };
    },

    /** Asked at every read of a preparation's file. */
    async mayRead({
      environmentId,
      ...of
    }: OfSession & { environmentId: string }): Promise<boolean> {
      const repositoryId = await store.repositoryOf(environmentId);
      if (repositoryId === null) return false;
      return (await allowed({ ...of, repositoryId }))?.id === environmentId;
    },
  };
}
