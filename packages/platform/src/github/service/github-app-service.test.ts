import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import type { GitHubWebhookUpdateFailure } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import { SessionServiceError } from "../../access-control/service-errors.ts";
import type {
  GitHubAppDirectory,
  GitHubAppRecord,
  GitHubAppStore,
} from "../ports/github-app-store.ts";
import {
  createGitHubAppService,
  type GitHubAppService,
} from "./github-app-service.ts";

const WORKSPACE = crypto.randomUUID();
const CONNECTION = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const APP_ID = 4242;

const pem = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const profile = {
  appId: APP_ID,
  slug: "werft-author",
  name: "Werft author",
  htmlUrl: "https://github.com/apps/werft-author",
  clientId: null,
};
const RECORD: GitHubAppRecord = {
  ...profile,
  permissions: null,
  permissionsCheckedAt: null,
  id: CONNECTION,
  workspaceId: WORKSPACE,
  apiBase: "https://api.github.com",
  createdAt: new Date(0),
  updatedAt: new Date(0),
  privateKey: { updatedAt: new Date(0), updatedBy: null },
  webhookSecretAt: null,
  shared: false,
};

const caller = callerFor(
  {
    kind: "user",
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE,
    role: "owner",
    scopes: ["sessions:read", "sessions:write"],
  },
  { kind: "web" },
  crypto.randomUUID(),
);

