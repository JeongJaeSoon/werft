// What a worker or an engine wrote, masked by its workspace's own rules as it
// is taken in, beside Werft's.

import type { LogRecord } from "@werft-ai/observability";
import {
  type CompanyRules,
  checkedWith,
  redactValue,
  SecretFilterError,
} from "@werft-ai/system";
import type { EngineRecord } from "./ports.ts";

/** What tells a line apart from others, and is none of its words. */
function maskedLine(line: LogRecord): LogRecord {
  const { timestamp, level, trace_id, span_id, ...words } = line;
  return {
    ...redactValue(words),
    timestamp,
    level,
    ...(trace_id === undefined ? {} : { trace_id }),
    ...(span_id === undefined ? {} : { span_id }),
  };
}

/** Null for a line that could not be checked: it goes nowhere. */
export async function lineByRules(
  rules: CompanyRules | null,
  line: LogRecord,
): Promise<LogRecord | null> {
  if (rules === null) return line;
  try {
    return await checkedWith({ rules }, () => maskedLine(line));
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    return null;
  }
}

/** One that could not be checked goes without its words. */
export async function recordByRules<T>(
  rules: CompanyRules | null,
  record: EngineRecord<T>,
): Promise<EngineRecord<T>> {
  if (rules === null) return record;
  const worded = await checkedWith({ rules }, record.worded).then(
    (checked) => () => checked,
    (error: unknown) => () => {
      throw error;
    },
  );
  return { ...record, worded };
}
