import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import tls from "node:tls";
import type { FetchedFile } from "@werft-ai/system/fetched-files";
import { upstreamExchange } from "@werft-ai/system/upstream-http";
import { mint } from "@werft-ai/system/wire-values";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import type { EnvironmentFile } from "./environment-exchange.ts";
import {
  createEnvironmentFiles,
  type EnvironmentFiles,
} from "./environment-files.ts";
import { createRefusalJournal } from "./environment-witness.ts";
import { createForwardAllow } from "./forward-allow.ts";
import { createLeafCerts } from "./leaf-certs.ts";
import type { ProxyLogger } from "./logger.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";
import { testAuthority } from "./test-support/test-authority.ts";

const egress = testAuthority("test egress authority");
const roots = testAuthority("test public root");

const ADDRESSES: Record<string, string> = {
  "files.example": "93.184.216.1",
  "cdn.example": "93.184.216.2",
  "keyed.example": "93.184.216.3",
  "other.example": "93.184.216.4",
  "internal.example": "10.0.0.5",
  "metadata.example": "169.254.169.254",
};
const resolve = async (host: string) => {
  const address = ADDRESSES[host];
  if (address === undefined) throw new Error("NXDOMAIN");
  return [address];
};
const certificates = new Map(
  Object.keys(ADDRESSES).map((host) => [host, roots.server(host)]),
);

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const answer = (body: string, headers = "", status = "200 OK") =>
  `HTTP/1.1 ${status}\r\n${headers}content-length: ${body.length}\r\n\r\n${body}`;
const redirect = (to: string) => answer("", `location: ${to}\r\n`, "302 Found");

/** What each address answers, as bytes; one that is not here is not there. */
const served = new Map<string, string | ((socket: tls.TLSSocket) => unknown)>();
/** Every request any upstream was sent, as it came. */
const received: string[] = [];
const receivedBy = (host: string) =>
  received.filter((head) => head.includes(`\r\nhost: ${host}\r\n`));

const PREPARATION = { id: randomUUID(), token: mint("egressTraceId") };
const SESSION = mint("egressTraceId");
const state = {
  allowed: new Set<string>(),
  rules: {} as Record<string, unknown[]>,
  /** Closed for the session alone, by its agent's own settings. */
  closedToSession: new Set<string>(),
  asked: [] as string[],
  told: [] as EnvironmentFile[],
  /** What the session's environment was made from, for it alone. */
  comparison: null as { files: EnvironmentFile[]; within_ms: number } | null,
  discarded: 0,
};
const lines: string[] = [];
const keep = (message: string, fields?: Record<string, unknown>) =>
  void lines.push(`${message} ${Bun.inspect(fields)}`);
const logger: ProxyLogger = {
  debug: keep,
  error: keep,
  info: keep,
  warn: keep,
};
let list: Map<string, FetchedFile>;

let authorizer: ReturnType<typeof startFakeEgressAuthorizer>;
let upstream: tls.Server;
let proxy: EgressProxyServer;
let files: EnvironmentFiles;
let began = 0;
let journal: ReturnType<typeof createRefusalJournal>;

const open = (host: string) => ({
  network: "public",
  deny: ["db.internal"],
  credential_hosts: [],
  ...(state.rules[host] && { rules: state.rules[host] }),
});

