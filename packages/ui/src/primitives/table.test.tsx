import { afterEach, describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { Button } from "./button.tsx";
import { RowList, RowListItem } from "./row-list.tsx";
import { Switch } from "./switch.tsx";
import {
  columnRatio,
  fitColumnWidths,
  gapShares,
  markCutCells,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSum,
} from "./table.tsx";

const { render, fireEvent, act } = await setupDom();

const TOKENS = await Bun.file(
  `${import.meta.dir}/../foundations/tokens.css`,
).text();

function MembersTable() {
  return (
    <TableContainer label="구성원">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">이름</TableHead>
            <TableHead scope="col" variant="actions">
              관리
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>김하나</TableCell>
            <TableCell variant="actions">
              <Button type="button" size="sm" aria-label="김하나 비활성화">
                비활성화
              </Button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function SessionsTable({ stack }: { readonly stack?: boolean }) {
  return (
    <Table stackOnPhone={stack}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">제목</TableHead>
          <TableHead scope="col">상태</TableHead>
          <TableHead scope="col" variant="numeric">
            비용
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell summary="진행 중 · $1.20">배포 점검</TableCell>
          <TableCell>진행 중</TableCell>
          <TableCell variant="numeric">$1.20</TableCell>
        </TableRow>
      </TableBody>
      <TableFooter>
        <TableRow>
          <TableCell>1개</TableCell>
          <TableCell variant="numeric">비용 합계</TableCell>
          <TableCell variant="numeric" keepOnPhone={true}>
            <TableSum label="비용 합계">$1.20</TableSum>
          </TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  );
}

describe("TableCell lead", () => {
  const cellWith = (lead?: string) =>
    render(
      <Table stackOnPhone={true}>
        <TableBody>
          <TableRow>
            <TableCell
              lead={lead === undefined ? undefined : <i>{lead}</i>}
              summary="요약"
            >
              이름
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    ).getByRole("cell");

  test("얼굴은 글과 요약의 앞에 있고, 요약은 글과 같은 칸에 있다", () => {
    const cell = cellWith("얼굴");
    const summary = cell.querySelector("[data-slot=table-summary]");
    expect(cell.textContent).toBe("얼굴이름요약");
    expect(summary?.parentElement?.textContent).toBe("이름요약");
    // Said by the names beside it, so only its size is the cell's business.
    expect(cell.querySelector("i")?.parentElement?.className).toContain(
      "max-md:group-data-[stack]/table:*:size-8",
    );
  });

  test("얼굴이 없으면 글과 요약이 칸에 바로 있다", () => {
    const cell = cellWith();
    const summary = cell.querySelector("[data-slot=table-summary]");
    expect(summary?.parentElement === cell).toBe(true);
  });
});

describe("TableFacts", () => {
  test("빈 값을 빼고 남은 것 사이에만 점을 둔다", () => {
    const { container } = render(
      <TableFacts
        facts={[null, "켜짐", "", undefined, 0, <b key="b">팀</b>]}
      />,
    );
    expect(container.textContent).toBe("켜짐 · 0 · 팀");
    expect(container.querySelectorAll("[aria-hidden=true]")).toHaveLength(2);
  });
});

describe("fitColumnWidths", () => {
  test("내용 폭을 지키고 남는 폭만 비율로 나눈다", () => {
    expect(fitColumnWidths([100, 80, 60], [3, 1, 0], 600)).toEqual([
      370, 170, 60,
    ]);
  });

  test("비율이 모두 0이면 남는 폭을 고르게 나눈다", () => {
    expect(fitColumnWidths([100, 100], [0, 0], 300)).toEqual([150, 150]);
  });

  test("긴 글 열(비율 2 이상)은 내용 폭을 280까지만 제 몫으로 잡는다", () => {
    expect(fitColumnWidths([500, 80], [3, 1], 600)).toEqual([460, 140]);
    // A ratio-1 column keeps its whole width as its own.
    expect(fitColumnWidths([500, 80], [1, 1], 700)).toEqual([560, 140]);
  });

  test("좁으면 긴 글 열이 160까지 먼저, 다음으로 비율 있는 열이 88까지 양보한다", () => {
    const widths = fitColumnWidths([400, 200, 100], [3, 1, 0], 400);
    expect(widths[0]).toBeCloseTo(136.5217, 3);
    expect(widths[1]).toBeCloseTo(163.4783, 3);
    expect(widths[2]).toBe(100);
    // The long column alone covers a small shortfall.
    expect(fitColumnWidths([400, 200, 100], [3, 1, 0], 500)).toEqual([
      200, 200, 100,
    ]);
  });

  test("양보해도 머리글 폭 밑으로는 줄이지 않는다", () => {
    // Without headings the ratio-1 column would go to 99.1, under its 110.
    const widths = fitColumnWidths([300, 150], [3, 1], 200, [40, 110]);
    expect(widths[0]).toBeCloseTo(89.2857, 3);
    expect(widths[1]).toBeCloseTo(110.7143, 3);
  });

  test("88 하한까지 줄여도 모자라면 비율 있는 열이 머리글 폭까지 더 줄고, 비율 0 열은 그대로다", () => {
    // The achievements "by agent" table at 1280 en: 470 measured, 466.5 room.
    expect(
      fitColumnWidths(
        [84, 74, 102, 94, 116],
        [3, 0, 0, 0, 0],
        466.5,
        [57, 74, 102, 94, 116],
      ),
    ).toEqual([80.5, 74, 102, 94, 116]);
    // The heading still bounds it: what is left over stays a shortfall.
    expect(fitColumnWidths([84, 400], [3, 0], 466.5, [70, 400])).toEqual([
      70, 400,
    ]);
  });
});

describe("남는 폭을 칸 사이에 고르게", () => {
  test("사이마다 한 몫을 글이 그쪽을 비우는 열에 준다", () => {
    // 글, 글, 글: 마지막 열은 끝에 붙으므로 몫이 없다.
    expect(gapShares([false, false, false])).toEqual([1, 1, 0]);
    // 글, 글, 숫자: 숫자 앞의 몫은 숫자 열이 받는다.
    expect(gapShares([false, false, true])).toEqual([1, 0, 1]);
    // 글, 숫자, 글: 숫자와 뒤의 글 사이는 어느 쪽도 비지 않는다.
    expect(gapShares([false, true, false])).toEqual([0, 1, 0]);
  });

  test("나눌 사이가 없으면 마지막 열이 다 받는다", () => {
    expect(gapShares([false])).toEqual([1]);
  });

  test("gaps를 주면 비율 대신 그 몫으로 나누고, 긴 글 열도 내용 폭을 지킨다", () => {
    expect(
      fitColumnWidths([400, 80, 60], [3, 1, 0], 640, [], [1, 0, 1]),
    ).toEqual([450, 80, 110]);
  });
});

describe("columnRatio", () => {
  test("첫 열과 text 열 3, 숫자·단추·스위치와 머리 없는 열 0, 나머지 1", () => {
    const at = (index: number, variant: string, heading = "이름") =>
      columnRatio({ index, variant, heading });
    expect(at(0, "default")).toBe(3);
    expect(at(2, "text")).toBe(3);
    expect(at(1, "numeric")).toBe(0);
    expect(at(1, "actions")).toBe(0);
    expect(at(1, "switch")).toBe(0);
    expect(at(1, "default", "  ")).toBe(0);
    expect(at(1, "default")).toBe(1);
    expect(at(1, "nowrap")).toBe(1);
  });

  test("머리글의 ratio가 기본값을 이긴다", () => {
    expect(
      columnRatio({ index: 1, ratio: 2, variant: "numeric", heading: "" }),
    ).toBe(2);
    expect(
      columnRatio({ index: 0, ratio: 0, variant: "default", heading: "제목" }),
    ).toBe(0);
  });
});

describe("Table 맞추기", () => {
  const realMatchMedia = window.matchMedia;
  const realRect = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    window.matchMedia = realMatchMedia;
    HTMLElement.prototype.getBoundingClientRect = realRect;
  });

  function stubLayout(wide: boolean) {
    window.matchMedia = ((query: string) => ({
      matches: wide && query === "(min-width: 48rem)",
    })) as unknown as typeof window.matchMedia;
    const widths: Record<string, number> = { 제목: 100, 상태: 80, 비용: 60 };
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const width =
        this.tagName === "TABLE" ? 600 : (widths[this.textContent ?? ""] ?? 0);
      return { width } as DOMRect;
    };
  }

  test("넓은 화면에서는 colgroup에 열 폭을 %로 쓰고 고정 배치로 바꾼다", () => {
    stubLayout(true);
    const { container } = render(<SessionsTable />);
    const table = container.querySelector("table") as HTMLTableElement;
    const cols = [
      ...table.querySelectorAll(":scope > colgroup[data-fit] > col"),
    ];
    expect(cols.map((col) => (col as HTMLElement).style.width)).toEqual([
      "46.583%",
      "13.500%",
      "39.917%",
    ]);
    expect(table.hasAttribute("data-fitted")).toBe(true);
    expect(table.hasAttribute("data-measuring")).toBe(false);
    expect(table.className).toContain("data-[fitted]:table-fixed");
    expect(table.className).toContain("data-[measuring]:table-auto");
  });

  test("내용이 틀보다 넓으면 내용 폭이 아니라 고정 배치의 표 폭(틀 폭)에 맞춘다", () => {
    stubLayout(true);
    const widths: Record<string, number> = { 제목: 400, 상태: 200, 비용: 100 };
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.tagName !== "TABLE")
        return { width: widths[this.textContent ?? ""] ?? 0 } as DOMRect;
      // Laid out by content the table spills to 700; fixed it is its place's 400.
      return {
        width: this.hasAttribute("data-fitted") ? 400 : 700,
      } as DOMRect;
    };
    const { container } = render(<SessionsTable />);
    const table = container.querySelector("table") as HTMLTableElement;
    const cols = [
      ...table.querySelectorAll(":scope > colgroup[data-fit] > col"),
    ];
    // fitColumnWidths([401, 201, 101], [3, 1, 0], 400): 135.87, 163.13, 101
    expect(cols.map((col) => (col as HTMLElement).style.width)).toEqual([
      "33.968%",
      "40.782%",
      "25.250%",
    ]);
  });

  test("남는 폭이 모두 스위치 열로 가도 앞 열은 내용 폭보다 좁아지지 않는다", () => {
    stubLayout(true);
    // A whole number of pixels: the share alone rounds to under it.
    const room = 1207;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const words = this.textContent === "저장소" ? 151 : 68;
      return { width: this.tagName === "TABLE" ? room : words } as DOMRect;
    };
    const { container } = render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">저장소</TableHead>
            <TableHead scope="col" variant="switch">
              사용
            </TableHead>
          </TableRow>
        </TableHeader>
      </Table>,
    );
    const first = container.querySelector("colgroup > col") as HTMLElement;
    const width = (Number.parseFloat(first.style.width) / 100) * room;
    // A browser lays out in 1/64px.
    expect(Math.floor(width * 64) / 64).toBeGreaterThanOrEqual(151);
  });

  test("머리글 글 폭을 재어 열 하한으로 넘긴다", () => {
    stubLayout(true);
    const widths: Record<string, number> = { 제목: 400, 상태: 200, 비용: 100 };
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.tagName === "TABLE") return { width: 400 } as DOMRect;
      return { width: widths[this.textContent ?? ""] ?? 0 } as DOMRect;
    };
    const realRange = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function (this: Range) {
      const heading = this.startContainer.textContent;
      return { width: heading === "상태" ? 190 : 30 } as DOMRect;
    };
    try {
      const { container } = render(<SessionsTable />);
      const table = container.querySelector("table") as HTMLTableElement;
      const cols = [
        ...table.querySelectorAll(":scope > colgroup[data-fit] > col"),
      ];
      // headings [30, 190, 30]: 상태 stops at 192.78, not 163.13.
      expect(cols.map((col) => (col as HTMLElement).style.width)).toEqual([
        "26.554%",
        "48.196%",
        "25.250%",
      ]);
    } finally {
      Range.prototype.getBoundingClientRect = realRange;
    }
  });

  test("머리글이 비율을 밝힌 표는 남는 폭을 그 비율로 나눈다", () => {
    stubLayout(true);
    const { container } = render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={3}>
              제목
            </TableHead>
            <TableHead scope="col">상태</TableHead>
            <TableHead scope="col" variant="numeric">
              비용
            </TableHead>
          </TableRow>
        </TableHeader>
      </Table>,
    );
    const cols = [...container.querySelectorAll("colgroup[data-fit] > col")];
    expect(cols.map((col) => (col as HTMLElement).style.width)).toEqual([
      "61.458%",
      "28.375%",
      "10.167%",
    ]);
  });

  test("768 미만에서는 열을 정하지 않는다", () => {
    stubLayout(false);
    const { container } = render(<SessionsTable />);
    const table = container.querySelector("table") as HTMLTableElement;
    expect(table.querySelector("colgroup")).toBeNull();
    expect(table.hasAttribute("data-fitted")).toBe(false);
  });
});

