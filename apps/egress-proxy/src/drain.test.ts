import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startDrainAuthorizer,
  startHeldUpstream,
} from "@werft-ai/testkit/fakes/drain";
import { startCredentialProxy } from "./credential.ts";
import { drainThenStop } from "./drain.ts";
import { createProxyLogger } from "./logger.ts";
import { startEgressProxy } from "./proxy.ts";

const silent = createProxyLogger("error", () => undefined);
const bearer = randomBytes(12).toString("hex");
const HOST = "upstream.test";
const resolve = async (host: string) => (host === HOST ? ["127.0.0.1"] : []);

let directory: string;
let certificate: { cert: string; pair: string };
const stops: Array<() => void> = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "egress-drain-"));
  const pairPath = join(directory, "upstream.private");
  const certPath = join(directory, "upstream.crt");
  const generate = Bun.spawn(
    [
      ..."openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1".split(
        " ",
      ),
      ..."-nodes -days 1".split(" "),
      "-subj",
      `/CN=${HOST}`,
      "-addext",
      `subjectAltName=DNS:${HOST}`,
      "-keyout",
      pairPath,
      "-out",
      certPath,
    ],
    { stderr: "ignore", stdout: "ignore" },
  );
  expect(await generate.exited).toBe(0);
  certificate = {
    cert: await Bun.file(certPath).text(),
    pair: await Bun.file(pairPath).text(),
  };
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function upstream(tls = false, answer?: () => Response) {
  const server = startHeldUpstream({
    ...(tls ? { tls: { cert: certificate.cert, key: certificate.pair } } : {}),
    ...(answer ? { answer } : {}),
  });
  stops.push(server.stop);
  return server;
}

/** The credential routes in front of `up`, under a grant `ended` can end. */
function credentialProxy(upstreamPort: number) {
  const authorizer = startDrainAuthorizer(`http://${HOST}:${upstreamPort}`);
  const server = startCredentialProxy({
    authorizer: {
      url: authorizer.url,
      token: bearer,
    },
    hostname: "127.0.0.1",
    logger: silent,
    policy: {
      allow: [],
      allowPrivate: [{ host: HOST, port: upstreamPort }],
    },
    port: 0,
    resolve,
    regrantIntervalMs: 20,
  });
  stops.push(() => server.stop(), authorizer.stop);
  const call = () =>
    fetch(`http://127.0.0.1:${server.port}/provider/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": bearer },
      body: '{"model":"m"}',
    });
  return {
    server,
    call,
    end: authorizer.end,
    released: authorizer.released,
    counted: authorizer.counted,
  };
}

async function forwardProxy(upstreamPort: number) {
  const server = await startEgressProxy({
    selfAddresses: () => [],
    logger: silent,
    policy: {
      allow: [],
      allowPrivate: [{ host: HOST, port: upstreamPort }],
    },
    port: 0,
    resolve,
  });
  stops.push(() => server.stop());
  const get = (path: string, scheme: "http" | "https" = "https") =>
    fetch(`${scheme}://${HOST}:${upstreamPort}${path}`, {
      proxy: `http://127.0.0.1:${server.port}`,
      tls: { ca: certificate.cert },
    });
  return { server, get };
}

/** No forward connection, for the tests of the credential routes alone. */
const noForward = {
  drain: async () => undefined,
  open: () => 0,
  stop: () => undefined,
};

function recorder() {
  const warned: unknown[] = [];
  return {
    warned,
    logger: {
      ...silent,
      warn: (_message: string, fields?: unknown) => void warned.push(fields),
    },
  };
}

async function timed(work: Promise<unknown>): Promise<number> {
  const from = performance.now();
  await work;
  return performance.now() - from;
}

/** The answer's text, or "cut" when it ended before it was whole. */
const outcome = (text: Promise<string>) => text.catch(() => "cut");

