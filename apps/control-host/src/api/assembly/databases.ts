import { openSecretBox } from "../../wiring/secret-box.ts";
import { apiCounters } from "../api-metrics.ts";
import { isKeyAway, isStorageUnavailable } from "../app.ts";
import { apiDatabases } from "../databases.ts";
import { createApiPool, sizeApiPool } from "../pool.ts";
import type { Environment } from "./environment.ts";

export type Databases = Awaited<ReturnType<typeof openDatabases>>;

/** The pools, and the key everything sealed in the database opens with. */
export async function openDatabases(parts: Environment) {
  const { logger, databaseUrl, tracer, startupWait, configuredKey } = parts;
  const counters = apiCounters(logger);
  const onWait = counters.dbConnectionWaits.observe;
  const pool = createApiPool(databaseUrl, logger, undefined, tracer, onWait);
  // Before anything below reads it: the passes that run once per start leave
  // what they could not read to the next start.
  await startupWait(
    "database",
    () => sizeApiPool(pool, logger, process.env.API_MAX_REPLICAS),
    isStorageUnavailable,
  );
  const databases = apiDatabases(databaseUrl, logger, pool);
  const { db, heartbeatDb, beats, storagePressure, rollouts } = databases;
  const { box: secretKey, trouble: keyServiceTrouble } = await startupWait(
    "key service",
    () => openSecretBox(db, configuredKey),
    isKeyAway,
  );
  const listener = { logger, tracer, storagePressure };
  return {
    counters,
    pool,
    databases,
    db,
    heartbeatDb,
    beats,
    storagePressure,
    rollouts,
    secretKey,
    keyServiceTrouble,
    listener,
  };
}
