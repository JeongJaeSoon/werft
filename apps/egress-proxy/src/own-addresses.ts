import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Where the API asks this proxy what its own interface addresses are at
 * that moment: every one, on whatever network. On the credential listener,
 * under the authorizer's bearer, which no worker holds. The API asks each
 * time it tells the installation's own hosts, so an address this proxy took
 * a moment ago is held off a private upstream before any report of it has
 * landed. What is answered is read for that and nothing else, as a report
 * is.
 */
export const OWN_ADDRESSES_PATH = "/own-addresses";

const digest = (text: string) => createHash("sha256").update(text).digest();

function said(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export function createOwnAddressesHandler(deps: {
  token: string;
  /** Read at every request; throws when they cannot be told. */
  addresses: () => readonly string[];
}): (request: Request) => Response {
  const expected = digest(`Bearer ${deps.token}`);
  return (request) => {
    // Before anything else, and compared as digests: without the bearer a
    // caller learns nothing here, by the answer or by the time it took.
    if (
      !timingSafeEqual(
        digest(request.headers.get("authorization") ?? ""),
        expected,
      )
    ) {
      return said(401, "the authorizer's bearer is required");
    }
    if (request.method !== "GET") return said(405, "addresses are read");
    let addresses: string[];
    try {
      addresses = [...new Set(deps.addresses())].sort();
    } catch {
      // Not an empty list: the API takes no answer for no list.
      return said(503, "own addresses cannot be read");
    }
    return Response.json(
      { addresses },
      { headers: { "cache-control": "no-store" } },
    );
  };
}
