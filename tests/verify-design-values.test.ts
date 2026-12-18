import { describe, expect, test } from "bun:test";
import {
  combos,
  count,
  DEFAULTS,
  exitCode,
  judge,
  toMarkdown,
  VALUES,
  // @ts-expect-error plain .mjs in scripts/verify
} from "../scripts/verify/design-values.mjs";

type Side = {
  slots: Record<string, Record<string, number | string | null>[]>;
  scrollWidth: number;
  innerWidth: number;
};
const side = (slots: Side["slots"], scrollWidth = 1440): Side => ({
  slots,
  scrollWidth,
  innerWidth: 1440,
});
const find = (rows: { value: string }[], value: string) =>
  rows.find((r) => r.value === value);

describe("judge", () => {
  test("a px value passes at its tolerance and fails one px past it", () => {
    const proto = side({ "page-frame": [{ x: 240, width: 1200 }] });
    expect(
      find(
        judge(proto, side({ "page-frame": [{ x: 240, width: 1200 }] })),
        "page-frame[0].x",
      )?.verdict,
    ).toBe("PASS");
    const off = judge(proto, side({ "page-frame": [{ x: 241, width: 1199 }] }));
    expect(find(off, "page-frame[0].x")).toMatchObject({
      diff: 1,
      verdict: "FAIL",
    });
    expect(find(off, "page-frame[0].width")).toMatchObject({
      diff: -1,
      verdict: "FAIL",
    });
  });

  test("a value that is NaN on either side or both fails, never passes", () => {
    const frame = (x: number) => side({ "page-frame": [{ x, width: 1200 }] });
    for (const [p, i] of [
      [NaN, 240],
      [240, NaN],
      [NaN, NaN],
    ]) {
      expect(find(judge(frame(p), frame(i)), "page-frame[0].x")?.verdict).toBe(
        "FAIL",
      );
    }
  });

  test("a table column ratio that cannot be measured (null) is unconfirmed, never a pass", () => {
    for (const [p, i] of [
      [null, 30],
      [30, null],
      [null, null],
    ]) {
      const rows = judge(
        side({ "table-head": [{ colRatio: p }] }),
        side({ "table-head": [{ colRatio: i }] }),
        { exampleData: true },
      );
      expect(find(rows, "table-head[0].colRatio")).toMatchObject({
        verdict: "UNCONFIRMED",
        reason: "잴 수 없음",
      });
    }
  });

  test("a table column ratio passes within 1% and fails past it, once example data is in the demo", () => {
    const proto = side({ "table-head": [{ colRatio: 30 }, { colRatio: 30 }] });
    const impl = side({
      "table-head": [{ colRatio: 31 }, { colRatio: 31.01 }],
    });
    const rows = judge(proto, impl, { exampleData: true });
    expect(find(rows, "table-head[0].colRatio")?.verdict).toBe("PASS");
    expect(find(rows, "table-head[1].colRatio")?.verdict).toBe("FAIL");
  });

  test("table column ratios stay unconfirmed until example data is in the demo", () => {
    const proto = side({ "table-head": [{ colRatio: 30 }] });
    const row = find(
      judge(proto, side({ "table-head": [{ colRatio: 50 }] })),
      "table-head[0].colRatio",
    );
    expect(row).toMatchObject({
      verdict: "UNCONFIRMED",
      reason: "예시 데이터가 demo로 옮겨지기 전",
    });
  });

  test("a colour passes only when the painted value is the same", () => {
    const proto = side({
      badge: [],
      "status-dot": [
        {
          background: "rgba(0,128,0,255)",
          color: "rgba(0,0,0,255)",
          border: "none",
        },
      ],
    });
    const rows = judge(
      proto,
      side({
        "status-dot": [
          {
            background: "rgba(0,128,1,255)",
            color: "rgba(0,0,0,255)",
            border: "none",
          },
        ],
      }),
    );
    expect(find(rows, "status-dot[0].background")?.verdict).toBe("FAIL");
    expect(find(rows, "status-dot[0].color")?.verdict).toBe("PASS");
  });

  test("a slot the prototype does not mark is unconfirmed, never a pass", () => {
    const rows = judge(side({}), side({ badge: [{ borderRadius: 9999 }] }));
    expect(find(rows, "badge")).toMatchObject({
      verdict: "UNCONFIRMED",
      reason: "시안에 표식 없음(또는 보이지 않음)",
      impl: "1개",
    });
    expect(
      rows.filter((r: { verdict: string }) => r.verdict === "PASS"),
    ).toHaveLength(1);
  });

  test("a part neither side shows gives no row of its own", () => {
    const rows = judge(
      side({ badge: [], "page-frame": [{ x: 240, width: 1200 }] }),
      side({ "page-frame": [{ x: 240, width: 1200 }] }),
    );
    expect(find(rows, "badge")).toBeUndefined();
    expect(count(rows).FAIL).toBe(0);
  });

  test("a shot with no slot on either side fails, never passes on overflow alone", () => {
    const rows = judge(side({ badge: [] }), side({}));
    expect(find(rows, "compared slots")).toMatchObject({ verdict: "FAIL" });
    expect(count(rows)).toEqual({ PASS: 1, FAIL: 1, UNCONFIRMED: 0 });
  });

  test("any page error or console error on either side fails the shot", () => {
    const ok = side({ "page-frame": [{ x: 240, width: 1200 }] });
    expect(find(judge(ok, ok), "page errors")).toBeUndefined();
    const bad = { ...ok, errors: ["pageerror: boom"] };
    for (const [p, i] of [
      [ok, bad],
      [bad, ok],
    ]) {
      expect(find(judge(p, i), "page errors")).toMatchObject({
        verdict: "FAIL",
        reason: "pageerror: boom",
      });
    }
  });

  test("lang and theme on both sides must be the requested ones", () => {
    const at = (lang: string, theme: string) => ({
      ...side({ "page-frame": [{ x: 240, width: 1200 }] }),
      lang,
      theme,
    });
    const when = { locale: "en", theme: "dark" };
    const rows = (p: object, i: object) => judge(p, i, { when });
    expect(count(rows(at("en", "dark"), at("en", "dark"))).FAIL).toBe(0);
    // A key the page ignores leaves it on ko: both sides measured ko.
    expect(
      find(rows(at("ko", "dark"), at("ko", "dark")), "page.lang"),
    ).toMatchObject({
      verdict: "FAIL",
      reason: "요청한 값 en와 다름",
    });
    expect(
      find(rows(at("en", "dark"), at("en", "")), "page.theme")?.verdict,
    ).toBe("FAIL");
    expect(
      find(rows(at("en", "light"), at("en", "dark")), "page.theme")?.verdict,
    ).toBe("FAIL");
  });

  test("every group tolerance holds: passes at it, fails one unit past it", () => {
    for (const v of VALUES) {
      if (v.tol === "same" || v.cards) continue;
      const slot = v.slots[0];
      const prop = v.props[0];
      const at = (d: number) =>
        find(
          judge(
            side({ [slot]: [{ [prop]: 100 }] }),
            side({ [slot]: [{ [prop]: 100 + d }] }),
            { exampleData: true },
          ),
          `${slot}[0].${prop}`,
        )?.verdict;
      expect([v.what, at(v.tol)]).toEqual([v.what, "PASS"]);
      expect([v.what, at(-v.tol)]).toEqual([v.what, "PASS"]);
      expect([v.what, at(v.tol + 1)]).toEqual([v.what, "FAIL"]);
    }
  });

  test("a slot only the prototype marks is unconfirmed", () => {
    const rows = judge(side({ "detail-panel": [{ width: 420 }] }), side({}));
    expect(find(rows, "detail-panel")).toMatchObject({
      verdict: "UNCONFIRMED",
      reason: "구현에 표식 없음(또는 보이지 않음)",
    });
  });

  test("an element on one side only fails", () => {
    const proto = side({ "table-row": [{ height: 48 }, { height: 48 }] });
    const row = find(
      judge(proto, side({ "table-row": [{ height: 48 }] })),
      "table-row[1].height",
    );
    expect(row).toMatchObject({
      verdict: "FAIL",
      impl: "없음",
      reason: "시안에만 있음",
    });
  });

  test("horizontal overflow on either side fails; scrollWidth equal to the viewport passes", () => {
    const at = (impl: number, proto = 1440) =>
      find(
        judge(side({}, proto), side({}, impl)),
        "page.scrollWidth/innerWidth",
      );
    expect(at(1440)?.verdict).toBe("PASS");
    expect(at(1441)).toMatchObject({
      verdict: "FAIL",
      reason: "가로 넘침(구현)",
    });
    expect(at(1440, 1441)).toMatchObject({
      verdict: "FAIL",
      reason: "가로 넘침(시안)",
    });
  });
});

