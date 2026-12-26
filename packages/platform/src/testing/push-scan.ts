import { readFile } from "node:fs/promises";
import type {
  PushScanFile,
  PushScanner,
  PushScanResult,
} from "../action/ports/push-scan.ts";

/**
 * A push's scan in this process: each place holding one of `state.secrets`,
 * which may be several lines, is a finding of the rule `test-secret`.
 * `state.answer` is what it answers instead, for the files it answers, as a
 * scan that broke off does, and `state.scanned` the names of what it was given.
 */
export function inProcessPushScanner(
  state: {
    secrets?: readonly string[];
    answer?: (names: readonly string[]) => PushScanResult | undefined;
    scanned?: string[];
  } = {},
): PushScanner {
  const found = async (file: PushScanFile, at: number) => {
    const text =
      "from" in file
        ? await readFile(file.from, "utf8")
        : Buffer.from(file.bytes).toString("utf8");
    return (state.secrets ?? []).flatMap((secret) =>
      text
        .split(secret)
        .slice(0, -1)
        .map((_, index, parts) => {
          const line = parts
            .slice(0, index + 1)
            .join(secret)
            .split("\n").length;
          const lastLine = line + secret.split("\n").length - 1;
          return { at, rule: "test-secret", line, lastLine };
        }),
    );
  };
  return {
    async scan(files) {
      const names = files.map(({ path }) => path);
      state.scanned?.push(...names);
      const findings = await Promise.all(files.map(found));
      return (
        state.answer?.(names) ?? { kind: "scanned", findings: findings.flat() }
      );
    },
  };
}
