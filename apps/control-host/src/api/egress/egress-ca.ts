import { createPostgresEgressCaStore, type Database } from "@werft-ai/db";
import type { EgressCaStore, SecretKey } from "@werft-ai/platform";
import { loadSecretKey } from "../catalog-config.ts";

/**
 * `load` at the first ask, and its key from then on without loading again.
 * A load that throws is not kept: the next ask throws the same way.
 */
export function keyReadOnce(load: () => SecretKey): () => SecretKey {
  let key: SecretKey | undefined;
  return () => {
    key ??= load();
    return key;
  };
}

/** This process's master key, as server startup loaded it. */
const processKey = keyReadOnce(() => loadSecretKey(process.env));

/**
 * The certificate authority's store over `db`. With no `secretKey` handed
 * in, the master key is the process's own, read at the first sealing or
 * opening and once for the process. A key that cannot be loaded throws from
 * that use: no authority is made and no leaf signed without one.
 */
export function egressCaStoreOf(
  db: Database,
  secretKey?: SecretKey,
  own: () => SecretKey = processKey,
): EgressCaStore {
  return createPostgresEgressCaStore(db, () => secretKey ?? own());
}
