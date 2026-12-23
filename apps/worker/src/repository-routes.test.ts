import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import { gitEnvironment } from "@werft-ai/runtime-core";
import {
  createServedRepository,
  serveGitHttp,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { CredentialRelay } from "./credential-relay.ts";
import {
  goPrivateModules,
  REPOSITORY_ROUTES_FILE,
  repositoryRoutesConfig,
  writeRepositoryRoutes,
} from "./repository-routes.ts";

const ROUTE = "http://egress-proxy:3129";
const TOKEN = "wer_repository_routes_fixture";
const access = { kind: "egress_token" as const, token: TOKEN };

const workspace: WorkspaceDescriptor = {
  repository: {
    id: "app",
    url: "https://github.com/o/app.git",
    branch: "main",
    access,
  },
  additional_repositories: [
    { id: "docs", url: "https://github.com/o/docs", branch: "main", access },
    {
      id: "lab",
      url: "http://fake-git:3000/o/lab.git",
      branch: "main",
      access,
    },
    // An id ending in `.git` is routed like any other.
    {
      id: "v1.git",
      url: "https://github.com/o/v1.git",
      branch: "main",
      access,
    },
    // Left out: one the route cannot name, no route token, not http(s).
    {
      id: "a b",
      url: "https://github.com/o/space.git",
      branch: "main",
      access,
    },
    { id: "plain", url: "https://github.com/o/plain.git", branch: "main" },
    { id: "ssh", url: "git@github.com:o/ssh.git", branch: "main", access },
  ],
};

describe("repositoryRoutesConfig", () => {
  test("maps each routed repository's .git and bare URL without credentials", () => {
    expect(repositoryRoutesConfig(ROUTE, workspace)).toBe(
      [
        '[url "http://egress-proxy:3129/repository/app/.git"]',
        '\tinsteadOf = "https://github.com/o/app.git"',
        '[url "http://egress-proxy:3129/repository/app/.git/"]',
        '\tinsteadOf = "https://github.com/o/app"',
        '\tinsteadOf = "https://github.com/o/app/"',
        '[url "http://egress-proxy:3129/repository/docs/.git"]',
        '\tinsteadOf = "https://github.com/o/docs.git"',
        '[url "http://egress-proxy:3129/repository/docs/.git/"]',
        '\tinsteadOf = "https://github.com/o/docs"',
        '\tinsteadOf = "https://github.com/o/docs/"',
        '[url "http://egress-proxy:3129/repository/lab/.git"]',
        '\tinsteadOf = "http://fake-git:3000/o/lab.git"',
        '[url "http://egress-proxy:3129/repository/lab/.git/"]',
        '\tinsteadOf = "http://fake-git:3000/o/lab"',
        '\tinsteadOf = "http://fake-git:3000/o/lab/"',
        '[url "http://egress-proxy:3129/repository/v1.git/.git"]',
        '\tinsteadOf = "https://github.com/o/v1.git"',
        '[url "http://egress-proxy:3129/repository/v1.git/.git/"]',
        '\tinsteadOf = "https://github.com/o/v1"',
        '\tinsteadOf = "https://github.com/o/v1/"',
        "",
      ].join("\n"),
    );
  });

  test("nothing to route is no configuration", () => {
    expect(repositoryRoutesConfig(ROUTE, { repository: null })).toBeNull();
  });
});

describe("goPrivateModules", () => {
  test("names the routed github.com repositories as module paths", () => {
    expect(goPrivateModules(workspace)).toEqual([
      "github.com/o/app",
      "github.com/o/docs",
      "github.com/o/v1",
    ]);
  });
});

describe("writeRepositoryRoutes", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "repository-routes-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("replaces old git configuration without storing its token", async () => {
    const path = join(home, REPOSITORY_ROUTES_FILE);
    await mkdir(join(home, ".config/git"), { recursive: true });
    await writeFile(
      path,
      `[http]\nextraHeader = Authorization: Bearer ${TOKEN}\n`,
    );
    expect(await writeRepositoryRoutes(home, ROUTE, workspace)).toBe(true);
    expect(await readFile(path, "utf8")).not.toContain(TOKEN);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("a claim with no repository token leaves no routes behind", async () => {
    await writeRepositoryRoutes(home, ROUTE, workspace);
    const written = await writeRepositoryRoutes(home, ROUTE, {
      repository: {
        id: "app",
        url: "https://github.com/o/app.git",
        branch: "main",
      },
      additional_repositories: [
        { id: "docs", url: "https://github.com/o/docs", branch: "main" },
      ],
    });
    expect(written).toBe(false);
    expect(await Bun.file(join(home, REPOSITORY_ROUTES_FILE)).exists()).toBe(
      false,
    );
  });

  test("a session with no repository of its own routes what it attached", async () => {
    await writeRepositoryRoutes(home, ROUTE, {
      repository: null,
      additional_repositories: workspace.additional_repositories ?? [],
    });
    const written = await readFile(join(home, REPOSITORY_ROUTES_FILE), "utf8");
    expect(written).toContain('insteadOf = "https://github.com/o/docs"');
    expect(written).not.toContain("o/app");
    expect(written).not.toContain(TOKEN);
  });

  describe("with the git on this machine", () => {
    type Asked = { path: string; authorization: string | null };
    let asked: Asked[];
    let server: ReturnType<typeof Bun.serve>;
    let relay: CredentialRelay;
    let origin: string;

    beforeEach(async () => {
      asked = [];
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const url = new URL(request.url);
          asked.push({
            path: `${url.pathname}${url.search}`,
            authorization: request.headers.get("authorization"),
          });
          return new Response("no such credential route\n", { status: 404 });
        },
      });
      relay = new CredentialRelay(server.url.origin);
      origin = relay.originFor(TOKEN);
      await writeRepositoryRoutes(home, origin, workspace);
    });
    afterEach(() => {
      relay.stop();
      void server.stop(true);
    });

    async function git(...args: string[]): Promise<number> {
      const run = Bun.spawn(["git", ...args], {
        cwd: home,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: home,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        stdout: "ignore",
        stderr: "ignore",
      });
      return run.exited;
    }

    test("the relay never adds repository authorization outside the repository route", async () => {
      expect((await fetch(`${origin}/provider`)).status).toBe(404);
      expect(asked).toEqual([]);
    });

    test("a fetch by either URL reaches its id's route with the token", async () => {
      expect(await git("ls-remote", "https://github.com/o/docs")).not.toBe(0);
      expect(await git("ls-remote", "https://github.com/o/app.git")).not.toBe(
        0,
      );
      expect(await git("ls-remote", "https://github.com/o/app/")).not.toBe(0);
      expect(asked).toEqual([
        {
          path: "/repository/docs/.git/info/refs?service=git-upload-pack",
          authorization: `Bearer ${TOKEN}`,
        },
        {
          path: "/repository/app/.git/info/refs?service=git-upload-pack",
          authorization: `Bearer ${TOKEN}`,
        },
        {
          path: "/repository/app/.git/info/refs?service=git-upload-pack",
          authorization: `Bearer ${TOKEN}`,
        },
      ]);
    });

    test("the session's own `git config --global` stays out of the routes", async () => {
      const routes = await readFile(join(home, REPOSITORY_ROUTES_FILE), "utf8");
      expect(await git("config", "--global", "user.name", "Session")).toBe(0);
      expect(await readFile(join(home, ".gitconfig"), "utf8")).toContain(
        "Session",
      );
      expect(await readFile(join(home, REPOSITORY_ROUTES_FILE), "utf8")).toBe(
        routes,
      );
    });

    test("a push asks for receive-pack, which the route does not have", async () => {
      expect(await git("init", "--quiet", "local")).toBe(0);
      expect(
        await git(
          "-C",
          "local",
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t.invalid",
          "commit",
          "--quiet",
          "--allow-empty",
          "-m",
          "x",
        ),
      ).toBe(0);
      expect(
        await git(
          "-C",
          "local",
          "push",
          "https://github.com/o/app.git",
          "HEAD:refs/heads/x",
        ),
      ).not.toBe(0);
      expect(asked.map(({ path }) => path)).toEqual([
        "/repository/app/.git/info/refs?service=git-receive-pack",
      ]);
    });

    test("a URL that only starts like a routed one names no id", async () => {
      await git("ls-remote", "https://github.com/o/docs-x.git");
      expect(asked.map(({ path }) => path)).toEqual([
        "/repository/docs/.git/-x.git/info/refs?service=git-upload-pack",
      ]);
    });
  });
});

