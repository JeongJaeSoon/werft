import {
  type ApiKeyRecord,
  type Database,
  findApiKey,
  touchApiKey,
} from "@werft-ai/db";
import { hashToken } from "@werft-ai/platform";
import { mint } from "@werft-ai/system";

export interface ApiKeyStore {
  /** `touchDue`: the key's last use is older than the touch interval. */
  find(
    keyHash: Uint8Array,
  ): Promise<(ApiKeyRecord & { touchDue?: boolean }) | null>;
  /** Absent on stores that keep no last use. */
  touch?(keyId: string): Promise<unknown>;
}

export const hashApiKey = hashToken;

export const generateApiKey = () => mint("apiKey");

export class DatabaseApiKeyStore implements ApiKeyStore {
  constructor(private readonly db: Database) {}

  find(keyHash: Uint8Array) {
    return findApiKey(this.db, keyHash);
  }

  touch(keyId: string) {
    return touchApiKey(this.db, keyId);
  }
}
