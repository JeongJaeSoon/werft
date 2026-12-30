import { expect, test } from "bun:test";
import { readersOf } from "./google-drive.ts";

const NOW = new Date("2026-12-31T00:00:00.000Z");
const user = (more: object = {}) => ({
  type: "user",
  emailAddress: "ada@example.com",
  ...more,
});

test("who can open a file is told whole, or not told", () => {
  const none = { anyone: false, domains: [], groups: [], people: 0 };
  for (const [answer, readers] of [
    [{ permissions: [user(), user()] }, { ...none, people: 2 }],
    [
      { permissions: [user(), { type: "anyone" }] },
      { ...none, anyone: true, people: 1 },
    ],
    [
      {
        permissions: [
          { type: "domain", displayName: "Example" },
          { type: "group", emailAddress: "sales@example.com" },
        ],
      },
      { ...none, domains: ["Example"], groups: ["sales@example.com"] },
    ],
    [
      {
        permissions: [
          user(),
          user({ expirationTime: "2026-12-30T00:00:00Z" }),
          user({ view: "published" }),
        ],
      },
      { ...none, people: 1 },
    ],
    // Someone always has access, so an empty list is not an answer.
    [{ permissions: [] }, null],
    [{}, null],
    [{ permissions: [user()], nextPageToken: "more" }, null],
    [{ permissions: [user(), { type: "team" }] }, null],
    [{ permissions: [user(), { type: "group" }] }, null],
    [{ permissions: [user(), "ada"] }, null],
  ] as const) {
    expect(readersOf(answer, NOW)).toEqual(readers as never);
  }
});
