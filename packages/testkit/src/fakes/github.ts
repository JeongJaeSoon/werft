import {
  createPublicKey,
  type KeyObject,
  randomBytes,
  verify,
} from "node:crypto";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitBundleFixture } from "../git-bundle.ts";
import {
  commitAll,
  createServedRepository,
  runTestGit,
  seedServedBranch,
  serveGitHttp,
} from "../git-http.ts";

/** One `POST /app/installations/:id/access_tokens` as the fake read it. */
export type FakeGitHubTokenRequest = {
  at: string;
  installationId: number;
  /** The request body as sent: `repositories`, `permissions`. */
  body: unknown;
  /** The verified JWT's claims; absent when it did not verify. */
  jwt?: { iss: string; iat: number; exp: number };
  status: number;
};

/** One git request, with which issued token (by number, not value) it carried. */
export type FakeGitHubGitRequest = {
  at: string;
  method: string;
  path: string;
  /** True for a push (receive-pack), whether or not it was taken. */
  push: boolean;
  /** 1-based index of the issued token it carried, or null. */
  token: number | null;
  status: number;
};

/** One REST call other than a token issue, with the body a write sent. */
export type FakeGitHubApiRequest = {
  at: string;
  method: string;
  path: string;
  /** 1-based index of the issued token it carried, or null. */
  token: number | null;
  /** The JSON body of a POST or PATCH, as received. */
  body?: unknown;
  status: number;
  /** A GraphQL answer's bytes, as sent. */
  responseBytes?: number;
};

export type FakeGitHubPullRequest = {
  number: number;
  head: string;
  /** The commit the head branch points at; a fixed placeholder when unset. */
  head_sha?: string;
  base: string;
  title: string;
  body: string;
  state: "open" | "closed";
  created_at: string;
  merged_at: string | null;
  closed_at: string | null;
  /** The pending squash merge's uuid (`merge-async`), once one was asked for. */
  merge_uuid?: string;
  /** The App whose installation token opened it. */
  author_app_id: number;
  /** The login it names as who opened it; the App's own when unset. */
  user_login?: string;
  html_url: string;
  /** Each file's `status` in its files list; one modified file when unset. */
  file_statuses?: string[];
};

export type FakeGitHubComment = {
  id: number;
  body: string;
  html_url: string;
  user: { id: number; login: string };
  /** Set on a comment written with the App's installation token. */
  performed_via_github_app: { id: number } | null;
};

/** A pull request review, with the App whose token submitted it. */
export type FakeGitHubReview = {
  id: number;
  pull_number: number;
  commit_id: string;
  event: string;
  body: string | null;
  app_id: number;
};

/** A workflow run: dispatched through the API, or added as if by a push. */
export type FakeGitHubWorkflowRun = {
  id: number;
  path: string;
  head_branch: string;
  event: string;
  status: "queued" | "completed";
  conclusion: "success" | "failure" | null;
  html_url: string;
  /** The dispatch's inputs, as received. */
  inputs: Record<string, unknown> | null;
  reruns: Array<{ failedOnly: boolean }>;
};

export type FakeGitHubPermissions = Record<string, "read" | "write">;

export type FakeGitHub = {
  /** `http://<host>:<port>`: both the API base and the git origin. */
  readonly origin: string;
  readonly port: number;
  readonly tokenRequests: FakeGitHubTokenRequest[];
  readonly gitRequests: FakeGitHubGitRequest[];
  readonly apiRequests: FakeGitHubApiRequest[];
  /** While on, the token endpoint answers 500. */
  failTokens(on: boolean): void;
  /**
   * What the installation grants (and `GET /app` reports). A token asking
   * for more answers 422, as GitHub does. Unset grants whatever is asked.
   */
  setPermissions(permissions: FakeGitHubPermissions | undefined): void;
  /** Until unset, a token holds these too, asked for or not. */
  widenTokens(permissions: FakeGitHubPermissions | undefined): void;
  /** While on, a workflow dispatch answers 422 with its inputs echoed. */
  failDispatches(on: boolean): void;
  /** A run GitHub started without the API (a push); returns its id. */
  addWorkflowRun(
    owner: string,
    name: string,
    run: { path: string; head_branch: string; event?: string },
  ): number;
  workflowRuns(owner: string, name: string): FakeGitHubWorkflowRun[];
  /** A bare repository served at `/<owner>/<name>.git` with one commit. */
  createRepository(
    owner: string,
    name: string,
    files: Record<string, string>,
    /** `ownerId`: the owning account's id; unset, one per owner login. */
    options?: {
      branch?: string;
      private?: boolean;
      ownerId?: number;
      /** Private to its enterprise: `private: true`, `visibility: "internal"`. */
      internal?: boolean;
      /** The SPDX id GitHub names as its license; unset, none. */
      license?: string;
      /** The first commit's date; unset, now. */
      commitDate?: string;
    },
  ): Promise<number>;
  /** Makes a served repository private or public, as its owner can. */
  setPrivate(owner: string, name: string, on: boolean): void;
  /** Makes a served repository internal: not public, and not plain private. */
  setInternal(owner: string, name: string): void;
  /** While on, a recursive tree listing is cut short and says `truncated`. */
  truncateTrees(on: boolean): void;
  /** While on, GraphQL answers a text blob of 2+ bytes cut to its first one. */
  truncateBlobs(on: boolean): void;
  /** Points `branch` at a bundle's commit (`seedServedBranch`). */
  seedBranch(
    owner: string,
    name: string,
    branch: string,
    bundle: GitBundleFixture,
  ): Promise<void>;
  /** Every branch and tag of a served repository, ref → commit. */
  refs(owner: string, name: string): Promise<Record<string, string>>;
  /**
   * Points `branch` at a new commit with no parent, so that nothing pushed
   * from the repository's own history fast-forwards it. Returns the commit.
   */
  writeUnrelatedCommit(
    owner: string,
    name: string,
    branch: string,
  ): Promise<string>;
  /**
   * The next `count` REST calls (not token issues) answer a rate limit:
   * `secondary` is a 403 with `retry-after`, `primary` a 429 with
   * `x-ratelimit-remaining: 0` and `x-ratelimit-reset` (GraphQL: a 200
   * with a RATE_LIMITED error). `unheaded` is `primary` with no
   * `x-ratelimit-*` or `retry-after` header at all. With `path`, only calls
   * whose `/{rest}?{query}` under the repository, or `/graphql`, matches.
   */
  rateLimitNext(
    count: number,
    limit: "primary" | "secondary" | "unheaded",
    retryAfterSeconds?: number,
    path?: RegExp,
  ): void;
  pullRequests(owner: string, name: string): FakeGitHubPullRequest[];
  /** Merges, closes or reopens a pull request as a person on GitHub would. */
  setPullRequestState(
    owner: string,
    name: string,
    number: number,
    state: "open" | "closed" | "merged",
  ): void;
  /**
   * What every REST answer says in `x-ratelimit-*` from now on; unset
   * sends none. `reset` is in epoch seconds.
   */
  setRateLimit(
    headers: { limit: number; remaining: number; reset: number } | undefined,
  ): void;
  /**
   * The next `count` REST calls (not token issues) answer `status`; with
   * `path`, only those whose `/{rest}?{query}` under the repository matches.
   */
  failNext(count: number, status: number, path?: RegExp): void;
  /**
   * The next REST call whose path under the repository matches (`""` for
   * the repository itself) answers `body` (200; `/graphql`, `status`) in
   * place of its own answer.
   */
  answerNext(path: RegExp, body: unknown, status?: number): void;
  /**
   * REST calls whose `/repos/{owner}/{name}/…` path matches wait, unanswered,
   * until `release`; `waiting` counts the ones that arrived.
   */
  holdRest(path: RegExp): { waiting(): number; release(): void };
  /** Until unset, every call signed with App `appId`'s JWT answers `status`. */
  failApp(appId: number, status: number | undefined): void;
  /** While on, `GET /app/installations` lists every installation suspended. */
  suspendInstallations(on: boolean): void;
  /**
   * The first App's installation from now on: another `id` is the App
   * installed again; `installedOn` the repositories it covers, as the
   * option (unset: every served repository).
   */
  setInstallation(change: {
    id?: number;
    installedOn?: string[] | undefined;
  }): void;
  /** What every installation says as its `created_at` from now on. */
  setInstallationCreatedAt(at: Date): void;
  /** Another private key GitHub takes for the first App, as a new key is. */
  addAppKey(publicKey: string): void;
  /** `GET /user` with this PAT (`token <pat>`) names this user id. */
  addUser(pat: string, id: number): void;
  /** While on, `GET /user` answers 500. */
  failUser(on: boolean): void;
  comments(owner: string, name: string, number: number): FakeGitHubComment[];
  reviews(owner: string, name: string, pullNumber: number): FakeGitHubReview[];
  /** A comment by a person, not the App, on a pull request. */
  addComment(
    owner: string,
    name: string,
    number: number,
    body: string,
  ): FakeGitHubComment;
  /**
   * Adds one commit on top of `branch`, which must exist, keeping its tree.
   * Returns the commit.
   */
  appendCommit(owner: string, name: string, branch: string): Promise<string>;
  /**
   * Commits on top of `branch`, which must exist: each path gets its text,
   * becomes a symlink to `symlink`, or is removed when null. Returns the
   * commit.
   */
  writeFiles(
    owner: string,
    name: string,
    branch: string,
    files: Record<string, string | null | { symlink: string }>,
  ): Promise<string>;
  /** Points a full ref (`refs/tags/v1`) at a commit, or deletes it on null. */
  setRef(
    owner: string,
    name: string,
    ref: string,
    commit: string | null,
  ): Promise<void>;
  /**
   * What the repository's settings and rules say of merging: the methods it
   * allows (all three until set), and GitHub's words for refusing every merge.
   */
  setMerging(
    owner: string,
    name: string,
    merging: { methods?: MergeMethod[]; refusal?: string | null },
  ): void;
  /**
   * The check runs GitHub has for a commit from now on; none until set. The
   * repository has one workflow that is on from the first call.
   */
  setCheckRuns(
    owner: string,
    name: string,
    sha: string,
    runs: { name: string; status: string; conclusion: string | null }[],
  ): void;
  /** What `GET /repos` and the git `HEAD` both report as the default. */
  setDefaultBranch(owner: string, name: string, branch: string): Promise<void>;
  stop(): Promise<void>;
};