type Card = Record<string, number>;
const card = (
  x: number,
  top: number,
  w = 400,
  h = 100,
  over: Card = {},
): Card => ({
  x,
  width: w,
  top,
  height: h,
  borderRadius: 12,
  paddingTop: 16,
  paddingRight: 16,
  paddingBottom: 16,
  paddingLeft: 16,
  ...over,
});
const cardsOf = (cards: Card[], frameX = 240) =>
  side({ "page-frame": [{ x: frameX, width: 1200 }], card: cards });
const verdicts = (p: Card[], i: Card[], px = 240, ix = 240) =>
  judge(cardsOf(p, px), cardsOf(i, ix));
const two = [card(240, 0), card(656, 0)];

describe("cards", () => {
  test("identical cards pass every row", () => {
    const rows = verdicts(two, two);
    expect(count(rows).FAIL).toBe(0);
    expect(find(rows, "card-gap[row 0, 0-1]")).toMatchObject({
      proto: 16,
      impl: 16,
    });
  });

  test("a card value that is NaN fails, never passes", () => {
    for (const [p, i] of [
      [NaN, 400],
      [400, NaN],
      [NaN, NaN],
    ]) {
      const rows = verdicts([card(240, 0, p)], [card(240, 0, i)]);
      expect(find(rows, "card[0].width")?.verdict).toBe("FAIL");
    }
  });

  test("a different card count fails the card part, not unconfirmed", () => {
    for (const [p, i] of [
      [two, [two[0]]],
      [[two[0]], two],
      [two, []],
      [[], two],
    ]) {
      const rows = verdicts(p, i);
      expect(find(rows, "card[count]")).toMatchObject({ verdict: "FAIL" });
      expect(count(rows).UNCONFIRMED).toBe(0);
    }
  });

  test("radius, each padding side, width and x from page-frame are judged at 0px", () => {
    for (const [name, over] of [
      ["borderRadius", { borderRadius: 13 }],
      ["paddingTop", { paddingTop: 17 }],
      ["paddingRight", { paddingRight: 17 }],
      ["paddingBottom", { paddingBottom: 17 }],
      ["paddingLeft", { paddingLeft: 17 }],
      ["width", { width: 401 }],
    ] as const) {
      const rows = verdicts([card(240, 0)], [card(240, 0, 400, 100, over)]);
      expect([name, find(rows, `card[0].${name}`)?.verdict]).toEqual([
        name,
        "FAIL",
      ]);
    }
    // x is measured from page-frame: a frame that moved 15px with its cards is no card fail.
    const moved = verdicts([card(240, 0)], [card(225, 0)], 240, 225);
    expect(find(moved, "card[0].x")?.verdict).toBe("PASS");
    expect(
      find(verdicts([card(240, 0)], [card(241, 0)]), "card[0].x")?.verdict,
    ).toBe("FAIL");
  });

  test("tops under 1px apart share a row; 1px apart do not", () => {
    const near = [card(240, 0), card(656, 0.99)];
    expect(find(verdicts(near, near), "card-gap[row 0, 0-1]")).toBeDefined();
    const far = [card(240, 0), card(656, 1)];
    const rows = verdicts(far, far);
    expect(find(rows, "card-gap[row 0, 0-1]")).toBeUndefined();
    expect(find(rows, "card-gap[row 0-1]")).toMatchObject({ proto: -99 });
  });

  test("a different row split fails", () => {
    const rows = verdicts(two, [card(240, 0), card(240, 116)]);
    expect(find(rows, "card rows")).toMatchObject({
      proto: "2",
      impl: "1,1",
      verdict: "FAIL",
    });
  });

  test("the gap between rows is measured from the tallest card above", () => {
    // Row 0: heights 100 and 140 (bottom 140). Next row starts at 156: gap 16.
    const cards = [
      card(240, 0, 400, 100),
      card(656, 0, 400, 140),
      card(240, 156),
    ];
    const rows = verdicts(cards, cards);
    expect(find(rows, "card-gap[row 0-1]")).toMatchObject({
      proto: 16,
      impl: 16,
      verdict: "PASS",
    });
    // The same page in the console with 8px more under the tall card: 164.
    const impl = [
      card(240, 0, 400, 100),
      card(656, 0, 400, 140),
      card(240, 164),
    ];
    expect(find(verdicts(cards, impl), "card-gap[row 0-1]")).toMatchObject({
      diff: 8,
      verdict: "FAIL",
    });
  });

  test("cards of one row must have the height spread the prototype has", () => {
    const proto = [card(240, 0, 400, 100), card(656, 0, 400, 100)];
    const impl = [card(240, 0, 400, 100), card(656, 0, 400, 101)];
    expect(
      find(verdicts(proto, impl), "card-row[0].heightSpread"),
    ).toMatchObject({ verdict: "FAIL", diff: 1 });
  });

  test("one card per row (390) is judged by the gaps between rows only", () => {
    const col = [card(16, 0, 358), card(16, 116, 358)];
    const rows = verdicts(col, col);
    expect(find(rows, "card-gap[row 0-1]")).toMatchObject({
      proto: 16,
      verdict: "PASS",
    });
    expect(
      rows.some((r: { value: string }) =>
        r.value.startsWith("card-gap[row 0, "),
      ),
    ).toBe(false);
    expect(
      rows.some((r: { value: string }) => r.value.includes("heightSpread")),
    ).toBe(false);
  });

  test("cards without a page-frame on either side leave x unconfirmed, never pass", () => {
    const bare = (cards: Card[]) => side({ card: cards });
    const rows = judge(bare([card(240, 0)]), bare([card(240, 0)]));
    expect(find(rows, "card[0].x")).toMatchObject({
      verdict: "UNCONFIRMED",
      reason: "page-frame 표식 없음",
    });
    expect(find(rows, "card[0].width")?.verdict).toBe("PASS");
  });

  test("a screen with no card on either side adds no card row", () => {
    const rows = judge(
      side({ "page-frame": [{ x: 240, width: 1200 }] }),
      side({ "page-frame": [{ x: 240, width: 1200 }] }),
    );
    expect(
      rows.some((r: { value: string }) => r.value.startsWith("card")),
    ).toBe(false);
  });
});

