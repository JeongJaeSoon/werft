import { describe, expect, test } from "bun:test";
import {
  combos,
  count,
  DEFAULTS,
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
      if (v.tol === "same") continue;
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