describe("a stopping proxy", () => {
  test("lets the model call under way finish and takes no new one", async () => {
    const up = upstream();
    const proxy = credentialProxy(up.port);
    const response = await proxy.call();
    const text = outcome(response.text());
    const log = recorder();
    let stopped = false;
    const stopping = drainThenStop({
      credential: proxy.server,
      forward: noForward,
      logger: log.logger,
    }).then(() => {
      stopped = true;
    });
    await Bun.sleep(100);
    expect(stopped).toBe(false);
    expect((await proxy.call()).status).toBe(503);
    up.finish();
    await stopping;
    expect(await text).toBe("first,last");
    expect(log.warned).toEqual([]);
  });

  test("ends only once the ledger has been told of the calls that ended", async () => {
    const up = upstream(false, () => new Response("no", { status: 400 }));
    const proxy = credentialProxy(up.port);
    await (await proxy.call()).text();
    await drainThenStop({
      credential: proxy.server,
      forward: noForward,
      logger: silent,
    });
    expect(proxy.released()).toBe(1);
  });

  test("ends only once the usage of an answered call is counted", async () => {
    const up = upstream(false, () =>
      Response.json({
        type: "message",
        model: "m",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    const proxy = credentialProxy(up.port);
    await (await proxy.call()).text();
    await drainThenStop({
      credential: proxy.server,
      forward: noForward,
      logger: silent,
    });
    expect(proxy.counted()).toBe(1);
  });

  test("cuts what outlasts the cap and logs how many", async () => {
    const up = upstream();
    const proxy = credentialProxy(up.port);
    const text = outcome((await proxy.call()).text());
    const log = recorder();
    await drainThenStop({
      credential: proxy.server,
      forward: noForward,
      logger: log.logger,
      capMs: 200,
    });
    expect(await text).toBe("cut");
    expect(log.warned).toEqual([
      { credential_requests: 1, forward_connections: 0 },
    ]);
  });

  test("closes the kept connections that ask nothing, to be asked of another proxy", async () => {
    const up = upstream();
    const proxy = credentialProxy(up.port);
    const kept = connect(proxy.server.port, "127.0.0.1");
    stops.push(() => kept.destroy());
    const closed = new Promise<void>((done) =>
      kept.once("close", () => done()),
    );
    kept.on("error", () => undefined);
    kept.write("GET /healthz HTTP/1.1\r\nhost: proxy\r\n\r\n");
    await new Promise((done) => kept.once("data", done));
    const text = outcome((await proxy.call()).text());
    const stopping = drainThenStop({
      credential: proxy.server,
      forward: noForward,
      logger: silent,
    });
    await Promise.race([closed, Bun.sleep(1_000)]);
    expect(kept.destroyed).toBe(true);
    up.finish();
    await stopping;
    expect(await text).toBe("first,last");
  });

  test("gives a tunnel no grace once the calls used the whole cap", async () => {
    const never = {
      drain: () => new Promise<never>(() => undefined),
      open: () => 1,
      stop: () => undefined,
    };
    const took = await timed(
      drainThenStop({
        credential: never,
        forward: never,
        logger: silent,
        capMs: 200,
        tunnelGraceMs: 5_000,
      }),
    );
    expect(took).toBeLessThan(2_000);
  });

  test("cuts a call whose grant ends while it drains", async () => {
    const up = upstream();
    const proxy = credentialProxy(up.port);
    const text = outcome((await proxy.call()).text());
    const stopping = timed(
      drainThenStop({
        credential: proxy.server,
        forward: noForward,
        logger: silent,
      }),
    );
    await Bun.sleep(50);
    proxy.end();
    expect(await stopping).toBeLessThan(2_000);
    expect(await text).toBe("cut");
  });

  test("does not wait with nothing under way, kept connections included", async () => {
    const up = upstream();
    const proxy = credentialProxy(up.port);
    const forward = await forwardProxy(up.port);
    expect(await (await forward.get("/short", "http")).text()).toBe("short");
    expect(forward.server.open()).toBe(1);
    const took = await timed(
      drainThenStop({
        credential: proxy.server,
        forward: forward.server,
        logger: silent,
      }),
    );
    expect(took).toBeLessThan(1_000);
  });

  test("keeps a tunnel while a model call runs, then only for the grace", async () => {
    const up = upstream();
    const secure = upstream(true);
    const proxy = credentialProxy(up.port);
    const forward = await forwardProxy(secure.port);
    const call = outcome((await proxy.call()).text());
    const tunnelled = outcome((await forward.get("/stream")).text());
    const log = recorder();
    let stopped = false;
    const stopping = drainThenStop({
      credential: proxy.server,
      forward: forward.server,
      logger: log.logger,
      tunnelGraceMs: 200,
    }).then(() => {
      stopped = true;
    });
    // Past the grace, which starts only once the model call is over.
    await Bun.sleep(400);
    expect(stopped).toBe(false);
    expect(forward.server.open()).toBe(1);
    up.finish();
    await stopping;
    expect(await call).toBe("first,last");
    expect(await tunnelled).toBe("cut");
    expect(log.warned).toEqual([
      { credential_requests: 0, forward_connections: 1 },
    ]);
  });

  test("lets a tunnel that ends inside the grace finish", async () => {
    const secure = upstream(true);
    const forward = await forwardProxy(secure.port);
    const tunnelled = outcome((await forward.get("/stream")).text());
    const stopping = drainThenStop({
      credential: null,
      forward: forward.server,
      logger: silent,
      // The answered tunnel stays open, so the stop waits the grace out.
      tunnelGraceMs: 500,
    });
    secure.finish();
    expect(await tunnelled).toBe("first,last");
    await stopping;
  });

  test("keeps a reused connection whose next request is under way", async () => {
    const up = upstream();
    const forward = await forwardProxy(up.port);
    expect(await (await forward.get("/short", "http")).text()).toBe("short");
    const second = outcome((await forward.get("/stream", "http")).text());
    // One connection carried both.
    expect(forward.server.open()).toBe(1);
    const stopping = drainThenStop({
      credential: null,
      forward: forward.server,
      logger: silent,
    });
    await Bun.sleep(100);
    up.finish();
    expect(await second).toBe("first,last");
    await stopping;
  });

  test("closes a plain request's connection after its answer", async () => {
    const up = upstream();
    const forward = await forwardProxy(up.port);
    const plain = outcome((await forward.get("/stream", "http")).text());
    const stopping = timed(
      drainThenStop({
        credential: null,
        forward: forward.server,
        logger: silent,
      }),
    );
    up.finish();
    expect(await plain).toBe("first,last");
    expect(await stopping).toBeLessThan(2_000);
  });
});
