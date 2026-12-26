import { describe, expect, test } from "bun:test";

import { auditReadRequestSchema } from "./session-share-requests.ts";

const parse = (body: object) => auditReadRequestSchema.safeParse(body);

describe("an audit read request", () => {
  test("takes one of the five categories and no other", () => {
    for (const justification_category of [
      "security_incident",
      "legal_request",
      "subject_request",
      "incident_support",
      "other",
    ]) {
      expect(parse({ justification_category }).success).toBe(true);
    }
    for (const justification_category of ["curiosity", "", "  "]) {
      expect(parse({ justification_category }).success).toBe(false);
    }
  });

  test("trims the reference, keeps 1 to 200 characters and reads a blank one as left out", () => {
    const reference = (justification_reference: string) =>
      parse({ justification_reference });
    expect(
      reference(`  ${"r".repeat(200)}  `).data?.justification_reference,
    ).toBe("r".repeat(200));
    expect(reference("r".repeat(201)).success).toBe(false);
    expect(reference("   ").data?.justification_reference).toBeUndefined();
    for (const bad of ["a\u0000b", "a\ud800b"]) {
      expect(reference(bad).success).toBe(false);
    }
  });
});