beforeAll(async () => {
  authorizer = startFakeEgressAuthorizer(({ path, body }) => {
    const asked = JSON.parse(body || "null");
    const gone = () => new Response(null, { status: 404 });
    if (path === "/leaf") {
      const leaf = egress.sign(
        asked.host,
        Buffer.from(asked.public_key, "base64"),
      );
      return Response.json({
        certificate: leaf.toString("base64"),
        not_after: new X509Certificate(leaf).validToDate.toISOString(),
      });
    }
    if (path === "/environment-files") {
      if (asked.id !== PREPARATION.id) return gone();
      state.told.push(...asked.files);
      return new Response(null, { status: 204 });
    }
    if (path === "/environment-comparisons") {
      if (asked.token !== SESSION || state.comparison === null) return gone();
      if (asked.differs !== true) return Response.json(state.comparison);
      state.discarded += 1;
      return new Response(null, { status: 204 });
    }
    if (path !== "/forward") return gone();
    const { host, token, features } = asked;
    state.asked.push(host);
    if (token === PREPARATION.token) {
      return Response.json({
        decision: "preparation",
        id: PREPARATION.id,
        opened: state.allowed.has(host),
        ...open(host),
      });
    }
    return state.allowed.has(host) &&
      !state.closedToSession.has(host) &&
      features.includes("comparing")
      ? Response.json({
          decision: "allow",
          ...open(host),
          ...(host === "keyed.example" && {
            connection: { headers: ["authorization"] },
          }),
        })
      : Response.json({ decision: "deny", reason: "not_listed" });
  });
  upstream = tls.createServer(
    {
      SNICallback: (host, done) =>
        done(null, tls.createSecureContext(certificates.get(host))),
    },
    (socket) => {
      socket.on("error", () => {});
      socket.once("data", (chunk) => {
        const head = chunk.toString("latin1");
        received.push(head);
        const host = /\r\nhost: (.+)\r\n/.exec(head)?.[1];
        const found = served.get(`${host}${head.split(" ", 2)[1]}`);
        if (typeof found === "function") found(socket);
        else {
          const text = found ?? answer("", "", "404 Not Found");
          socket.end(
            head.startsWith("HEAD ")
              ? text.slice(0, text.indexOf("\r\n\r\n") + 4)
              : text,
          );
        }
      });
    },
  );
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
});
afterAll(() => {
  upstream.close();
  authorizer.stop();
});

beforeEach(async () => {
  served.clear();
  received.length = 0;
  lines.length = 0;
  list = new Map();
  Object.assign(state, {
    allowed: new Set(["files.example"]),
    rules: {},
    closedToSession: new Set(),
    asked: [],
    told: [],
    comparison: null,
    discarded: 0,
  });
  const api = {
    authorizerUrl: authorizer.url,
    token: crypto.randomUUID(),
    logger,
  };
  const forwardAllow = createForwardAllow({
    ...api,
    resolve,
    refusalMemoryMs: 0,
    rules: {
      addressKeys,
      addressMemory,
      denyOf,
      installationHosts,
      installationRefusal,
      privateRefusal,
    },
  });
  journal = createRefusalJournal();
  files = createEnvironmentFiles({
    ...api,
    journal,
    forwardAllow,
    fetchedFiles: () => ({ generated_at: "2027-01-02T00:00:00Z", files: list }),
    sending: (target, call) =>
      upstreamExchange(
        {
          ...target,
          address: "127.0.0.1",
          port: (upstream.address() as { port: number }).port,
          tls: target.tls && { ...target.tls, ca: roots.pem },
        },
        call,
      ),
  });
  proxy = await startEgressProxy({
    logger,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve,
    undecidedHold: { ms: 0 },
    forwardAllow,
    leaves: createLeafCerts(api),
    environmentFiles: files,
    refusals: journal,
  });
  began = performance.now();
});
afterEach(() => {
  proxy.stop();
  files.stop();
});

/** A command's request, through the proxy its variables name. */
const get = (url: string, init: RequestInit = {}) =>
  fetch(url, {
    redirect: "manual",
    ...init,
    proxy: `http://${PREPARATION.token}:none@127.0.0.1:${proxy.port}`,
    tls: { ca: egress.pem },
  } as RequestInit);
const textOf = (url: string, init?: RequestInit) =>
  get(url, init)
    .then(async (response) => `${response.status} ${await response.text()}`)
    .catch(() => "cut");

/** What the API is told once the commands ended, by address. */
async function told(ranMs = 60_000) {
  const complete = await files.tell({
    id: PREPARATION.id,
    instance: randomUUID(),
    ranMs,
    taken: true,
  });
  return {
    complete:
      complete &&
      journal.of("127.0.0.1", performance.now() - began, 0).complete,
    files: Object.fromEntries(
      state.told.map(({ method, url, verdict, reason }) => [
        `${method} ${url.replace("https://", "")}`,
        reason ?? verdict,
      ]),
    ),
  };
}

const TOOL = "https://files.example/tool.tar.gz";
const AT = TOOL.replace("https://", "");

