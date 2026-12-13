import { randomUUID } from "node:crypto";
import { SESSION_SCOPE_VALUES } from "@werft-ai/contracts";
import { type ApiKeyRecord, apiKeys, type Database } from "@werft-ai/db";
import {
  type ApiKeyStore,
  DatabaseApiKeyStore,
  generateApiKey,
  hashApiKey,
} from "../keys.ts";

const keys = new Map<string, ApiKeyRecord>();
const tokens = new Map<string, string>();

const hex = (keyHash: Uint8Array) => Buffer.from(keyHash).toString("hex");

/**
 * The `Authorization` value of an operator key of `ownerId` holding every
 * scope, minted on first use. `testKeyStore` resolves it with the owner id as
 * the key's id, so the caller is named as a test caller of that owner is;
 * `storedKeys` resolves it to a stored row.
 */
export function bearerFor(ownerId: string): string {
  let token = tokens.get(ownerId);
  if (token === undefined) {
    token = generateApiKey();
    tokens.set(ownerId, token);
    keys.set(hex(hashApiKey(token)), {
      id: ownerId,
      ownerId,
      workspaceId: null,
      scopes: [...SESSION_SCOPE_VALUES],
      kind: "operator",
      createdByUserId: null,
      creatorRole: null,
    });
  }
  return `Bearer ${token}`;
}

export const testKeyStore: ApiKeyStore = {
  async find(keyHash) {
    return keys.get(hex(keyHash)) ?? null;
  },
};

/**
 * `bearerFor`'s keys as rows of `db`, written on first use, for routes whose
 * writes name the key that made them. The row is inserted directly: these
 * tests name a workspace as the owner, which `createApiKey` refuses for an
 * operator key.
 */
export function storedKeys(db: Database): ApiKeyStore {
  const store = new DatabaseApiKeyStore(db);
  return {
    async find(keyHash) {
      const found = await store.find(keyHash);
      const minted = keys.get(hex(keyHash));
      if (found !== null || minted === undefined) return found;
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
      return store.find(keyHash);
    },
  };
}
