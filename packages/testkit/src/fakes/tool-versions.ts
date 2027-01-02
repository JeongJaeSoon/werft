import { createHash } from "node:crypto";

/**
 * Versions of one tool, `<major>.<n>.0`, of lines as long as a list may have
 * them: two lots of different majors are each a list that can be read, and
 * together more than one.
 */
export function halfAListOfVersions(major: number) {
  const file = {
    file: "f".repeat(200),
    sha256: createHash("sha256").update("any").digest("hex"),
  };
  const line = {
    at: "2026-11-01T00:00:00.000Z",
    tag: "t".repeat(200),
    files: { "linux-x64": file, "linux-arm64": file },
  };
  return Object.fromEntries(
    Array.from({ length: 90_000 }, (_, n) => [`${major}.${n}.0`, line]),
  );
}
