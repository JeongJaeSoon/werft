import { countUncollectedSessions, forgetLostCheckpoints } from "@werft-ai/db";
import { createLogger, startProcess } from "@werft-ai/observability";
import {
  checkpointStorageConfigFromEnv,
  forgetLostCheckpointObjects,
} from "../api/checkpoints.ts";
import { withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";
import { readArgs, UNREADABLE_ARGS } from "./cli-args.ts";

/**
 * Gives up the checkpoints an emptied bucket lost, so the API starts again
 * without a reset (forgetLostCheckpointObjects, forgetLostCheckpoints). A
 * one-shot on the API image with the API's object store settings and
 * `DATABASE_URL`, run while the API is down: `scripts/local.sh
 * forget-lost-checkpoints`. Without `--bucket <name>` it prints the bucket it
 * looks at and how many sessions it would give up; with that name it does, and
 * prints what was lost, one session per line.
 */
export async function runCommand(argv: readonly string[]): Promise<void> {
  const { bucket } = readArgs(
    argv,
    { bucket: { type: "string" } },
    () => new Error(`${UNREADABLE_ARGS}; it takes --bucket <name> alone`),
    { positionals: false },
  ).values;
  const config = checkpointStorageConfigFromEnv(process.env);
  if (config === "disabled") {
    throw new Error(
      "CHECKPOINT_OBJECT_STORE=disabled stores no checkpoint objects to lose",
    );
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  await withJobDatabase(
    "forget-lost-checkpoints",
    databaseUrl,
    createLogger(),
    async ({ db }) => {
      const { sessions, lost } = await forgetLostCheckpointObjects(config, {
        bucket,
        countSessions: () => countUncollectedSessions(db),
        forget: () => forgetLostCheckpoints(db, new Date()),
      });
      if (sessions === 0) {
        console.log(
          "No checkpoint is missing from the bucket; nothing to forget",
        );
        return;
      }
      console.log(
        `Checkpoint bucket ${config.bucket} is empty, and ${sessions} session(s) have checkpoints that were in it`,
      );
      if (lost === undefined) {
        console.log(
          "Nothing was changed. If that is this installation's bucket and its contents cannot be brought back, run the command again with --bucket and its name to give those checkpoints up",
        );
        return;
      }
      console.log(
        `Lost the checkpoints of ${lost.held.length + lost.unchanged.length} session(s): ${lost.held.length} now wait in recovery_required (resume refuses; decide start_fresh or close), ${lost.unchanged.length} keep their state`,
      );
      for (const id of lost.held) console.log(`recovery_required ${id}`);
      for (const id of lost.unchanged) console.log(`unchanged ${id}`);
    },
  );
}

if (import.meta.main) {
  startProcess({ service: LOG_SERVICES.cli });
  await runCommand(process.argv.slice(2));
}
