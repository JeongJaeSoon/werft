import { randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SESSION_SCOPE_VALUES,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import { type ApiKeyRecord, apiKeys, type Database } from "@werft-ai/db";
import type { IdentityStore, ResolvedWebSession } from "@werft-ai/platform";
import { generateWebSessionToken, hashWebSessionToken } from "../auth.ts";
import { keyMayCall } from "../key-routes.ts";
import {
  type ApiKeyStore,
  DatabaseApiKeyStore,
  generateApiKey,
  hashApiKey,
} from "../keys.ts";

const keys = new Map<string, ApiKeyRecord>();
const tokens = new Map<string, string>();
const keyTokens = new Map<string, string>();
const ownersOf = new Map<string, string>();

const hex = (keyHash: Uint8Array) => Buffer.from(keyHash).toString("hex");

/**
 * The `Authorization` value of a personal key of `ownerId` holding every
 * scope, minted on first use. `testKeyStore` resolves it with the owner id as
 * the key's id, so the caller is named as a test caller of that owner is;
 * `storedKeys` resolves it to a stored row.
 */
export function bearerFor(ownerId: string): string {
  return mintKey(tokens, ownerId, true);
}

/**
 * The same key as `bearerFor`'s, for a test that means an API key on a route
 * only a person may call: `asPerson` leaves it a key, so the /v1 middleware
 * refuses it.
 */
export function keyBearerFor(ownerId: string): string {
  return mintKey(keyTokens, ownerId, false);
}

function mintKey(
  table: Map<string, string>,
  ownerId: string,
  standsForPerson: boolean,
): string {
  let token = table.get(ownerId);
  if (token === undefined) {
    token = generateApiKey();
    table.set(ownerId, token);
    if (standsForPerson) ownersOf.set(token, ownerId);
    keys.set(hex(hashApiKey(token)), {
      id: ownerId,
      ownerId,
      workspaceId: null,
      scopes: [...SESSION_SCOPE_VALUES],
      kind: "personal",
      createdByUserId: null,
      creatorRole: null,
    });
  }
  return `Bearer ${token}`;
}

const people = new Map<string, ResolvedWebSession>();
const cookies = new Map<string, string>();

function cookieOf(ownerId: string): string {
  let cookie = cookies.get(ownerId);
  if (cookie === undefined) {
    const token = generateWebSessionToken();
    cookie = `${WEB_SESSION_COOKIE_NAME}=${token}`;
    cookies.set(ownerId, cookie);
    // The person carries the owner's id, as the key above does.
    people.set(hex(hashWebSessionToken(token)), {
      sessionId: randomUUID(),
      userId: ownerId,
      email: "admin@example.com",
      displayName: "admin",
      locale: null,
      workspaceId: ownerId,
      role: "owner",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  }
  return cookie;
}

/**
 * `identity` that also knows the people `asPerson` signs in. An identity the
 * test brought answers for every other cookie.
 */
export function withTestPeople(identity?: IdentityStore): IdentityStore {
  return new Proxy((identity ?? {}) as IdentityStore, {
    get(target, property) {
      if (property === "resolveWebSession") {
        return async (tokenHash: Uint8Array) =>
          people.get(hex(tokenHash)) ??
          (await target.resolveWebSession?.(tokenHash)) ??
          null;
      }
      if (property === "renewWebSession") {
        return async (sessionId: string, ...rest: [number, number]) =>
          [...people.values()].some((person) => person.sessionId === sessionId)
            ? null
            : ((await target.renewWebSession?.(sessionId, ...rest)) ?? null);
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * A route no key may call is a signed-in person's. A request that names the
 * key of `bearerFor` for one is sent as an owner of its workspace instead, so route
 * tests keep driving a handler with its services faked while the key
 * allowlist is tested on its own (key-routes.test.ts).
 */
export function asPerson(
  input: Request | string | URL,
  init?: RequestInit,
): [Request | string | URL, RequestInit | undefined] {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const token = /^Bearer (\S+)$/.exec(headers.get("Authorization") ?? "")?.[1];
  const ownerId = token === undefined ? undefined : ownersOf.get(token);
  if (ownerId === undefined) return [input, init];
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const path = new URL(
    input instanceof Request ? input.url : String(input),
    "http://localhost",
  ).pathname;
  if (keyMayCall("personal", method, path)) return [input, init];
  return [input, { ...init, headers: signedIn(ownerId, headers) }];
}

/** `headers` as the browser of the person `asPerson` signs in sends them. */
export function signedIn(ownerId: string, init?: HeadersInit): Headers {
  const headers = new Headers(init);
  headers.delete("Authorization");
  // Beside any cookie the test sends, such as a sign-in flow's.
  headers.set(
    "Cookie",
    [headers.get("Cookie"), cookieOf(ownerId)].filter(Boolean).join("; "),
  );
  headers.set(CSRF_HEADER_NAME, CSRF_HEADER_VALUE);
  return headers;
}

export const testKeyStore: ApiKeyStore = {
  async find(keyHash) {
    return keys.get(hex(keyHash)) ?? null;
  },
};

/**
 * `bearerFor`'s keys as rows of `db`, written on first use, for routes whose
 * writes name the key that made them. The row has the shape of a key with no
 * member behind it (`operator`), which needs no user or membership to stay
 * live; the record read back says `personal`, a kind the routes take.
 */
export function storedKeys(db: Database): ApiKeyStore {
  const store = new DatabaseApiKeyStore(db);
  return {
    async find(keyHash) {
      const found = await store.find(keyHash);
      const minted = keys.get(hex(keyHash));
      if (minted === undefined) return found;
      if (found !== null) return { ...found, kind: minted.kind };
      // A concurrent first use may write the row first; the read decides.
      await db
        .insert(apiKeys)
        .values({
          id: randomUUID(),
          ownerId: minted.ownerId,
          keyHash,
          scopes: [...SESSION_SCOPE_VALUES],
          kind: "operator",
        })
        .catch(() => {});
      const written = await store.find(keyHash);
      return written && { ...written, kind: minted.kind };
    },
  };
}
