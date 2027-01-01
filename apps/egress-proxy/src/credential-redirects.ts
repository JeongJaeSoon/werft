import type { createDialing, Send } from "./credential-dial.ts";
import type { EgressGrant } from "./credential-grant.ts";
import { upstreamRequestHeaders } from "./credential-headers.ts";
import type { Reply } from "./credential-replies.ts";
import {
  MAX_PACKAGE_REDIRECTS,
  REDIRECT_STATUSES,
} from "./credential-route.ts";
import { packageUnchecked, saidOf } from "./credential-told.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressPolicy } from "./policy.ts";

type Dialing = ReturnType<typeof createDialing>;

const ELSEWHERE = packageUnchecked(
  "the registry sends this file from an address Werft does not follow",
);
const LFS_ELSEWHERE = "the LFS object is on a host this route does not reach";

/**
 * The registries that answer a file from another host, by the route's name:
 * the one place each may send it, over https and once. The grant's list says
 * nothing of these, nor these of any other registry: an address one of them
 * may send to stays closed to the rest. Null may send it nowhere.
 */
export const REGISTRY_FILES_AT: Readonly<
  Record<string, { host: string; under: string } | null>
> = {
  go: { host: "storage.googleapis.com", under: "/proxy-golang-org-prod/" },
  "tools-github": { host: "release-assets.githubusercontent.com", under: "/" },
  "tools-node": null,
};

/** `next` has its dot segments resolved already: a parsed URL holds none. */
const isBelow = (next: URL, at: { host: string; under: string } | null) =>
  at !== null &&
  next.protocol === "https:" &&
  next.hostname === at.host &&
  next.port === "" &&
  next.pathname.startsWith(at.under);

