import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

// Queries go through each render's result: in one `bun test` run the global
// `screen` may be bound to an earlier file's document.
const { render } = await setupDom();
const { KeyValueList } = await import("./key-value-list.tsx");
const { Section } = await import("./section.tsx");
const { StatCard } = await import("./stat-card.tsx");

const ITEMS = [
  { label: "모델", value: "claude-opus" },
  { label: "실행", value: "12회" },
];

describe("KeyValueList", () => {
  test("목록형은 dl 안에 행마다 dt·dd 한 쌍을 둔다", () => {
    const { container } = render(<KeyValueList items={ITEMS} />);
    const list = container.querySelector("dl");
    expect(list?.getAttribute("data-variant")).toBe("list");
    expect(list?.className.split(" ")).toContain("gap-1");
    const rows = [...(list?.children ?? [])];
    expect(rows.map((row) => row.tagName)).toEqual(["DIV", "DIV"]);
    for (const row of rows) {
      expect([...row.children].map((cell) => cell.tagName)).toEqual([
        "DT",
        "DD",
      ]);
      expect(row.className.split(" ")).toContain("min-h-6");
      expect(row.className.split(" ")).toContain("gap-3");
    }
    expect(rows[0]?.textContent).toBe("모델claude-opus");
  });

  test("격자형은 dt·dd를 dl 바로 아래 140px 열에 둔다", () => {
    const { container } = render(<KeyValueList variant="grid" items={ITEMS} />);
    const list = container.querySelector("dl");
    expect([...(list?.children ?? [])].map((cell) => cell.tagName)).toEqual([
      "DT",
      "DD",
      "DT",
      "DD",
    ]);
    const classes = list?.className.split(" ") ?? [];
    expect(classes).toContain("grid-cols-[140px_minmax(0,1fr)]");
    expect(classes).toContain("gap-x-4");
    expect(classes).toContain("gap-y-1");
  });

  test("화면이 칸 너비를 정해도 휴대폰에서는 값이 이름 아래에 선다", () => {
    const { container } = render(
      <KeyValueList
        variant="grid"
        className="grid-cols-[max-content_minmax(0,1fr)]"
        items={ITEMS}
      />,
    );
    const classes = container.querySelector("dl")?.className.split(" ") ?? [];
    expect(classes).toContain("grid-cols-[max-content_minmax(0,1fr)]");
    expect(classes).toContain("max-md:grid-cols-1");
  });
});

describe("StatCard", () => {
  test("라벨·숫자·설명을 Card 안에 두고 muted면 숫자를 흐리게 한다", () => {
    const screen = render(
      <StatCard
        label="이번 주 세션"
        value="128"
        description="지난주보다 12 많음"
      />,
    );
    const card = screen.container.querySelector("[data-slot=stat-card]");
    expect(card?.getAttribute("data-slot")).toBe("stat-card");
    const figure = screen.getByText("128");
    const classes = figure.className.split(" ");
    expect(figure.getAttribute("data-slot")).toBe("stat-value");
    for (const name of ["text-number", "font-semibold", "tabular-nums"])
      expect(classes).toContain(name);
    expect(classes).not.toContain("text-subtle-foreground");
    expect(screen.getByText("지난주보다 12 많음")).toBeTruthy();

    screen.rerender(<StatCard label="이번 주 세션" value="—" muted />);
    expect(screen.getByText("—").className.split(" ")).toContain(
      "text-subtle-foreground",
    );
  });
});

describe("Section", () => {
  test("제목이 h2로 섹션 이름이 되고, 배지는 이름에 들지 않는다", () => {
    const screen = render(
      <Section title="자격 증명" badge={<span>연결됨</span>}>
        본문
      </Section>,
    );
    const heading = screen.getByRole("heading", { name: "자격 증명" });
    expect(heading.tagName).toBe("H2");
    expect(screen.getByRole("region", { name: "자격 증명" })).toBeTruthy();
    const head = heading.parentElement?.parentElement?.parentElement;
    expect(head?.className.split(" ")).toContain("mb-3");
    // 24px, the same head height as SettingsSection's.
    expect(heading.parentElement?.className.split(" ")).toContain("min-h-6");
  });

  test("titleAs로 제목 수준을 바꾼다", () => {
    const screen = render(<Section title="최근 실행" titleAs="h3" />);
    const heading = screen.getByRole("heading", { name: "최근 실행" });
    expect(heading.tagName).toBe("H3");
  });

  test("설명과 동작을 머리에 둔다", () => {
    const screen = render(
      <Section
        title="멤버"
        description="3명"
        actions={<button type="button">초대</button>}
      />,
    );
    expect(screen.getByText("3명").tagName).toBe("P");
    expect(screen.getByRole("button", { name: "초대" })).toBeTruthy();
  });
});