describe("a file Werft's list has", () => {
  const AT_CDN = "https://unknown.invalid/x";

  test("is given and kept by one line of the list, whoever serves it", async () => {
    state.allowed.clear();
    list.set(TOOL, { state: "listed", sha256: sha256("the tool") });
    served.set(AT, redirect("https://cdn.example/signed?key=1"));
    served.set("cdn.example/signed?key=1", answer("the tool"));
    expect(await textOf(TOOL)).toBe("200 the tool");
    expect(await told()).toEqual({
      complete: true,
      files: { [`GET ${AT}`]: "listed" },
    });
  });

  test("is not given to its end where it is not what the list says, and what was made is not kept", async () => {
    list.set(TOOL, { state: "listed", sha256: sha256("the tool") });
    served.set(AT, answer("another!"));
    expect(await textOf(TOOL)).toBe("cut");
    expect((await told()).files).toEqual({ [`GET ${AT}`]: "differs" });
  });

  test("is not asked for once it was taken off", async () => {
    list.set(TOOL, { state: "withdrawn" });
    served.set(AT, answer("the tool"));
    expect(await textOf(TOOL)).toStartWith("403 ");
    expect(received).toEqual([]);
    expect((await told()).files).toEqual({ [`GET ${AT}`]: "withdrawn" });
  });

  test.each([
    ["an address inside", "https://internal.example/x"],
    ["the cloud's own", "https://metadata.example/x"],
    ["a login", `https://${randomUUID()}@files.example/x`],
    ["nowhere", AT_CDN],
  ])("is not followed to %s", async (_, to) => {
    list.set(TOOL, { state: "listed", sha256: sha256("the tool") });
    served.set(AT, redirect(to));
    expect(await textOf(TOOL)).not.toStartWith("200 ");
    expect(received).toHaveLength(1);
    const { complete, files } = await told();
    expect(complete && files[`GET ${AT}`] === "listed").toBe(false);
  });
});

describe("[보안] what nothing says of is not given, and is named", () => {
  test.each([
    ["an address nobody allowed", "https://other.example/x", {}],
    ["a request that writes", TOOL, { method: "POST", body: "x" }],
    ["one that changes", TOOL, { method: "DELETE" }],
  ] as const)("%s", async (_, url, init) => {
    served.set(AT, answer("the tool"));
    expect(await textOf(url, init)).toStartWith("403 ");
    expect(received).toEqual([]);
    expect(Object.values((await told()).files)).toEqual(["unverified"]);
  });

  test("nor is it known that there is none, where the command logged in", async () => {
    const headers = { authorization: `Bearer ${randomUUID()}` };
    expect(await textOf(TOOL, { headers })).toBe("404 ");
    expect((await told()).files).toEqual({ [`GET ${AT}`]: "unverified" });
  });

  test("nor is what a rule of the workspace closes, or its rules do not open", async () => {
    const rule = (kind: string, path: string) => ({
      kind,
      methods: ["GET"],
      path_patterns: [path],
    });
    state.rules["files.example"] = [
      rule("allow", "^/open/"),
      rule("block", "^/open/not"),
    ];
    for (const path of ["open/a", "open/not", "else"]) {
      served.set(`files.example/${path}`, answer("x"));
    }
    const status = async (path: string) =>
      (await get(`https://files.example/${path}`)).status;
    expect(await status("open/a")).toBe(200);
    expect(await status("open/not")).toBe(403);
    expect(await status("else")).toBe(403);
    // What is blocked goes before Werft's list; what is only not opened does not.
    for (const path of ["open/not", "else"]) {
      const known = { state: "listed", sha256: sha256("x") } as const;
      list.set(`https://files.example/${path}`, known);
    }
    expect(await status("open/not")).toBe(403);
    expect(await status("else")).toBe(200);
    expect(received).toHaveLength(2);
  });

  test("where an allowed address leads is judged as it was", async () => {
    for (const [name, to] of [
      ["a", "https://other.example/x"],
      ["b", "https://internal.example/x"],
      ["c", "https://keyed.example/x"],
    ] as const) {
      served.set(`files.example/${name}`, redirect(to));
      expect(
        await textOf(`https://files.example/${name}`, { redirect: "follow" }),
      ).toStartWith("403 ");
    }
    expect(received).toHaveLength(3);
    const { files } = await told();
    for (const host of ["other", "internal", "keyed"]) {
      expect(files[`GET ${host}.example/x`]).toBe("unverified");
    }
  });
});