describe("exitCode", () => {
  const total = (PASS: number, FAIL: number, UNCONFIRMED: number) => ({
    PASS,
    FAIL,
    UNCONFIRMED,
  });
  test("only unconfirmed values exit 1", () => {
    expect(exitCode(total(0, 0, 3), 1, 1)).toBe(1);
  });
  test("only PASS exits 0", () => {
    expect(exitCode(total(5, 0, 0), 2, 2)).toBe(0);
  });
  test("a FAIL among PASS exits 1", () => {
    expect(exitCode(total(4, 1, 0), 1, 1)).toBe(1);
  });
  test("no comparison ran exits 1", () => {
    expect(exitCode(total(0, 0, 0), 0, 4)).toBe(1);
  });
  test("a run that measured no rows exits 1", () => {
    expect(exitCode(total(0, 0, 0), 4, 4)).toBe(1);
  });
  test("a combination that did not run exits 1", () => {
    expect(exitCode(total(5, 0, 0), 3, 4)).toBe(1);
  });
});

describe("combos", () => {
  test("the default check is 3 widths x 3 languages x 2 themes", () => {
    expect(DEFAULTS).toEqual({
      widths: "1440,1280,390",
      locales: "ko,en,ja",
      themes: "light,dark",
    });
    const plan = combos(DEFAULTS);
    expect(plan).toHaveLength(18);
    expect([...new Set(plan.map((c: { width: number }) => c.width))]).toEqual([
      1440, 1280, 390,
    ]);
    expect([...new Set(plan.map((c: { locale: string }) => c.locale))]).toEqual(
      ["ko", "en", "ja"],
    );
  });

  test("an empty list gives no combination", () => {
    expect(combos({ ...DEFAULTS, widths: "" })).toHaveLength(0);
  });
});

