import { describe, expect, test } from "bun:test";

import {
  auditReadRequestSchema,
  setSessionShareRequestSchema,
} from "./session-share-requests.ts";

const parse = (body: object) => auditReadRequestSchema.safeParse(body);

test("a share names whoever only views it among those it names", () => {
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
  const shares = (body: object) =>
    setSessionShareRequestSchema.safeParse(body).success;
  for (const [scope, ids] of [
    ["people", "user_ids"],
    ["team", "team_ids"],
  ] as const) {
    const named = { scope, [ids]: [a] };
    expect(shares(named)).toBe(true);
    expect(shares({ ...named, [`view_only_${ids}`]: [a] })).toBe(true);
    expect(shares({ ...named, [`view_only_${ids}`]: [] })).toBe(true);
    expect(shares({ ...named, [`view_only_${ids}`]: [b] })).toBe(false);
    expect(shares({ scope: "workspace", [`view_only_${ids}`]: [a] })).toBe(
      false,
    );
  }
});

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