describe("a file of an address the workspace allows", () => {
  test("is kept to be compared, and so is that there is none", async () => {
    served.set(AT, answer("the tool"));
    expect(await textOf(TOOL)).toBe("200 the tool");
    expect(await textOf("https://files.example/none")).toBe("404 ");
    expect(await textOf(TOOL, { method: "HEAD" })).toBe("200 ");
    expect(await told()).toEqual({
      complete: true,
      files: {
        [`GET ${AT}`]: "compared",
        "GET files.example/none": "compared",
        [`HEAD ${AT}`]: "compared",
      },
    });
  });

  test("[보안] is asked for with none of what the command logs in with", async () => {
    served.set(AT, answer("the tool"));
    const secret = randomUUID();
    await textOf(TOOL, {
      headers: {
        authorization: `Bearer ${secret}`,
        cookie: `a=${secret}`,
        "x-api-key": secret,
        range: "bytes=0-1",
        "if-none-match": secret,
        "user-agent": "curl/8",
      },
    });
    await told();
    // Once for the command, and once more to see that it comes again.
    expect(received).toHaveLength(2);
    for (const head of received) {
      const names = head
        .trim()
        .split("\r\n")
        .slice(1)
        .map((line) => line.split(":", 1)[0]);
      expect(names.sort()).toEqual([
        "accept",
        "accept-encoding",
        "connection",
        "host",
        "user-agent",
      ]);
    }
    expect(JSON.stringify([state.told, lines])).not.toContain(secret);
  });

  test.each([
    ["a part of it", answer("the", "", "206 Partial Content"), "unverified"],
    ["another encoding", answer("x", "content-encoding: br\r\n"), "unverified"],
    ["no end it says", "HTTP/1.1 200 OK\r\n\r\nthe tool", "unverified"],
    ["less than it says", answer("the tool").slice(0, -2), undefined],
    ["no time for it", answer("", "", "503 Unavailable"), undefined],
    ["later", answer("", "", "429 Too Many Requests"), undefined],
  ])("is not once what came is %s", async (_, bytes, verdict) => {
    served.set(AT, bytes);
    await textOf(TOOL);
    const { complete, files } = await told();
    expect(complete).toBe(verdict !== undefined);
    expect(files[`GET ${AT}`] as string | undefined).toBe(verdict);
  });

  test("is not where it is another one each time", async () => {
    let n = 0;
    served.set(AT, (socket) => socket.end(answer(`tool ${n++}`)));
    await textOf(TOOL);
    expect(await told()).toEqual({
      complete: true,
      files: { [`GET ${AT}`]: "unverified" },
    });
  });

  test("is not where comparing takes over a quarter of the time the commands took", async () => {
    served.set(AT, answer("the tool"));
    await textOf(TOOL);
    served.set(AT, () => {});
    const began = performance.now();
    expect((await told(400)).files).toEqual({ [`GET ${AT}`]: "unverified" });
    expect(performance.now() - began).toBeLessThan(1_000);
  });

  test("is tried again where its address answers nothing as it is compared", async () => {
    served.set(AT, answer("the tool"));
    await textOf(TOOL);
    served.set(AT, (socket) => socket.destroy());
    expect((await told()).complete).toBe(false);
  });
});