describe("receiveWebhook", () => {
  const URL = "https://hooks.example.test/v1/github/webhook";
  const world = (
    over: {
      record?: Partial<GitHubAppRecord>;
      url?: string | null;
      github?: GitHubWebhookUpdateFailure;
      unreadable?: boolean;
      by?: typeof caller;
    } = {},
  ) => {
    /** What each side holds as the App's webhook secret. */
    const held = { github: "", here: "" };
    const at = {
      url: over.url === undefined ? URL : over.url,
      github: over.github,
      storeFails: false,
      urlAfterHook: null as string | null,
      seen: [] as unknown[],
    };
    const record = { ...RECORD, role: "author" as const, ...over.record };
    const service = createGitHubAppService({
      authorization: createAuthorizationPolicy(),
      store: {
        get: async () => record,
        credentials: async () =>
          over.unreadable ? [] : [{ ...record, privateKey: pem }],
        setWebhookSecret: async (
          _workspace: string,
          _connection: string,
          value: string,
          _audit: unknown,
          seen: unknown,
        ) => {
          at.seen.push(seen);
          if (at.storeFails) throw new Error("the database is away");
          held.here = value;
          return { outcome: "stored", receiptId: RECEIPT };
        },
      } as unknown as GitHubAppStore,
      directory: {} as GitHubAppDirectory,
      apiBase: "https://api.github.com",
      repositories: () => [],
      changed: async () => {},
      webhookUrl: async () => at.url,
      setHook: async (app, url, value) => {
        expect([app.appId, url]).toEqual([APP_ID, URL]);
        if (at.github) return at.github;
        held.github = value;
        at.url = at.urlAfterHook ?? at.url;
        return "updated";
      },
    });
    const receive = async () => {
      try {
        return await service.receiveWebhook(
          over.by ?? caller,
          WORKSPACE,
          CONNECTION,
        );
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) return thrown;
        return [
          thrown.code,
          (thrown.details as { reason_code?: string } | null)?.reason_code,
        ];
      }
    };
    return { held, at, receive };
  };

  test("sets one new secret in both places and answers without it", async () => {
    const storedAt = new Date(5);
    const { held, at, receive } = world({
      record: { webhookSecretAt: storedAt },
    });
    const answer = await receive();
    expect(answer).toEqual({ secret_set: true, receipt_id: RECEIPT });
    expect(held.here).toMatch(/^[\w-]{43}$/);
    expect(held.github).toBe(held.here);
    expect(at.seen).toEqual([storedAt]);
    const first = held.here;
    await receive();
    expect(held.here === first).toBe(false);
  });

  test("storing failed after GitHub took it: it fails, and a retry brings both together", async () => {
    const { held, at, receive } = world();
    at.storeFails = true;
    expect(await receive()).toBeInstanceOf(Error);
    expect(held.github === held.here).toBe(false);
    at.storeFails = false;
    expect(await receive()).toMatchObject({ secret_set: true });
    expect(held.github).toBe(held.here);
  });

  for (const [github, answered] of [
    ["github_rejected", ["BAD_REQUEST", "github_rejected"]],
    ["url_refused", ["BAD_REQUEST", "url_refused"]],
    ["github_unreachable", ["BACKEND_UNAVAILABLE", "github_unreachable"]],
  ] as const) {
    test(`GitHub answers ${github}: nothing is stored`, async () => {
      const { held, receive } = world({ github });
      expect(await receive()).toEqual(answered);
      expect(held.here).toBe("");
    });
  }

  for (const [what, over, answered] of [
    [
      "another workspace connects the App",
      { record: { shared: true } },
      ["GITHUB_APP_CONFLICT", "app_shared"],
    ],
    [
      "no address is saved",
      { url: null },
      ["GITHUB_APP_CONFLICT", "webhook_url_unset"],
    ],
    [
      "the App's key does not open",
      { unreadable: true },
      ["BAD_REQUEST", "key_unreadable"],
    ],
  ] as const) {
    test(`${what}: GitHub is not asked`, async () => {
      const { held, receive } = world(over);
      expect(await receive()).toEqual([...answered]);
      expect(held).toEqual({ github: "", here: "" });
    });
  }

  test("an address saved meanwhile is told, since this App missed it", async () => {
    const { at, receive } = world();
    at.urlAfterHook = "https://moved.example.test/v1/github/webhook";
    expect(await receive()).toEqual(["GITHUB_APP_CONFLICT", "webhook_moved"]);
  });

  test("only an owner signed in to the workspace may", async () => {
    const person = (role: "member" | "owner", workspaceId: string) =>
      callerFor(
        {
          kind: "user",
          id: crypto.randomUUID(),
          workspace_id: workspaceId,
          role,
          scopes: ["sessions:read", "sessions:write"],
        },
        { kind: "web" },
        crypto.randomUUID(),
      );
    for (const [by, code] of [
      [person("member", WORKSPACE), "FORBIDDEN"],
      [person("owner", crypto.randomUUID()), "NOT_FOUND"],
    ] as const) {
      const { held, receive } = world({ by });
      expect(await receive()).toMatchObject({ 0: code });
      expect(held).toEqual({ github: "", here: "" });
    }
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RUN = {
    put: [
      "put",
      (s: GitHubAppService) =>
        s.add(caller, WORKSPACE, async () => ({
          role: "author",
          app_id: APP_ID,
          private_key: pem,
        })),
    ],
    delete: [
      "delete",
      (s: GitHubAppService) => s.remove(caller, WORKSPACE, "author"),
    ],
    webhook: [
      "setWebhookSecret",
      (s: GitHubAppService) =>
        s.setWebhookSecret(caller, WORKSPACE, CONNECTION, {
          secret: "webhook-secret-value",
        }),
    ],
  } as const;

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );
  const AMBIGUOUS = error(
    "GITHUB_APP_CONFLICT",
    "This role has several GitHub App connections; name one by its connection_id",
    409,
    { reason_code: "ambiguous_role" },
  );
  const CHANGED = (reason: string) =>
    error(
      "GITHUB_APP_CONFLICT",
      "The author GitHub App changed; nothing was stored",
      409,
      { reason_code: reason },
    );

  const ROWS: [keyof typeof RUN, Record<string, unknown>, unknown][] = [
    [
      "put",
      {
        outcome: "stored",
        app: { ...RECORD, role: "author" },
        pinsCleared: 0,
        pinsRestored: 0,
      },
      RECEIPT,
    ],
    ["put", { outcome: "actor_inactive" }, INACTIVE],
    ["put", { outcome: "outranked" }, OUTRANKED],
    ["put", { outcome: "workspace_not_found" }, NOT_FOUND],
    ["put", { outcome: "not_found" }, NOT_FOUND],
    [
      "put",
      { outcome: "app_id_mismatch" },
      error(
        "BAD_REQUEST",
        "This connection is another App: add that App as a new connection instead",
        400,
        { reason_code: "app_id_mismatch" },
      ),
    ],
    [
      "put",
      { outcome: "same_app" },
      error(
        "GITHUB_APP_CONFLICT",
        "Another GitHub App connection of the workspace is this App; GitHub refuses an approval from the App that opened the pull request",
        409,
        { reason_code: "same_app" },
      ),
    ],
    [
      "put",
      { outcome: "no_author_app" },
      error(
        "GITHUB_APP_CONFLICT",
        "Register the author GitHub App before the reviewer App",
        409,
        { reason_code: "no_author_app" },
      ),
    ],
    ["put", { outcome: "author_app_exists" }, CHANGED("author_app_exists")],
    ["put", { outcome: "author_app_changed" }, CHANGED("author_app_changed")],
    ["put", { outcome: "ambiguous_role" }, AMBIGUOUS],
    [
      "put",
      { outcome: "in_use_for_user_link" },
      error(
        "GITHUB_APP_CONFLICT",
        "People link their GitHub accounts with this App",
        409,
        { reason_code: "in_use_for_user_link" },
      ),
    ],
    ["delete", { outcome: "deleted", appId: APP_ID, usage: {} }, RECEIPT],
    ["delete", { outcome: "not_found" }, NOT_FOUND],
    ["delete", { outcome: "actor_inactive" }, INACTIVE],
    ["delete", { outcome: "outranked" }, OUTRANKED],
    ["delete", { outcome: "ambiguous_role" }, AMBIGUOUS],
    [
      "delete",
      { outcome: "in_use_for_user_link" },
      error(
        "GITHUB_APP_CONFLICT",
        "People link their GitHub accounts with this App; choose another author App for that first",
        409,
        { reason_code: "in_use_for_user_link" },
      ),
    ],
    // Only a write that stores answers `stored`.
    ["delete", { outcome: "stored" }, NOT_FOUND],
    ["webhook", { outcome: "stored", receiptId: RECEIPT }, RECEIPT],
    ["webhook", { outcome: "not_found" }, NOT_FOUND],
    ["webhook", { outcome: "actor_inactive" }, INACTIVE],
    ["webhook", { outcome: "outranked" }, OUTRANKED],
    // A kind no write answers, or a name every object inherits, is not found.
    ...(["put", "delete", "webhook"] as const).flatMap(
      (method): [keyof typeof RUN, Record<string, unknown>, unknown][] =>
        ["somewhere_else", "toString", "constructor", "__proto__"].map(
          (outcome) => [method, { outcome }, NOT_FOUND],
        ),
    ),
  ];

  const directory = {
    async describe() {
      return { ...profile, permissions: {} };
    },
  } as unknown as GitHubAppDirectory;

  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}`, async () => {
      const [storeMethod, run] = RUN[method];
      const store = {
        async get() {
          return { ...RECORD, role: "author" };
        },
        async ofRole() {
          return [{ ...RECORD, role: "author" }];
        },
        [storeMethod]: async () => result,
      } as unknown as GitHubAppStore;
      const service = createGitHubAppService({
        authorization: createAuthorizationPolicy(),
        store,
        directory,
        apiBase: "https://api.github.com",
        repositories: () => [],
        changed: async () => {},
        newId: () => RECEIPT,
      });
      let seen: unknown;
      try {
        seen = (await run(service)).receipt_id;
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) throw thrown;
        seen = {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      expect(seen).toEqual(expected);
    });
  }
});