describe("Table 칸", () => {
  test("틀은 이름 있는 region이고 키보드로 닿으며, 테두리 상자가 없다", () => {
    const { getByRole } = render(<MembersTable />);
    const frame = getByRole("region", { name: "구성원" });
    expect(frame.tagName).toBe("SECTION");
    expect(frame.getAttribute("tabindex")).toBe("0");
    expect(frame.className).toContain("overflow-x-auto");
    expect(frame.className).toContain("focus-visible:outline-focus-ring");
    for (const name of ["border", "rounded-card", "bg-card"])
      expect(frame.classList.contains(name)).toBe(false);
    expect(frame.hasAttribute("data-framed")).toBe(false);
  });

  test("framed 틀은 카드이고 가장자리를 16으로, 마지막 줄 선을 없앤다", () => {
    const { getByRole, container } = render(
      <TableContainer label="채널" framed={true}>
        <Table>
          <TableBody>
            <TableRow>
              <TableCell>#general</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>,
    );
    const frame = getByRole("region", { name: "채널" });
    expect(frame.getAttribute("data-framed")).toBe("true");
    for (const name of [
      "shadow-card",
      "rounded-card",
      "bg-card",
      "group/frame",
    ])
      expect(frame.classList.contains(name)).toBe(true);
    const cell = container.querySelector("td");
    for (const name of [
      // Not --werft-row-padding-x: settings pages set that to 0.
      "group-data-[framed]/frame:first:pl-[var(--werft-space-4)]",
      "group-data-[framed]/frame:last:pr-[var(--werft-space-4)]",
      "group-data-[framed]/frame:[tr:last-child>&]:border-b-0",
    ])
      expect(cell?.classList.contains(name)).toBe(true);
  });

  test("머리는 바탕 없이 40 높이, 12 흐린 글자, 굵기 500이다", () => {
    const { container } = render(<MembersTable />);
    const head = container.querySelector("thead");
    const th = container.querySelector("th");
    expect(head?.className).not.toContain("bg-");
    for (const name of [
      "h-[var(--werft-row-head-min-height)]",
      "text-caption",
      "text-muted-foreground",
      "font-medium",
      "border-b",
    ])
      expect(th?.classList.contains(name)).toBe(true);
    expect(TOKENS).toContain("--werft-row-head-min-height: 2.5rem;");
  });

  test("칸은 48 한 줄이고, 넘치면 말줄임하며, 가장자리 12와 칸 사이 12+12를 토큰에서 받는다", () => {
    const { container } = render(<MembersTable />);
    const cell = container.querySelector("td");
    for (const name of [
      "h-[var(--werft-row-min-height)]",
      "py-0",
      "whitespace-nowrap",
      "overflow-hidden",
      "text-ellipsis",
      "border-b",
      "px-[var(--werft-table-cell-padding-x)]",
      "first:pl-[var(--werft-table-padding-x)]",
      "last:pr-[var(--werft-table-padding-x)]",
    ])
      expect(cell?.classList.contains(name)).toBe(true);
    expect(TOKENS).toContain("--werft-row-min-height: 3rem;");
    expect(TOKENS).toContain("--werft-table-padding-x: var(--werft-space-3);");
    expect(TOKENS).toContain(
      "--werft-table-cell-padding-x: var(--werft-space-3);",
    );
  });

  test("framed 틀과 compact 표는 40px 줄과 36px 머리를 쓰고, 목록은 그대로다", () => {
    const compact = [
      "md:[--werft-row-min-height:--spacing(10)]",
      "md:[--werft-row-head-min-height:--spacing(9)]",
    ];
    const has = (el: Element | null) =>
      compact.map((name) => el?.classList.contains(name));
    const { container } = render(
      <>
        <TableContainer label="설정" framed={true}>
          <Table />
        </TableContainer>
        <TableContainer label="목록">
          <Table />
          <Table compact={true} />
        </TableContainer>
      </>,
    );
    const [framed, list] = container.querySelectorAll("section");
    const [, plain, small] = container.querySelectorAll("table");
    expect(has(framed ?? null)).toEqual([true, true]);
    expect(has(list ?? null)).toEqual([false, false]);
    expect(has(plain ?? null)).toEqual([false, false]);
    expect(has(small ?? null)).toEqual([true, true]);
  });

  test("머리와 칸의 글 줄 높이는 정수 20px이다(상속한 1.5배가 18·19.5를 만들지 않는다)", () => {
    const { container } = render(<MembersTable />);
    for (const cell of [
      container.querySelector("th"),
      container.querySelector("td"),
    ]) {
      expect(cell?.classList.contains("leading-5")).toBe(true);
    }
  });

  test("본문 줄에 마우스를 올리면 넓은 화면에서 줄을 네모로 옅게 칠한다", () => {
    const { container } = render(<MembersTable />);
    const body = container.querySelector("tbody");
    expect(
      body?.classList.contains("md:[&>tr:hover>td]:bg-surface-sunken"),
    ).toBe(true);
    expect(body?.className).not.toContain("rounded");
  });

  test("줄의 바탕은 공용 전환 값으로 바뀌고, 움직임 줄이기에서는 0ms다", () => {
    const { container } = render(<MembersTable />);
    const body = container.querySelector("tbody");
    for (const name of [
      "[&>tr>td]:transition-colors",
      "[&>tr>td]:duration-[var(--werft-motion-normal)]",
    ])
      expect(body?.classList.contains(name)).toBe(true);
    expect(TOKENS).toContain("--werft-motion-normal: 200ms;");
    expect(TOKENS).toMatch(
      /prefers-reduced-motion: reduce\)[^}]*--werft-motion-normal: 0ms;/,
    );
  });

  test("actions 열의 단추 하한은 토큰 하나가 정하고 아이콘 단추는 빠진다", () => {
    const { getByRole } = render(
      <table>
        <tbody>
          <tr>
            <TableCell variant="actions">
              <Button type="button" size="icon" aria-label="이유">
                i
              </Button>
              <Button type="button" size="icon-sm" aria-label="복사">
                c
              </Button>
              <Button type="button" size="sm">
                비활성화
              </Button>
            </TableCell>
          </tr>
        </tbody>
      </table>,
    );
    const labelled = getByRole("button", { name: "비활성화" });
    const cell = labelled.closest("td");
    expect(cell?.classList.contains("text-right")).toBe(true);
    expect(cell?.classList.contains("text-left")).toBe(false);
    const selector = /\[&_(.+)\]:min-w-/.exec(cell?.className ?? "")?.[1];
    expect(selector).toBeDefined();
    for (const name of ["이유", "복사"]) {
      expect(getByRole("button", { name }).matches(selector ?? "")).toBe(false);
    }
    expect(labelled.matches(selector ?? "")).toBe(true);
    expect(TOKENS).toContain("--werft-row-action-button-min-width: 3rem;");
  });

  test("numeric 열은 머리글과 칸이 함께 끝에 붙고 자릿수 폭이 같은 숫자로 쓴다", () => {
    const { getByRole } = render(<SessionsTable />);
    for (const el of [
      getByRole("columnheader", { name: "비용" }),
      getByRole("cell", { name: "$1.20" }),
    ]) {
      expect(el.getAttribute("data-variant")).toBe("numeric");
      expect(el.classList.contains("text-right")).toBe(true);
      expect(el.classList.contains("text-left")).toBe(false);
      expect(el.classList.contains("tabular-nums")).toBe(true);
    }
  });

  test("switch 열은 머리글과 스위치가 함께 끝에 붙는다", () => {
    const { getByRole } = render(
      <table>
        <thead>
          <tr>
            <TableHead variant="switch">사용</TableHead>
          </tr>
        </thead>
        <tbody>
          <tr>
            <TableCell variant="switch">
              <Switch className="flex" aria-label="규칙 사용" />
            </TableCell>
          </tr>
        </tbody>
      </table>,
    );
    const toggle = getByRole("switch", { name: "규칙 사용" });
    const cell = toggle.closest("td") as HTMLElement;
    for (const el of [getByRole("columnheader", { name: "사용" }), cell]) {
      expect(el.getAttribute("data-variant")).toBe("switch");
      expect(el.classList.contains("text-right")).toBe(true);
    }
    const selector = /\[&>(.+)\]:ml-auto/.exec(cell.className)?.[1];
    expect(selector).toBeDefined();
    expect(toggle.matches(`td > ${selector}`)).toBe(true);
  });

  test("text 열은 맞추기 전 남는 폭과 하한을 갖고, 재는 동안과 맞춘 뒤에는 그 폭을 내려놓는다", () => {
    const { getByRole } = render(
      <table className="group/table">
        <thead>
          <tr>
            <TableHead variant="text">이름</TableHead>
          </tr>
        </thead>
      </table>,
    );
    const head = getByRole("columnheader", { name: "이름" });
    for (const name of [
      "w-full",
      "max-w-0",
      "min-w-[var(--werft-row-text-min-width)]",
      "group-data-[measuring]/table:w-auto",
      "group-data-[measuring]/table:min-w-0",
      "group-data-[measuring]/table:max-w-none",
      "group-data-[fitted]/table:w-auto",
    ])
      expect(head.classList.contains(name)).toBe(true);
  });

  test("머리글의 ratio는 data-ratio로 남고, 주지 않으면 없다", () => {
    const { getByRole } = render(
      <table>
        <thead>
          <tr>
            <TableHead ratio={2}>설명</TableHead>
            <TableHead>팀</TableHead>
          </tr>
        </thead>
      </table>,
    );
    expect(
      getByRole("columnheader", { name: "설명" }).getAttribute("data-ratio"),
    ).toBe("2");
    expect(
      getByRole("columnheader", { name: "팀" }).hasAttribute("data-ratio"),
    ).toBe(false);
  });

  test("호출자 className이 같은 축의 유틸리티를 이긴다", () => {
    const { container } = render(
      <table>
        <tbody>
          <tr>
            <TableCell className="py-1">값</TableCell>
          </tr>
        </tbody>
      </table>,
    );
    const classes = container.querySelector("td")?.className.split(" ");
    expect(classes).toContain("py-1");
    expect(classes).not.toContain("py-0");
  });

  test("inactive 행만 data-inactive를 갖는다", () => {
    const { container } = render(
      <table>
        <tbody>
          <TableRow inactive={true}>
            <TableCell>김하나</TableCell>
          </TableRow>
          <TableRow>
            <TableCell>이두리</TableCell>
          </TableRow>
        </tbody>
      </table>,
    );
    const [inactive, active] = container.querySelectorAll("tr");
    expect(inactive?.getAttribute("data-inactive")).toBe("true");
    expect(active?.hasAttribute("data-inactive")).toBe(false);
  });

  test("selected 행만 진한 바탕을 갖고 마우스를 올려도 지키며, 패널이 칸이 되는 70rem부터만 그린다", () => {
    const { container } = render(
      <table>
        <tbody>
          <TableRow selected>
            <TableCell>김하나</TableCell>
          </TableRow>
          <TableRow>
            <TableCell>이두리</TableCell>
          </TableRow>
        </tbody>
      </table>,
    );
    const [picked, other] = container.querySelectorAll("tr");
    expect(picked?.getAttribute("data-selected")).toBe("true");
    expect(other?.hasAttribute("data-selected")).toBe(false);
    const classes = picked?.className.split(/\s+/) ?? [];
    expect(classes).toContain("@min-[70rem]:[&>td]:bg-picked");
    expect(classes).toContain(
      "@min-[70rem]:data-[selected]:[&:hover>td]:bg-picked",
    );
    // 시트로 열리는 폭(md~70rem)과 폰에서는 어떤 바탕도 그리지 않는다.
    expect(classes.filter((name) => name.includes("bg-picked"))).toEqual(
      classes.filter((name) => name.startsWith("@min-[70rem]:")),
    );
    expect(other?.className).not.toMatch(/bg-picked|rounded/);
  });
});

