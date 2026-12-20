import { randomBytes, randomUUID } from "node:crypto";
import type { SessionScope } from "@werft-ai/contracts";
import {
  type ApiKeyKind,
  type ApiKeyRecord,
  type ApiKeyRevocation,
  createApiKeyWithinLifetime,
  type Database,
  findApiKey,
  revokeApiKey,
  touchApiKey,
} from "@werft-ai/db";
import { hashToken, UsageError } from "@werft-ai/platform";

export interface ApiKeyStore {
  /** `touchDue`: the key's last use is older than the touch interval. */
  find(
    keyHash: Uint8Array,
  ): Promise<(ApiKeyRecord & { touchDue?: boolean }) | null>;
  /** Absent on stores that keep no last use. */
  touch?(keyId: string): Promise<unknown>;
}

export type NewApiKey = {
  id: string;
  ownerId: string;
  keyHash: Uint8Array;
  scopes: readonly SessionScope[];
  workspaceId?: string;
  kind: ApiKeyKind;
  createdByUserId?: string;
  /** Absent: the expiry a key issued blank gets. */
  expiresInDays?: number;
};

export interface ApiKeyWriter {
  /**
   * The expiry the key got inside its kind's lifetime (null: none), or the
   * kind's maximum when the expiry asked for is past it and no key was made.
   */
  create(
    input: NewApiKey,
  ): Promise<{ expiresAt: Date | null } | { beyondMaxDays: number }>;
  revoke(keyId: string): Promise<ApiKeyRevocation>;
}

export const hashApiKey = hashToken;

export function generateApiKey(): string {
  return `csp_${randomBytes(32).toString("base64url")}`;
}

export class DatabaseApiKeyStore implements ApiKeyStore, ApiKeyWriter {
  constructor(private readonly db: Database) {}

  find(keyHash: Uint8Array) {
    return findApiKey(this.db, keyHash);
  }

  touch(keyId: string) {
    return touchApiKey(this.db, keyId);
  }

  create(input: NewApiKey) {
    return createApiKeyWithinLifetime(this.db, input);
  }

  revoke(keyId: string): Promise<ApiKeyRevocation> {
    return revokeApiKey(this.db, keyId);
  }
}

// The CLI issues operator keys only. A personal key is issued for a signed-in
// member (by the HTTP route; tests may build one here), and an agent's key by
// a person who administers that agent.
export type KeyIssue = { expiresInDays?: number } & (
  | { ownerId: string; scopes: readonly SessionScope[] }
  | {
      workspaceId: string;
      scopes: readonly SessionScope[];
      personalFor: string;
    }
);

export async function issueApiKey(
  writer: Pick<ApiKeyWriter, "create">,
  input: KeyIssue,
  generate: () => string = generateApiKey,
): Promise<{ keyId: string; plaintext: string; expiresAt: Date | null }> {
  const ownerId = "workspaceId" in input ? input.workspaceId : input.ownerId;
  const normalizedOwnerId = ownerId.trim();
  if (!normalizedOwnerId) {
    throw new Error("owner_id must not be empty");
  }
  if (input.scopes.length === 0) {
    throw new Error("an API key needs at least one scope");
  }
  const plaintext = generate();
  const keyId = randomUUID();
  const created = await writer.create({
    id: keyId,
    ownerId: normalizedOwnerId,
    keyHash: hashApiKey(plaintext),
    scopes: input.scopes,
    ...(input.expiresInDays === undefined
      ? {}
      : { expiresInDays: input.expiresInDays }),
    ...("workspaceId" in input
      ? {
          workspaceId: normalizedOwnerId,
          kind: "personal" as const,
          createdByUserId: input.personalFor,
        }
      : { kind: "operator" as const }),
  });
  if ("beyondMaxDays" in created) {
    throw new UsageError(
      `--expires-in-days is at most ${created.beyondMaxDays} for this kind of key`,
    );
  }
  return { keyId, plaintext, expiresAt: created.expiresAt };
}

// Run as a command, this path must fail: exiting 0 would read as a key issued.
if (import.meta.main) {
  console.error(
    "keys moved to apps/control-host/src/cli/keys.ts; run it there",
  );
  process.exit(1);
}
