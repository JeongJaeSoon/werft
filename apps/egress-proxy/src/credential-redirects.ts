import type { createDialing, Send } from "./credential-dial.ts";
import type { EgressGrant } from "./credential-grant.ts";
import { upstreamRequestHeaders } from "./credential-headers.ts";
import type { Reply } from "./credential-replies.ts";
import {
  MAX_PACKAGE_REDIRECTS,
  REDIRECT_STATUSES,
} from "./credential-route.ts";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import type { EgressPolicy } from "./policy.ts";

type Dialing = ReturnType<typeof createDialing>;

/** What the routes fetch from a host the grant did not name: redirects, LFS objects. */
export function createRedirects({
  dialable,
  logger,
  packagesRedirect,
  refusedOwn,
  reply,
  send,
}: {
  dialable: Dialing["dialable"];
  logger: ProxyLogger;
  packagesRedirect: EgressPolicy;
  refusedOwn: Dialing["refusedOwn"];
  reply: Reply;
  send: Send;
}) {
  /** The hosts the grant names, public addresses alone; else this proxy's list. */
  const followedOf = (grant: EgressGrant): EgressPolicy =>
    grant.redirectHosts === undefined
      ? packagesRedirect
      : { allow: grant.redirectHosts, allowPrivate: [] };

  /**
   * A registry's redirect, followed here rather than relayed, and only to a
   * host on the packages redirect list: a relayed one would send the worker to
   * a host it cannot reach, and one followed anywhere would make the route an
   * open fetcher. Nothing the grant added goes along, so a credential put on
   * the registry request never reaches the host it redirected to.
   */
  async function followRedirects(
    first: Response,
    from: URL,
    request: Request,
    grant: EgressGrant,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<{ response: Response } | { refused: Response }> {
    let response = first;
    let at = from;
    for (let hop = 0; REDIRECT_STATUSES.has(response.status); hop++) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      const next = location === null ? null : URL.parse(location, at);
      const unusable =
        next === null
          ? "no usable location"
          : hop >= MAX_PACKAGE_REDIRECTS
            ? "too many redirects"
            : (next.protocol !== "https:" && next.protocol !== "http:") ||
                next.username !== "" ||
                next.password !== ""
              ? "the location is not a plain http(s) URL"
              : null;
      if (next === null || unusable !== null) {
        logger.warn("Credential route redirect refused", {
          ...who,
          status: response.status,
          reason: unusable,
        });
        return { refused: reply(502, "upstream redirected", "packages") };
      }
      const judged = await dialable(
        next,
        followedOf(grant),
        "packages",
        { ...who, redirect: true },
        signal,
      );
      if (judged instanceof Response) {
        await judged.body?.cancel();
        return {
          refused: reply(
            502,
            "upstream redirected to a host the packages route does not follow",
            "packages",
          ),
        };
      }
      const self = judged.own?.();
      if (self != null) {
        await refusedOwn(
          self,
          { ...who, redirect: true },
          "packages",
        ).body?.cancel();
        return {
          refused: reply(
            502,
            "upstream redirected to a host the packages route does not follow",
            "packages",
          ),
        };
      }
      logger.info("Credential route redirect followed", {
        ...who,
        status: response.status,
        to_host: judged.host,
        to_port: judged.port,
      });
      try {
        response = await send(next, judged, {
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
          error: messageOf(error),
        });
        return {
          refused: reply(502, "upstream connection failed", "packages"),
        };
      }
      at = next;
    }
    return { response };
  }

  /**
   * One LFS object, from where the repository's batch answer put it: a
   * storage host on the packages redirect list, asked with nothing the grant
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
      return {
        refused: reply(
          502,
          "the LFS object is on a host this route does not reach",
        ),
      };
    }
    const self = judged.own?.();
    if (self != null) {
      await refusedOwn(
        self,
        { ...who, lfs_object: true },
        "repository",
      ).body?.cancel();
      return {
        refused: reply(
          502,
          "the LFS object is on a host this route does not reach",
        ),
      };
    }
    logger.info("Credential route LFS object", {
      ...who,
      to_host: judged.host,
      to_port: judged.port,
    });
    let response: Response;
    try {
      response = await send(href, judged, {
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
        error: messageOf(error),
      });
      return { refused: reply(502, "upstream connection failed") };
    }
    const fetched = REDIRECT_STATUSES.has(response.status)
      ? await followRedirects(response, href, request, grant, who, signal)
      : { response };
    if ("refused" in fetched) return fetched;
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