describe("Table 합계 줄", () => {
  test("tfoot의 칸은 40 높이에 선이 없고, 합계는 본문색 13 굵기 500이다", () => {
    const { container, getByText } = render(<SessionsTable />);
    const foot = container.querySelector("tfoot");
    expect(foot?.getAttribute("data-slot")).toBe("table-footer");
    for (const name of [
      "[&>tr>td]:h-[var(--werft-row-head-min-height)]",
      "[&>tr>td]:border-b-0",
      "text-caption",
      "text-subtle-foreground",
    ])
      expect(foot?.classList.contains(name)).toBe(true);
    const sum = getByText("$1.20", { selector: "[data-slot=table-sum]" });
    for (const name of ["font-medium", "text-control", "text-foreground"])
      expect(sum.classList.contains(name)).toBe(true);
    // The label beside the sum is seen only in a stacked phone row, and is
    // read with the sum everywhere.
    const label = sum.previousElementSibling as HTMLElement;
    expect(label.textContent).toBe("비용 합계 ");
    expect(label.classList.contains("sr-only")).toBe(true);
    expect(
      label.classList.contains("max-md:group-data-[stack]/table:not-sr-only"),
    ).toBe(true);
    // Cost is the last column, its sum right under it.
    expect(sum.closest("td")?.matches("td:last-child")).toBe(true);
  });
});