describe("before a session starts from it", () => {
  /** What a preparation that asked for these leaves, as the API keeps it. */
  async function prepared(...urls: string[]) {
    for (const url of urls) await textOf(url, { redirect: "follow" });
    await told();
    state.comparison = { files: state.told, within_ms: 5_000 };
    received.length = 0;
  }
  const compared = async (token = SESSION, id = PREPARATION.id) => {
    const response = await fetch(
      `http://127.0.0.1:${proxy.port}/environment-comparison/${id}`,
      {
        method: "POST",
        headers: { "proxy-authorization": `Basic ${btoa(`${token}:none`)}` },
      },
    );
    return [response.status, state.discarded];
  };
  const SAME = [200, 0];
  const DISCARDED = [409, 1];
  const NOT_NOW = [409, 0];

  test("it is the same where the same comes again", async () => {
    served.set(AT, answer("the tool"));
    await prepared(TOOL, "https://files.example/none");
    expect(await compared()).toEqual(SAME);
  });

  test.each([
    [
      "the contents, with the same size and ETag",
      answer("the tool", 'etag: "1"\r\n'),
      answer("the t00l", 'etag: "1"\r\n'),
    ],
    [
      "its name",
      answer("x", "content-disposition: attachment; filename=a\r\n"),
      answer("x", "content-disposition: attachment; filename=b\r\n"),
    ],
    [
      "its kind",
      answer("x", "content-type: a/b\r\n"),
      answer("x", "content-type: a/c\r\n"),
    ],
    [
      "where it leads",
      redirect("https://files.example/a"),
      redirect("https://files.example/b"),
    ],
    ["that there is none", answer("", "", "404 Not Found"), answer("x")],
    ["that there is one", answer("x"), answer("", "", "404 Not Found")],
  ])("nobody starts from it where %s changed", async (_, then, now) => {
    served.set("files.example/a", answer("a"));
    served.set("files.example/b", answer("a"));
    served.set(AT, then);
    await prepared(TOOL);
    expect(await compared()).toEqual(SAME);
    served.set(AT, now);
    expect(await compared()).toEqual(DISCARDED);
  });

  test("a newly signed address is the same one", async () => {
    served.set(AT, redirect("https://files.example/a?sig=1"));
    served.set("files.example/a?sig=1", answer("a"));
    await prepared(TOOL);
    served.set(AT, redirect("https://files.example/a?sig=2"));
    served.set("files.example/a?sig=2", answer("a"));
    expect(await compared()).toEqual(SAME);
    // The old one is gone, as such an address is.
    expect(received.join()).not.toContain("sig=1");
    served.set("files.example/a?sig=2", answer("b"));
    expect(await compared()).toEqual(DISCARDED);
  });

  test("an address closed to this session keeps this session alone from it", async () => {
    served.set(AT, answer("the tool"));
    await prepared(TOOL);
    state.closedToSession.add("files.example");
    expect(await compared()).toEqual(NOT_NOW);
    expect(received).toEqual([]);
    state.closedToSession.clear();
    expect(await compared()).toEqual(SAME);
  });

  test("[보안] nothing is asked of where a key goes or an address inside, now that it leads there", async () => {
    state.allowed = new Set(["files.example", "keyed.example", "cdn.example"]);
    served.set(AT, redirect("https://cdn.example/x"));
    served.set("cdn.example/x", answer("x"));
    await prepared(TOOL);
    for (const host of ["keyed", "internal", "other"]) {
      const to = `https://${host}.example/x`;
      const [file, next] = state.told.map((one) => ({ ...one }));
      if (file === undefined || next === undefined) throw new Error("none");
      file.location = to;
      next.url = to;
      state.comparison = { files: [file, next], within_ms: 5_000 };
      served.set(AT, redirect(to));
      expect(await compared()).toEqual(NOT_NOW);
      expect(receivedBy(`${host}.example`)).toEqual([]);
    }
  });

  test("a server that fails is asked eight times at most, and the same is used once it is back", async () => {
    const urls = Array.from(
      { length: 40 },
      (_, n) => `https://files.example/${n}`,
    );
    const serve = (bytes: string) => {
      for (const url of urls) served.set(url.replace("https://", ""), bytes);
    };
    serve(answer("x"));
    await prepared(...urls);
    serve(answer("", "", "503 Unavailable"));
    expect(await compared()).toEqual(NOT_NOW);
    expect(received.length).toBeLessThanOrEqual(8);
    serve(answer("x"));
    expect(await compared()).toEqual(SAME);
  });

  test("one that says nothing is waited for as long as the API says, and no longer", async () => {
    served.set(AT, answer("the tool"));
    await prepared(TOOL);
    served.set(AT, () => {});
    state.comparison = { files: state.told, within_ms: 200 };
    const began = performance.now();
    expect(await compared()).toEqual(NOT_NOW);
    expect(performance.now() - began).toBeLessThan(1_000);
  });

  test("[보안] only the session the API gives it to is told that it is the same", async () => {
    served.set(AT, answer("the tool"));
    await prepared(TOOL);
    expect(await compared(mint("egressTraceId"))).toEqual(NOT_NOW);
    expect(received).toEqual([]);
  });

  test("[보안] what follows a `?` is in no line of this proxy's log", async () => {
    const secret = randomUUID();
    const url = `https://files.example/a?key=${secret}`;
    served.set(`files.example/a?key=${secret}`, answer("a"));
    await prepared(url);
    await compared();
    served.set(`files.example/a?key=${secret}`, (socket) => socket.destroy());
    await compared();
    await textOf(url);
    await textOf(`https://other.example/a?key=${secret}`);
    expect(lines.join("\n")).not.toContain(secret);
  });
});