/** What the routes fetch from a host the grant did not name: redirects, LFS objects. */
export function createRedirects({
  dialable,
  logger,
  refusedOwn,
  reply,
  send,
}: {
  dialable: Dialing["dialable"];
  logger: ProxyLogger;
  refusedOwn: Dialing["refusedOwn"];
  reply: Reply;
  send: Send;
}) {
  /**
   * The hosts the grant names, public addresses alone. A grant from an API
   * that names none is followed nowhere: this proxy keeps no list of its own.
   */
  const followedOf = (grant: EgressGrant): EgressPolicy => ({
    allow: grant.redirectHosts ?? [],
    allowPrivate: [],
  });

  /**
   * A registry's redirect, followed here rather than relayed, and only to a
   * host the grant's redirect list names: a relayed one would send the worker to
   * a host it cannot reach, and one followed anywhere would make the route an
   * open fetcher. One of `REGISTRY_FILES_AT` is held to its own line there
   * instead. Nothing the grant added goes along, so a credential put on
   * the registry request never reaches the host it redirected to.
   */
  async function followRedirects(
    first: Response,
    from: URL,
    request: Request,
    grant: EgressGrant,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    registry?: string,
  ): Promise<{ response: Response } | { refused: Response }> {
    const only =
      registry !== undefined && Object.hasOwn(REGISTRY_FILES_AT, registry)
        ? REGISTRY_FILES_AT[registry]
        : undefined;
    let response = first;
    let at = from;
    for (let hop = 0; REDIRECT_STATUSES.has(response.status); hop++) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      const next = location === null ? null : URL.parse(location, at);
      const unusable =
        next === null
          ? "no usable location"
          : hop >= (only === undefined ? MAX_PACKAGE_REDIRECTS : 1)
            ? "too many redirects"
            : (next.protocol !== "https:" && next.protocol !== "http:") ||
                next.username !== "" ||
                next.password !== ""
              ? "the location is not a plain http(s) URL"
              : only === undefined || isBelow(next, only)
                ? null
                : "the registry may not send its files there";
      if (next === null || unusable !== null) {
        logger.warn("Credential route redirect refused", {
          ...who,
          status: response.status,
          reason: unusable,
        });
        return { refused: reply(502, ELSEWHERE, "packages") };
      }
      const judged = await dialable(
        next,
        only == null
          ? followedOf(grant)
          : { allow: [{ host: only.host, port: 443 }], allowPrivate: [] },
        "packages",
        { ...who, redirect: true },
        signal,
      );
      if (judged instanceof Response) {
        await judged.body?.cancel();
        return { refused: reply(502, ELSEWHERE, "packages") };
      }
      const self = judged.own?.();
      if (self != null) {
        await refusedOwn(
          self,
          { ...who, redirect: true },
          "packages",
        ).body?.cancel();
        return { refused: reply(502, ELSEWHERE, "packages") };
      }
      logger.info("Credential route redirect followed", {
        ...who,
        status: response.status,
        to_host: judged.host,
        to_port: judged.port,
      });
      try {
        response = await send(grant, next, judged, {
          method: request.method,
          target: `${next.pathname}${next.search}`,
          headers: [
            ...upstreamRequestHeaders(request.headers, {
              ...grant,
              upstream: next,
              headers: [],
            }),
          ],
          body: null,
          signal,
        });
      } catch (error) {
        logger.warn("Credential route upstream failed", {
          ...who,
          host: judged.host,
          port: judged.port,
          error,
        });
        return {
          refused: reply(
            502,
            saidOf("unanswered", "packages", "upstream connection failed"),
            "packages",
          ),
        };
      }
      at = next;
    }
    return { response };
  }

  /**
   * One LFS object, from where the repository's batch answer put it: a
   * storage host the grant's redirect list names, asked with nothing the grant
   * added, as a followed redirect is. The location never reaches the worker.
   */
  async function lfsObject(
    href: URL,
    request: Request,
    grant: EgressGrant,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<{ response: Response } | { refused: Response }> {
    const judged = await dialable(
      href,
      followedOf(grant),
      "repository",
      { ...who, lfs_object: true },
      signal,
    );
    if (judged instanceof Response) {
      await judged.body?.cancel();
      return { refused: reply(502, LFS_ELSEWHERE) };
    }
    const self = judged.own?.();
    if (self != null) {
      await refusedOwn(
        self,
        { ...who, lfs_object: true },
        "repository",
      ).body?.cancel();
      return { refused: reply(502, LFS_ELSEWHERE) };
    }
    logger.info("Credential route LFS object", {
      ...who,
      to_host: judged.host,
      to_port: judged.port,
    });
    let response: Response;
    try {
      response = await send(grant, href, judged, {
        method: "GET",
        target: `${href.pathname}${href.search}`,
        headers: [
          ...upstreamRequestHeaders(request.headers, {
            ...grant,
            upstream: href,
            headers: [],
          }),
        ],
        body: null,
        signal,
      });
    } catch (error) {
      logger.warn("Credential route upstream failed", {
        ...who,
        host: judged.host,
        port: judged.port,
        error,
      });
      return { refused: reply(502, "upstream connection failed") };
    }
    const fetched = REDIRECT_STATUSES.has(response.status)
      ? await followRedirects(response, href, request, grant, who, signal)
      : { response };
    if ("refused" in fetched) {
      // Worded for a package.
      await fetched.refused.body?.cancel();
      return { refused: reply(502, LFS_ELSEWHERE) };
    }
    // A storage answer may echo a presigned location, the first or one it
    // redirected to; only the object and its length, type and encoding go
    // back, the encoding so the encoded-body check below still sees it.
    const answer = fetched.response;
    if (!answer.ok) {
      await answer.body?.cancel();
      logger.warn("Credential route LFS object refused", {
        ...who,
        status: answer.status,
      });
      return {
        refused: reply(502, `the LFS storage answered ${answer.status}`),
      };
    }
    const headers = new Headers();
    for (const name of ["content-length", "content-type", "content-encoding"]) {
      const value = answer.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return {
      response: new Response(answer.body, { status: answer.status, headers }),
    };
  }

  return { followRedirects, lfsObject };
}
