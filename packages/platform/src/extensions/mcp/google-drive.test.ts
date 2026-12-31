import { expect, test } from "bun:test";
import { outsidersOf, readersOf } from "./google-drive.ts";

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

test("someone of another company is told by the account's own address, and by nothing else", () => {
  const mail = (emailAddress: string) => ({ type: "user", emailAddress });
  const company = (displayName: string) => ({ type: "domain", displayName });
  const ada = "ada@example.com";
  for (const [permissions, email, outside] of [
    [[mail(ada), company("Example.com")], ada, false],
    [[mail(ada), mail("eve@other.example")], ada, true],
    [[mail(ada), company("other.example")], ada, true],
    [
      [mail(ada), { type: "group", emailAddress: "g@other.example" }],
      ada,
      true,
    ],
    [[mail(ada), mail("bot@p.iam.gserviceaccount.com")], ada, false],
    [[mail(ada), mail("eve@other.example")], null, null],
    [[mail(ada)], "ada@gmail.com", null],
    [[mail(ada), { type: "group", displayName: "Sales" }], ada, null],
    [
      [mail(ada), { type: "group", displayName: "Sales" }, mail("e@o.example")],
      ada,
      true,
    ],
    [[{ type: "anyone" }], ada, null],
    [
      [mail(ada), { ...mail("e@o.example"), expirationTime: "2026-12-30" }],
      ada,
      false,
    ],
  ] as const) {
    expect([permissions, outsidersOf({ permissions }, NOW, email)]).toEqual([
      permissions,
      outside,
    ] as never);
  }
});
