import {
  type AdvisoryList,
  packageNameKey,
} from "@werft-ai/system/package-advisories";
import type { ToolVersionList } from "@werft-ai/system/tools";
import { readWhole } from "../credential-bodies.ts";
import {
  DEFAULT_GO_RETRACTIONS_TIMEOUT_MS,
  DEFAULT_MAVEN_COPY_TIMEOUT_MS,
} from "../credential-constants.ts";
import type { Dialable, Send } from "../credential-dial.ts";
import type { EgressGrant } from "../credential-grant.ts";
import type { Reply } from "../credential-replies.ts";
import { packageUnchecked } from "../credential-told.ts";
import type { ProxyLogger } from "../logger.ts";
import type { Told } from "../told-report.ts";
import type { PackageAllowanceReader } from "./allowances.ts";
import type { DefaultBranchReader } from "./default-branch.ts";
import {
  createPackageJudge,
  type EarlyWay,
  type PackageJudge,
  type Release,
  type Verdict,
  type Wait,
} from "./judge.ts";
import {
  askWholeDocument,
  cutoffOf,
  etagOf,
  type Listing,
  lockfileNote,
  MAX_PACKUMENT_BYTES,
  maliciousError,
  npmListing,
  packagePathOf,
  packageRefusal,
  packumentPathOf,
  type ReleaseTimes,
  routeTarballs,
  tarballsFor,
  timeOf,
  tooNewError,
} from "./package-age.ts";
import {
  AGED_REGISTRIES,
  type AgedRead,
  agedReadOf,
  CRATES_CONFIG_PATH,
  crateIndexPath,
  crateListing,
  type GemRead,
  type GoRetraction,
  gemListing,
  goEncode,
  goInfoVersion,
  goListVersions,
  goRetracted,
  goRetractionSources,
  goRetractionsOf,
  goSumOf,
  goSumPath,
  goVersionsToCheck,
  infoDigest,
  isPackageFile,
  MAVEN_COPY_HOST,
  MAX_GO_INFO_BYTES,
  MAX_GO_MOD_BYTES,
  mavenCopiedAt,
  mavenPomPath,
  unjudgedPackagePath,
} from "./package-age-registries.ts";
import type { PackageHold } from "./package-hold-report.ts";
import type { PackageInstall } from "./package-install-report.ts";
import {
  distributionOf,
  isPypiJson,
  PYPI_JSON,
  pypiAnswerForWorker,
  pypiIndexOf,
  withoutMaliciousLinks,
} from "./pypi-index.ts";
import { isToolRoute, toolRequest } from "./tool-files.ts";

type Unowned<T> = T extends unknown ? Omit<T, "token" | "attemptId"> : never;

export type RegistryAt = { upstream: URL; at: Dialable; grant: EgressGrant };

export type PackageSession = {
  onRefused(hold: Unowned<PackageHold>): void;
  onInstalled(install: Unowned<PackageInstall>): void;
  /** Settled once the versions left out of a listing are kept as told. */
  onWithheld(told: readonly Told[]): Promise<void>;
  defaultBranch(): ReturnType<DefaultBranchReader> | undefined;
  allowances(
    read: "listing" | "download",
  ): ReturnType<PackageAllowanceReader> | undefined;
  /** Another registry of the route, asked for as the request's own was. */
  registryAt(registry: string, path: string): Promise<RegistryAt | null>;
};

export type PackageReadOptions = {
  goRetractionsTimeoutMs?: number;
  mavenCopyTimeoutMs?: number;
  /** The packages known to be malicious, as they are now; none when absent. */
  packageAdvisories?: () => AdvisoryList | null;
  /** The versions of tools a session may be given; none when absent. */
  toolVersions?: () => ToolVersionList | null;
};

export type PackageExchange = {
  /** Where the registry has it, in place of the path the route was asked. */
  file?: string;
  ask(headers: Headers): void;
  /** The answer for the worker; null when the registry's is relayed as is. */
  answer(
    response: Response,
    headers: Headers,
    own: RegistryAt,
    signal: AbortSignal,
  ): Promise<Response | null>;
};

