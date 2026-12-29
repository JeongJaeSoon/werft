import { describe, expect, test } from "bun:test";
import { createDialing, type Send } from "./credential-dial.ts";
import {
  addressMemory,
  EGRESS_FEATURES,
  type EgressGrant,
} from "./credential-grant.ts";
import { createRedirects } from "./credential-redirects.ts";
import { createCredentialReplies } from "./credential-replies.ts";
import { createProxyLogger } from "./logger.ts";
import type { EgressDestination } from "./policy.ts";

type Sent = { href: string; address: string; port: number; headers: Headers };

// The real dialing judges each host; only the send is a stand-in, so a host
// on a public address is "dialled" without leaving the machine.
function redirects(
  addresses: Record<string, string[]>,
  answer: (sent: Sent) => Response,
) {
  const logged: string[] = [];
  const sent: Sent[] = [];
  const logger = createProxyLogger("info", (line) => logged.push(line));
  const { reply, retryLater } = createCredentialReplies({ logger });
  const { dialable, refusedOwn } = createDialing({
    resolve: async (host) => addresses[host] ?? [],
    authorizeUrl: new URL("http://127.0.0.1:4100/"),
    authorizerHost: "127.0.0.1",
    authorizerSeen: addressMemory(60_000, 16),
    selfAddresses: () => ["127.0.0.1"],
    logger,
    reply,
    retryLater,
  });
  const send: Send = async (_grant, upstream, at, exchange) => {
    const one = {
      href: upstream.href,
      address: at.address,
      port: at.port,
      headers: new Headers(exchange.headers),
    };
    sent.push(one);
    return answer(one);
  };
  const reasons = () =>
    logged
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.message === "Credential route denied")
      .map((entry) => entry.fields?.reason);
  return {
    ...createRedirects({ dialable, logger, refusedOwn, reply, send }),
    sent,
    logged,
    reasons,
  };
}

function grantOf(redirectHosts?: EgressDestination[]): EgressGrant {
  return {
    charged: { session_id: "sess-redirects", attempt_id: "att-redirects" },
    logFields: { session_id: "sess-redirects", attempt_id: "att-redirects" },
    ledger: true,
    reservedCall: false,
    purpose: null,
    upstream: new URL("https://registry.test/left-pad"),
    headers: [["x-granted", "grant-added"]],
    target: null,
    builtin: false,
    ...(redirectHosts === undefined ? {} : { redirectHosts }),
  };
}

const request = () =>
  new Request("http://127.0.0.1/packages/npm/left-pad", {
    headers: { accept: "application/octet-stream" },
  });

const redirectTo = (location: string) =>
  new Response(null, { status: 302, headers: { location } });

const signal = new AbortController().signal;
const who = { session_id: "sess-redirects" };
const REFUSED =
  "upstream redirected to a host the packages route does not follow\n";

describe("followRedirects", () => {
  test("follows to a host the grant names, at its public address, with nothing the grant added", async () => {
    const { followRedirects, sent } = redirects(
      { "cdn.test": ["93.184.215.22"] },
      () => new Response("tarball-bytes"),
    );
    const followed = await followRedirects(
      redirectTo("https://cdn.test/blobs/left-pad.tgz?sig=1"),
      new URL("https://registry.test/left-pad"),
      request(),
      grantOf([{ host: "cdn.test", port: 443 }]),
      who,
      signal,
    );
    if (!("response" in followed)) throw new Error("refused");
    expect(followed.response.status).toBe(200);
    expect(await followed.response.text()).toBe("tarball-bytes");
    expect(
      sent.map(({ href, address, port }) => ({ href, address, port })),
    ).toEqual([
      {
        href: "https://cdn.test/blobs/left-pad.tgz?sig=1",
        address: "93.184.215.22",
        port: 443,
      },
    ]);
    expect(sent[0]?.headers.get("x-granted")).toBeNull();
    expect(sent[0]?.headers.get("host")).toBe("cdn.test");
    expect(sent[0]?.headers.get("accept")).toBe("application/octet-stream");
  });

  test("follows to no host the grant leaves out, nor to its host on another port, nor anywhere with no list", async () => {
    for (const named of [
      [{ host: "other.test", port: 443 }],
      [{ host: "cdn.test", port: 8443 }],
      [],
      undefined,
    ]) {
      const { followRedirects, sent, reasons } = redirects(
        { "cdn.test": ["93.184.215.22"] },
        () => new Response("tarball-bytes"),
      );
      const followed = await followRedirects(
        redirectTo("https://cdn.test/blobs/left-pad.tgz"),
        new URL("https://registry.test/left-pad"),
        request(),
        grantOf(named),
        who,
        signal,
      );
      if (!("refused" in followed)) throw new Error("followed");
      expect([named, followed.refused.status]).toEqual([named, 502]);
      expect(await followed.refused.text()).toBe(REFUSED);
      expect([named, reasons()]).toEqual([
        named,
        ["destination is not allowlisted"],
      ]);
      expect([named, sent.length]).toEqual([named, 0]);
    }
  });

  test("a host the grant names on a private address is refused, never sent to", async () => {
    const { followRedirects, sent, reasons } = redirects(
      { "cdn.test": ["10.0.0.5"] },
      () => new Response("tarball-bytes"),
    );
    const followed = await followRedirects(
      redirectTo("https://cdn.test/blobs/left-pad.tgz"),
      new URL("https://registry.test/left-pad"),
      request(),
      grantOf([{ host: "cdn.test", port: 443 }]),
      who,
      signal,
    );
    if (!("refused" in followed)) throw new Error("followed");
    expect(followed.refused.status).toBe(502);
    expect(await followed.refused.text()).toBe(REFUSED);
    expect(reasons()).toEqual(["10.0.0.5 is private, not public"]);
    expect(sent).toHaveLength(0);
  });

  test("a redirect loop on a named host ends in a refusal after five sends", async () => {
    const { followRedirects, sent } = redirects(
      { "cdn.test": ["93.184.215.22"] },
      () => redirectTo("/again"),
    );
    const followed = await followRedirects(
      redirectTo("https://cdn.test/again"),
      new URL("https://registry.test/left-pad"),
      request(),
      grantOf([{ host: "cdn.test", port: 443 }]),
      who,
      signal,
    );
    if (!("refused" in followed)) throw new Error("followed");
    expect(followed.refused.status).toBe(502);
    expect(await followed.refused.text()).toBe("upstream redirected\n");
    expect(sent).toHaveLength(5);
  });
});

