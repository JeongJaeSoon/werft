// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names sessions/ uses, not a barrel over the directory.
export { TERMINATE_DEADLINE_MS } from "./session-scheduler.ts";
export {
  chooseWorkerIsolation,
  type InstalledRuntimes,
  type WorkerIsolationChoice,
} from "./worker-isolation.ts";