type Judged = Exclude<Verdict, { kind: "take" }>;

const UNUSABLE = {
  too_large: "the registry's document of it is larger than Werft reads",
  cut_off: "the registry's document of it broke off while it was read",
  unreadable: "the registry's document of it could not be read",
};

/** Of a release that waits since no one could tell when it was published. */
const undatedError = (name: string, version: string, why = "") =>
  packageUnchecked(
    `when it was published could not be confirmed${why}`,
    "retry_later",
    `${name}@${version}`,
  );

/** Why Maven Central's copy told no time, by what came of asking it. */
const NOT_IN_COPY = `, since ${MAVEN_COPY_HOST}, where Werft looks it up, does not have it yet, as for a version published only now`;
const COPY_UNREAD = `, since ${MAVEN_COPY_HOST}, where Werft looks it up, could not be read`;

/** A package's name to record: a Go module's in one case, however asked. */
const packageNameOf = ({ registry, name }: AgedRead) =>
  registry === "go" ? packageNameKey("Go", name) : name;

/**
 * A registry's answers as the worker gets them: no version known to be
 * malicious, and no young one while releases wait.
 */
export function createPackageReads(
  {
    logger,
    releaseTimes,
    reply,
    send,
  }: {
    logger: ProxyLogger;
    releaseTimes: ReleaseTimes;
    reply: Reply;
    send: Send;
  },
  options: PackageReadOptions,
) {
  const goRetractionsMs =
    options.goRetractionsTimeoutMs ?? DEFAULT_GO_RETRACTIONS_TIMEOUT_MS;
  const mavenCopyMs =
    options.mavenCopyTimeoutMs ?? DEFAULT_MAVEN_COPY_TIMEOUT_MS;

  /** What a registry answers to a request of Werft's own; null for no success. */
  async function askAt(
    ...asked: Parameters<typeof answerAt>
  ): Promise<Response | null> {
    const answer = await answerAt(...asked);
    if (answer === null || answer.ok) return answer;
    await answer.body?.cancel();
    return null;
  }

  /** The same, whatever its status; null when it could not be asked. */
  async function answerAt(
    { upstream, at, grant }: RegistryAt,
    method: "GET" | "HEAD",
    path: string,
    signal: AbortSignal,
    accept = "*/*",
  ): Promise<Response | null> {
    if (
      at.refusal?.() != null ||
      at.own?.() != null ||
      at.installation?.() != null
    ) {
      return null;
    }
    try {
      return await send(grant, upstream, at, {
        method,
        target: `${upstream.pathname.replace(/\/$/, "")}${path}`,
        headers: [
          ["host", upstream.host],
          ["accept", accept],
          ["accept-encoding", "identity"],
          ...grant.headers,
        ],
        body: null,
        signal,
      });
    } catch {
      return null;
    }
  }

  async function readAt<T>(
    own: RegistryAt,
    path: string,
    parse: (text: string) => T | null,
    signal: AbortSignal,
    accept = "*/*",
    maxBytes = MAX_PACKUMENT_BYTES,
  ): Promise<T | null> {
    const answer = await askAt(own, "GET", path, signal, accept);
    if (answer === null) return null;
    const encoding = answer.headers.get("content-encoding") ?? "identity";
    if (encoding.toLowerCase() !== "identity") {
      await answer.body?.cancel();
      return null;
    }
    const body = await readWhole(answer, maxBytes);
    if (typeof body === "string") {
      logger.warn("Credential route package document unusable", {
        ...own.grant.logFields,
        host: own.at.host,
        path,
        reason: body,
      });
      return null;
    }
    try {
      return parse(new TextDecoder().decode(body));
    } catch {
      return null;
    }
  }

  /** The exchange of one request; its answer already when it has one. */
  async function begin({
    registry,
    path,
    request,
    days,
    fields,
    session,
  }: {
    registry: string;
    path: string;
    request: Request;
    days: number | undefined;
    fields: Readonly<Record<string, unknown>>;
    session: PackageSession;
  }): Promise<PackageExchange | Response | null> {
    if (isToolRoute(registry)) {
      const list = options.toolVersions?.() ?? null;
      const asked = toolRequest(list, { registry, path, days: days ?? 0 });
      return asked instanceof Response
        ? asked
        : { ask: () => {}, answer: async () => null, ...asked };
    }
    if (!AGED_REGISTRIES.has(registry)) return null;
    const wait: Wait =
      days === undefined || days === 0
        ? null
        : { days, cutoff: cutoffOf(days, Date.now()) };
    const { origin } = new URL(request.url);
    if (registry === "crates" && path === CRATES_CONFIG_PATH) {
      return Response.json({ dl: `${origin}/packages/crates-files/crates` });
    }
    const read = agedReadOf(registry, path);
    if (read === null) {
      if (!unjudgedPackagePath(registry, path, wait !== null)) {
        // PyPI's other pages hold links to its files too.
        return registry === "pypi"
          ? {
              ask: () => {},
              answer: (response, headers) =>
                pypiAnswer({ request, fields }, response, headers),
            }
          : null;
      }
      logger.warn("Credential route package path not judged", {
        ...fields,
        path,
      });
      return reply(
        403,
        packageUnchecked(
          "which version this path reads cannot be told",
          "fix_call",
        ),
        "packages",
      );
    }
    const about = { registry, path, request, wait, fields, session };
    if (read.kind !== "gem") return judging(read, about);
    return {
      ask: () => {},
      async answer(response, headers, own, signal) {
        if (response.status >= 400) return null;
        const gem = await gemOf(read, own, signal);
        const exchange =
          gem === null
            ? reply(
                502,
                packageUnchecked(
                  "the registry's index could not tell which gem this file is",
                ),
                "packages",
              )
            : await judging(gem, about);
        if (!(exchange instanceof Response)) {
          return exchange.answer(response, headers, own, signal);
        }
        if (gem === null) {
          logger.warn("Credential route package path not judged", {
            ...fields,
            path,
          });
        }
        await response.body?.cancel();
        return exchange;
      },
    };
  }

  /** The reading whose gem lists that version; a file name is one gem's. */
  async function gemOf(
    { readings }: GemRead,
    own: RegistryAt,
    signal: AbortSignal,
  ): Promise<GemRead["readings"][number] | null> {
    const listed = await Promise.all(
      readings.map(async ({ registry, name, version }) => {
        if (releaseTimes.get(registry, name, version) !== undefined) {
          return true;
        }
        const releases = await gemReleases(name, own, signal);
        if (releases === null) return false;
        releaseTimes.remember(registry, name, releases);
        return releases.has(version);
      }),
    );
    const found = readings.filter((_, index) => listed[index]);
    return found.length === 1 ? (found[0] ?? null) : null;
  }

  const gemReleases = (name: string, own: RegistryAt, signal: AbortSignal) =>
    readAt(
      own,
      `/info/${name}`,
      (text) => gemListing(text)?.releases ?? null,
      signal,
    );

  async function judging(
    read: AgedRead,
    {
      registry,
      path,
      request,
      wait,
      fields,
      session,
    }: {
      registry: string;
      path: string;
      request: Request;
      wait: Wait;
      fields: Readonly<Record<string, unknown>>;
      session: PackageSession;
    },
  ): Promise<PackageExchange | Response> {
    const { origin } = new URL(request.url);
    const judge = createPackageJudge({
      advisories: options.packageAdvisories?.() ?? null,
      registry: read.registry,
      name: read.name,
      wait,
      allowances: async () =>
        (await session.allowances(
          read.kind === "listing" ? "listing" : "download",
        )) ?? [],
      defaultBranch: session.defaultBranch,
      hashesOf:
        read.registry === "go"
          ? async (version) => {
              const at = goSumPath(read.name, version);
              const sums = await session.registryAt("gosum", at);
              return (
                sums &&
                readAt(
                  sums,
                  at,
                  (text) => goSumOf(text, read.name, version),
                  request.signal,
                  "*/*",
                  MAX_GO_INFO_BYTES,
                )
              );
            }
          : undefined,
    });
    const asked = "version" in read ? (read.version ?? undefined) : undefined;
    const bad = (await judge.malicious())(asked);
    if (bad !== null) return refuse(judge, asked, bad, fields, session);

    const get = request.method === "GET";
    // Whether an answer must be read to be judged at all.
    const judges = wait !== null || judge.named;
    const tarballs = registry === "npm" ? tarballsFor(request.headers) : null;
    const whole =
      get &&
      read.registry !== "maven" &&
      read.kind !== "download" &&
      (judges || (read.kind === "listing" && tarballs !== null));

    let copy: Context["copy"];
    return {
      ask(headers) {
        if (whole || read.registry === "pypi")
          askWholeDocument(read.registry, headers, wait !== null);
        // A build reads every version's pom first, most of them one after
        // another: asked beside it, the copy costs the build no time.
        if (
          read.registry === "maven" &&
          read.kind === "download" &&
          wait !== null &&
          mavenPomPath(path) === packagePathOf(path)
        ) {
          copy = mavenCopyOf(
            read.name,
            read.version,
            mavenPomPath(path),
            session,
            request.signal,
          ).catch(() => ({ release: null }));
        }
      },
      async answer(response, headers, own, signal) {
        const context = {
          read,
          judge,
          headers,
          request,
          fields,
          session,
          own,
          signal,
          copy,
        };
        if (read.kind === "download") {
          if (read.version === null) return null;
          const { refused, early } = await judged(
            context,
            read.version,
            response,
            path,
          );
          if (refused !== null) {
            await response.body?.cancel();
            return refused;
          }
          if (
            get &&
            response.status === 200 &&
            isPackageFile(read.registry, path)
          ) {
            session.onInstalled({
              registry: read.registry,
              package: packageNameOf(read),
              version: read.version,
              early,
            });
          }
          return null;
        }
        if (read.registry === "pypi") {
          return pypiListing(context, response, judges);
        }
        if (!whole) return null;
        if (read.kind === "listing") {
          const base = tarballs === "routed" ? `${origin}/packages/npm/` : null;
          return listing(
            context,
            response,
            judges,
            tarballs === null ? undefined : base,
          );
        }
        return named(context, response);
      },
    };
  }

  type Context = {
    read: AgedRead;
    judge: PackageJudge;
    headers: Headers;
    request: Request;
    fields: Readonly<Record<string, unknown>>;
    session: PackageSession;
    own: RegistryAt;
    signal: AbortSignal;
    /** What Maven Central's copy says, when it was asked beside the file. */
    copy?: ReturnType<typeof mavenCopyOf> | undefined;
  };

  /** What an answer is to; without `read` where its path names no package. */
  type Asked = Pick<Context, "fields" | "request"> & Partial<Context>;

  function unusable(
    { read, fields, request }: Asked,
    reason: keyof typeof UNUSABLE,
  ): Response {
    logger.warn("Credential route package document unusable", {
      ...fields,
      package: read?.name,
      reason:
        reason === "cut_off" && request.signal.aborted ? "client_left" : reason,
    });
    const told = packageUnchecked(
      UNUSABLE[reason],
      reason === "too_large" ? "fix_call" : "retry_later",
      read?.name,
    );
    return reply(502, told, "packages");
  }

  function refuse(
    { registry, name, wait }: PackageJudge,
    version: string | undefined,
    why: Judged,
    fields: Readonly<Record<string, unknown>>,
    session: PackageSession,
    note = "",
    // Whether the registry could not be asked when it was published.
    unread = false,
    /** What is known of why it has no time. */
    undated = "",
  ): Response {
    const about = { registry, package: name, version: version ?? "*" };
    if (why.kind === "malicious") {
      logger.warn("Credential route malicious package refused", {
        ...fields,
        ...about,
        advisory_id: why.id,
      });
      session.onRefused({ ...about, advisoryId: why.id });
      return packageRefusal(maliciousError({ name, version }, why), registry);
    }
    if (why.at === undefined || wait === null) {
      logger.warn("Credential route release age unknown", {
        ...fields,
        ...about,
      });
      if (wait !== null && !unread) {
        const minReleaseAgeDays = wait.days;
        session.onRefused({ ...about, publishedAt: null, minReleaseAgeDays });
      }
      return reply(
        // PyPI's index, or Maven Central's copy, was read and has no time of it.
        registry === "pypi" || undated === NOT_IN_COPY ? 403 : 502,
        undatedError(name, version ?? "*", undated),
        "packages",
      );
    }
    const publishedAt = new Date(why.at).toISOString();
    logger.info("Credential route release held", {
      ...fields,
      ...about,
      published_at: publishedAt,
      min_release_age_days: wait.days,
    });
    session.onRefused({ ...about, publishedAt, minReleaseAgeDays: wait.days });
    const told = tooNewError(
      name,
      version ?? "",
      why.at,
      wait.days,
      `${lockfileNote(why.lockfile)}${note}`,
    );
    return packageRefusal(told, registry);
  }

  /**
   * Judges the one version an answer is of, its release looked up when the
   * answer's own date does not already show that it has waited.
   */
  async function judged(
    context: Context,
    version: string,
    response: Response,
    path: string,
  ): Promise<{ refused: Response | null; early?: EarlyWay | undefined }> {
    const { read, judge, fields, session } = context;
    // The registry stores a file when its version is published, so a file is
    // never older than its release; a young date says nothing. Maven Central
    // may hold an uploaded file back from the public: its date only tells
    // that a version is young.
    const stored = timeOf(response.headers.get("last-modified"));
    const { wait } = judge;
    let release: Release | null | undefined = { at: stored };
    let unread = false;
    let undated = "";
    if (read.registry === "pypi") {
      release = await pypiFile(context, path);
      if (release === null) {
        return { refused: unusable(context, "unreadable") };
      }
      if (release === undefined) {
        logger.warn("Credential route PyPI file not in its index", {
          ...fields,
          package: read.name,
          path,
        });
        return {
          refused: reply(
            403,
            packageUnchecked(
              "PyPI's index of it does not list this file",
              "fix_call",
              read.name,
            ),
            "packages",
          ),
        };
      }
    } else if (read.registry === "maven") {
      if (wait !== null && (stored === undefined || stored <= wait.cutoff)) {
        const copy = await (context.copy ??
          mavenCopyOf(
            read.name,
            version,
            mavenPomPath(path),
            session,
            context.signal,
          ));
        release = copy.release;
        unread = release === null;
        undated = unread ? COPY_UNREAD : NOT_IN_COPY;
        if (unread) {
          logger.warn("Maven Central copy unread", {
            ...fields,
            host: MAVEN_COPY_HOST,
            package: read.name,
            version,
            status: copy.status ?? null,
          });
        }
      }
    } else if (
      wait !== null &&
      (stored === undefined || stored > wait.cutoff)
    ) {
      release = await releaseOf(context, version);
      unread = release === null;
    }
    const verdict = await judge.verdict(version, release ?? {});
    return verdict.kind === "take"
      ? { refused: null, early: verdict.early }
      : {
          refused: refuse(
            judge,
            version,
            verdict,
            fields,
            session,
            "",
            unread,
            undated,
          ),
        };
  }

  /**
   * Since when Google's copy of Maven Central has a version, which its
   * publisher cannot choose; no time when it does not have it, null when it
   * could not be read.
   */
  async function mavenCopyOf(
    name: string,
    version: string,
    pom: string,
    session: PackageSession,
    signal: AbortSignal,
  ): Promise<{ release: Release | null; status?: number | undefined }> {
    const known = releaseTimes.get("maven", name, version);
    if (known !== undefined) return { release: known };
    const copy = await session.registryAt("maven-copy", pom);
    const answer =
      copy &&
      (await answerAt(
        copy,
        "HEAD",
        pom,
        AbortSignal.any([signal, AbortSignal.timeout(mavenCopyMs)]),
      ));
    await answer?.body?.cancel();
    const status = answer?.status;
    if (status === 404) return { release: {}, status };
    const at = answer?.ok ? mavenCopiedAt(answer.headers) : undefined;
    if (at === undefined) return { release: null, status };
    const release = { at };
    releaseTimes.remember("maven", name, new Map([[version, release]]));
    return { release, status };
  }

  /** What the registry says of one version; null when it could not be read. */
  async function releaseOf(
    context: Context,
    version: string,
  ): Promise<Release | null> {
    const { registry, name } = context.read;
    const known = releaseTimes.get(registry, name, version);
    if (known !== undefined) return known;
    const found = await releasesOf(context, version);
    if (found === null) return null;
    releaseTimes.remember(registry, name, found);
    return found.get(version) ?? {};
  }

  /** What the registry says of a package's versions, or for Go of one. */
  async function releasesOf(
    { read, own, session, signal }: Context,
    version: string,
  ): Promise<ReadonlyMap<string, Release> | null> {
    const { name } = read;
    switch (read.registry) {
      case "npm":
        return readAt(
          own,
          packumentPathOf(name),
          (text) => npmListing(JSON.parse(text))?.releases ?? null,
          signal,
          "application/json",
        );
      case "rubygems":
        return gemReleases(name, own, signal);
      case "crates": {
        const path = crateIndexPath(name);
        const index = await session.registryAt("crates", path);
        return (
          index &&
          readAt(
            index,
            path,
            (text) => crateListing(text)?.releases ?? null,
            signal,
          )
        );
      }
      case "go": {
        // The mirror dates a version's files by when it first had them.
        const path = `${read.base}${goEncode(version)}.mod`;
        const mod = await askAt(own, "HEAD", path, signal);
        const at = timeOf(mod?.headers.get("last-modified"));
        return mod && new Map([[version, { at }]]);
      }
      default:
        return null;
    }
  }

  /**
   * What PyPI's index says of a file, by its whole path: a file added to an
   * old version, or of the same name elsewhere, is not one read before.
   * Undefined for one it does not list, null when it could not be read.
   */
  async function pypiFile(
    { read, session, signal }: Context,
    path: string,
  ): Promise<Release | null | undefined> {
    const file = distributionOf(path);
    const known = releaseTimes.get("pypi", read.name, file);
    if (known !== undefined) return known;
    const page = `/simple/${read.name}/`;
    const index = await session.registryAt("pypi", page);
    const files =
      index && (await readAt(index, page, pypiIndexOf, signal, PYPI_JSON));
    if (files === null) return null;
    return rememberFiles(read.name, files.files).get(file);
  }

  function rememberFiles(
    name: string,
    files: readonly { path: string | null; release: Release }[],
  ): Map<string, Release> {
    const releases = new Map<string, Release>();
    for (const { path, release } of files) {
      if (path !== null) releases.set(path, release);
    }
    releaseTimes.remember("pypi", name, releases);
    return releases;
  }

  /**
   * Told as well as logged: a client that asked for one of them says only
   * that there is no such version.
   */
  async function tellWithheld(
    { read, judge, fields, session }: Context,
    held: ReadonlyMap<string, Judged>,
  ): Promise<void> {
    if (held.size === 0) return;
    const { name } = read;
    const days = judge.wait?.days ?? 0;
    const told = [...held].map(([version, why]) => {
      const at = why.kind === "young" ? why.at : undefined;
      const error =
        why.kind === "malicious"
          ? maliciousError({ name, version }, why)
          : at === undefined
            ? undatedError(name, version)
            : tooNewError(name, version, at, days, lockfileNote(why.lockfile));
      return { at: at ?? 0, error, names: [name, version] };
    });
    // The newest are the ones that are asked for by their number.
    told.sort((a, b) => b.at - a.at);
    const malicious = [...held].filter(([, why]) => why.kind === "malicious");
    logger.info("Credential route releases withheld", {
      ...fields,
      package: read.name,
      min_release_age_days: judge.wait?.days,
      withheld: held.size,
      versions: [...held.keys()].slice(0, 20),
      ...(malicious.length === 0 ? {} : { malicious: malicious.length }),
    });
    await session.onWithheld(
      told.slice(0, 20).map(({ error, names }) => ({ error, names })),
    );
  }

  /**
   * A listing without the versions not to be offered, read whole to be
   * filtered; one too large or unreadable is refused, never relayed
   * unchecked. Its validator (and for RubyGems, the digest Bundler checks)
   * is the filtered body's own. `tarballs` is where npm's tarball addresses
   * go: null for none, undefined for the ones they have.
   */
  async function listing(
    context: Context,
    response: Response,
    judges: boolean,
    tarballs: string | null | undefined,
  ): Promise<Response> {
    const { read, judge, headers, request } = context;
    const body = await readWhole(response, MAX_PACKUMENT_BYTES);
    if (typeof body === "string") return unusable(context, body);
    const text = new TextDecoder().decode(body);
    let doc: unknown = null;
    let parsed: Listing | null = null;
    if (read.registry === "npm") {
      try {
        doc = JSON.parse(text);
      } catch {}
      parsed = npmListing(doc);
    } else if (read.registry === "rubygems") parsed = gemListing(text);
    else if (read.registry === "crates") parsed = crateListing(text);
    let out: string | null = null;
    if (read.registry === "go") out = await goList(context, text);
    else {
      if (parsed === null && judges) return unusable(context, "unreadable");
      const held =
        parsed === null || !judges
          ? new Map<string, Judged>()
          : await judge.withheld(parsed.releases);
      if (parsed !== null) {
        releaseTimes.remember(read.registry, read.name, parsed.releases);
      }
      await tellWithheld(context, held);
      if (tarballs !== undefined && routeTarballs(doc, tarballs)) {
        out = JSON.stringify(doc);
      }
      if (held.size > 0) out = parsed?.without(new Set(held.keys())) ?? out;
    }
    const sent = out === null ? body : new TextEncoder().encode(out);
    if (tarballs !== undefined) headers.append("vary", "user-agent");
    const etag = etagOf(sent);
    headers.delete("last-modified");
    headers.set("etag", etag);
    if (read.registry === "npm")
      headers.set("content-type", "application/json");
    if (read.registry === "rubygems") {
      const digest = infoDigest(sent);
      headers.set("repr-digest", digest);
      headers.set("digest", digest);
      headers.delete("accept-ranges");
      headers.delete("content-range");
    }
    return request.headers.get("if-none-match") === etag
      ? new Response(null, { status: 304, headers })
      : new Response(sent, { status: 200, headers });
  }

  /**
   * A Go list, which holds no times: those of its highest versions are
   * looked up. One whose time cannot be told is left out as a young one is.
   */
  async function goList(context: Context, text: string): Promise<string> {
    const { read, judge, fields, own, signal } = context;
    const base = read.registry === "go" ? read.base : "";
    const versions = goListVersions(text);
    const checked = judge.wait === null ? [] : goVersionsToCheck(versions);
    const releases = await Promise.all(
      checked.map(
        async (v) => [v, (await releaseOf(context, v)) ?? {}] as const,
      ),
    );
    const held = await judge.withheld(new Map(releases));
    const malicious = await judge.malicious();
    for (const version of versions) {
      const bad = malicious(version);
      if (bad !== null) held.set(version, bad);
    }
    await tellWithheld(context, held);
    // The go command learns retractions from the go.mod of the version it
    // calls latest: with that version held back, its retractions are applied
    // here instead. One that cannot be read leaves the list as the judgment
    // made it, less what the others read retract.
    const sources = goRetractionSources(checked).filter(
      (source) => held.get(source)?.kind === "young",
    );
    const answers = await Promise.all(
      sources.map((version) =>
        readAt(
          own,
          `${base}${goEncode(version)}.mod`,
          goRetractionsOf,
          AbortSignal.any([signal, AbortSignal.timeout(goRetractionsMs)]),
          "*/*",
          MAX_GO_MOD_BYTES,
        ),
      ),
    );
    const retracted = new Set<string>();
    for (const [i, source] of sources.entries()) {
      const retractions: GoRetraction[] | null = answers[i] ?? null;
      if (retractions === null) {
        logger.warn("Credential route Go retractions unread", {
          ...fields,
          package: read.name,
          version: source,
        });
        continue;
      }
      const these = versions.filter((v) => goRetracted(v, retractions));
      for (const v of these) retracted.add(v);
      if (these.length > 0) {
        logger.info("Credential route retracted versions withheld", {
          ...fields,
          package: read.name,
          version: source,
          versions: these.slice(0, 20),
        });
      }
    }
    return versions
      .filter((v) => !held.has(v) && !retracted.has(v))
      .map((v) => `${v}\n`)
      .join("");
  }

  /**
   * An answer that names its version itself: an npm version document, or a
   * Go `.info` or `@latest`. Refused as that version's download is, relayed
   * as it came otherwise.
   */
  async function named(
    context: Context,
    response: Response,
  ): Promise<Response> {
    const { read, judge, headers, fields, session } = context;
    const go = read.registry === "go";
    const body = await readWhole(
      response,
      go ? MAX_GO_INFO_BYTES : MAX_PACKUMENT_BYTES,
    );
    if (typeof body === "string") return unusable(context, body);
    let refused: Response | null;
    if (go) {
      const version = goInfoVersion(body);
      if (version === null) return unusable(context, "unreadable");
      const release = judge.wait && (await releaseOf(context, version));
      const verdict = await judge.verdict(version, release ?? {});
      // go asks `@latest` when the list it got is empty: say how to go on.
      const note =
        read.version === null
          ? ` A version that has waited is still taken when named, as in go get ${read.name}@<version>.`
          : "";
      refused =
        verdict.kind === "take"
          ? null
          : refuse(
              judge,
              version,
              verdict,
              fields,
              session,
              note,
              release === null,
            );
    } else {
      let version: unknown = null;
      try {
        version = JSON.parse(new TextDecoder().decode(body))?.version;
      } catch {}
      if (typeof version !== "string" || version === "") {
        return unusable(context, "unreadable");
      }
      ({ refused } = await judged(context, version, response, ""));
    }
    return refused ?? new Response(body, { status: response.status, headers });
  }

  /**
   * PyPI's index with its file links on the packages route. While releases
   * wait only its JSON index is read, which alone tells upload times.
   */
  async function pypiListing(
    context: Context,
    response: Response,
    judges: boolean,
  ): Promise<Response> {
    const { read, judge, headers, fields } = context;
    const contentType = response.headers.get("content-type");
    if (!isPypiJson(contentType)) {
      if (judge.wait === null) {
        const malicious = await judge.malicious();
        return pypiAnswer(context, response, headers, (html) =>
          judges ? withoutMaliciousLinks(html, malicious) : html,
        );
      }
      await response.body?.cancel();
      logger.warn("Credential route package path not judged", {
        ...fields,
        content_type: contentType,
      });
      return reply(
        403,
        packageUnchecked(
          `release dates are read from PyPI's JSON index alone (Accept: ${PYPI_JSON})`,
          "fix_call",
          read.name,
        ),
        "packages",
      );
    }
    return pypiAnswer(context, response, headers, async (text) => {
      const index = pypiIndexOf(text);
      if (index === null) return null;
      rememberFiles(read.name, index.files);
      if (!judges) return text;
      const keeps = new Set<(typeof index.files)[number]>();
      const held = new Map<string, Judged>();
      for (const file of index.files) {
        const verdict = await judge.verdict(file.version, file.release);
        if (verdict.kind === "take") keeps.add(file);
        // A version of no readable time is not one that waits.
        else if (verdict.kind === "malicious" || verdict.at !== undefined)
          held.set(file.version, verdict);
      }
      await tellWithheld(context, held);
      return index.only(keeps);
    });
  }

  async function pypiAnswer(
    asked: Asked,
    response: Response,
    headers: Headers,
    filter?: (text: string) => Promise<string | null> | string | null,
  ): Promise<Response> {
    const answer = await pypiAnswerForWorker(
      response,
      headers,
      asked.request,
      filter,
    );
    return answer instanceof Response ? answer : unusable(asked, answer);
  }

  return { begin };
}