describe("Table 폰 꼴", () => {
  const hideRule = "max-md:group-data-[stack]/table:hidden";

  test("stackOnPhone을 켜지 않은 표는 폰에서도 칸을 숨기지 않고 가로로 넘긴다", () => {
    const { container, getByRole } = render(<SessionsTable />);
    const table = container.querySelector("table") as HTMLTableElement;
    expect(table.hasAttribute("data-stack")).toBe(false);
    expect(table.className).not.toContain("max-md:block");
    // Every hiding rule is scoped to a table that says data-stack; none here.
    const secondary = getByRole("cell", { name: "진행 중" });
    expect(secondary.classList.contains(hideRule)).toBe(true);
    expect(secondary.closest("[data-stack]")).toBeNull();
    expect(
      container.querySelector("thead")?.closest("[data-stack]"),
    ).toBeNull();
  });

  test("켠 표는 머리를 숨기고 첫 칸과 요약 한 줄, keepOnPhone 칸만 남긴다", () => {
    const { container, getByRole } = render(<SessionsTable stack={true} />);
    const table = container.querySelector("table") as HTMLTableElement;
    expect(table.getAttribute("data-stack")).toBe("true");
    expect(table.classList.contains("max-md:block")).toBe(true);
    expect(
      container
        .querySelector("thead")
        ?.classList.contains("max-md:group-data-[stack]/table:hidden"),
    ).toBe(true);
    const row = container.querySelector("tbody > tr");
    expect(
      row?.classList.contains("max-md:group-data-[stack]/table:flex"),
    ).toBe(true);
    const main = getByRole("cell", { name: /배포 점검/ });
    expect(main.closest("[data-stack]")).toBe(table);
    expect(
      main.classList.contains("max-md:group-data-[stack]/table:first:block"),
    ).toBe(true);
    const summary = main.querySelector("[data-slot=table-summary]");
    expect(summary?.textContent).toBe("진행 중 · $1.20");
    for (const name of [
      "hidden",
      "truncate",
      "max-md:group-data-[stack]/table:block",
    ])
      expect(summary?.classList.contains(name)).toBe(true);
    const kept = container.querySelector("td[data-keep]");
    expect(kept?.textContent).toBe("비용 합계 $1.20");
    expect(
      kept?.classList.contains("max-md:group-data-[stack]/table:block"),
    ).toBe(true);
    expect(
      getByRole("cell", { name: "진행 중" }).hasAttribute("data-keep"),
    ).toBe(false);
  });

  test("summary를 주지 않은 칸에는 요약 줄이 없다", () => {
    const { getByRole } = render(<SessionsTable />);
    expect(
      getByRole("cell", { name: "진행 중" }).querySelector(
        "[data-slot=table-summary]",
      ),
    ).toBeNull();
  });
});

