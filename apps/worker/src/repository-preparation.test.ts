import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENVIRONMENT_BUILD_ROUTES } from "@werft-ai/contracts";
import {
  createServedRepository,
  type GitHttpServer,
  runTestGit,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { workerConfigFromEnv } from "./config.ts";
import { prepareRepository } from "./repository-preparation.ts";

const NONCE = `nonce-${crypto.randomUUID()}`;
const TOKEN = `preparation-${crypto.randomUUID()}`;
const TRACE = `trace-${crypto.randomUUID()}`;
const KEY = "environments/b1/files";
const REMOTE = "https://github.com/o/app.git";

let base: string;
let proxy: Server;
let bindStatus: number;
let upstream: GitHttpServer;
let bare: string;
let commit: string;
let commands: string[];
let trust: object | undefined;
/** What the server closed: `/fetched` ends the repository for the token. */
let fetched: boolean;
let said: Array<{ path: string; credential: string | null; body: unknown }>;
let stored: Map<string, Uint8Array>;
const before = { ...process.env };

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "preparation-")));
  await Promise.all(
    ["work", "home"].map((name) => mkdir(join(base, name), { mode: 0o700 })),
  );
  bindStatus = 200;
  fetched = false;
  trust = undefined;
  said = [];
  stored = new Map();
  proxy = createServer((_, response) => {
    response.writeHead(bindStatus).end();
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  process.env.HTTP_PROXY = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  process.env.NO_PROXY = "127.0.0.1";
  upstream = await startGitHttpServer({
    authorization: `Bearer ${TOKEN}`,
    async intercept(request) {
      const { pathname } = new URL(request.url);
      const credential = request.headers.get("authorization");
      if (pathname.startsWith("/repository/") && fetched) {
        return new Response(null, { status: 403 });
      }
      if (pathname.startsWith("/object-store/")) {
        if (request.method !== "PUT") {
          return new Response(null, { status: 404 });
        }
        stored.set(pathname, await request.bytes());
        return new Response(null, { headers: { ETag: '"1"' } });
      }
      const path = pathname.slice("/internal/worker".length);
      if (!(path in ENVIRONMENT_BUILD_ROUTES)) return undefined;
      said.push({ path, credential, body: await request.json() });
      if (path === "/environment-build/fetched") fetched = true;
      if (path !== "/environment-build/claim") return Response.json({});
      return Response.json({
        token: TOKEN,
        egress_trace_id: TRACE,
        object_key: KEY,
        repository: { id: "app", url: REMOTE, branch: "main", commit },
        commands,
        env: { GREETING: "hello" },
        ...(trust && { egress_trust: trust }),
      });
    },
  });
  bare = await createServedRepository(upstream, "repository/", {
    ".gitignore": "out/\n",
    "README.md": "read by the server",
  });
  commit = (await runTestGit(["rev-parse", "main"], bare)).trim();
});
afterEach(async () => {
  for (const name of ["HTTP_PROXY", "NO_PROXY"]) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
  proxy.close();
  await upstream.stop();
  await rm(base, { recursive: true, force: true });
});

const prepare = () =>
  prepareRepository(
    workerConfigFromEnv({
      AWS_REGION: "us-east-1",
      HOME: join(base, "home"),
      S3_BUCKET: "objects",
      WORKER_BOOTSTRAP_NONCE: NONCE,
      WORKER_EGRESS_CREDENTIAL_URL: upstream.origin,
      WORKER_EXECUTION_GENERATION: "1",
      WORKER_EXECUTION_ID: "e1",
      WORKER_GATEWAY_URL: upstream.origin,
      WORKER_OBJECT_PREFIX: "environments/b1/",
      WORKER_MAX_TURN_SEC: "60",
      WORKER_PROVIDER_MAX_RETRIES: "1",
      WORKER_WORKSPACE_DIR: join(base, "work"),
    }),
    { info() {}, warn() {} },
  );
const outcome = () =>
  said.find(({ path }) => path === "/environment-build/finish")?.body as {
    log: string;
    made?: { sha256: string; size: number };
    at?: number;
    exit_code?: number | null;
  };

describe("preparing a repository", () => {
  test("runs the commands in order and keeps what they made under its own key", async () => {
    commands = ["mkdir out && echo $GREETING > out/a", "cat out/a README.md"];
    await prepare();
    expect(said.map(({ path, credential }) => [path, credential])).toEqual([
      ["/environment-build/claim", `Bearer ${NONCE}`],
      ["/environment-build/fetched", `Bearer ${TOKEN}`],
      ["/environment-build/finish", `Bearer ${TOKEN}`],
    ]);
    const { made, log } = outcome();
    expect(log).toContain("$ cat out/a README.md\nhello\nread by the server");
    const [[path, bytes]] = [...stored] as [[string, Uint8Array]];
    expect(path).toEndWith(`/${KEY}`);
    expect(made?.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  test("runs them on the commit the server named, wherever the branch is now", async () => {
    const identity = [
      "-c",
      "user.name=a",
      "-c",
      "user.email=a@example.invalid",
    ];
    const since = await runTestGit(
      [...identity, "commit-tree", "main^{tree}", "-p", "main", "-m", "since"],
      bare,
    );
    await runTestGit(["update-ref", "refs/heads/main", since.trim()], bare);
    commands = ["git rev-parse HEAD"];
    await prepare();
    expect(outcome().log).toBe(`$ git rev-parse HEAD\n${commit}`);
  });

  test("has the commands trust the authority their downloads are read under", async () => {
    const pem = "one certificate";
    trust = { certificates: [{ fingerprint: "a".repeat(64), pem }] };
    const names = [
      "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE",
      "GIT_SSL_CAINFO",
      "CURL_CA_BUNDLE",
      "REQUESTS_CA_BUNDLE",
    ];
    commands = names.map((name) => `tail -n 1 "$${name}"`);
    await prepare();
    expect(outcome().log).toBe(
      commands.map((command) => `$ ${command}\n${pem}`).join("\n"),
    );
  });

  test("gives the commands nothing to read the repository with", async () => {
    commands = [
      "env; cat .git/config; cat $HOME/.gitconfig 2>/dev/null; mkdir out; env > out/settings; cp .git/config out/config",
      'git fetch origin 2>&1 && echo "fetched again" || echo "refused"',
    ];
    await prepare();
    const { log, made } = outcome();
    expect(log).toContain("\nrefused");
    expect(log).not.toContain("\nfetched again");
    expect(made).toBeDefined();
    const files = ["out/settings", "out/config", ".git/config"];
    const left = await Promise.all(
      files.map((name) => readFile(join(base, "work", name), "utf8")),
    );
    for (const text of [log, ...left]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(NONCE);
    }
    expect(log).not.toContain(TRACE);
  });

  test("keeps nothing of a command that failed, and says which it was", async () => {
    commands = ["true", "mkdir out; echo broken >&2; exit 3", "touch third"];
    await prepare();
    expect(outcome()).toMatchObject({ at: 2, exit_code: 3 });
    expect(outcome().made).toBeUndefined();
    expect(outcome().log).toContain("broken\nExited with 3");
    expect(outcome().log).not.toContain("third");
    expect(stored.size).toBe(0);
  });

  test("runs nothing where nobody could tell what was refused", async () => {
    commands = ["true"];
    bindStatus = 403;
    await expect(prepare()).rejects.toThrow("Not bound");
    expect(said.map(({ path }) => path)).toEqual(["/environment-build/claim"]);
  });
});
