import { readFile } from "node:fs/promises";
import type {
  PushScanFile,
  PushScanner,
  PushScanResult,
} from "../action/ports/push-scan.ts";

/**
 * A push's scan in this process: each line holding one of `state.secrets` is
 * a finding of the rule `test-secret`. `state.answer` is what it answers
 * instead, as a scan that broke off does, and `state.scanned` the names of
 * what it was given.
 */
export function inProcessPushScanner(
  state: {
    secrets?: readonly string[];
    answer?: PushScanResult;
    scanned?: string[];
  } = {},
): PushScanner {
  const found = async ({ from }: PushScanFile, at: number) => {
    const text = await readFile(from, "utf8");
    return text
      .split("\n")
      .flatMap((content, index) =>
        (state.secrets ?? []).some((secret) => content.includes(secret))
          ? [{ at, rule: "test-secret", line: index + 1, lastLine: index + 1 }]
          : [],
      );
  };
  return {
    async scan(files) {
      state.scanned?.push(...files.map(({ path }) => path));
      if (state.answer !== undefined) return state.answer;
      const findings = await Promise.all(files.map(found));
      return { kind: "scanned", findings: findings.flat() };
    },
  };
}
