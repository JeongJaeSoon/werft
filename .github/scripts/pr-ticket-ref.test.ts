import { describe, expect, test } from "bun:test";
import { hasTicketRef } from "./pr-ticket-ref.ts";

describe("hasTicketRef", () => {
  test.each(["Fixes 94S-3090", "Part of 94S-1", "refs 94s-22"])(
    "%s passes, anywhere in the body",
    (line) => {
      expect(hasTicketRef(`요약\n\n${line}\n\n끝`)).toBe(true);
    },
  );

  test.each(["", "티켓 없음", "Refs ABC-1", "Fixes 94S-", "Closes 94S-5"])(
    "%j fails",
    (body) => {
      expect(hasTicketRef(body)).toBe(false);
    },
  );
});