describe("markCutCells", () => {
  function cutTable() {
    const { container } = render(
      <table>
        <tbody>
          <tr>
            <td data-testid="cut">
              <span aria-hidden="true">★</span>
              배포 점검과 결제 서버 장애 대응 회고
              <div data-slot="table-summary">진행 중</div>
            </td>
            <td data-testid="button">
              <button type="button">긴 단추 이름</button>
            </td>
            <td data-testid="own" title="호출자 제목">
              긴 글
            </td>
            <td data-testid="fits">짧음</td>
          </tr>
        </tbody>
      </table>,
    );
    const table = container.querySelector("table") as HTMLTableElement;
    const cell = (id: string) =>
      table.querySelector(`[data-testid=${id}]`) as HTMLElement;
    return { table, cell };
  }

  function overflow(el: HTMLElement, scroll: number, client: number) {
    Object.defineProperty(el, "scrollWidth", {
      value: scroll,
      configurable: true,
    });
    Object.defineProperty(el, "clientWidth", {
      value: client,
      configurable: true,
    });
  }

  test("잘린 칸에 전체 글을 title로 달고, 누를 것이 없으면 키보드 자리를 준다", () => {
    const { table, cell } = cutTable();
    for (const id of ["cut", "button", "own"]) overflow(cell(id), 300, 120);
    overflow(cell("fits"), 40, 120);
    markCutCells(table, false);

    expect(cell("cut").title).toBe("배포 점검과 결제 서버 장애 대응 회고");
    expect(cell("cut").getAttribute("tabindex")).toBe("0");
    expect(cell("cut").hasAttribute("data-cut")).toBe(true);
    expect(cell("button").title).toBe("긴 단추 이름");
    expect(cell("button").hasAttribute("tabindex")).toBe(false);
    expect(cell("own").title).toBe("호출자 제목");
    expect(cell("own").hasAttribute("data-cut")).toBe(false);
    expect(cell("fits").hasAttribute("title")).toBe(false);
  });

  test("쌓인 폰 줄에서는 요약 줄까지 전체 글에 넣는다", () => {
    const { table, cell } = cutTable();
    overflow(cell("cut"), 300, 120);
    markCutCells(table, true);
    expect(cell("cut").title).toBe(
      "배포 점검과 결제 서버 장애 대응 회고 진행 중",
    );
  });

  test("다시 들어맞으면 붙였던 것만 걷는다", () => {
    const { table, cell } = cutTable();
    overflow(cell("cut"), 300, 120);
    markCutCells(table, false);
    overflow(cell("cut"), 100, 120);
    markCutCells(table, false);
    expect(cell("cut").hasAttribute("title")).toBe(false);
    expect(cell("cut").hasAttribute("tabindex")).toBe(false);
    expect(cell("cut").hasAttribute("data-cut")).toBe(false);
    expect(cell("own").title).toBe("호출자 제목");
  });

  test("키보드로 닿은 잘린 칸은 전체 글을 말풍선으로 보이고, 떠나면 걷는다", () => {
    const { container, queryByRole } = render(<SessionsTable />);
    const cell = container.querySelector("td") as HTMLElement;
    cell.setAttribute("data-cut", "");
    cell.title = "배포 점검 전체 제목";
    cell.matches = (selector: string) =>
      selector === "[data-cut]" || selector === ":focus-visible";
    fireEvent.focus(cell);
    expect(queryByRole("tooltip")?.textContent).toBe("배포 점검 전체 제목");
    fireEvent.blur(cell);
    expect(queryByRole("tooltip")).toBeNull();
  });

  test("마우스로 초점이 간 잘린 칸에는 말풍선이 없다", () => {
    const { container, queryByRole } = render(<SessionsTable />);
    const cell = container.querySelector("td") as HTMLElement;
    cell.setAttribute("data-cut", "");
    cell.title = "배포 점검 전체 제목";
    cell.matches = () => false;
    fireEvent.focus(cell);
    expect(queryByRole("tooltip")).toBeNull();
  });

  test("키보드로 닿아도 잘리지 않은 칸에는 말풍선이 없다", () => {
    const { container, queryByRole } = render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>
              <a href="#s1">짧은 제목</a>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const link = container.querySelector("a") as HTMLAnchorElement;
    link.matches = (selector: string) => selector === ":focus-visible";
    fireEvent.focus(link);
    expect(queryByRole("tooltip")).toBeNull();
  });

  test("말풍선은 Escape로 닫히고 초점은 칸에 남는다", () => {
    const { container, queryByRole } = render(<SessionsTable />);
    const cell = container.querySelector("td") as HTMLElement;
    cell.setAttribute("data-cut", "");
    cell.title = "배포 점검 전체 제목";
    cell.tabIndex = 0;
    cell.matches = (selector: string) => selector === ":focus-visible";
    act(() => cell.focus());
    fireEvent.keyDown(cell, { key: "ArrowDown" });
    expect(queryByRole("tooltip")?.textContent).toBe("배포 점검 전체 제목");
    fireEvent.keyDown(cell, { key: "Escape" });
    expect(queryByRole("tooltip")).toBeNull();
    expect(document.activeElement).toBe(cell);
  });

  test("초점이 칸을 화면 안으로 끌어올린 스크롤에도 말풍선은 남아 칸을 따라간다", () => {
    const { container, getByRole } = render(<SessionsTable />);
    const cell = container.querySelector("td") as HTMLElement;
    cell.setAttribute("data-cut", "");
    cell.title = "배포 점검 전체 제목";
    cell.matches = (selector: string) => selector === ":focus-visible";
    cell.getBoundingClientRect = () => new DOMRect(40, 1200, 120, 48);
    fireEvent.focus(cell);
    expect(getByRole("tooltip").style.top).toBe("1252px");
    // The browser scrolls the focused cell into view a frame later.
    cell.getBoundingClientRect = () => new DOMRect(40, 600, 120, 48);
    fireEvent.scroll(window);
    expect(getByRole("tooltip").style.top).toBe("652px");
    expect(getByRole("tooltip").style.left).toBe("40px");
  });

  test("잘린 칸 안의 링크에 키보드로 닿아도 칸의 전체 글을 말풍선으로 보인다", () => {
    const { container, queryByRole } = render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>
              <a href="#s1">결제 서버 장애 대응 회고</a>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const cell = container.querySelector("td") as HTMLElement;
    cell.setAttribute("data-cut", "");
    cell.title = "결제 서버 장애 대응 회고 전체 제목";
    const link = container.querySelector("a") as HTMLAnchorElement;
    link.matches = (selector: string) => selector === ":focus-visible";
    fireEvent.focus(link);
    expect(queryByRole("tooltip")?.textContent).toBe(
      "결제 서버 장애 대응 회고 전체 제목",
    );
  });

  test("말풍선은 창 오른쪽 밖으로 나가지 않는다", () => {
    const { container, getByRole } = render(<SessionsTable />);
    const cell = container.querySelector("td") as HTMLElement;
    cell.setAttribute("data-cut", "");
    cell.title = "배포 점검 전체 제목";
    cell.matches = (selector: string) => selector === ":focus-visible";
    cell.getBoundingClientRect = () => new DOMRect(1300, 100, 120, 48);
    const width = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.slot === "table-tip" ? 300 : 0;
      },
    });
    try {
      expect(window.innerWidth).toBe(1440);
      fireEvent.focus(cell);
      // 1440 - 300 - 8, not the cell's 1300
      expect(getByRole("tooltip").style.left).toBe("1132px");
      expect(getByRole("tooltip").style.top).toBe("152px");
    } finally {
      if (width)
        Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    }
  });

  test("화면 읽기용 글(sr-only)은 잘림으로 치지 않고 전체 글에서도 뺀다", () => {
    const { container } = render(
      <table>
        <tbody>
          <tr>
            <td data-testid="fits">
              문서 <span className="sr-only">(새 탭에서 열림)</span>
            </td>
            <td data-testid="cut">
              결제 서버 장애 대응 회고{" "}
              <span className="sr-only">(새 탭에서 열림)</span>
            </td>
          </tr>
        </tbody>
      </table>,
    );
    const table = container.querySelector("table") as HTMLTableElement;
    const set = (el: Element, scroll: number, client: number) => {
      Object.defineProperty(el, "scrollWidth", { value: scroll });
      Object.defineProperty(el, "clientWidth", { value: client });
    };
    const fits = table.querySelector("[data-testid=fits]") as HTMLElement;
    const cut = table.querySelector("[data-testid=cut]") as HTMLElement;
    set(fits, 60, 120);
    set(cut, 300, 120);
    for (const hidden of Array.from(table.querySelectorAll(".sr-only")))
      set(hidden, 90, 1);
    markCutCells(table, false);
    expect(fits.hasAttribute("data-cut")).toBe(false);
    expect(fits.hasAttribute("title")).toBe(false);
    expect(fits.hasAttribute("tabindex")).toBe(false);
    expect(cut.title).toBe("결제 서버 장애 대응 회고");
  });

  test("키보드 자리가 된 잘린 칸은 안쪽으로 초점 테두리를 그린다", () => {
    const { container } = render(<SessionsTable />);
    const cell = container.querySelector("td") as HTMLElement;
    for (const name of [
      "data-[cut-stop]:focus-visible:outline-2",
      "data-[cut-stop]:focus-visible:outline-focus-ring",
      "data-[cut-stop]:focus-visible:-outline-offset-2",
    ])
      expect(cell.classList.contains(name)).toBe(true);
  });
});

