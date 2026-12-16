// The values a design check compares between the prototype (static HTML) and
// the console (web demo), found on both sides by the same data-slot name, and
// the verdict on each: PASS, FAIL or UNCONFIRMED. design-compare.mjs drives a
// browser through it; nothing here launches one.
//
// Tolerances are the design-fidelity doc's table 3.3; a value not in VALUES
// is not compared until it joins that table.
//
// Baseline (not written yet: the prototype is not final). One file per
// screen, scripts/verify/design-baselines/<screen>.json:
//   { "screen": "usage", "fixedOn": "YYYY-MM-DD",
//     "shots": "files.94soon.dev/design-baseline/<screen>/<fixedOn>/",
//     "colorProps": { "<slot>": ["background" | "color" | "border"] },
//     "values": { "<width>-<locale>-<theme>": <measureInPage result> } }
// A check then reads the prototype side from "values" instead of measuring.

export const VALUES = [
  {
    what: "frame",
    slots: ["page-frame", "page-frame-body", "page-header", "page-breadcrumb"],
    props: ["x", "width"],
    tol: 0,
  },
  {
    what: "sidebar row",
    slots: [
      "app-sidebar",
      "app-nav-head",
      "app-nav-item",
      "app-nav-group",
      "segmented-control",
      "segmented-control-item",
    ],
    props: ["top", "height"],
    tol: 0,
  },
  // Percent of the table's width. Needs the prototype's example data in the
  // demo; until then the verdict is UNCONFIRMED.
  {
    what: "table column",
    slots: ["table-head"],
    props: ["colRatio"],
    tol: 1,
    needsExampleData: true,
  },
  {
    what: "row height",
    slots: ["table-row", "setting-row"],
    props: ["height"],
    tol: 0,
  },
  { what: "sum cell end", slots: ["table-sum"], props: ["right"], tol: 0 },
  {
    what: "panel width",
    slots: ["detail-panel", "side-nav"],
    props: ["width"],
    tol: 0,
  },
  {
    what: "badge corner",
    slots: ["badge", "item-count"],
    props: ["borderRadius"],
    tol: 0,
  },
  // Judged by judgeCards, not slot by slot: pairs, rows and gaps.
  {
    what: "card",
    slots: ["card"],
    props: [
      "x",
      "width",
      "top",
      "height",
      "borderRadius",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
    ],
    tol: 0,
    cards: true,
  },
  {
    what: "color",
    slots: [
      "status-dot",
      "danger-zone",
      "danger-zone-row",
      "approval-card",
      "question-card",
      "diff-stat",
      "stat-card",
      "chat-bubble",
      "button",
      "switch",
      "avatar",
    ],
    props: ["background", "color", "border"],
    tol: "same",
  },
];

// What a check runs when no list is given, and the shots that makes.
export const DEFAULTS = {
  widths: "1440,1280,390",
  locales: "ko,en,ja",
  themes: "light,dark",
};

export function combos({ widths, locales, themes }) {
  const list = (s) => s.split(",").filter(Boolean);
  const out = [];
  for (const theme of list(themes))
    for (const width of list(widths).map(Number))
      for (const locale of list(locales)) out.push({ width, locale, theme });
  return out;
}

