import { writeSync } from "node:fs";
import { createLogger } from "@werft-ai/observability";

// Preloaded into a spawned command that writes no log line without a
// database: one line on stderr as the process exits, under whatever name the
// entry point gave the process by then.
process.on("exit", () => {
  createLogger({
    sinks: [
      {
        write: (record) => {
          writeSync(2, `${JSON.stringify(record)}\n`);
        },
      },
    ],
  }).info("process exiting");
});
