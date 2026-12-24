import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ClaudeSdkRuntime } from "@werft-ai/runtime-claude";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import { startModelCallFakes } from "@werft-ai/testkit/fakes/model-calls";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { startCredentialProxy } from "../apps/egress-proxy/src/credential.ts";
import {
  createProxyLogger,
  type ProxyLogger,
} from "../apps/egress-proxy/src/logger.ts";
import { createModelCallReporter } from "../apps/egress-proxy/src/model-call-report.ts";
import {
  type EgressProxyServer,
  startEgressProxy,
} from "../apps/egress-proxy/src/proxy.ts";

/**
 * The worker container learns its only route off the worker network through
 * `HTTP_PROXY`/`HTTPS_PROXY`, but the engine is a child process
 * with an environment the adapter builds from scratch. This runs the actual
 * SDK child against the actual egress proxy, in-process, with the proxy as
 * the only allowlisted path to a local fake Messages API — the topology the
 * container will have, minus the container.
 *
 * Two shapes, because the proxy has two code paths: absolute-form HTTP for a
 * plaintext endpoint, and `CONNECT` for the TLS endpoint production uses.
 */

const HOST_VARIABLES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

type Seen = { host: string; method: string; port: number };

let isolated: IsolatedWorkspace | undefined;
let proxy: EgressProxyServer | undefined;
let server: FakeAnthropicServer | undefined;
let hostEnv: NodeJS.ProcessEnv | undefined;

afterEach(async () => {
  if (hostEnv !== undefined) process.env = hostEnv;
  hostEnv = undefined;
  proxy?.stop();
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  proxy = undefined;
  server = undefined;
});

describe("SDK child process behind the egress proxy", () => {
  test("reaches a plaintext Messages endpoint as an absolute-form request", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-245-" });
    server = startFakeAnthropicServer(textReply("through the proxy"));
    const { allowed, denied } = await startProxyFor(server);

    await runOneTurn(isolated, server);

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.headers["x-api-key"]).toBe("placeholder-local");
    expect(denied).toEqual([]);
    expect(allowed).toEqual([endpointOf(server, "forward")]);
  }, 30_000);

  test("tunnels to a TLS Messages endpoint with CONNECT", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-245-" });
    const certificate = await selfSignedCertificate(isolated.root);
    server = startFakeAnthropicServer(textReply("through the tunnel"), {
      tls: certificate,
    });
    const { allowed, denied } = await startProxyFor(server);

    // The bundle is named on the config. The host's own trust settings are
    // left pointing at nothing useful to prove they are not what got through.
    process.env.NODE_EXTRA_CA_CERTS = "/nonexistent/host-ca.pem";
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
    await runOneTurn(isolated, server, { trustedCaBundle: certificate.path });

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.headers["x-api-key"]).toBe("placeholder-local");
    expect(denied).toEqual([]);
    // Every CONNECT the child opened went to the endpoint; without the
    // forwarded variables the child dials it directly and this stays empty.
    expect(allowed.length).toBeGreaterThan(0);
    expect(new Set(allowed.map((seen) => JSON.stringify(seen)))).toEqual(
      new Set([JSON.stringify(endpointOf(server, "connect"))]),
    );
  }, 30_000);

  test("a tool's event carries the message number the call that asked for it is recorded with", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "model-calls-" });
    server = startFakeAnthropicServer([
      toolReply("Read", { file_path: "a" }),
      textReply("done"),
    ]);
    const upstreamHost = "upstream.test";
    const fakes = startModelCallFakes({
      answers: [],
      credential: crypto.randomUUID(),
      grant: { session_id: "sess-1", attempt_id: "att-1" },
      upstreamHost,
      upstreamPort: Number(new URL(server.url).port),
    });
    const authorizer = { url: fakes.url, token: crypto.randomUUID() };
    const logger = createProxyLogger("error", () => undefined);
    const reporter = createModelCallReporter({
      authorizerUrl: authorizer.url,
      token: authorizer.token,
      logger,
    });
    const routes = startCredentialProxy({
      authorizer,
      hostname: "127.0.0.1",
      logger,
      policy: {
        allow: [],
        allowPrivate: [{ host: upstreamHost, port: fakes.port }],
      },
      port: 0,
      reportModelCall: reporter,
      resolve: async () => ["127.0.0.1"],
    });
    try {
      const said = await runOneTurn(isolated, {
        url: `http://127.0.0.1:${routes.port}/provider`,
      });
      await reporter.settled();
      expect(said).toEqual([expect.stringMatching(/^msg_/)]);
      expect(fakes.calls.map((call) => call.provider_message_id)).toEqual([
        ...said,
        expect.stringMatching(/^msg_/),
      ]);
      expect(fakes.calls[1]?.provider_message_id).not.toBe(said[0]);
    } finally {
      routes.stop();
      reporter.stop();
      fakes.stop();
    }
  }, 30_000);
});

