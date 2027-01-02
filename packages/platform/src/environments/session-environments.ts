import {
  type FetchedFileList,
  fetchedFileAt,
} from "@werft-ai/system/fetched-files";
import type { AdvisoryList } from "@werft-ai/system/package-advisories";
import {
  ecosystemOf,
  type PackageAllowance,
  type PackageVersion,
} from "../package-security/index.ts";
import { environmentObjectKey } from "./objects.ts";
import type {
  EnvironmentFile,
  SessionEnvironment,
  SessionEnvironmentStore,
} from "./ports/environment-access.ts";

type OfSession = { sessionId: string; attemptId: string };
type OfEnvironment = OfSession & { environmentId: string };

const COMPARED_WITHIN_MS = 180_000;

/** What a session may start a repository from, judged as it is asked. */
export function createSessionEnvironments(deps: {
  store: SessionEnvironmentStore;
  /** Null while no list of malicious packages is in use. */
  advisories(): Promise<{ list: AdvisoryList } | null>;
  /** Werft's list of files; null while there is none. */
  fetchedFiles(): Promise<FetchedFileList | null>;
  allowances(workspaceId: string): Promise<readonly PackageAllowance[]>;
  minReleaseAgeDays(): Promise<number>;
  /** What follows from a session having taken these versions. */
  tookPackages(sessionId: string, packages: readonly PackageVersion[]): void;
}) {
  const { store } = deps;

  /**
   * One package or file that would be refused now lets go of the whole
   * preparation: what it left in the files cannot be told apart.
   */
  async function allowed(
    of: OfSession & { repositoryId: string; arch?: string },
  ): Promise<SessionEnvironment | null> {
    const found = await store.find({
      ...of,
      minReleaseAgeDays: await deps.minReleaseAgeDays(),
    });
    if (found === null) return null;
    if (found.listed.length > 0) {
      const files = await deps.fetchedFiles();
      const withdrawn = found.listed.some(
        (url) => fetchedFileAt(files, new URL(url))?.state === "withdrawn",
      );
      if (withdrawn) return null;
    }
    const list = (await deps.advisories())?.list;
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

  async function mayRead({
    environmentId,
    ...of
  }: OfEnvironment): Promise<boolean> {
    const repositoryId = await store.repositoryOf(environmentId);
    if (repositoryId === null) return false;
    return (await allowed({ ...of, repositoryId }))?.id === environmentId;
  }

  return {
    /** What the session's repository starts from; null is from scratch. */
    async start({
      compares,
      ...of
    }: OfSession & {
      repositoryId: string;
      arch: string;
      /** The worker has its proxy compare what is to be compared. */
      compares: boolean;
    }): Promise<{
      object_key: string;
      sha256: string;
      size: number;
      compare?: string;
    } | null> {
      await store.wanted(of);
      const environment = await allowed(of);
      if (environment === null || (environment.compares && !compares)) {
        return null;
      }
      await store.used(of.sessionId, environment);
      deps.tookPackages(of.sessionId, environment.packages);
      const { id, sha256, size } = environment;
      return {
        object_key: environmentObjectKey(id),
        sha256,
        size,
        ...(environment.compares ? { compare: id } : {}),
      };
    },

    /** Asked at every read of a preparation's file. */
    mayRead,

    /**
     * What is downloaded again before the session starts from it, and for how
     * long that may take; null for one the session does not start from.
     */
    async comparison(
      of: OfEnvironment,
    ): Promise<{ files: EnvironmentFile[]; withinMs: number } | null> {
      if (!(await mayRead(of))) return null;
      const { files, setupMs } = await store.compared(of.environmentId);
      return { files, withinMs: Math.min(setupMs / 2, COMPARED_WITHIN_MS) };
    },

    /** What came was something else. Heard only of one the session starts from. */
    async differs(of: OfEnvironment): Promise<boolean> {
      if (!(await mayRead(of))) return false;
      await store.discard(of.environmentId);
      return true;
    },
  };
}
