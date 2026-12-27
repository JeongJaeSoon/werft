import { type LogRecord, withoutWords } from "@werft-ai/observability";
import {
  createLogForwarder,
  type LogForwarder,
} from "@werft-ai/system/log-forward";

/** Lines written before the first claim or turn says where they go. */
const HELD_BYTES = 256 * 1024;

/**
 * This process's log lines on their way to the api: the logger's copy, with
 * no word an engine or a command said, and where it is held until it goes.
 */
export function createWorkerLogLines(): {
  lines: LogForwarder;
  forward: (record: LogRecord) => void;
} {
  const lines = createLogForwarder({ heldBytes: HELD_BYTES });
  return { lines, forward: (record) => lines.write(withoutWords(record)) };
}
