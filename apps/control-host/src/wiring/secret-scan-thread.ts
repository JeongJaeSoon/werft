/** The thread `secret-scan.ts` hands its larger inputs to, one at a time. */
import { parentPort } from "node:worker_threads";
import type { PushScanFile } from "@werft-ai/platform";
import { prepareAllRules } from "@werft-ai/system";
import { scanFiles } from "./secret-scan-files.ts";

export type ScanRequest = {
  readonly files: readonly PushScanFile[];
  readonly timeLimitMs: number;
};

parentPort?.on("message", async ({ files, timeLimitMs }: ScanRequest) => {
  parentPort?.postMessage(await scanFiles(files, timeLimitMs));
});

// Now, so that the first scan does not wait for them.
prepareAllRules();
