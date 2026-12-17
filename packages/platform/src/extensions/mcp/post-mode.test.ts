import { expect, test } from "bun:test";
import {
  type PersonalPostGuests,
  type PersonalPostMode,
  personalPostMode,
} from "./post-mode.ts";

// Every combination: chosen × review switch × guests → mode.
const TABLE: [
  PersonalPostMode,
  boolean,
  PersonalPostGuests,
  PersonalPostMode,
][] = [
  ["allow", false, "absent", "allow"],
  ["allow", false, "present", "review"],
  ["allow", false, "unknown", "review"],
  ["allow", true, "absent", "review"],
  ["allow", true, "present", "review"],
  ["allow", true, "unknown", "review"],
  ["review", false, "absent", "review"],
  ["review", false, "present", "review"],
  ["review", false, "unknown", "review"],
  ["review", true, "absent", "review"],
  ["review", true, "present", "review"],
  ["review", true, "unknown", "review"],
];

test.each(TABLE)(
  "chosen %s, review switch %p, guests %s → %s",
  (chosen, reviewAll, guests, mode) => {
    expect(personalPostMode({ chosen, reviewAll, guests })).toBe(mode);
  },
);