describe("RowList", () => {
  test("separate는 행마다 카드, joined는 한 카드와 행 사이 선이다", () => {
    const { getAllByRole } = render(
      <>
        <RowList>
          <RowListItem>하나</RowListItem>
        </RowList>
        <RowList variant="joined">
          <RowListItem>둘</RowListItem>
        </RowList>
      </>,
    );
    const [separate, joined] = getAllByRole("list");
    expect(separate?.getAttribute("data-variant")).toBe("separate");
    expect(separate?.className).toContain("[&>li]:rounded-card");
    expect(joined?.getAttribute("data-variant")).toBe("joined");
    expect(joined?.className).toContain("[&>li]:border-b");
    expect(joined?.className).toContain("rounded-card");
  });

  test("joined는 기본으로 틀을 두고, framed={false}면 행 사이 선만 남는다", () => {
    const { getAllByRole } = render(
      <>
        <RowList variant="joined">
          <RowListItem>틀</RowListItem>
        </RowList>
        <RowList variant="joined" framed={false}>
          <RowListItem>선만</RowListItem>
        </RowList>
        <RowList framed={false}>
          <RowListItem>따로</RowListItem>
        </RowList>
      </>,
    );
    const [framed, bare, separate] = getAllByRole("list") as HTMLElement[];
    expect(framed?.getAttribute("data-framed")).toBe("true");
    const frame = ["rounded-card", "shadow-card", "bg-card", "overflow-hidden"];
    for (const name of frame)
      expect(framed?.classList.contains(name)).toBe(true);
    expect(bare?.hasAttribute("data-framed")).toBe(false);
    for (const name of frame)
      expect(bare?.classList.contains(name)).toBe(false);
    expect(bare?.classList.contains("[&>li]:border-b")).toBe(true);
    // A separate list draws its cards per row, framed or not.
    expect(separate?.hasAttribute("data-framed")).toBe(false);
    expect(separate?.className).toContain("[&>li]:rounded-card");
  });

  test("행은 행 높이 하한을 지키고 좁으면 줄을 바꾼다", () => {
    const { getByRole } = render(
      <RowList>
        <RowListItem>하나</RowListItem>
      </RowList>,
    );
    const item = getByRole("listitem");
    expect(item.className).toContain("min-h-[var(--werft-row-min-height)]");
    expect(item.className).toContain("flex-wrap");
  });
});