describe("lfsObject", () => {
  const href = new URL(
    "https://storage.test/alambic/media/object?X-Amz-Signature=sig&token=presigned",
  );

  test("fetches from a storage host the grant names, with nothing the grant added, and hands back only length, type and encoding", async () => {
    const { lfsObject, sent, logged } = redirects(
      { "storage.test": ["93.184.215.22"] },
      () =>
        new Response("bytes", {
          headers: {
            "content-type": "application/octet-stream",
            "content-encoding": "gzip",
            "x-amz-request-id": "storage-only",
          },
        }),
    );
    const fetched = await lfsObject(
      href,
      request(),
      grantOf([{ host: "storage.test", port: 443 }]),
      who,
      signal,
    );
    if (!("response" in fetched)) throw new Error("refused");
    expect(fetched.response.status).toBe(200);
    expect(await fetched.response.text()).toBe("bytes");
    expect(fetched.response.headers.get("x-amz-request-id")).toBeNull();
    expect(fetched.response.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    // Kept, so the route's encoded-body check still sees it.
    expect(fetched.response.headers.get("content-encoding")).toBe("gzip");
    expect(sent.map(({ href, address }) => [href, address])).toEqual([
      [
        "https://storage.test/alambic/media/object?X-Amz-Signature=sig&token=presigned",
        "93.184.215.22",
      ],
    ]);
    expect(sent[0]?.headers.get("x-granted")).toBeNull();
    expect(
      logged
        .map((line) => JSON.parse(line))
        .find((entry) => entry.message === "Credential route LFS object")
        ?.fields,
    ).toMatchObject({ to_host: "storage.test", to_port: 443 });
  });

  test("a storage error, after a redirect it followed, is refused with its status alone", async () => {
    const { lfsObject, sent } = redirects(
      { "storage.test": ["93.184.215.22"] },
      ({ href: at }) =>
        at.includes("X-Amz-Signature=sig")
          ? redirectTo("/alambic/again?X-Amz-Signature=fresh-signature")
          : new Response("SignatureDoesNotMatch fresh-signature", {
              status: 403,
              headers: { "x-echo": "fresh-signature" },
            }),
    );
    const fetched = await lfsObject(
      href,
      request(),
      grantOf([{ host: "storage.test", port: 443 }]),
      who,
      signal,
    );
    if (!("refused" in fetched)) throw new Error("fetched");
    expect(fetched.refused.status).toBe(502);
    expect(fetched.refused.headers.get("x-echo")).toBeNull();
    expect(await fetched.refused.text()).toBe("the LFS storage answered 403\n");
    expect(sent.map(({ href }) => href)).toEqual([
      "https://storage.test/alambic/media/object?X-Amz-Signature=sig&token=presigned",
      "https://storage.test/alambic/again?X-Amz-Signature=fresh-signature",
    ]);
  });

  test("a storage host the grant does not name is refused, never sent to", async () => {
    for (const named of [[{ host: "other.test", port: 443 }], undefined]) {
      const { lfsObject, sent } = redirects(
        { "storage.test": ["93.184.215.22"] },
        () => new Response("bytes"),
      );
      const fetched = await lfsObject(
        href,
        request(),
        grantOf(named),
        who,
        signal,
      );
      if (!("refused" in fetched)) throw new Error("fetched");
      expect([named, fetched.refused.status]).toEqual([named, 502]);
      expect(await fetched.refused.text()).toBe(
        "the LFS object is on a host this route does not reach\n",
      );
      expect([named, sent.length]).toEqual([named, 0]);
    }
  });
});

test("the API is told this proxy follows a grant's redirect list", () => {
  expect(EGRESS_FEATURES.split(",")).toContain("registered-redirects");
});
