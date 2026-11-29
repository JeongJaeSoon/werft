import { afterEach, describe, expect, test } from "bun:test";
import {
  createProxyAddressReader,
  PROXY_ADDRESSES_PATH,
  proxyAddressesDirect,
} from "./proxy-addresses.ts";

const WORD = "w".repeat(40);

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A fetch that answers per host asked, and keeps what it was asked. */
function answering(
  answers: Record<string, () => Response | Promise<Response>>,
) {
  const asked: { url: string; authorization: string | null }[] = [];
  const fetcher = (async (target: URL | string, init?: RequestInit) => {
    const url = String(target);
    asked.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    const answer = answers[new URL(url).hostname];
    if (answer === undefined) throw new Error("ConnectionRefused");
    return answer();
  }) as unknown as typeof fetch;
  return { asked, fetcher };
}

const saying =
  (addresses: unknown, status = 200) =>
  () =>
    Response.json({ addresses }, { status });

describe("asking the egress proxies for their own addresses", () => {
  test("each address is asked on the credential port under the authorizer's bearer, and all that is said comes back", async () => {
    const { asked, fetcher } = answering({
      "172.30.0.6": saying(["127.0.0.1", "172.30.0.6", "10.244.46.3"]),
      "[fd24:2469::7]": saying(["fd24:2469::7", "172.30.0.7"]),
    });
    const read = createProxyAddressReader({
      port: 3129,
      token: WORD,
      fetch: fetcher,
    });
    expect(
      [...((await read(["172.30.0.6", "fd24:2469::7"])) ?? [])].sort(),
    ).toEqual(
      [
        "127.0.0.1",
        "172.30.0.6",
        "10.244.46.3",
        "fd24:2469::7",
        "172.30.0.7",
      ].sort(),
    );
    expect(asked).toEqual([
      {
        url: `http://172.30.0.6:3129${PROXY_ADDRESSES_PATH}`,
        authorization: `Bearer ${WORD}`,
      },
      {
        url: `http://[fd24:2469::7]:3129${PROXY_ADDRESSES_PATH}`,
        authorization: `Bearer ${WORD}`,
      },
    ]);
  });

  test("over the wire: a GET of /own-addresses, answered by a listener that holds the address asked", async () => {
    const heard: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        heard.push(
          `${request.method} ${new URL(request.url).pathname} ${request.headers.get("authorization")}`,
        );
        return Response.json({ addresses: ["127.0.0.1", "10.244.46.3"] });
      },
    });
    cleanups.push(() => server.stop(true));
    const read = createProxyAddressReader({
      port: server.port as number,
      token: WORD,
    });
    expect(await read(["127.0.0.1"])).toEqual(["127.0.0.1", "10.244.46.3"]);
    expect(heard).toEqual([`GET /own-addresses Bearer ${WORD}`]);
  });

  test("over the wire: an answer that begins and does not end is no answer once the time is up", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('{"addresses":["127.0.0.1"'),
              );
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
    });
    cleanups.push(() => server.stop(true));
    const reasons: string[] = [];
    const read = createProxyAddressReader({
      port: server.port as number,
      token: "w".repeat(40),
      timeoutMs: 150,
      unsaid: (reason) => reasons.push(reason),
    });
    const before = performance.now();
    expect(await read(["127.0.0.1"])).toBeNull();
    // The time given covers the body, not the head alone.
    expect(performance.now() - before).toBeLessThan(1_500);
    expect(reasons).toEqual(["TimeoutError"]);
  });

  test("over the wire: a redirect is no answer, and nothing is sent where it points", async () => {
    let followed = 0;
    const elsewhere = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        followed += 1;
        return Response.json({ addresses: ["127.0.0.1"] });
      },
    });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.redirect(
          `http://127.0.0.1:${elsewhere.port}/own-addresses`,
          307,
        );
      },
    });
    cleanups.push(() => server.stop(true));
    cleanups.push(() => elsewhere.stop(true));
    const read = createProxyAddressReader({
      port: server.port as number,
      token: "w".repeat(40),
    });
    expect(await read(["127.0.0.1"])).toBeNull();
    expect(followed).toBe(0);
  });

  test("nothing is kept between calls: each asks again, and what was said before is not said for it", async () => {
    let held = ["172.30.0.6", "10.244.46.3"];
    const { asked, fetcher } = answering({
      "172.30.0.6": () => Response.json({ addresses: held }),
    });
    const read = createProxyAddressReader({
      port: 3129,
      token: WORD,
      fetch: fetcher,
    });
    expect(await read(["172.30.0.6"])).toEqual(["172.30.0.6", "10.244.46.3"]);
    held = ["172.30.0.6"];
    expect(await read(["172.30.0.6"])).toEqual(["172.30.0.6"]);
    expect(asked).toHaveLength(2);
  });

  test("one proxy that does not say leaves nothing said by any: a proxy from before the question, a refusal, no listener, no answer in time", async () => {
    const good = saying(["172.30.0.6"]);
    const cases: Record<string, () => Response | Promise<Response>> = {
      // A proxy from before the question has no such route.
      "404": () => new Response("no such credential route\n", { status: 404 }),
      "401": () => new Response("no\n", { status: 401 }),
      "503": () =>
        new Response("own addresses cannot be read\n", { status: 503 }),
      // A redirect is never followed, to wherever it points.
      "302": () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://172.30.0.6:3129/own-addresses" },
        }),
      "204": () => new Response(null, { status: 204 }),
    };
    for (const [name, answer] of Object.entries(cases)) {
      const { fetcher } = answering({
        "172.30.0.6": good,
        "172.30.0.7": answer,
      });
      const read = createProxyAddressReader({
        port: 3129,
        token: WORD,
        fetch: fetcher,
      });
      expect([name, await read(["172.30.0.6", "172.30.0.7"])]).toEqual([
        name,
        null,
      ]);
    }
    // Nothing listens at the second address.
    const { fetcher } = answering({ "172.30.0.6": good });
    expect(
      await createProxyAddressReader({
        port: 3129,
        token: WORD,
        fetch: fetcher,
      })(["172.30.0.6", "172.30.0.7"]),
    ).toBeNull();
    // One that takes the question and never answers.
    const silent = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        await Bun.sleep(5_000);
        return Response.json({ addresses: ["127.0.0.1"] });
      },
    });
    cleanups.push(() => silent.stop(true));
    const before = Date.now();
    expect(
      await createProxyAddressReader({
        port: silent.port as number,
        token: WORD,
        timeoutMs: 50,
      })(["127.0.0.1"]),
    ).toBeNull();
    expect(Date.now() - before).toBeLessThan(2_000);
  });

  test("an answer that is not one, or not this proxy's, is no answer", async () => {
    const big = Array.from(
      { length: 1025 },
      (_, index) => `10.9.${index >> 8}.${index & 255}`,
    );
    const cases: Record<string, () => Response> = {
      "not json": () => new Response("ok", { status: 200 }),
      "no addresses": () => Response.json({}),
      "a string": saying("172.30.0.6"),
      "a name": saying(["172.30.0.6", "egress-proxy"]),
      "a host and port": saying(["172.30.0.6:3129"]),
      "over the most one report holds": saying(["172.30.0.6", ...big]),
      // Something else answering at the address: it does not name it.
      "another's addresses": saying(["172.30.0.99", "127.0.0.1"]),
      "none at all": saying([]),
      "more bytes than an answer has": () =>
        new Response(
          JSON.stringify({
            addresses: ["172.30.0.6"],
            pad: "x".repeat(64 * 1024),
          }),
          { status: 200 },
        ),
    };
    for (const [name, answer] of Object.entries(cases)) {
      const { fetcher } = answering({ "172.30.0.6": answer });
      const read = createProxyAddressReader({
        port: 3129,
        token: WORD,
        fetch: fetcher,
      });
      expect([name, await read(["172.30.0.6"])]).toEqual([name, null]);
    }
    // The address asked is told apart by what it is, not how it is spelt.
    const { fetcher } = answering({
      "[fd24:2469::3]": saying(["FD24:2469:0:0:0:0:0:3"]),
    });
    expect(
      await createProxyAddressReader({
        port: 3129,
        token: WORD,
        fetch: fetcher,
      })(["fd24:2469::3"]),
    ).toEqual(["FD24:2469:0:0:0:0:0:3"]);
  });

  test("with no proxy to ask nothing is asked and nothing is said", async () => {
    const { asked, fetcher } = answering({});
    expect(
      await createProxyAddressReader({
        port: 3129,
        token: WORD,
        fetch: fetcher,
      })([]),
    ).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("not saying is told once, with why and without the bearer, and again after they said", async () => {
    const told: string[] = [];
    let status = 404;
    const { fetcher } = answering({
      "172.30.0.6": () =>
        status === 200
          ? Response.json({ addresses: ["172.30.0.6"] })
          : new Response("no", { status }),
    });
    const read = createProxyAddressReader({
      port: 3129,
      token: WORD,
      fetch: fetcher,
      unsaid: (reason) => told.push(reason),
    });
    await read(["172.30.0.6"]);
    await read(["172.30.0.6"]);
    expect(told).toEqual(["status 404"]);
    status = 200;
    await read(["172.30.0.6"]);
    status = 503;
    await read(["172.30.0.6"]);
    expect(told).toEqual(["status 404", "status 503"]);
    // A failure's message may spell the request out; its name does not.
    const failing = createProxyAddressReader({
      port: 3129,
      token: WORD,
      fetch: (async () => {
        throw new Error(`fetch failed: Bearer ${WORD}`);
      }) as unknown as typeof fetch,
      unsaid: (reason) => told.push(reason),
    });
    await failing(["172.30.0.6"]);
    expect(told.at(-1)).toBe("Error");
    expect(JSON.stringify(told)).not.toContain(WORD);
  });
});

