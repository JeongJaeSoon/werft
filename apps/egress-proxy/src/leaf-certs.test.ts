import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  createPublicKey,
  generateKeyPairSync,
  X509Certificate,
} from "node:crypto";
import { createLeafCerts } from "./leaf-certs.ts";
import type { ProxyLogger } from "./logger.ts";
import { testAuthority } from "./test-support/test-authority.ts";

const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const HOUR_MS = 60 * 60 * 1000;
/** The fake authorizer's clock and the cache's: a whole second, as a certificate says. */
const START = Math.floor(Date.now() / 1000) * 1000;

const egress = testAuthority("test egress authority");
const bearer = crypto.randomUUID();

type Asked = { host: string; publicKey: string; auth: string | null };

const authority = {
  now: START,
  asked: [] as Asked[],
  /** Answers in place of a signed leaf when set. */
  answer: null as ((asked: Asked) => Response | Promise<Response>) | null,
};

const signed = (host: string, publicKey: string, life = 24 * HOUR_MS) =>
  Response.json({
    certificate: egress
      .sign(host, Buffer.from(publicKey, "base64"), {
        notBefore: new Date(authority.now - HOUR_MS),
        notAfter: new Date(authority.now + life),
      })
      .toString("base64"),
    not_after: new Date(authority.now + life).toISOString(),
  });

let authorizer: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/leaf") {
        return new Response(null, { status: 404 });
      }
      const body = (await request.json()) as Record<string, string>;
      // Exactly the two fields: nothing else of the proxy's goes along.
      expect(Object.keys(body).sort()).toEqual(["host", "public_key"]);
      const asked = {
        host: body.host ?? "",
        publicKey: body.public_key ?? "",
        auth: request.headers.get("authorization"),
      };
      authority.asked.push(asked);
      return (
        (await authority.answer?.(asked)) ?? signed(asked.host, asked.publicKey)
      );
    },
  });
});

afterAll(() => {
  authorizer.stop(true);
});

beforeEach(() => {
  authority.now = START;
  authority.asked.length = 0;
  authority.answer = null;
});

const leaves = (kept?: number) =>
  createLeafCerts({
    authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
    token: bearer,
    logger: silent,
    now: () => authority.now,
    ...(kept === undefined ? {} : { kept }),
  });

describe("the leaf certificates a tunnel's TLS is ended with", () => {
  test("a host's leaf is asked for with this process's public key and the bearer, and is for that host and that key", async () => {
    const certs = leaves();
    const leaf = await certs.get("api.example.com");
    if (leaf === null || leaf === "refused") throw new Error("no leaf");
    expect(authority.asked.map(({ host, auth }) => [host, auth])).toEqual([
      ["api.example.com", `Bearer ${bearer}`],
    ]);
    const certificate = new X509Certificate(leaf.cert);
    expect(certificate.subjectAltName).toBe("DNS:api.example.com");
    expect(leaf.notAfter).toBe(START + 24 * HOUR_MS);
    const own = createPublicKey(certs.key).export({
      format: "der",
      type: "spki",
    });
    expect(
      certificate.publicKey.export({ format: "der", type: "spki" }),
    ).toEqual(own);
    expect(Buffer.from(authority.asked[0]?.publicKey ?? "", "base64")).toEqual(
      own,
    );
  });

  test("fifty asking for one host at once share one question, and the next asks none", async () => {
    const certs = leaves();
    const got = await Promise.all(
      Array.from({ length: 50 }, () => certs.get("api.example.com")),
    );
    expect(new Set(got).size).toBe(1);
    expect(authority.asked).toHaveLength(1);
    await certs.get("api.example.com");
    expect(authority.asked).toHaveLength(1);
    await certs.get("other.example.com");
    expect(authority.asked.map((asked) => asked.host)).toEqual([
      "api.example.com",
      "other.example.com",
    ]);
  });

  test("a leaf is asked for again past two thirds of its life, and not before", async () => {
    const certs = leaves();
    const first = await certs.get("api.example.com");
    authority.now = START + 16 * HOUR_MS - 1000;
    expect(await certs.get("api.example.com")).toBe(first);
    expect(authority.asked).toHaveLength(1);
    authority.now = START + 16 * HOUR_MS;
    const second = await certs.get("api.example.com");
    expect(authority.asked).toHaveLength(2);
    expect(second).not.toBe(first);
    expect(second).toMatchObject({ notAfter: START + 40 * HOUR_MS });
  });

  test("while a new leaf cannot be had the old one stands, until a minute before it ends", async () => {
    const certs = leaves();
    const first = await certs.get("api.example.com");
    authority.answer = () => new Response(null, { status: 503 });
    authority.now = START + 20 * HOUR_MS;
    expect(await certs.get("api.example.com")).toBe(first);
    authority.now = START + 24 * HOUR_MS - 60_000;
    expect(await certs.get("api.example.com")).toBeNull();
  });

  test("an answer that is no leaf for this host and this key is not held", async () => {
    const certs = leaves();
    const stranger = generateKeyPairSync("ec", { namedCurve: "P-256" })
      .publicKey.export({ format: "der", type: "spki" })
      .toString("base64");
    for (const answer of [
      (asked: Asked) => signed("other.example.com", asked.publicKey),
      (asked: Asked) => signed(asked.host, stranger),
      () => Response.json({ certificate: "bm90IGEgY2VydGlmaWNhdGU=" }),
      () => Response.json({}),
      () => new Response("not json"),
      () => new Response(null, { status: 503 }),
      () => new Response(null, { status: 404 }),
      () => new Response(null, { status: 401 }),
    ]) {
      authority.answer = answer;
      expect(await certs.get("api.example.com")).toBeNull();
    }
    // None was held: each asked again.
    expect(authority.asked).toHaveLength(8);
  });

  test("a host the API signs no leaf for is told as refused", async () => {
    const certs = leaves();
    authority.answer = () => new Response(null, { status: 400 });
    expect(await certs.get("10.0.0.7")).toBe("refused");
  });

  test("past the hosts kept, the one unused longest is asked for again", async () => {
    const certs = leaves(2);
    await certs.get("a.example.com");
    await certs.get("b.example.com");
    // Used now, so `b` is the one unused longest.
    await certs.get("a.example.com");
    await certs.get("c.example.com");
    expect(authority.asked).toHaveLength(3);
    await certs.get("a.example.com");
    expect(authority.asked).toHaveLength(3);
    await certs.get("b.example.com");
    expect(authority.asked.map((asked) => asked.host)).toEqual([
      "a.example.com",
      "b.example.com",
      "c.example.com",
      "b.example.com",
    ]);
  });
});
