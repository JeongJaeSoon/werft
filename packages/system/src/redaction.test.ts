import { describe, expect, test } from "bun:test";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";

import {
  maskSecretShapes,
  REDACTED,
  redactValue,
  sanitizeFields,
  sanitizeText,
} from "./redaction.ts";
import { SecretScrubber } from "./secret-scrubber.ts";

describe("masking", () => {
  test("every way of masking leaves the one marker [REDACTED]", () => {
    const [fake] = fakeSecrets();
    const value = fake?.value ?? "";
    const held = crypto.randomUUID();
    const said = `sent ${value} and ${held}`;
    const outputs = [
      maskSecretShapes(said),
      sanitizeText(said),
      JSON.stringify(sanitizeFields({ error: said, token: held })),
      JSON.stringify(redactValue({ error: said, token: held })),
      new SecretScrubber([value, held]).scrub(said),
    ];
    expect(REDACTED).toBe("[REDACTED]");
    for (const output of outputs) {
      expect(output).toContain(REDACTED);
      expect(output).not.toContain(value);
      expect(output.replaceAll(REDACTED, "")).not.toMatch(/redacted/i);
    }
  });

  test("reads a long input once, whatever it is made of", () => {
    const long = [
      `https://${":".repeat(400_000)}`,
      "ab_a-".repeat(100_000),
      `Bearer ${" ".repeat(400_000)}`,
      `-----BEGIN ${"A ".repeat(200_000)}`,
      `eyJ${"a".repeat(400_000)}`,
      `eyJ${"a".repeat(20)}.eyJ${"-".repeat(400_000)}`,
      "password=x:".repeat(50_000),
    ];
    const started = performance.now();
    for (const text of long) {
      sanitizeText(text);
      maskSecretShapes(text);
    }
    // A pattern that backtracks over these takes minutes.
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