// Runs in the page (page.evaluate serializes it): self-contained. Visible
// elements only (not display:none, visibility:hidden or opacity 0, itself or
// through an ancestor), in document order; px in page coordinates, 2 decimals.
export function measureInPage(values) {
  const round = (n) => Math.round(n * 100) / 100;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  // The painted value, so oklch(), hex and rgb() spellings of one colour agree.
  const rgba = (c) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgba(${r},${g},${b},${a})`;
  };
  const prop = {
    x: (_el, b) => round(b.left + scrollX),
    width: (_el, b) => round(b.width),
    top: (_el, b) => round(b.top + scrollY),
    height: (_el, b) => round(b.height),
    // Where the text ends, not the cell: the sum lines up with the figures.
    right: (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return round(range.getBoundingClientRect().right + scrollX);
    },
    colRatio: (el, b) => {
      const table = el.closest("[data-slot=table]");
      return table
        ? round((b.width / table.getBoundingClientRect().width) * 100)
        : null;
    },
    paddingTop: (el) => parseFloat(getComputedStyle(el).paddingTop),
    paddingRight: (el) => parseFloat(getComputedStyle(el).paddingRight),
    paddingBottom: (el) => parseFloat(getComputedStyle(el).paddingBottom),
    paddingLeft: (el) => parseFloat(getComputedStyle(el).paddingLeft),
    borderRadius: (el) =>
      round(parseFloat(getComputedStyle(el).borderTopLeftRadius)),
    background: (el) => rgba(getComputedStyle(el).backgroundColor),
    color: (el) => rgba(getComputedStyle(el).color),
    border: (el) => {
      const s = getComputedStyle(el);
      return parseFloat(s.borderTopWidth) > 0 ? rgba(s.borderTopColor) : "none";
    },
  };
  const slots = {};
  for (const v of values) {
    for (const slot of v.slots) {
      slots[slot] = [...document.querySelectorAll(`[data-slot="${slot}"]`)]
        .filter(
          (el) =>
            el.getClientRects().length > 0 &&
            el.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            }),
        )
        .map((el) => {
          const b = el.getBoundingClientRect();
          return Object.fromEntries(v.props.map((p) => [p, prop[p](el, b)]));
        });
    }
  }
  return {
    slots,
    lang: document.documentElement.lang,
    theme: document.documentElement.dataset.theme ?? "",
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  };
}

const row = (value, proto, impl, diff, verdict, reason = "") => ({
  value,
  proto,
  impl,
  diff,
  verdict,
  reason,
});

const overflows = (side) => side.scrollWidth > side.innerWidth;

const px = (name, a, b) => {
  const diff = Math.round((b - a) * 100) / 100;
  return row(name, a, b, diff, diff === 0 ? "PASS" : "FAIL");
};

// Cards pair by DOM order. A different count fails the whole card part (not
// unconfirmed). Cards whose top differs by under 1px share a row; that is
// only how rows are cut, not a tolerance. Gaps: along a row, from the left
// card's right end to the next card's x; between rows, the lower row's top
// minus the highest bottom of the row above.
function judgeCards(p, m, frameX) {
  if (p.length === 0 && m.length === 0) return null;
  if (p.length !== m.length)
    return [
      row(
        "card[count]",
        p.length,
        m.length,
        "",
        "FAIL",
        "카드 수가 시안과 구현이 다름",
      ),
    ];
  const out = [];
  for (let i = 0; i < p.length; i++) {
    for (const name of [
      "borderRadius",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "width",
    ])
      out.push(px(`card[${i}].${name}`, p[i][name], m[i][name]));
    out.push(
      frameX.proto === undefined || frameX.impl === undefined
        ? row(`card[${i}].x`, "", "", "", "UNCONFIRMED", "page-frame 표식 없음")
        : px(
            `card[${i}].x`,
            Math.round((p[i].x - frameX.proto) * 100) / 100,
            Math.round((m[i].x - frameX.impl) * 100) / 100,
          ),
    );
  }
  const rowsOf = (cards) => {
    const rows = [];
    for (const c of cards) {
      const last = rows.at(-1);
      if (last && Math.abs(c.top - last[0].top) < 1) last.push(c);
      else rows.push([c]);
    }
    return rows;
  };
  const pr = rowsOf(p);
  const mr = rowsOf(m);
  const shape = (rows) => rows.map((r) => r.length).join(",");
  if (shape(pr) !== shape(mr)) {
    out.push(
      row(
        "card rows",
        shape(pr),
        shape(mr),
        "",
        "FAIL",
        "줄마다 카드 수가 다름",
      ),
    );
    return out;
  }
  const bottom = (r) => Math.max(...r.map((c) => c.top + c.height));
  const spread = (r) => {
    const h = r.map((c) => c.height);
    return Math.round((Math.max(...h) - Math.min(...h)) * 100) / 100;
  };
  pr.forEach((r, i) => {
    for (let j = 1; j < r.length; j++) {
      const gap = (cs) =>
        Math.round((cs[i][j].x - (cs[i][j - 1].x + cs[i][j - 1].width)) * 100) /
        100;
      out.push(px(`card-gap[row ${i}, ${j - 1}-${j}]`, gap(pr), gap(mr)));
    }
    if (r.length > 1)
      out.push(px(`card-row[${i}].heightSpread`, spread(r), spread(mr[i])));
    if (i > 0) {
      const gap = (rs) =>
        Math.round((rs[i][0].top - bottom(rs[i - 1])) * 100) / 100;
      out.push(px(`card-gap[row ${i - 1}-${i}]`, gap(pr), gap(mr)));
    }
  });
  return out;
}

// proto, impl: measureInPage results, with the page's errors when known.
// exampleData: the prototype's example data is in the demo, so table column
// ratios are judged. when: the { locale, theme } the shot asked for; each
// page must show it.
export function judge(
  proto,
  impl,
  { exampleData = false, values = VALUES, when } = {},
) {
  const rows = [];
  let compared = 0;
  for (const [name, expected] of when
    ? [
        ["lang", when.locale],
        ["theme", when.theme],
      ]
    : []) {
    const ok = proto[name] === expected && impl[name] === expected;
    rows.push(
      row(
        `page.${name}`,
        proto[name],
        impl[name],
        "",
        ok ? "PASS" : "FAIL",
        ok ? "" : `요청한 값 ${expected}와 다름`,
      ),
    );
  }
  const errors = [...(proto.errors ?? []), ...(impl.errors ?? [])];
  if (errors.length > 0)
    rows.push(
      row(
        "page errors",
        proto.errors?.length ?? 0,
        impl.errors?.length ?? 0,
        "",
        "FAIL",
        errors[0].slice(0, 120),
      ),
    );
  const width = (s) => `${s.scrollWidth}/${s.innerWidth}`;
  rows.push(
    overflows(proto) || overflows(impl)
      ? row(
          "page.scrollWidth/innerWidth",
          width(proto),
          width(impl),
          "",
          "FAIL",
          `가로 넘침(${[overflows(proto) && "시안", overflows(impl) && "구현"].filter(Boolean).join(", ")})`,
        )
      : row(
          "page.scrollWidth/innerWidth",
          width(proto),
          width(impl),
          "",
          "PASS",
        ),
  );
  for (const v of values) {
    if (v.cards) {
      const cards = judgeCards(proto.slots.card ?? [], impl.slots.card ?? [], {
        proto: proto.slots["page-frame"]?.[0]?.x,
        impl: impl.slots["page-frame"]?.[0]?.x,
      });
      if (cards) {
        compared++;
        rows.push(...cards);
      }
      continue;
    }
    for (const slot of v.slots) {
      const p = proto.slots[slot] ?? [];
      const m = impl.slots[slot] ?? [];
      // A part neither side shows has no value on this screen to compare.
      if (p.length === 0 && m.length === 0) continue;
      compared++;
      if (p.length === 0) {
        rows.push(
          row(
            slot,
            "",
            `${m.length}개`,
            "",
            "UNCONFIRMED",
            "시안에 표식 없음(또는 보이지 않음)",
          ),
        );
        continue;
      }
      if (m.length === 0) {
        rows.push(
          row(
            slot,
            `${p.length}개`,
            "",
            "",
            "UNCONFIRMED",
            "구현에 표식 없음(또는 보이지 않음)",
          ),
        );
        continue;
      }
      for (let i = 0; i < Math.max(p.length, m.length); i++) {
        for (const name of v.props) {
          const value = `${slot}[${i}].${name}`;
          const a = p[i]?.[name];
          const b = m[i]?.[name];
          if (p[i] === undefined || m[i] === undefined) {
            rows.push(
              row(
                value,
                a ?? "없음",
                b ?? "없음",
                "",
                "FAIL",
                `${p[i] === undefined ? "구현" : "시안"}에만 있음`,
              ),
            );
          } else if (v.needsExampleData && !exampleData) {
            rows.push(
              row(
                value,
                a,
                b,
                "",
                "UNCONFIRMED",
                "예시 데이터가 demo로 옮겨지기 전",
              ),
            );
          } else if (v.tol === "same") {
            rows.push(row(value, a, b, "", a === b ? "PASS" : "FAIL"));
          } else if (a === null || b === null) {
            rows.push(row(value, a, b, "", "UNCONFIRMED", "잴 수 없음"));
          } else {
            const diff = Math.round((b - a) * 100) / 100;
            rows.push(
              row(value, a, b, diff, Math.abs(diff) <= v.tol ? "PASS" : "FAIL"),
            );
          }
        }
      }
    }
  }
  if (compared === 0)
    rows.push(
      row(
        "compared slots",
        0,
        0,
        "",
        "FAIL",
        "맞댄 표식이 하나도 없음(양쪽 모두 data-slot 없음 또는 보이지 않음)",
      ),
    );
  return rows;
}

const ORDER = { FAIL: 0, UNCONFIRMED: 1, PASS: 2 };
const LABEL = { FAIL: "FAIL", UNCONFIRMED: "미확인", PASS: "PASS" };

export function count(rows) {
  const n = { PASS: 0, FAIL: 0, UNCONFIRMED: 0 };
  for (const r of rows) n[r.verdict]++;
  return n;
}

// total: count() result; a run that stopped short must not read as a pass.
export function exitCode(total, ran, planned) {
  const measured = total.PASS + total.FAIL + total.UNCONFIRMED;
  return ran === planned &&
    measured > 0 &&
    total.FAIL === 0 &&
    total.UNCONFIRMED === 0
    ? 0
    : 1;
}

// shots: [{ screen, width, locale, theme, rows }]. Out-of-tolerance rows first.
export function toMarkdown(shots) {
  const all = shots.flatMap((s) => s.rows.map((r) => ({ ...s, ...r })));
  const n = count(all);
  const reasons = {};
  for (const r of all)
    if (r.verdict === "UNCONFIRMED")
      reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
  const pageErrors = shots.reduce(
    (k, s) =>
      k + (s.proto?.errors?.length ?? 0) + (s.impl?.errors?.length ?? 0),
    0,
  );
  const cell = (v) => String(v ?? "").replaceAll("|", "\\|");
  const lines = [
    `# ${n.FAIL === 0 && n.UNCONFIRMED === 0 ? "통과" : `차이 ${n.FAIL}곳, 미확인 ${n.UNCONFIRMED}곳`}`,
    "",
    `PASS ${n.PASS} · FAIL ${n.FAIL} · 미확인 ${n.UNCONFIRMED}`,
    "",
    `page error ${pageErrors}`,
    "",
    ...Object.entries(reasons).map(
      ([reason, k]) => `- 미확인 까닭: ${reason} (${k})`,
    ),
    "",
    "| 화면 | 폭 | 언어 | 테마 | 값 | 시안 | 구현 | 차이 | 판정 | 까닭 |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...all
      .map((r, i) => [r, i])
      .sort(([a, i], [b, j]) => ORDER[a.verdict] - ORDER[b.verdict] || i - j)
      .map(
        ([r]) =>
          `| ${[r.screen, r.width, r.locale, r.theme, r.value, r.proto, r.impl, r.diff, LABEL[r.verdict], r.reason].map(cell).join(" | ")} |`,
      ),
  ];
  return `${lines.join("\n")}\n`;
}
