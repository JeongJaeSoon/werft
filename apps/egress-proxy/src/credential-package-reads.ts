import { readAtMost } from "./credential-bodies.ts";
import { DEFAULT_GO_RETRACTIONS_TIMEOUT_MS } from "./credential-constants.ts";
import type { Dialable, Send } from "./credential-dial.ts";
import type { EgressGrant } from "./credential-grant.ts";
import type { Reply } from "./credential-replies.ts";
import type { ProxyLogger } from "./logger.ts";
import {
  cutoffOf,
  etagOf,
  type HeldRelease,
  heldReply,
  MAX_PACKUMENT_BYTES,
  oldEnoughByDate,
  type ReleaseTimes,
  releaseTimesOf,
  tarballsUnaddressed,
  withholdYoung,
} from "./package-age.ts";
import {
  type AgedRead,
  type GoRead,
  type GoRetraction,
  goEncode,
  goInfoOf,
  goListVersions,
  goRetracted,
  goRetractionSources,
  goRetractionsOf,
  goVersionsToCheck,
  infoDigest,
  MAX_GO_INFO_BYTES,
  MAX_GO_MOD_BYTES,
  withholdYoungInfo,
  withholdYoungList,
} from "./package-age-registries.ts";
import type { PackageHold } from "./package-hold-report.ts";
import {
  isPypiJson,
  pypiAnswerForWorker,
  withholdYoungFiles,
} from "./pypi-index.ts";

