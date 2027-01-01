import {
  MEMORY_BODY_MAX_BYTES,
  type MemoryHarvestRefusalReason,
  memoryPathSchema,
} from "@werft-ai/contracts";
import {
  checkedAside,
  type FindSecretsOptions,
  findSecrets,
  HIDDEN,
  REDACTED,
  replaceSecrets,
} from "@werft-ai/system";
import { INSTRUCTION_PATTERNS, nfkc } from "../text-checks.ts";

export type MemoryFileVerdict =
  | { kind: "clean" }
  | { kind: "quarantined"; findings: string[] }
  | {
      kind: "refused";
      reason: MemoryHarvestRefusalReason;
      /** Where the secrets are, for the person who writes the file. */
      lines?: number[];
    };

const encoder = new TextEncoder();

export const bodyBytes = (body: string): number => encoder.encode(body).length;

// PostgreSQL text cannot hold it, so a body with one is never stored.
const NUL = String.fromCharCode(0);

/**
 * What one file a session wrote to its agent's memory folder earns, checked
 * in this order: its path (hidden or control characters refuse it too), a NUL
 * in its body, its size, a secret, then instruction patterns and hidden text,
 * which hold the revision back rather than refuse it. A check that throws
 * refuses.
 */
export function checkMemoryFile(input: {
  path: string;
  body: string;
}): MemoryFileVerdict {
  try {
    if (
      !memoryPathSchema.safeParse(input.path).success ||
      input.path.match(HIDDEN) !== null
    ) {
      return { kind: "refused", reason: "path" };
    }
    if (input.body.includes(NUL)) {
      return { kind: "refused", reason: "check_failed" };
    }
    const bytes = bodyBytes(input.body);
    if (bytes === 0 || bytes > MEMORY_BODY_MAX_BYTES) {
      return { kind: "refused", reason: "size" };
    }
    const lines = memorySecretLines(input.body);
    if (lines.length > 0) return { kind: "refused", reason: "secret", lines };
    const findings = instructionFindings(input.body);
    return findings.length > 0
      ? { kind: "quarantined", findings }
      : { kind: "clean" };
  } catch {
    return { kind: "refused", reason: "check_failed" };
  }
}

/**
 * The 1-based numbers of every line of a memory file that holds a part of a
 * secret. Throws for a text that could not be checked.
 */
export function memorySecretLines(
  body: string,
  options?: FindSecretsOptions,
): number[] {
  const lines = new Set<number>();
  for (const { line, start, end } of findSecrets(body, "file", options)) {
    const parts = body.slice(start, end).trimEnd().split("\n");
    for (const at of parts.keys()) lines.add(line + at);
  }
  return [...lines].sort((a, b) => a - b);
}

/** The texts of memory files with every secret `checkMemoryFile` refuses hidden. */
export const maskMemorySecrets = (
  bodies: readonly string[],
): Promise<string[]> =>
  checkedAside(() =>
    bodies.map((body) =>
      replaceSecrets(body, findSecrets(body, "file"), () => REDACTED),
    ),
  );

function instructionFindings(body: string): string[] {
  const found = new Set<string>();
  for (const line of body.split("\n")) {
    if (line.match(HIDDEN) !== null) found.add("hidden_text");
    const plain = nfkc(line).replace(HIDDEN, "").toLowerCase();
    for (const { id, pattern } of INSTRUCTION_PATTERNS) {
      if (pattern.test(plain)) found.add(id);
    }
  }
  return [...found].sort();
}