async function startProxyFor(
  endpoint: FakeAnthropicServer,
): Promise<{ allowed: Seen[]; denied: string[] }> {
  const target = new URL(endpoint.url);
  const allowed: Seen[] = [];
  const denied: string[] = [];
  const logger: ProxyLogger = {
    debug() {},
    error() {},
    info(message, fields) {
      if (message !== "Egress allowed") return;
      allowed.push({
        host: String(fields?.host),
        method: String(fields?.method),
        port: Number(fields?.port),
      });
    },
    warn(message, fields) {
      denied.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
  };
  proxy = await startEgressProxy({
    hostname: "127.0.0.1",
    logger,
    // The endpoint is on loopback, which a proxy holds as its own.
    selfAddresses: () => [],
    policy: {
      allow: [],
      allowPrivate: [{ host: target.hostname, port: Number(target.port) }],
    },
    port: 0,
  });
  // Exactly what the local-docker backend hands the worker, except that its
  // loopback exemption would let this test's endpoint bypass the proxy.
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  const values: Record<string, string> = {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    NO_PROXY: "egress-proxy.invalid",
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    no_proxy: "egress-proxy.invalid",
  };
  // On a copy, which the engine's environment is built from: from Bun 1.3.12
  // a proxy variable written to the real process.env also steers every later
  // request of this test process, and deleting it does not take that back.
  hostEnv = process.env;
  const env: NodeJS.ProcessEnv = { ...hostEnv };
  for (const name of HOST_VARIABLES) {
    const value = values[name];
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  process.env = env;
  return { allowed, denied };
}

/** The `message.id`s of the turn's tool calls, as its events are stored with them. */
async function runOneTurn(
  workspace: IsolatedWorkspace,
  endpoint: Pick<FakeAnthropicServer, "url">,
  extra: { trustedCaBundle?: string } = {},
): Promise<unknown[]> {
  const { home } = workspace;
  const runtime = new ClaudeSdkRuntime({
    endpoints: [endpoint.url],
    models: ["claude-sonnet-4-5"],
  });
  const run = runtime.start(
    {
      claudeConfigDir: home,
      correlationId: "94s-245-proxy",
      cwd: workspace.workspace,
      home,
      maxTurns: 2,
      mode: "new",
      model: "claude-sonnet-4-5",
      profile: {
        kind: "anthropic",
        endpoint: endpoint.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: ["project"],
      tools: [],
      ...extra,
    },
    {
      onPermission: async () => ({
        behavior: "deny",
        message: "No tools expected",
      }),
    },
  );
  run.send({ message: "hello through the proxy", uuid: crypto.randomUUID() });
  run.finishInput();
  let results = 0;
  const messageIds: unknown[] = [];
  for await (const frame of run) {
    if (frame.envelope.message.type === "result") results += 1;
    for (const { event, data } of frame.events) {
      if (event !== "tool_use") continue;
      messageIds.push((data as { message?: { id?: unknown } }).message?.id);
    }
  }
  expect(results).toBe(1);
  return messageIds;
}

function endpointOf(endpoint: FakeAnthropicServer, method: string): Seen {
  const target = new URL(endpoint.url);
  return { host: target.hostname, method, port: Number(target.port) };
}

/** A throwaway loopback certificate; the engine trusts it via `trustedCaBundle`. */
async function selfSignedCertificate(
  directory: string,
): Promise<{ cert: string; key: string; path: string }> {
  const certPath = join(directory, "fake-anthropic.crt");
  const keyPath = join(directory, "fake-anthropic.key");
  const generate = Bun.spawn(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ],
    { stderr: "pipe", stdout: "ignore" },
  );
  if ((await generate.exited) !== 0) {
    throw new Error(
      `openssl could not mint a test certificate:\n${await new Response(generate.stderr).text()}`,
    );
  }
  return {
    cert: await Bun.file(certPath).text(),
    key: await Bun.file(keyPath).text(),
    path: certPath,
  };
}