test("Git clones and fetches through the relay without a token in the tool environment, engine environ, or Git config", async () => {
  const home = await mkdtemp(join(tmpdir(), "repository-relay-tool-"));
  const upstream = await startGitHttpServer({
    authorization: `Bearer ${TOKEN}`,
  });
  const relay = new CredentialRelay(upstream.origin);
  try {
    await createServedRepository(upstream, "repository/app/", {
      "README.md": "fixture\n",
    });
    await writeRepositoryRoutes(home, relay.originFor(TOKEN), workspace);
    const tool = `
      const hasToken = (text) => /wer_repository_routes_fixture/.test(text);
      const config = Bun.spawnSync(["git", "config", "--list"]);
      const engineEnv = process.platform === "linux"
        ? await Bun.file(\`/proc/\${process.ppid}/environ\`).text() : null;
      const clone = Bun.spawnSync(["git", "clone", "https://github.com/o/app.git", "checkout"]);
      const fetch = Bun.spawnSync(["git", "-C", "checkout", "fetch", "origin"]);
      const push = Bun.spawnSync(["git", "-C", "checkout", "push", "origin", "HEAD:refs/heads/tool-write"]);
      console.log(JSON.stringify({
        toolToken: hasToken(JSON.stringify(process.env)),
        engineToken: engineEnv === null ? null : hasToken(engineEnv),
        gitConfigToken: hasToken(config.stdout.toString()),
        clone: clone.exitCode,
        fetch: fetch.exitCode,
        pushRefused: push.exitCode !== 0,
      }));
    `;
    const engine = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const tool = Bun.spawn([process.execPath, "-e", ${JSON.stringify(tool)}], {
        stdout: "inherit", stderr: "inherit"
      }); process.exit(await tool.exited);`,
      ],
      {
        cwd: home,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: home,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          ...gitEnvironment([{ key: "user.name", value: "Worker" }]),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const output = await new Response(engine.stdout).json();
    expect(await engine.exited).toBe(0);
    expect(output).toEqual({
      toolToken: false,
      engineToken: process.platform === "linux" ? false : null,
      gitConfigToken: false,
      clone: 0,
      fetch: 0,
      pushRefused: true,
    });
    expect(
      upstream.requests.every(
        ({ authorization }) => authorization === `Bearer ${TOKEN}`,
      ),
    ).toBe(true);
  } finally {
    relay.stop();
    await upstream.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("clone and fetch forward large compressed Git requests with their length", async () => {
  const root = await mkdtemp(join(tmpdir(), "repository-relay-large-"));
  const gzipBodies: number[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("content-encoding") === "gzip") {
        const wire = new Uint8Array(await request.clone().arrayBuffer());
        if (Number(request.headers.get("content-length")) === wire.length) {
          gzipBodies.push(Bun.gunzipSync(wire).length);
        }
      }
      return serveGitHttp(root, request, new URL(request.url));
    },
  });
  const relay = new CredentialRelay(upstream.url.origin);
  const git = async (cwd: string, ...args: string[]) => {
    const child = Bun.spawn(
      [
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "protocol.version=2",
        ...args,
      ],
      { cwd, stdout: "pipe", stderr: "pipe" },
    );
    const [output, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(error);
    return output.trim();
  };
  try {
    const bare = await createServedRepository({ root }, "repository/app/", {
      "README.md": "fixture\n",
    });
    const tree = await git(bare, "rev-parse", "HEAD^{tree}");
    const base = await git(bare, "rev-parse", "HEAD");
    for (let i = 0; i < 40; i++) {
      const ref = await git(
        bare,
        "commit-tree",
        tree,
        "-p",
        base,
        "-m",
        `branch ${i}`,
      );
      await git(bare, "update-ref", `refs/heads/branch-${i}`, ref);
    }
    const origin = relay.originFor(TOKEN);
    await git(root, "clone", `${origin}/repository/app/.git`, "checkout");
    expect(gzipBodies.some((size) => size > 1024)).toBe(true);
    gzipBodies.length = 0;
    const checkout = join(root, "checkout");
    for (let i = 0; i < 40; i++) {
      await git(checkout, "commit", "--allow-empty", "-qm", `local ${i}`);
    }
    const remote = await git(
      bare,
      "commit-tree",
      tree,
      "-p",
      base,
      "-m",
      "remote",
    );
    await git(bare, "update-ref", "refs/heads/main", remote);
    for (let i = 0; i < 40; i++) {
      const ref = await git(
        bare,
        "commit-tree",
        tree,
        "-p",
        remote,
        "-m",
        `updated branch ${i}`,
      );
      await git(bare, "update-ref", `refs/heads/branch-${i}`, ref);
    }
    await git(checkout, "fetch", "--negotiation-tip=HEAD", "origin");
    expect(await git(checkout, "rev-parse", "origin/main")).toBe(remote);
    expect(gzipBodies.some((size) => size > 1024)).toBe(true);
  } finally {
    relay.stop();
    void upstream.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

test("LFS download URLs point to the bound relay rather than a tool-supplied Host", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return Response.json(
        {
          authorization: request.headers.get("authorization"),
          cookie: request.headers.get("cookie"),
          range: request.headers.get("range"),
          download: new URL(
            "/repository/app/.git/info/lfs/objects/object",
            request.url,
          ).href,
        },
        {
          headers: {
            "set-cookie": "upstream=fixture",
            "retry-after": "1",
            "content-range": "bytes 1-9/10",
            "accept-ranges": "bytes",
          },
        },
      );
    },
  });
  const relay = new CredentialRelay(upstream.url.origin);
  try {
    const origin = relay.originFor(TOKEN);
    const response = await fetch(
      `${origin}/repository/app/.git/info/lfs/objects/batch`,
      {
        method: "POST",
        headers: {
          host: "wrong-host.invalid",
          authorization: "Bearer tool-fixture",
          cookie: "tool=fixture",
          range: "bytes=1-",
        },
      },
    );
    expect(await response.json()).toEqual({
      authorization: `Bearer ${TOKEN}`,
      cookie: null,
      range: "bytes=1-",
      download: `${origin}/repository/app/.git/info/lfs/objects/object`,
    });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("retry-after")).toBe("1");
    expect(response.headers.get("content-range")).toBe("bytes 1-9/10");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
  } finally {
    relay.stop();
    void upstream.stop(true);
  }
});

test("the repository relay refuses redirects and cannot be reopened after shutdown", async () => {
  let redirected = false;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (new URL(request.url).pathname === "/redirected") {
        redirected = true;
        return new Response("unexpected");
      }
      return Response.redirect(new URL("/redirected", server.url));
    },
  });
  const relay = new CredentialRelay(upstream.url.origin);
  try {
    const origin = relay.originFor(TOKEN);
    expect(new URL(origin).hostname).toBe("127.0.0.1");
    expect(
      (
        await fetch(
          `${origin}/repository/app/.git/info/refs?service=git-upload-pack`,
        )
      ).status,
    ).toBe(502);
    expect(redirected).toBe(false);
    expect((await fetch(`${origin}/repository-other`)).status).toBe(404);
    relay.stop();
    await expect(fetch(`${origin}/repository`)).rejects.toThrow();
    expect(() => relay.originFor(TOKEN)).toThrow("relay has stopped");
  } finally {
    relay.stop();
    void upstream.stop(true);
  }
});
