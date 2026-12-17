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

// A stored row can carry what the types rule out; only "allow" opens.
test.each([null, undefined, "", "Review", "allow_once"])(
  "chosen %p outside the enum, switch off, guests absent → review",
  (chosen) => {
    expect(
      personalPostMode({
        chosen: chosen as unknown as PersonalPostMode,
        reviewAll: false,
        guests: "absent",
      }),
    ).toBe("review");
  },
);

// The switch is on only for a stored true, as the setting reads it.
test.each(["true", 1, {}])(
  "review switch %p that is not true, chosen allow, guests absent → allow",
  (reviewAll) => {
    expect(
      personalPostMode({
        chosen: "allow",
        reviewAll: reviewAll as unknown as boolean,
        guests: "absent",
      }),
    ).toBe("allow");
  },
);
