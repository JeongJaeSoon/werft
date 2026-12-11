import { randomBytes, randomUUID } from "node:crypto";
import type { SessionScope } from "@werft-ai/contracts";
import {
  type ApiKeyKind,
  type ApiKeyRecord,
  type ApiKeyRevocation,
  createApiKey,
  type Database,
  findApiKey,
  revokeApiKey,
  touchApiKey,
} from "@werft-ai/db";
import { hashToken } from "@werft-ai/platform";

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
  kind?: ApiKeyKind;
  createdByUserId?: string;
};

export interface ApiKeyWriter {
  create(input: NewApiKey): Promise<void>;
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

  async create(input: NewApiKey): Promise<void> {
    await createApiKey(this.db, input);
  }

  revoke(keyId: string): Promise<ApiKeyRevocation> {
    return revokeApiKey(this.db, keyId);
  }
}

// Inside a workspace the CLI issues a member's personal key only: no key
// acts across a workspace as itself, and an agent's key is issued by a
// person who administers that agent.
export type KeyIssue =
  | { ownerId: string; scopes: readonly SessionScope[] }
  | {
      workspaceId: string;
      scopes: readonly SessionScope[];
      personalFor: string;
    };

export async function issueApiKey(
  writer: Pick<ApiKeyWriter, "create">,
  input: KeyIssue,
  generate: () => string = generateApiKey,
): Promise<{ keyId: string; plaintext: string }> {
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
  await writer.create({
    id: keyId,
    ownerId: normalizedOwnerId,
    keyHash: hashApiKey(plaintext),
    scopes: input.scopes,
    ...("workspaceId" in input
      ? {
          workspaceId: normalizedOwnerId,
          kind: "personal" as const,
          createdByUserId: input.personalFor,
        }
      : { kind: "operator" as const }),
  });
  return { keyId, plaintext };
}

// The keys command ran from this path before it moved to cli/keys.ts. Docs
// and charts from earlier releases still run it here, until the next release.
if (import.meta.main) {
  const { runCommand } = await import("../cli/keys.ts");
  await runCommand();
}