type MergeMethod = "squash" | "merge" | "rebase";

export type FakeGitHubOptions = {
  appId: number;
  /** The App's public key (PEM); the JWT must verify against it. */
  publicKey: string;
  hostname?: string;
  port?: number;
  /** Lifetime of an issued token; GitHub's is an hour. */
  tokenTtlSeconds?: number;
  now?: () => Date;
  /** The one installation `GET /app/installations` and lookups report. */
  installationId?: number;
  /**
   * `owner/name` that installation covers; unset: every served repository.
   * Its token still reads a public repository it does not cover.
   */
  installedOn?: string[];
  slug?: string;
  /**
   * Serves `POST /_fake/installation` (`setInstallation`'s argument as
   * JSON), for a stack that runs the fake in a process of its own.
   */
  control?: boolean;
  /** See `setPermissions`. */
  permissions?: FakeGitHubPermissions;
  /**
   * Another App on the same GitHub (a reviewer App): its own key and
   * installation. GitHub refuses its approval of a pull request it opened.
   */
  secondApp?: {
    appId: number;
    publicKey: string;
    installationId: number;
    slug?: string;
    /** What its installation grants; unset grants whatever is asked. */
    permissions?: FakeGitHubPermissions;
    /** `owner/name` it is installed on; unset: every served repository. */
    installedOn?: string[];
  };
};

const LEVEL = { read: 1, write: 2 } as const;
const APP_PERMISSIONS_DEFAULT: FakeGitHubPermissions = {
  contents: "write",
  metadata: "read",
  pull_requests: "write",
};

type Issued = {
  appId: number;
  index: number;
  installationId: number;
  /** Null when the request named no repositories: every one is reachable. */
  repositories: string[] | null;
  permissions: Record<string, string>;
  expiresAt: Date;
};

type Served = {
  id: number;
  ownerId: number;
  defaultBranch: string;
  private: boolean;
  internal: boolean;
  license: string | null;
  mergeMethods: MergeMethod[];
  mergeRefusal: string | null;
  checks: Map<
    string,
    { name: string; status: string; conclusion: string | null }[]
  >;
  pulls: FakeGitHubPullRequest[];
  comments: Map<number, FakeGitHubComment[]>;
  runs: FakeGitHubWorkflowRun[];
  reviews: FakeGitHubReview[];
};

/**
 * A GitHub App's side of GitHub for tests and the local stack: the
 * installation token endpoint (RS256 JWT checked against the App's public
 * key), `GET /repos/:owner/:name`, the pull request and issue comment
 * calls a forge adapter makes (permission-checked as GitHub does), and git
 * smart HTTP that takes only an
 * unexpired installation token scoped to the repository. API paths are
 * also served under `/api/v3`, as on GHES. A push (receive-pack) needs a
 * token whose permissions say `contents: write`; a read token gets a 403,
 * as on GitHub.
 */
const APP_BOT_USER_ID = 9000;

/** A repository's GraphQL node id, as the fake names it. */
const nodeIdOf = (id: number) => `R_fake${id}`;