describe("toMarkdown", () => {
  test("states how many page errors the shots raised", () => {
    const ok = side({ "page-frame": [{ x: 240, width: 1200 }] });
    const shot = {
      screen: "usage",
      width: 1440,
      locale: "ko",
      theme: "light",
      proto: ok,
      impl: { ...ok, errors: ["a", "b"] },
      rows: [],
    };
    expect(toMarkdown([shot])).toContain("\npage error 2\n");
  });

  test("heads with 통과 only when nothing failed or stayed unconfirmed", () => {
    const shot = (impl: Side) => ({
      screen: "usage",
      width: 1440,
      locale: "ko",
      theme: "light",
      rows: judge(side({ "page-frame": [{ x: 240, width: 1200 }] }), impl),
    });
    const head = (impl: Side) => toMarkdown([shot(impl)]).split("\n")[0];
    expect(head(side({ "page-frame": [{ x: 240, width: 1200 }] }))).toBe(
      "# 통과",
    );
    expect(head(side({}))).toBe("# 차이 0곳, 미확인 1곳");
  });

  test("a value that cannot be measured (null) is written as 미확인 with its reason, and the head is not 통과", () => {
    const rows = judge(
      side({ "table-head": [{ colRatio: null }] }),
      side({ "table-head": [{ colRatio: 30 }] }),
      { exampleData: true },
    );
    const md = toMarkdown([
      { screen: "usage", width: 1440, locale: "ko", theme: "light", rows },
    ]);
    expect(md.split("\n")[0]).toBe("# 차이 0곳, 미확인 1곳");
    expect(md).toContain(
      "| table-head[0].colRatio |  | 30 |  | 미확인 | 잴 수 없음 |",
    );
    expect(md).toContain("- 미확인 까닭: 잴 수 없음 (1)");
  });

  test("counts each verdict and lists failures first", () => {
    const rows = judge(
      side({ "page-frame": [{ x: 240, width: 1200 }] }),
      side({ "page-frame": [{ x: 240, width: 1201 }] }),
    );
    expect(count(rows)).toEqual({ PASS: 2, FAIL: 1, UNCONFIRMED: 0 });
    const md = toMarkdown([
      { screen: "usage", width: 1440, locale: "ko", theme: "light", rows },
    ]);
    expect(md.split("\n")[0]).toBe("# 차이 1곳, 미확인 0곳");
    const body = md.split("\n").filter((l: string) => l.startsWith("| usage"));
    expect(body[0]).toContain("page-frame[0].width | 1200 | 1201 | 1 | FAIL");
    expect(body.at(-1)).toContain("PASS");
  });
});