/** A registry's answers as the worker gets them, young releases held back. */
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
  { goRetractionsTimeoutMs }: { goRetractionsTimeoutMs?: number },
) {
  const goRetractionsMs =
    goRetractionsTimeoutMs ?? DEFAULT_GO_RETRACTIONS_TIMEOUT_MS;
  /**
   * A listing with the releases younger than `cutoff` taken out, read whole
   * to be filtered; one too large or unreadable is refused, never relayed
   * unchecked. Its validator (and for RubyGems, the digest Bundler checks)
   * is the filtered body's own.
   */
  async function listingForWorker(
    response: Response,
    headers: Headers,
    request: Request,
    read: AgedRead,
    wait: { cutoff: number; days: number } | null,
    // Bun reads tarball addresses from the document.
    bunClient: boolean,
    fields: Readonly<Record<string, unknown>>,
    lookup: (version: string) => Promise<Map<string, number> | null>,
    retractionsOf: (
      version: string,
    ) => Promise<GoRetraction[] | null> = async () => null,
  ): Promise<Response> {
    const body = await readAtMost(response, MAX_PACKUMENT_BYTES);
    const filtered =
      body === null
        ? null
        : wait === null
          ? { body, held: [], times: null }
          : await withheldListing(
              read,
              body,
              wait.cutoff,
              lookup,
              retractionsOf,
              fields,
            );
    if (body === null || filtered === null) {
      logger.warn("Credential route package document unusable", {
        ...fields,
        package: read.name,
        too_large: body === null,
      });
      return reply(
        502,
        "the registry's package document could not be checked for release ages",
        "packages",
      );
    }
    if (filtered.times !== null) {
      releaseTimes.remember(read.registry, read.name, filtered.times);
    }
    if (filtered.held.length > 0) {
      logger.info("Credential route releases withheld", {
        ...fields,
        package: read.name,
        min_release_age_days: wait?.days,
        withheld: filtered.held.length,
        versions: filtered.held.slice(0, 20).map((held) => held.version),
      });
    }
    let out = filtered.held.length === 0 ? body : filtered.body;
    if (bunClient) {
      out = addressedForBun(out);
      headers.append("vary", "user-agent");
    }
    const etag = etagOf(out);
    headers.delete("last-modified");
    headers.set("etag", etag);
    if (read.registry === "npm")
      headers.set("content-type", "application/json");
    if (read.registry === "rubygems") {
      const digest = infoDigest(out);
      headers.set("repr-digest", digest);
      headers.set("digest", digest);
      headers.delete("accept-ranges");
      headers.delete("content-range");
    }
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(out, { status: 200, headers });
  }

  /** npm's document with its public tarball addresses taken out, for Bun. */
  function addressedForBun(
    body: Uint8Array<ArrayBuffer>,
  ): Uint8Array<ArrayBuffer> {
    let doc: unknown = null;
    try {
      doc = JSON.parse(new TextDecoder().decode(body));
    } catch {}
    return tarballsUnaddressed(doc)
      ? new TextEncoder().encode(JSON.stringify(doc))
      : body;
  }

  /** A listing body filtered as its registry spells it; null if unreadable. */
  async function withheldListing(
    read: AgedRead,
    body: Uint8Array,
    cutoff: number,
    lookup: (version: string) => Promise<Map<string, number> | null>,
    retractionsOf: (version: string) => Promise<GoRetraction[] | null>,
    fields: Readonly<Record<string, unknown>>,
  ): Promise<{
    body: Uint8Array<ArrayBuffer>;
    held: HeldRelease[];
    times: ReadonlyMap<string, number>;
  } | null> {
    const text = new TextDecoder().decode(body);
    if (read.registry === "npm") {
      let doc: unknown = null;
      try {
        doc = JSON.parse(text);
      } catch {}
      const times = releaseTimesOf(doc);
      const filtered = withholdYoung(doc, cutoff);
      if (times === null || filtered === null) return null;
      return {
        body: new TextEncoder().encode(JSON.stringify(filtered.doc)),
        held: filtered.held,
        times,
      };
    }
    if (read.registry === "rubygems") {
      const filtered = withholdYoungInfo(text, cutoff);
      return filtered === null
        ? null
        : { ...filtered, body: new TextEncoder().encode(filtered.body) };
    }
    const versions = goListVersions(text);
    const times = new Map<string, number>();
    const unknown: string[] = [];
    const checked = goVersionsToCheck(versions);
    for (const version of checked) {
      const at = releaseTimes.get("go", read.name, version);
      if (at === undefined) unknown.push(version);
      else times.set(version, at);
    }
    const found = await Promise.all(unknown.map((version) => lookup(version)));
    for (const one of found) for (const [v, at] of one ?? []) times.set(v, at);
    const filtered = withholdYoungList(versions, times, cutoff);
    // The go command learns retractions from the go.mod of the version it
    // calls latest: with that version held back, its retractions are applied
    // here instead. One that cannot be read leaves the list as the wait alone
    // made it, less what the others read retract.
    const sources = goRetractionSources(checked).filter((source) =>
      filtered.held.some((one) => one.version === source),
    );
    const answers = await Promise.all(sources.map((v) => retractionsOf(v)));
    const retracted = new Set<string>();
    for (const [i, source] of sources.entries()) {
      const retractions = answers[i] ?? null;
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
    const kept = versions.filter((v) => !retracted.has(v));
    return {
      body: new TextEncoder().encode(
        withholdYoungList(kept, times, cutoff).body,
      ),
      held: filtered.held,
      times,
    };
  }

  /**
   * What a registry document gives (release times, a go.mod's retractions),
   * asked of the registry the request went to, at the address judged for
   * it; null if it could not be had.
   */
  async function registryReadAt<T>(
    upstream: URL,
    at: Dialable,
    target: string,
    accept: string,
    parse: (body: Uint8Array) => T | null,
    grant: EgressGrant,
    signal: AbortSignal,
    maxBytes = MAX_PACKUMENT_BYTES,
  ): Promise<T | null> {
    if (
      at.refusal?.() != null ||
      at.own?.() != null ||
      at.installation?.() != null
    ) {
      return null;
    }
    try {
      const answer = await send(upstream, at, {
        method: "GET",
        target,
        headers: [
          ["host", upstream.host],
          ["accept", accept],
          ["accept-encoding", "identity"],
          ...grant.headers,
        ],
        body: null,
        signal,
      });
      const encoding = answer.headers.get("content-encoding") ?? "identity";
      if (!answer.ok || encoding.toLowerCase() !== "identity") {
        await answer.body?.cancel();
        return null;
      }
      const body = await readAtMost(answer, maxBytes);
      return body === null ? null : parse(body);
    } catch {
      return null;
    }
  }

  /**
   * Reads of the registry a request went to, at the address judged for it:
   * any document by `at`, a Go version's go.mod retractions by
   * `retractionsOf`, given up on past their own deadline.
   */
  function registryReader(
    upstream: URL,
    dialled: Dialable,
    base: string,
    goBase: string,
    grant: EgressGrant,
    signal: AbortSignal,
  ) {
    const at = <T>(
      path: string,
      accept: string,
      parse: (body: Uint8Array) => T | null,
      within = signal,
      maxBytes = MAX_PACKUMENT_BYTES,
    ) =>
      registryReadAt(
        upstream,
        dialled,
        `${base}${path}`,
        accept,
        parse,
        grant,
        within,
        maxBytes,
      );
    const retractionsOf = (version: string) =>
      at(
        `${goBase}${goEncode(version)}.mod`,
        "*/*",
        (body) => goRetractionsOf(new TextDecoder().decode(body)),
        AbortSignal.any([signal, AbortSignal.timeout(goRetractionsMs)]),
        MAX_GO_MOD_BYTES,
      );
    return { at, retractionsOf };
  }

  /** Logs and reports a release refused for its age, and the refusal. */
  function refuseHeld(
    read: { registry: string; name: string },
    version: string,
    at: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
    note = "",
  ): Response {
    const publishedAt = new Date(at).toISOString();
    logger.info("Credential route release held", {
      ...fields,
      package: read.name,
      version,
      published_at: publishedAt,
      min_release_age_days: days,
    });
    onHeld?.({
      registry: read.registry,
      package: read.name,
      version,
      publishedAt,
      minReleaseAgeDays: days,
    });
    return heldReply(read.name, version, at, days, read.registry, note);
  }

  /**
   * The refusal a download gets when its release is younger than `cutoff`,
   * or when its age cannot be told; null when it is old enough.
   */
  async function refusedYoung(
    read: { registry: string; name: string; version: string },
    response: Response,
    cutoff: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    lookup: () => Promise<Map<string, number> | null>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response | null> {
    if (oldEnoughByDate(response.headers.get("last-modified"), cutoff)) {
      return null;
    }
    let at = releaseTimes.get(read.registry, read.name, read.version);
    // PyPI's file host names no release time: only its index, read before.
    const pypi = read.registry === "pypi";
    if (at === undefined && !pypi) {
      const times = await lookup();
      if (times !== null) {
        releaseTimes.remember(read.registry, read.name, times);
        at = times.get(read.version);
      }
    }
    if (at === undefined) {
      logger.warn("Credential route release age unknown", {
        ...fields,
        package: read.name,
        version: read.version,
      });
      return reply(
        pypi ? 403 : 502,
        `the release age of ${read.name}@${read.version} could not be confirmed`,
        "packages",
      );
    }
    if (at <= cutoff) return null;
    return refuseHeld(read, read.version, at, days, fields, onHeld);
  }

  /**
   * An npm version document, which names its version but not when it was
   * published: refused while that release is young, as its tarball is,
   * relayed as it came otherwise.
   */
  async function manifestForWorker(
    response: Response,
    headers: Headers,
    read: { registry: "npm"; name: string },
    cutoff: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    timesOf: (version: string) => Promise<Map<string, number> | null>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response> {
    const body = await readAtMost(response, MAX_PACKUMENT_BYTES);
    let version: unknown = null;
    try {
      if (body !== null) {
        version = (
          JSON.parse(new TextDecoder().decode(body)) as Record<
            string,
            unknown
          > | null
        )?.version;
      }
    } catch {}
    if (body === null || typeof version !== "string" || version === "") {
      logger.warn("Credential route package document unusable", {
        ...fields,
        package: read.name,
        too_large: body === null,
      });
      return reply(
        502,
        "the registry's package document could not be checked for release ages",
        "packages",
      );
    }
    const refused = await refusedYoung(
      { registry: read.registry, name: read.name, version },
      response,
      cutoff,
      days,
      fields,
      () => timesOf(version),
      onHeld,
    );
    return refused ?? new Response(body, { status: response.status, headers });
  }

  /**
   * A Go `.info` or `@latest` answer, which names its own release time:
   * refused while that release is young, relayed as it came otherwise.
   */
  async function datedForWorker(
    response: Response,
    headers: Headers,
    read: GoRead,
    cutoff: number,
    days: number,
    fields: Readonly<Record<string, unknown>>,
    onHeld?: (hold: Omit<PackageHold, "token" | "attemptId">) => void,
  ): Promise<Response> {
    const body = await readAtMost(response, MAX_GO_INFO_BYTES);
    const info = body === null ? null : goInfoOf(body);
    if (body === null || info === null) {
      logger.warn("Credential route package document unusable", {
        ...fields,
        package: read.name,
        too_large: body === null,
      });
      return reply(
        502,
        "the registry's package document could not be checked for release ages",
        "packages",
      );
    }
    releaseTimes.remember("go", read.name, new Map([[info.version, info.at]]));
    if (info.at > cutoff) {
      // go asks `@latest` when the list it got is empty: say how to go on.
      const note =
        read.version === null
          ? `; a version that has waited is still taken when named, as in go get ${read.name}@<version>`
          : "";
      return refuseHeld(
        read,
        info.version,
        info.at,
        days,
        fields,
        onHeld,
        note,
      );
    }
    return new Response(body, { status: response.status, headers });
  }

  /**
   * PyPI's answer with its file links on the packages route. While releases
   * wait, only its JSON index is read, with the young files left out and
   * their versions' times kept for the files' downloads.
   */
  async function pypiForWorker(
    response: Response,
    headers: Headers,
    request: Request,
    fields: Readonly<Record<string, unknown>>,
    days?: number,
  ): Promise<Response> {
    let filter: ((text: string) => string | null) | undefined;
    if (days !== undefined) {
      const contentType = response.headers.get("content-type");
      if (!isPypiJson(contentType)) {
        await response.body?.cancel();
        logger.warn("Credential route package path not judged", {
          ...fields,
          content_type: contentType,
        });
        return reply(
          403,
          "the packages route reads PyPI's release ages from its JSON index alone (Accept: application/vnd.pypi.simple.v1+json)",
          "packages",
        );
      }
      const cutoff = cutoffOf(days, Date.now());
      filter = (text) => {
        const filtered = withholdYoungFiles(text, cutoff);
        if (filtered === null) return null;
        for (const [name, times] of filtered.times) {
          releaseTimes.remember("pypi", name, times);
        }
        if (filtered.held.length > 0) {
          logger.info("Credential route releases withheld", {
            ...fields,
            package: filtered.name,
            min_release_age_days: days,
            withheld: filtered.held.length,
            versions: filtered.held.slice(0, 20),
          });
        }
        return filtered.text;
      };
    }
    const answer = await pypiAnswerForWorker(
      response,
      headers,
      request,
      filter,
    );
    if (answer !== null) return answer;
    logger.warn("Credential route PyPI answer unusable", {
      ...fields,
      status: response.status,
    });
    return reply(
      502,
      "the registry's answer could not be pointed at the packages route",
      "packages",
    );
  }

  return {
    listingForWorker,
    pypiForWorker,
    registryReader,
    refusedYoung,
    manifestForWorker,
    datedForWorker,
  };
}