/** Each of `shas` in `bare` by one `git cat-file --batch`; null where no blob is. */
async function catBlobs(
  bare: string,
  shas: readonly string[],
): Promise<(Buffer | null)[]> {
  const child = Bun.spawn(["git", "cat-file", "--batch"], {
    cwd: bare,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: bare,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
    stdin: new Blob([shas.map((sha) => `${sha}\n`).join("")]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = Buffer.from(await new Response(child.stdout).arrayBuffer());
  await child.exited;
  const blobs: (Buffer | null)[] = [];
  let at = 0;
  for (const _ of shas) {
    const end = out.indexOf(10, at);
    // `<sha> <kind> <size>`, then the object and a newline; `<sha> missing`.
    const [, kind, size] = out.subarray(at, end).toString().split(" ");
    at = end + 1;
    if (size === undefined) {
      blobs.push(null);
      continue;
    }
    blobs.push(kind === "blob" ? out.subarray(at, at + Number(size)) : null);
    at += Number(size) + 1;
  }
  return blobs;
}

export async function startFakeGitHub(
  options: FakeGitHubOptions,
): Promise<FakeGitHub> {
  const root = await mkdtemp(join(tmpdir(), "testkit-fake-github-"));
  const publicKey = createPublicKey(options.publicKey);
  const second = options.secondApp;
  const secondKey = second ? createPublicKey(second.publicKey) : undefined;
  const extraKeys: KeyObject[] = [];
  let installationCreatedAt = "2026-10-01T09:00:00Z";
  const now = options.now ?? (() => new Date());
  const ttlMs = (options.tokenTtlSeconds ?? 3600) * 1000;
  const tokenRequests: FakeGitHubTokenRequest[] = [];
  const gitRequests: FakeGitHubGitRequest[] = [];
  const issued = new Map<string, Issued>();
  const served = new Map<string, Served>();
  let failing = false;
  let failingDispatches = false;
  let granted = options.permissions;
  let widened: FakeGitHubPermissions | undefined;
  let nextRunId = 7_000_000_000;

  function verifiedJwt(authorization: string | null) {
    const jwt = /^Bearer (.+)$/i.exec(authorization ?? "")?.[1];
    const [head, body, signature] = jwt?.split(".") ?? [];
    if (!head || !body || !signature) return undefined;
    const signs = (key: KeyObject | undefined) =>
      key !== undefined &&
      verify(
        "RSA-SHA256",
        Buffer.from(`${head}.${body}`),
        key,
        Buffer.from(signature, "base64url"),
      );
    const appId =
      signs(publicKey) || extraKeys.some(signs)
        ? options.appId
        : signs(secondKey)
          ? second?.appId
          : undefined;
    if (appId === undefined) return undefined;
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    const seconds = Math.floor(now().getTime() / 1000);
    if (
      String(claims.iss) !== String(appId) ||
      typeof claims.iat !== "number" ||
      typeof claims.exp !== "number" ||
      claims.iat > seconds + 60 ||
      claims.exp <= seconds ||
      claims.exp - claims.iat > 600
    ) {
      return undefined;
    }
    return { iss: String(claims.iss), iat: claims.iat, exp: claims.exp };
  }

  function installationToken(
    authorization: string | null,
    scheme: "token" | "basic",
  ): [string, Issued] | undefined {
    let token: string | undefined;
    if (scheme === "basic") {
      const login = /^Basic (.+)$/i.exec(authorization ?? "")?.[1];
      const [user, password] = Buffer.from(login ?? "", "base64")
        .toString()
        .split(":");
      if (user === "x-access-token") token = password;
    } else {
      token = /^(?:token|Bearer) (.+)$/i.exec(authorization ?? "")?.[1];
    }
    const found = token === undefined ? undefined : issued.get(token);
    if (
      !token ||
      !found ||
      found.expiresAt <= now() ||
      installationDeleted(found.appId) ||
      installationSuspended(found.appId)
    )
      return undefined;
    return [token, found];
  }

  async function accessTokens(request: Request, installationId: number) {
    const body: unknown = await request.json().catch(() => null);
    const jwt = verifiedJwt(request.headers.get("authorization"));
    const record = (status: number) => {
      tokenRequests.push({
        at: now().toISOString(),
        installationId,
        body,
        ...(jwt === undefined ? {} : { jwt }),
        status,
      });
    };
    if (failing) {
      record(500);
      return Response.json({ message: "Server Error" }, { status: 500 });
    }
    if (jwt === undefined) {
      record(401);
      return Response.json(
        { message: "A JSON web token could not be decoded" },
        { status: 401 },
      );
    }
    const appId = Number(jwt.iss);
    const ownInstallation =
      appId === second?.appId
        ? installationId === second.installationId
        : installationId !== second?.installationId;
    if (!ownInstallation || installationDeleted(appId)) {
      record(404);
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    if (installationSuspended(appId)) {
      record(403);
      return Response.json(
        { message: "Installation suspended" },
        { status: 403 },
      );
    }
    const grants = appId === options.appId ? granted : second?.permissions;
    const asked = body as {
      repositories?: string[];
      permissions?: Record<string, string>;
    } | null;
    const ungranted = Object.entries(asked?.permissions ?? {}).some(
      ([permission, level]) => {
        if (grants === undefined) return false;
        const held = grants[permission];
        return (
          held === undefined ||
          (LEVEL[level as keyof typeof LEVEL] ?? 3) > LEVEL[held]
        );
      },
    );
    if (ungranted) {
      record(422);
      return Response.json(
        {
          message:
            "The permissions requested are not granted to this installation.",
        },
        { status: 422 },
      );
    }
    const token = `ghs_${randomBytes(18).toString("base64url")}`;
    const expiresAt = new Date(now().getTime() + ttlMs);
    issued.set(token, {
      appId,
      index: issued.size + 1,
      installationId,
      repositories: asked?.repositories ?? null,
      // As on GitHub, a token that names no permissions holds what the
      // installation grants.
      permissions: {
        ...(asked?.permissions ??
          grants ?? { contents: "read", metadata: "read" }),
        ...widened,
      },
      expiresAt,
    });
    record(201);
    const repositories = (asked?.repositories ?? []).flatMap((name) =>
      [...served.entries()]
        .filter(([key]) => key.endsWith(`/${name}`))
        .map(([key, repo]) => ({ id: repo.id, name, full_name: key })),
    );
    return Response.json(
      {
        token,
        expires_at: expiresAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
        permissions: {
          ...(asked?.permissions ?? { contents: "read" }),
          ...widened,
        },
        repository_selection: "selected",
        ...(asked?.repositories === undefined ? {} : { repositories }),
      },
      { status: 201 },
    );
  }

  function installedOn(appId: number, repository: string): boolean {
    const on = appId === second?.appId ? second.installedOn : firstInstalledOn;
    return on === undefined || on.includes(repository);
  }

  /** `visibility` and `license` as GitHub's repository answers carry them. */
  function visibilityOf(repo: Served) {
    return {
      visibility: !repo.private
        ? "public"
        : repo.internal
          ? "internal"
          : "private",
      license: repo.license === null ? null : { spdx_id: repo.license },
    };
  }

  function installationRepository(key: string): Record<string, unknown> {
    const [owner = "", name = ""] = key.split("/");
    const repo = served.get(key);
    return {
      id: repo?.id,
      node_id: repo === undefined ? undefined : nodeIdOf(repo.id),
      name,
      full_name: key,
      owner: { login: owner, id: repo?.ownerId },
      html_url: `${origin()}/${key}`,
      default_branch: repo?.defaultBranch,
      private: repo?.private ?? true,
      ...(repo === undefined ? { visibility: "private" } : visibilityOf(repo)),
    };
  }

  function reaches(grant: Issued, owner: string, name: string): boolean {
    return (
      served.has(`${owner}/${name}`) &&
      installedOn(grant.appId, `${owner}/${name}`) &&
      (grant.repositories === null || grant.repositories.includes(name))
    );
  }

  const apiRequests: FakeGitHubApiRequest[] = [];
  const holds = new Set<{
    path: RegExp;
    waiting: number;
    released: Promise<void>;
  }>();
  let limited: {
    count: number;
    limit: "primary" | "secondary" | "unheaded";
    retryAfter: number;
    path?: RegExp | undefined;
  } = { count: 0, limit: "secondary", retryAfter: 1 };
  let rateHeaders: Record<string, string> = {};
  let failures: { count: number; status: number; path?: RegExp | undefined } = {
    count: 0,
    status: 500,
  };
  let answered: { path: RegExp; body: unknown; status: number } | null = null;
  const users = new Map<string, number>();
  let failingUser = false;
  const appFailures = new Map<number, number>();
  let suspended = false;
  let deleted = false;
  let firstSuspended = false;
  let installationEvents = 0;
  const installationDeleted = (appId: number) =>
    appId === options.appId && deleted;
  const installationSuspended = (appId: number) =>
    suspended || (appId === options.appId && firstSuspended);
  let installationId = options.installationId ?? 1;
  let firstInstalledOn = options.installedOn;
  const setInstallation = (change: {
    id?: number;
    installedOn?: string[] | undefined;
  }) => {
    if (change.id !== undefined) {
      installationId = change.id;
      deleted = false;
      firstSuspended = false;
    }
    if ("installedOn" in change) firstInstalledOn = change.installedOn;
  };
  let nextCommentId = 5000;
  let nextReviewId = 8000;
  function commentOn(
    thread: FakeGitHubComment[],
    htmlBase: string,
    number: number,
    body: string,
    by: Pick<FakeGitHubComment, "user" | "performed_via_github_app">,
  ): FakeGitHubComment {
    nextCommentId += 1;
    const comment = {
      id: nextCommentId,
      body,
      html_url: `${htmlBase}/pull/${number}#issuecomment-${nextCommentId}`,
      ...by,
    };
    thread.push(comment);
    return comment;
  }
  const origin = () =>
    `http://${options.hostname ?? "127.0.0.1"}:${server.port}`;

  function rateLimited(path: string): Response | undefined {
    if (limited.count <= 0) return undefined;
    if (limited.path !== undefined && !limited.path.test(path)) {
      return undefined;
    }
    limited.count -= 1;
    if (limited.limit === "secondary") {
      return Response.json(
        {
          message:
            "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
        },
        { status: 403, headers: { "retry-after": String(limited.retryAfter) } },
      );
    }
    if (limited.limit === "unheaded") {
      return Response.json(
        { message: "API rate limit exceeded" },
        { status: 429 },
      );
    }
    const reset = Math.ceil(now().getTime() / 1000) + limited.retryAfter;
    return Response.json(
      { message: "API rate limit exceeded" },
      {
        status: 429,
        headers: {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        },
      },
    );
  }

  // The one GraphQL query the skill reader sends: a repository's `node`
  // with `bN: object(oid: $oN) { ... on Blob { oid text isTruncated } }`
  // fields, read from git. A blob with a NUL is binary: no text.
  async function graphqlAnswer(
    grant: Issued,
    body: { query?: unknown; variables?: Record<string, unknown> } | null,
  ): Promise<{
    status: number;
    payload: unknown;
    headers?: Record<string, string>;
  }> {
    const variables = body?.variables ?? {};
    const key = [...served.entries()].find(
      ([, repo]) => nodeIdOf(repo.id) === variables.repository,
    )?.[0];
    const [owner = "", name = ""] = key?.split("/") ?? [];
    const repo = key === undefined ? undefined : served.get(key);
    const readable =
      repo !== undefined &&
      (repo.private === false ||
        (reaches(grant, owner, name) &&
          ["read", "write"].includes(grant.permissions.contents ?? "")));
    if (!readable) {
      return {
        status: 200,
        payload: {
          data: { node: null },
          errors: [
            { type: "NOT_FOUND", message: "Could not resolve to a node" },
          ],
        },
      };
    }
    const waited = rateLimited("/graphql");
    if (waited) {
      const headers = Object.fromEntries(
        [...waited.headers].filter(
          ([name]) => name.startsWith("x-ratelimit-") || name === "retry-after",
        ),
      );
      // GitHub answers GraphQL's primary limit with a 200 that names it.
      return waited.status === 429
        ? {
            status: 200,
            payload: {
              errors: [
                { type: "RATE_LIMITED", message: "API rate limit exceeded" },
              ],
            },
            headers,
          }
        : { status: waited.status, payload: await waited.json(), headers };
    }
    const shas: string[] = [];
    for (let n = 0; typeof variables[`o${n}`] === "string"; n += 1) {
      const field = `b${n}: object(oid: $o${n}) { ... on Blob { oid text isTruncated } }`;
      if (typeof body?.query !== "string" || !body.query.includes(field)) {
        return { status: 200, payload: { errors: [{ message: "Bad query" }] } };
      }
      shas.push(variables[`o${n}`] as string);
    }
    const blobs = await catBlobs(join(root, owner, `${name}.git`), shas);
    const node: Record<string, unknown> = { databaseId: repo.id };
    blobs.forEach((bytes, n) => {
      const binary = bytes?.includes(0) === true;
      const cut = truncatedBlobs && !binary && (bytes?.byteLength ?? 0) > 1;
      node[`b${n}`] =
        bytes === null
          ? null
          : {
              oid: shas[n],
              text: binary
                ? null
                : bytes.subarray(0, cut ? 1 : undefined).toString("utf8"),
              isTruncated: cut,
            };
    });
    return { status: 200, payload: { data: { node } } };
  }

  async function graphql(request: Request, path: string): Promise<Response> {
    const carried = installationToken(
      request.headers.get("authorization"),
      "token",
    );
    const body = (await request.json().catch(() => null)) as Parameters<
      typeof graphqlAnswer
    >[1];
    let answer: {
      status: number;
      payload: unknown;
      headers?: Record<string, string>;
    };
    if (carried === undefined) {
      answer = { status: 401, payload: { message: "Bad credentials" } };
    } else if (answered?.path.test("/graphql")) {
      answer = { status: answered.status, payload: answered.body };
      answered = null;
    } else {
      answer = await graphqlAnswer(carried[1], body);
    }
    const json = JSON.stringify(answer.payload);
    apiRequests.push({
      at: now().toISOString(),
      method: "POST",
      path,
      token: carried?.[1].index ?? null,
      ...(body === null ? {} : { body }),
      status: answer.status,
      responseBytes: Buffer.byteLength(json),
    });
    return new Response(json, {
      status: answer.status,
      headers: {
        ...answer.headers,
        "content-type": "application/json; charset=utf-8",
      },
    });
  }

  // The REST calls a forge adapter makes, with GitHub's permission rules:
  // a pull request or its comments need `pull_requests` (write to change
  // anything) or, for comments, `issues`.
  async function rest(
    method: string,
    path: string,
    url: URL,
    carried: [string, Issued] | undefined,
    body: unknown,
  ): Promise<Response> {
    const notFound = () =>
      Response.json({ message: "Not Found" }, { status: 404 });
    const forbidden = () =>
      Response.json(
        { message: "Resource not accessible by integration" },
        { status: 403 },
      );
    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    const [owner, name, rest = ""] = [match?.[1], match?.[2], match?.[3]];
    const found = owner && name ? served.get(`${owner}/${name}`) : undefined;
    const grant = carried?.[1];
    // Any token reads a public repository, with no permission asked.
    const outside =
      !!owner && !!name && !!grant && !reaches(grant, owner, name);
    if (
      !owner ||
      !name ||
      !found ||
      !grant ||
      (outside && (method !== "GET" || found.private))
    ) {
      return notFound();
    }
    const limit = rateLimited(`${rest}${url.search}`);
    if (limit) return limit;
    if (
      failures.count > 0 &&
      (failures.path === undefined ||
        failures.path.test(`${rest}${url.search}`))
    ) {
      failures.count -= 1;
      return Response.json(
        { message: "Server Error" },
        { status: failures.status },
      );
    }
    if (answered?.path.test(`${rest}${url.search}`)) {
      const { body: instead } = answered;
      answered = null;
      return Response.json(instead);
    }
    const can = (permission: string, level: "read" | "write") =>
      (outside && level === "read") ||
      grant.permissions[permission] === "write" ||
      (level === "read" && grant.permissions[permission] === "read");
    const htmlBase = `${origin()}/${owner}/${name}`;
    const input = (body ?? {}) as Record<string, unknown>;

    if (rest === "" && method === "GET") {
      return Response.json({
        id: found.id,
        node_id: nodeIdOf(found.id),
        name,
        full_name: `${owner}/${name}`,
        owner: { login: owner, id: found.ownerId },
        default_branch: found.defaultBranch,
        private: found.private,
        ...visibilityOf(found),
        // GitHub leaves these out for a token that may not write contents.
        ...(can("contents", "write")
          ? {
              allow_squash_merge: found.mergeMethods.includes("squash"),
              allow_merge_commit: found.mergeMethods.includes("merge"),
              allow_rebase_merge: found.mergeMethods.includes("rebase"),
            }
          : {}),
      });
    }
    const checkRuns = /^\/commits\/([0-9a-f]{40})\/check-runs$/.exec(rest);
    if (checkRuns?.[1] && method === "GET") {
      if (!can("checks", "read")) return forbidden();
      const listed = found.checks.get(checkRuns[1]) ?? [];
      return Response.json({
        total_count: listed.length,
        check_runs: listed.map((run, index) => ({
          id: index + 1,
          ...run,
          html_url: `${htmlBase}/runs/${index + 1}`,
        })),
      });
    }
    if (rest === "/actions/runs" && method === "GET") {
      if (!can("actions", "read")) return forbidden();
      return Response.json({ total_count: 0, workflow_runs: [] });
    }
    if (rest === "/actions/workflows" && method === "GET") {
      if (!can("actions", "read")) return forbidden();
      const workflows =
        found.checks.size === 0
          ? []
          : [{ id: 1, name: "ci", path: "ci.yml", state: "active" }];
      return Response.json({ total_count: workflows.length, workflows });
    }
    // An open pull request stands on its branch, wherever a push took it.
    if (rest.startsWith("/pulls")) {
      for (const pull of found.pulls) {
        if (pull.state !== "open") continue;
        const tip = await runTestGit(
          ["for-each-ref", "--format=%(objectname)", `refs/heads/${pull.head}`],
          join(root, owner, `${name}.git`),
        );
        if (tip.trim() !== "") pull.head_sha = tip.trim();
      }
    }
    const pullJson = (pull: FakeGitHubPullRequest) => ({
      number: pull.number,
      html_url: pull.html_url,
      state: pull.state,
      title: pull.title,
      body: pull.body,
      user: { login: pull.user_login ?? "werft[bot]" },
      head: {
        ref: pull.head,
        sha: pull.head_sha ?? "1".repeat(40),
        label: `${owner}:${pull.head}`,
        repo: { full_name: `${owner}/${name}` },
      },
      base: { ref: pull.base },
      created_at: pull.created_at,
      merged_at: pull.merged_at,
      closed_at: pull.closed_at,
      merge_commit_sha: pull.merged_at === null ? null : "c".repeat(40),
      additions: 3,
      deletions: 1,
      changed_files: pull.file_statuses?.length ?? 1,
      commits: 1,
    });
    if (rest === "/pulls" && method === "GET") {
      if (!can("pull_requests", "read")) return forbidden();
      const head = url.searchParams.get("head");
      const state = url.searchParams.get("state") ?? "open";
      const base = url.searchParams.get("base");
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const page = Number(url.searchParams.get("page") ?? "1");
      const listed = found.pulls
        .filter((pull) => head === null || `${owner}:${pull.head}` === head)
        .filter((pull) => base === null || pull.base === base)
        .filter((pull) => state === "all" || pull.state === state)
        .sort((a, b) => b.number - a.number)
        .slice((page - 1) * perPage, page * perPage);
      return Response.json(listed.map(pullJson));
    }
    if (rest === "/pulls" && method === "POST") {
      if (!can("pull_requests", "write")) return forbidden();
      // github.com answers a token that cannot read the branches this way
      // (measured with an App token narrowed to pull_requests).
      if (!can("contents", "read")) {
        return Response.json(
          {
            message: "Validation Failed",
            errors: [
              {
                resource: "PullRequest",
                code: "custom",
                message: "not all refs are readable",
              },
            ],
          },
          { status: 422 },
        );
      }
      const head = String(input.head ?? "");
      const base = String(input.base ?? "");
      const refs = await runTestGit(
        ["for-each-ref", "--format=%(refname) %(objectname)"],
        join(root, owner, `${name}.git`),
      );
      const branches = new Map(
        refs.split("\n").map((line) => line.split(" ") as [string, string]),
      );
      const headSha = branches.get(`refs/heads/${head}`);
      if (!headSha || !branches.has(`refs/heads/${base}`)) {
        return Response.json(
          { message: "Validation Failed", errors: [{ field: "head" }] },
          { status: 422 },
        );
      }
      if (
        found.pulls.some((pull) => pull.head === head && pull.state === "open")
      ) {
        return Response.json(
          {
            message: "Validation Failed",
            errors: [
              {
                message: `A pull request already exists for ${owner}:${head}.`,
              },
            ],
          },
          { status: 422 },
        );
      }
      const number = found.pulls.length + 1;
      const pull: FakeGitHubPullRequest = {
        number,
        head,
        base,
        title: String(input.title ?? ""),
        body: String(input.body ?? ""),
        state: "open",
        created_at: new Date().toISOString(),
        merged_at: null,
        closed_at: null,
        author_app_id: grant.appId,
        html_url: `${htmlBase}/pull/${number}`,
        head_sha: headSha,
      };
      found.pulls.push(pull);
      found.comments.set(number, []);
      return Response.json(pullJson(pull), { status: 201 });
    }
    const files = /^\/pulls\/(\d+)\/files$/.exec(rest);
    if (files?.[1] && method === "GET") {
      const pull = found.pulls.find(
        (entry) => entry.number === Number(files[1]),
      );
      if (pull === undefined) return notFound();
      if (!can("pull_requests", "read")) return forbidden();
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const page = Number(url.searchParams.get("page") ?? "1");
      // GitHub lists at most 3,000 of a pull request's files.
      const statuses = (pull.file_statuses ?? ["modified"]).slice(0, 3000);
      return Response.json(
        statuses
          .slice((page - 1) * perPage, page * perPage)
          .map((status, index) => ({
            filename: `file-${(page - 1) * perPage + index}`,
            status,
          })),
      );
    }
    const single = /^\/pulls\/(\d+)$/.exec(rest);
    if (single?.[1] && (method === "GET" || method === "PATCH")) {
      const pull = found.pulls.find(
        (entry) => entry.number === Number(single[1]),
      );
      if (pull === undefined) return notFound();
      if (!can("pull_requests", method === "GET" ? "read" : "write")) {
        return forbidden();
      }
      if (method === "PATCH" && typeof input.body === "string") {
        pull.body = input.body;
      }
      if (method === "PATCH" && typeof input.title === "string") {
        pull.title = input.title;
      }
      if (
        method === "PATCH" &&
        (input.state === "open" || input.state === "closed")
      ) {
        // GitHub neither closes nor reopens a merged pull request.
        if (pull.merged_at !== null) {
          return Response.json(
            { message: "Validation Failed" },
            { status: 422 },
          );
        }
        if (pull.state !== input.state) {
          pull.state = input.state;
          pull.closed_at =
            input.state === "closed" ? now().toISOString() : null;
        }
      }
      return Response.json({
        ...pullJson(pull),
        mergeable: pull.state === "open" ? true : null,
        mergeable_state: pull.state === "open" ? "clean" : "unknown",
      });
    }
    const comments = /^\/issues\/(\d+)\/comments$/.exec(rest);
    const commenting = can("pull_requests", "write") || can("issues", "write");
    if (comments?.[1]) {
      const number = Number(comments[1]);
      const thread = found.comments.get(number);
      if (thread === undefined) return notFound();
      if (method === "GET") {
        if (!can("pull_requests", "read") && !can("issues", "read")) {
          return forbidden();
        }
        const perPage = Number(url.searchParams.get("per_page") ?? "30");
        const page = Number(url.searchParams.get("page") ?? "1");
        return Response.json(
          thread.slice((page - 1) * perPage, page * perPage),
        );
      }
      if (method === "POST") {
        if (!commenting) return forbidden();
        const comment = commentOn(
          thread,
          htmlBase,
          number,
          String(input.body ?? ""),
          {
            user: { id: APP_BOT_USER_ID, login: "werft[bot]" },
            performed_via_github_app: { id: grant.appId },
          },
        );
        return Response.json(comment, { status: 201 });
      }
    }
    const edit = /^\/issues\/comments\/(\d+)$/.exec(rest);
    if (edit?.[1] && method === "PATCH") {
      if (!commenting) return forbidden();
      const comment = [...found.comments.values()]
        .flat()
        .find((entry) => entry.id === Number(edit[1]));
      if (comment === undefined) return notFound();
      comment.body = String(input.body ?? "");
      return Response.json(comment);
    }
    const review = /^\/pulls\/(\d+)\/reviews$/.exec(rest);
    if (review?.[1] && method === "POST") {
      if (!can("pull_requests", "write")) return forbidden();
      const pull = found.pulls.find(
        (entry) => entry.number === Number(review[1]),
      );
      if (pull === undefined) return notFound();
      const event = String(input.event ?? "COMMENT");
      if (event !== "COMMENT" && pull.author_app_id === grant.appId) {
        return Response.json(
          {
            message: "Unprocessable Entity",
            errors: [`Can not ${event.toLowerCase()} your own pull request`],
          },
          { status: 422 },
        );
      }
      nextReviewId += 1;
      const submitted: FakeGitHubReview = {
        id: nextReviewId,
        pull_number: pull.number,
        commit_id: String(input.commit_id ?? ""),
        event,
        body: typeof input.body === "string" ? input.body : null,
        app_id: grant.appId,
      };
      found.reviews.push(submitted);
      const states: Record<string, string> = {
        APPROVE: "APPROVED",
        REQUEST_CHANGES: "CHANGES_REQUESTED",
      };
      return Response.json({
        id: submitted.id,
        commit_id: submitted.commit_id,
        state: states[event] ?? "COMMENTED",
        html_url: `${htmlBase}/pull/${pull.number}#pullrequestreview-${submitted.id}`,
      });
    }
    const dispatch = /^\/actions\/workflows\/([^/]+)\/dispatches$/.exec(rest);
    if (dispatch?.[1] && method === "POST") {
      if (!can("actions", "write")) return forbidden();
      const inputs = (input.inputs ?? null) as Record<string, unknown> | null;
      if (failingDispatches) {
        // GitHub names an unexpected input, value included, in its answer.
        return Response.json(
          {
            message: `Unexpected inputs provided: ${JSON.stringify(inputs)}`,
          },
          { status: 422 },
        );
      }
      // A bare name could be a tag too; the port promises a branch, so the
      // adapter has to say `refs/heads/`.
      if (!String(input.ref ?? "").startsWith("refs/heads/")) {
        return Response.json(
          { message: "ref must be a fully qualified branch" },
          { status: 422 },
        );
      }
      const ref = String(input.ref).replace(/^refs\/heads\//, "");
      nextRunId += 1;
      const run: FakeGitHubWorkflowRun = {
        id: nextRunId,
        path: `.github/workflows/${decodeURIComponent(dispatch[1])}`,
        head_branch: ref,
        event: "workflow_dispatch",
        status: "queued",
        conclusion: null,
        html_url: `${htmlBase}/actions/runs/${nextRunId}`,
        inputs,
        reruns: [],
      };
      found.runs.push(run);
      return input.return_run_details === true
        ? Response.json({
            workflow_run_id: run.id,
            run_url: `${origin()}/repos/${owner}/${name}/actions/runs/${run.id}`,
            html_url: run.html_url,
          })
        : new Response(null, { status: 204 });
    }
    const runs = /^\/actions\/runs\/(\d+)(\/rerun|\/rerun-failed-jobs)?$/.exec(
      rest,
    );
    if (runs?.[1]) {
      const run = found.runs.find((entry) => entry.id === Number(runs[1]));
      if (method === "GET" && runs[2] === undefined) {
        if (!can("actions", "read")) return forbidden();
        if (run === undefined) return notFound();
        const { inputs: _inputs, reruns: _reruns, ...shown } = run;
        return Response.json(shown);
      }
      if (method === "POST" && runs[2] !== undefined) {
        if (!can("actions", "write")) return forbidden();
        if (run === undefined) return notFound();
        run.reruns.push({ failedOnly: runs[2] === "/rerun-failed-jobs" });
        return Response.json({}, { status: 201 });
      }
    }

    // Reads of the served repository's git objects and history.
    const bare = join(root, owner, `${name}.git`);
    const gitOr404 = async (args: string[]) => {
      try {
        return await runTestGit(args, bare);
      } catch {
        return undefined;
      }
    };
    const branch = /^\/branches\/(.+)$/.exec(rest);
    if (branch?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      const ref = decodeURIComponent(branch[1]);
      const commit = (
        await gitOr404(["rev-parse", "--verify", `refs/heads/${ref}^{commit}`])
      )?.trim();
      const tree = (
        await gitOr404(["rev-parse", "--verify", `refs/heads/${ref}^{tree}`])
      )?.trim();
      return commit === undefined || tree === undefined
        ? notFound()
        : Response.json({
            name: ref,
            commit: { sha: commit, commit: { tree: { sha: tree } } },
          });
    }
    const exactRef = /^\/git\/ref\/(.+)$/.exec(rest);
    if (exactRef?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      const ref = `refs/${decodeURIComponent(exactRef[1])}`;
      const sha = (await gitOr404(["rev-parse", "--verify", ref]))?.trim();
      return sha === undefined
        ? notFound()
        : Response.json({ ref, object: { type: "commit", sha } });
    }
    const commitOf = /^\/commits\/(.+)$/.exec(rest);
    if (commitOf?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      const ref = decodeURIComponent(commitOf[1]);
      const sha = (
        await gitOr404([
          "rev-parse",
          "--verify",
          "--quiet",
          "--end-of-options",
          `${ref}^{commit}`,
        ])
      )?.trim();
      return sha === undefined
        ? Response.json(
            { message: `No commit found for SHA: ${ref}` },
            { status: 422 },
          )
        : Response.json({ sha });
    }
    const tagRef = /^\/git\/ref\/tags\/(.+)$/.exec(rest);
    if (tagRef?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      const name = decodeURIComponent(tagRef[1]);
      const sha = (
        await gitOr404(["rev-parse", "--verify", `refs/tags/${name}`])
      )?.trim();
      return sha === undefined
        ? notFound()
        : Response.json({
            ref: `refs/tags/${name}`,
            object: { sha, type: "commit" },
          });
    }
    const gitCommit = /^\/git\/commits\/([0-9a-f]{40})$/.exec(rest);
    if (gitCommit?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      const tree = (
        await gitOr404(["rev-parse", "--verify", `${gitCommit[1]}^{tree}`])
      )?.trim();
      return tree === undefined
        ? notFound()
        : Response.json({ sha: gitCommit[1], tree: { sha: tree } });
    }
    const treeRead = /^\/git\/trees\/([0-9a-f]{40})$/.exec(rest);
    if (treeRead?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      // GitHub's recursive listing names every tree as well as every blob.
      const listed = await gitOr404(
        url.searchParams.get("recursive") === null
          ? ["ls-tree", "-l", treeRead[1]]
          : ["ls-tree", "-r", "-t", "-l", treeRead[1]],
      );
      if (listed === undefined) return notFound();
      const cut = truncatedTrees && url.searchParams.get("recursive") !== null;
      return Response.json({
        sha: treeRead[1],
        truncated: cut,
        tree: listed
          .split("\n")
          .filter((line) => line !== "")
          .slice(0, cut ? 1 : undefined)
          .map((line) => {
            const [meta = "", path = ""] = line.split("\t");
            const [mode = "", type = "", sha = "", size = "-"] =
              meta.split(/\s+/);
            return {
              path,
              mode,
              type,
              sha,
              ...(size === "-" ? {} : { size: Number(size) }),
            };
          }),
      });
    }
    const blobRead = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(rest);
    if (blobRead?.[1] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      // Text only: the fake's repositories hold text files.
      const content = await gitOr404(["cat-file", "blob", blobRead[1]]);
      return content === undefined
        ? notFound()
        : Response.json({
            encoding: "base64",
            size: Buffer.byteLength(content),
            content: Buffer.from(content).toString("base64"),
          });
    }
    const compare = /^\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(
      rest,
    );
    if (compare?.[1] && compare[2] && method === "GET") {
      if (!can("contents", "read")) return forbidden();
      const known = await Promise.all(
        [compare[1], compare[2]].map((sha) =>
          gitOr404(["cat-file", "-e", `${sha}^{commit}`]),
        ),
      );
      if (known.some((answer) => answer === undefined)) return notFound();
      const isAncestor = async (a: string, b: string) =>
        (await gitOr404(["merge-base", "--is-ancestor", a, b])) !== undefined;
      const status =
        compare[1] === compare[2]
          ? "identical"
          : (await isAncestor(compare[1], compare[2]))
            ? "ahead"
            : (await isAncestor(compare[2], compare[1]))
              ? "behind"
              : "diverged";
      return Response.json({ status });
    }

    // merge-async: a squash merge of the head as of `sha`, polled by uuid.
    const mergeAsync = /^\/pulls\/(\d+)\/merge-async(?:\/([^/]+))?$/.exec(rest);
    if (mergeAsync?.[1]) {
      const pull = found.pulls.find(
        (entry) => entry.number === Number(mergeAsync[1]),
      );
      if (pull === undefined) return notFound();
      // A merge writes the base branch, not the pull request.
      if (
        !(method === "PUT"
          ? can("contents", "write")
          : can("pull_requests", "read"))
      ) {
        return forbidden();
      }
      const mergedAnswer = {
        status: "merged",
        details: { message: "merged", sha: "c".repeat(40) },
      };
      if (method === "PUT") {
        // GitHub takes other options; the port promises only these, so the
        // fake refuses the rest and a changed adapter fails the contract.
        if (
          !["squash", "merge", "rebase"].includes(String(input.merge_method)) ||
          input.merge_action !== "direct_merge" ||
          input.bypass_rules !== false
        ) {
          return Response.json(
            { message: "merge options outside the port's promise" },
            { status: 422 },
          );
        }
        if (pull.merged_at !== null) return Response.json(mergedAnswer);
        if (pull.state === "closed") {
          return Response.json(
            { message: "Pull Request is not mergeable" },
            { status: 405 },
          );
        }
        if (input.sha !== (pull.head_sha ?? "1".repeat(40))) {
          return Response.json(
            {
              message:
                "Head branch was modified. Review and try the merge again.",
            },
            { status: 409 },
          );
        }
        const methodOff = !found.mergeMethods.includes(
          input.merge_method as MergeMethod,
        );
        if (methodOff || found.mergeRefusal !== null) {
          return Response.json(
            {
              message:
                found.mergeRefusal ??
                `Merge method ${String(input.merge_method)} is not allowed on this repository`,
            },
            { status: 405 },
          );
        }
        pull.merge_uuid = `merge-${pull.number}`;
        return Response.json(
          {
            status: "pending",
            details: {
              message: "queued",
              uuid: pull.merge_uuid,
              merge_method: input.merge_method,
              merge_action: "direct_merge",
              expected_head_sha: input.sha,
              bypass_rules: false,
            },
          },
          { status: 202 },
        );
      }
      if (
        method === "GET" &&
        mergeAsync[2] !== undefined &&
        mergeAsync[2] === pull.merge_uuid
      ) {
        const at = now().toISOString();
        pull.state = "closed";
        pull.merged_at = at;
        pull.closed_at = at;
        return Response.json(mergedAnswer);
      }
    }
    return notFound();
  }

  // What a console asks with the App's JWT: the App itself, its one
  // installation (every served repository is in it), and which
  // installation covers a repository.
  const slug = options.slug ?? "fake-app";
  function appCall(request: Request, path: string): Response | undefined {
    const repository = /^\/repos\/([^/]+)\/([^/]+)\/installation$/.exec(path);
    const one = /^\/app\/installations\/(\d+)$/.exec(path);
    if (
      request.method !== "GET" ||
      (path !== "/app" && path !== "/app/installations" && !repository && !one)
    ) {
      return undefined;
    }
    const jwt = verifiedJwt(request.headers.get("authorization"));
    if (jwt === undefined) {
      return Response.json(
        { message: "A JSON web token could not be decoded" },
        { status: 401 },
      );
    }
    const isSecond = second !== undefined && Number(jwt.iss) === second.appId;
    const failure = appFailures.get(Number(jwt.iss));
    if (failure !== undefined) {
      return Response.json({ message: "Server Error" }, { status: failure });
    }
    const app = isSecond
      ? {
          id: second.appId,
          slug: second.slug ?? "fake-reviewer-app",
          installation: second.installationId,
          permissions: second.permissions ?? APP_PERMISSIONS_DEFAULT,
        }
      : {
          id: options.appId,
          slug,
          installation: installationId,
          permissions: granted ?? APP_PERMISSIONS_DEFAULT,
        };
    if (path === "/app") {
      return Response.json({
        id: app.id,
        slug: app.slug,
        name: `Fake ${app.slug}`,
        html_url: `${origin()}/apps/${app.slug}`,
        client_id: `Iv23li${app.slug}`,
        permissions: app.permissions,
        events: ["push"],
        owner: { login: "fake-owner", type: "Organization" },
      });
    }
    const removed = installationDeleted(app.id);
    const suspendedAt = installationSuspended(app.id)
      ? "2026-11-01T00:00:00Z"
      : null;
    if (repository) {
      const key = `${repository[1]}/${repository[2]}`;
      return !removed && served.has(key) && installedOn(app.id, key)
        ? Response.json({
            id: app.installation,
            app_id: app.id,
            permissions: app.permissions,
            suspended_at: suspendedAt,
            updated_at: new Date(
              Date.parse("2026-11-01T00:00:00Z") + installationEvents * 1000,
            ).toISOString(),
          })
        : Response.json({ message: "Not Found" }, { status: 404 });
    }
    const [owner = "fake"] = [...served.keys()].map((key) => key.split("/")[0]);
    const installation = {
      id: app.installation,
      app_id: app.id,
      account: {
        login: owner,
        id: 9000 + app.installation,
        type: "Organization",
      },
      repository_selection: "selected",
      html_url: `${origin()}/organizations/${owner}/settings/installations/${app.installation}`,
      permissions: app.permissions,
      created_at: installationCreatedAt,
      suspended_at: suspendedAt,
    };
    if (one) {
      return !removed && Number(one[1]) === app.installation
        ? Response.json(installation)
        : Response.json({ message: "Not Found" }, { status: 404 });
    }
    return Response.json(removed ? [] : [installation]);
  }

  const server = Bun.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\/api\/v3(?=\/)/, "");
      if (path === "/healthz") return new Response("ok");
      if (
        options.control === true &&
        path === "/_fake/installation" &&
        request.method === "POST"
      ) {
        setInstallation(
          (await request.json()) as Parameters<typeof setInstallation>[0],
        );
        return Response.json({ installation_id: installationId });
      }
      if (
        options.control === true &&
        path === "/_fake/installation/event" &&
        request.method === "POST"
      ) {
        const input = (await request.json().catch(() => null)) as {
          action?: unknown;
        } | null;
        const action = input?.action;
        if (
          action !== "suspend" &&
          action !== "unsuspend" &&
          action !== "deleted"
        ) {
          return Response.json(
            { message: "Unknown installation action" },
            { status: 400 },
          );
        }
        if (deleted && action !== "deleted") {
          return Response.json(
            { message: "Installation deleted" },
            { status: 404 },
          );
        }
        deleted = action === "deleted";
        firstSuspended = action === "suspend";
        installationEvents += 1;
        if (deleted || firstSuspended) {
          for (const [token, credential] of issued) {
            if (
              credential.appId === options.appId &&
              credential.installationId === installationId
            ) {
              issued.delete(token);
            }
          }
        }
        return Response.json({
          action,
          installation: { id: installationId, app_id: options.appId },
        });
      }
      if (path === "/requests" && request.method === "GET") {
        return Response.json(
          gitRequests.map(({ method, path, status }) => ({
            method,
            path,
            status,
          })),
        );
      }
      const app = appCall(request, path);
      if (app !== undefined) return app;
      if (path === "/installation/repositories" && request.method === "GET") {
        const carried = installationToken(
          request.headers.get("authorization"),
          "token",
        );
        if (carried === undefined) {
          return Response.json({ message: "Bad credentials" }, { status: 401 });
        }
        const grant = carried[1];
        const repositories = [...served.keys()]
          .filter((key) => {
            const [owner = "", name = ""] = key.split("/");
            return reaches(grant, owner, name);
          })
          .sort()
          .map(installationRepository);
        const perPage = Number(url.searchParams.get("per_page") ?? "30");
        const page = Number(url.searchParams.get("page") ?? "1");
        return Response.json({
          total_count: repositories.length,
          repositories: repositories.slice(
            (page - 1) * perPage,
            page * perPage,
          ),
        });
      }
      const byId = /^\/repositories\/(\d+)$/.exec(path);
      if (byId?.[1] && request.method === "GET") {
        const carried = installationToken(
          request.headers.get("authorization"),
          "token",
        );
        if (carried === undefined) {
          return Response.json({ message: "Bad credentials" }, { status: 401 });
        }
        if (answered?.path.test("")) {
          const { body: instead } = answered;
          answered = null;
          return Response.json(instead);
        }
        const key = [...served.entries()].find(
          ([, repo]) => repo.id === Number(byId[1]),
        )?.[0];
        const [owner = "", name = ""] = key?.split("/") ?? [];
        return key !== undefined &&
          (served.get(key)?.private === false ||
            reaches(carried[1], owner, name))
          ? Response.json(installationRepository(key))
          : Response.json({ message: "Not Found" }, { status: 404 });
      }
      // GHES serves GraphQL at `/api/graphql`, beside `/api/v3`.
      if (
        (path === "/graphql" || url.pathname === "/api/graphql") &&
        request.method === "POST"
      ) {
        return await graphql(request, url.pathname);
      }
      const tokens = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
      if (tokens?.[1] && request.method === "POST") {
        return await accessTokens(request, Number(tokens[1]));
      }
      if (path === "/user" && request.method === "GET") {
        const pat = /^token (.+)$/i.exec(
          request.headers.get("authorization") ?? "",
        )?.[1];
        const id = pat === undefined ? undefined : users.get(pat);
        const response = failingUser
          ? Response.json({ message: "Server Error" }, { status: 500 })
          : id === undefined
            ? Response.json({ message: "Bad credentials" }, { status: 401 })
            : Response.json({ id, login: `user-${id}` });
        apiRequests.push({
          at: now().toISOString(),
          method: "GET",
          path,
          token: null,
          status: response.status,
        });
        return response;
      }
      // `/repositories/{id}/…` is the same REST surface reached by id.
      const viaId = /^\/repositories\/(\d+)(\/.+)$/.exec(path);
      const viaIdKey =
        viaId?.[1] === undefined
          ? undefined
          : [...served.entries()].find(
              ([, repo]) => repo.id === Number(viaId[1]),
            )?.[0];
      const restPath =
        viaId?.[2] === undefined
          ? path
          : `/repos/${viaIdKey ?? "-/-"}${viaId[2]}`;
      if (/^\/repos\//.test(restPath)) {
        for (const hold of holds) {
          if (!hold.path.test(restPath)) continue;
          hold.waiting += 1;
          await hold.released;
        }
        const carried = installationToken(
          request.headers.get("authorization"),
          "token",
        );
        const body =
          request.method === "POST" ||
          request.method === "PATCH" ||
          request.method === "PUT"
            ? await request.json().catch(() => null)
            : undefined;
        const response = await rest(
          request.method,
          restPath,
          url,
          carried,
          body,
        );
        if (!response.headers.has("x-ratelimit-remaining")) {
          for (const [header, value] of Object.entries(rateHeaders)) {
            response.headers.set(header, value);
          }
        }
        apiRequests.push({
          at: now().toISOString(),
          method: request.method,
          path: `${path}${url.search}`,
          token: carried?.[1].index ?? null,
          ...(body === undefined ? {} : { body }),
          status: response.status,
        });
        return response;
      }
      const git = /^\/([^/]+)\/([^/]+?)\.git\//.exec(url.pathname);
      if (git?.[1] && git[2]) {
        const carried = installationToken(
          request.headers.get("authorization"),
          "basic",
        );
        const push =
          url.pathname.endsWith("/git-receive-pack") ||
          url.searchParams.get("service") === "git-receive-pack";
        const allowed =
          carried !== undefined &&
          carried[1].permissions.contents !== undefined &&
          reaches(carried[1], git[1], git[2]);
        const writes = carried?.[1].permissions.contents === "write";
        const response = !allowed
          ? new Response("authentication required\n", {
              status: 401,
              headers: { "www-authenticate": 'Basic realm="GitHub"' },
            })
          : push && !writes
            ? new Response("Write access to repository not granted.\n", {
                status: 403,
              })
            : await serveGitHttp(
                join(root, git[1]),
                request,
                gitUrl(url, git[1]),
                push ? { remoteUser: "x-access-token" } : {},
              );
        gitRequests.push({
          at: now().toISOString(),
          method: request.method,
          path: `${url.pathname}${url.search}`,
          push,
          token: carried?.[1].index ?? null,
          status: response.status,
        });
        return response;
      }
      return Response.json({ message: "Not Found" }, { status: 404 });
    },
  });
  let nextId = 1000;
  let truncatedTrees = false;
  let truncatedBlobs = false;
  const ownerIds = new Map<string, number>();
  return {
    origin: origin(),
    port: server.port ?? 0,
    tokenRequests,
    gitRequests,
    apiRequests,
    failTokens(on) {
      failing = on;
    },
    setPermissions(permissions) {
      granted = permissions;
    },
    widenTokens(permissions) {
      widened = permissions;
    },
    failDispatches(on) {
      failingDispatches = on;
    },
    addWorkflowRun(owner, name, run) {
      const found = served.get(`${owner}/${name}`);
      if (!found) throw new Error(`no repository ${owner}/${name}`);
      nextRunId += 1;
      found.runs.push({
        id: nextRunId,
        path: run.path,
        head_branch: run.head_branch,
        event: run.event ?? "push",
        status: "completed",
        conclusion: "failure",
        html_url: `${origin()}/${owner}/${name}/actions/runs/${nextRunId}`,
        inputs: null,
        reruns: [],
      });
      return nextRunId;
    },
    workflowRuns(owner, name) {
      return served.get(`${owner}/${name}`)?.runs ?? [];
    },
    reviews(owner, name, pullNumber) {
      return (served.get(`${owner}/${name}`)?.reviews ?? []).filter(
        (entry) => entry.pull_number === pullNumber,
      );
    },
    rateLimitNext(count, limit, retryAfterSeconds = 1, path) {
      limited = { count, limit, retryAfter: retryAfterSeconds, path };
    },
    pullRequests(owner, name) {
      return served.get(`${owner}/${name}`)?.pulls ?? [];
    },
    setPullRequestState(owner, name, number, state) {
      const pull = served
        .get(`${owner}/${name}`)
        ?.pulls.find((entry) => entry.number === number);
      if (pull === undefined) throw new Error(`no pull request ${number}`);
      const at = now().toISOString();
      pull.state = state === "open" ? "open" : "closed";
      pull.merged_at = state === "merged" ? at : null;
      pull.closed_at = state === "open" ? null : at;
    },
    setRateLimit(headers) {
      rateHeaders =
        headers === undefined
          ? {}
          : {
              "x-ratelimit-limit": String(headers.limit),
              "x-ratelimit-remaining": String(headers.remaining),
              "x-ratelimit-reset": String(headers.reset),
            };
    },
    failApp(appId, status) {
      if (status === undefined) appFailures.delete(appId);
      else appFailures.set(appId, status);
    },
    setInstallation,
    suspendInstallations(on) {
      suspended = on;
    },
    setInstallationCreatedAt(at) {
      installationCreatedAt = at.toISOString();
    },
    addAppKey(key) {
      extraKeys.push(createPublicKey(key));
    },
    failNext(count, status, path) {
      failures = { count, status, path };
    },
    answerNext(path, body, status = 200) {
      answered = { path, body, status };
    },
    holdRest(path) {
      let release = () => {};
      const hold = {
        path,
        waiting: 0,
        released: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
      holds.add(hold);
      return {
        waiting: () => hold.waiting,
        release: () => {
          holds.delete(hold);
          release();
        },
      };
    },
    addUser(pat, id) {
      users.set(pat, id);
    },
    failUser(on) {
      failingUser = on;
    },
    comments(owner, name, number) {
      return served.get(`${owner}/${name}`)?.comments.get(number) ?? [];
    },
    addComment(owner, name, number, body) {
      const thread = served.get(`${owner}/${name}`)?.comments.get(number);
      if (thread === undefined) throw new Error(`no pull request ${number}`);
      return commentOn(thread, `${origin()}/${owner}/${name}`, number, body, {
        user: { id: 7, login: "octocat" },
        performed_via_github_app: null,
      });
    },
    async createRepository(owner, name, files, repoOptions = {}) {
      const branch = repoOptions.branch ?? "main";
      await mkdir(join(root, owner), { recursive: true });
      await createServedRepository(
        { root: join(root, owner) },
        name,
        files,
        branch,
        repoOptions.commitDate,
      );
      nextId += 1;
      if (!ownerIds.has(owner)) {
        ownerIds.set(owner, repoOptions.ownerId ?? 5000 + ownerIds.size);
      }
      served.set(`${owner}/${name}`, {
        id: nextId,
        ownerId: repoOptions.ownerId ?? (ownerIds.get(owner) as number),
        defaultBranch: branch,
        private: repoOptions.private ?? true,
        internal: repoOptions.internal ?? false,
        license: repoOptions.license ?? null,
        mergeMethods: ["squash", "merge", "rebase"],
        mergeRefusal: null,
        checks: new Map(),
        pulls: [],
        comments: new Map(),
        runs: [],
        reviews: [],
      });
      return nextId;
    },
    setMerging(owner, name, { methods, refusal }) {
      const found = served.get(`${owner}/${name}`);
      if (!found) throw new Error(`no repository ${owner}/${name}`);
      if (methods !== undefined) found.mergeMethods = methods;
      if (refusal !== undefined) found.mergeRefusal = refusal;
    },
    setCheckRuns(owner, name, sha, runs) {
      const found = served.get(`${owner}/${name}`);
      if (!found) throw new Error(`no repository ${owner}/${name}`);
      found.checks.set(sha, runs);
    },
    setPrivate(owner, name, on) {
      const found = served.get(`${owner}/${name}`);
      if (!found) throw new Error(`no repository ${owner}/${name}`);
      found.private = on;
      found.internal = false;
    },
    setInternal(owner, name) {
      const found = served.get(`${owner}/${name}`);
      if (!found) throw new Error(`no repository ${owner}/${name}`);
      found.private = true;
      found.internal = true;
    },
    truncateTrees(on) {
      truncatedTrees = on;
    },
    truncateBlobs(on) {
      truncatedBlobs = on;
    },
    seedBranch(owner, name, branch, bundle) {
      return seedServedBranch(
        { root: join(root, owner) },
        name,
        branch,
        bundle,
      );
    },
    async refs(owner, name) {
      const listed = await runTestGit(
        ["for-each-ref", "--format=%(refname) %(objectname)"],
        join(root, owner, `${name}.git`),
      );
      return Object.fromEntries(
        listed
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => line.split(" ") as [string, string]),
      );
    },
    async writeUnrelatedCommit(owner, name, branch) {
      const bare = join(root, owner, `${name}.git`);
      const commit = (
        await runTestGit(
          [
            "-c",
            "user.name=testkit",
            "-c",
            "user.email=testkit@example.test",
            "commit-tree",
            "HEAD^{tree}",
            "-m",
            "unrelated",
          ],
          bare,
        )
      ).trim();
      await runTestGit(["update-ref", `refs/heads/${branch}`, commit], bare);
      return commit;
    },
    async appendCommit(owner, name, branch) {
      const bare = join(root, owner, `${name}.git`);
      const parent = `refs/heads/${branch}`;
      const commit = (
        await runTestGit(
          [
            "-c",
            "user.name=testkit",
            "-c",
            "user.email=testkit@example.test",
            "commit-tree",
            `${parent}^{tree}`,
            "-p",
            parent,
            "-m",
            "next",
          ],
          bare,
        )
      ).trim();
      await runTestGit(["update-ref", parent, commit], bare);
      return commit;
    },
    async writeFiles(owner, name, branch, files) {
      const bare = join(root, owner, `${name}.git`);
      const work = await mkdtemp(join(tmpdir(), "fake-github-work-"));
      try {
        await runTestGit(
          ["clone", "--quiet", "--branch", branch, bare, work],
          root,
        );
        for (const [path, contents] of Object.entries(files)) {
          if (contents === null) {
            await runTestGit(["rm", "--quiet", "--", path], work);
          } else {
            await mkdir(join(work, path, ".."), { recursive: true });
            if (typeof contents === "string") {
              await Bun.write(join(work, path), contents);
            } else {
              await symlink(contents.symlink, join(work, path));
            }
          }
        }
        await commitAll(work, "files");
        await runTestGit(
          ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`],
          work,
        );
        return (await runTestGit(["rev-parse", "HEAD"], work)).trim();
      } finally {
        await rm(work, { force: true, recursive: true });
      }
    },
    async setRef(owner, name, ref, commit) {
      const bare = join(root, owner, `${name}.git`);
      await runTestGit(
        commit === null
          ? ["update-ref", "-d", ref]
          : ["update-ref", ref, commit],
        bare,
      );
    },
    async setDefaultBranch(owner, name, branch) {
      const found = served.get(`${owner}/${name}`);
      if (!found) throw new Error(`no repository ${owner}/${name}`);
      await runTestGit(
        ["symbolic-ref", "HEAD", `refs/heads/${branch}`],
        join(root, owner, `${name}.git`),
      );
      found.defaultBranch = branch;
    },
    async stop() {
      server.stop(true);
      await rm(root, { force: true, recursive: true });
    },
  };
}

// http-backend serves paths under its project root, which is the owner's
// directory here: `/<owner>/<name>.git/...` → `/<name>.git/...`.
function gitUrl(url: URL, owner: string): URL {
  const inner = new URL(url);
  inner.pathname = url.pathname.slice(owner.length + 1);
  return inner;
}
