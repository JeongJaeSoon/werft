import {
  createLogger,
  type StructuredLogger,
  setLogIdentity,
} from "@werft-ai/observability";
import { UsageError } from "@werft-ai/platform";
import { createStorageS3Client, S3_REQUEST_BOUNDS } from "@werft-ai/storage";
import { openJobDatabase, reportUncaught } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";

/** The database and object store client a one-shot job over the bucket opens. */
export function openJobConnections(input: {
  s3: Parameters<typeof createStorageS3Client>[0]["s3"];
  databaseUrl: string;
  logger: StructuredLogger;
  poolName: string;
}) {
  const database = openJobDatabase(
    input.poolName,
    input.databaseUrl,
    input.logger,
  );
  const client = createStorageS3Client(
    { s3: input.s3 },
    S3_REQUEST_BOUNDS,
    (message, fields) => input.logger.warn(message, fields),
  );
  return {
    client,
    db: database.db,
    async close() {
      client.destroy();
      await database.close();
    },
  };
}

/**
 * Runs a job's entry point with a logger at `LOG_LEVEL` and exits with its
 * code. A `UsageError` is one `error: <message>` line, exit 1; any other throw
 * is reportUncaught's, exit 1.
 */
export async function exitWithJob(
  run: (logger: StructuredLogger) => Promise<number>,
): Promise<never> {
  setLogIdentity({ service: LOG_SERVICES.cli });
  const logger = createLogger(
    process.env.LOG_LEVEL === undefined ? {} : { level: process.env.LOG_LEVEL },
  );
  let code: number;
  try {
    code = await run(logger);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`error: ${error.message}`);
    } else {
      reportUncaught(error);
    }
    code = 1;
  }
  process.exit(code);
}