describe("the proxies among what is asked directly", () => {
  // What the proxies' name answered the call with so far; no other name.
  const answering = (answers: () => string[]) => ({
    answersOf: (host: string) => (host === "egress-proxy" ? answers() : []),
  });

  test("every address the name answered the call with is asked, each once, and what they say comes back with what those beside them said", async () => {
    const asked: string[][] = [];
    const direct = proxyAddressesDirect(
      {
        host: "egress-proxy",
        ask: async (at) => {
          asked.push([...at]);
          return ["172.30.0.6", "10.244.46.3"];
        },
      },
      [async () => ["172.30.0.5"], async () => []],
    );
    expect(await direct(answering(() => ["172.30.0.6", "172.30.0.6"]))).toEqual(
      ["172.30.0.6", "10.244.46.3", "172.30.0.5"],
    );
    expect(asked).toEqual([["172.30.0.6"]]);
  });

  test("a proxy the name answered with while the proxies were awaited was not asked: nothing is said", async () => {
    let answers = ["172.30.0.6"];
    const direct = proxyAddressesDirect({
      host: "egress-proxy",
      ask: async (at) => {
        // A call beside this one is answered with a second proxy.
        answers = ["172.30.0.6", "172.30.0.7"];
        return [...at];
      },
    });
    expect(await direct(answering(() => answers))).toBeNull();
    // Asked again with both, there is something said.
    expect(await direct(answering(() => answers))).toEqual([
      "172.30.0.6",
      "172.30.0.7",
    ]);
  });

  test("nor is one it answered with after the proxies had said, while one beside them was still awaited", async () => {
    let answers = ["172.30.0.6"];
    const direct = proxyAddressesDirect(
      { host: "egress-proxy", ask: async (at) => [...at] },
      [
        async () => {
          await Bun.sleep(5);
          answers = ["172.30.0.6", "172.30.0.7"];
          return ["172.30.0.5"];
        },
      ],
    );
    expect(await direct(answering(() => answers))).toBeNull();
  });

  test("the proxies not saying, or one beside them not telling, leaves nothing said; what one beside them throws is thrown on", async () => {
    const at = answering(() => ["172.30.0.6"]);
    expect(
      await proxyAddressesDirect({
        host: "egress-proxy",
        ask: async () => null,
      })(at),
    ).toBeNull();
    const says = { host: "egress-proxy", ask: async () => ["172.30.0.6"] };
    expect(await proxyAddressesDirect(says, [async () => null])(at)).toBeNull();
    // Thrown on as it is: whoever asked is told why by it.
    const cause = new Error("the database server's addresses");
    await expect(
      proxyAddressesDirect(says, [
        async () => {
          throw cause;
        },
      ])(at),
    ).rejects.toBe(cause);
  });

  test("an address in place of the name is asked itself, an IPv6 one without its brackets", async () => {
    for (const [host, address] of [
      ["172.30.0.6", "172.30.0.6"],
      ["[FD24:2469:0:0:0:0:0:6]", "fd24:2469::6"],
    ] as const) {
      const asked: string[][] = [];
      await proxyAddressesDirect({
        host,
        ask: async (at) => {
          asked.push([...at]);
          return [...at];
        },
      })({ answersOf: () => [] });
      expect([host, asked]).toEqual([host, [[address]]]);
    }
  });
});
