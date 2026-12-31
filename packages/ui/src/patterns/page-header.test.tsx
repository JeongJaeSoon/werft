import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";
import { PageBreadcrumb, PageBreadcrumbLink } from "./page-breadcrumb.tsx";
import {
  PageBreadcrumbProvider,
  PageHeader,
  usePageBreadcrumb,
} from "./page-header.tsx";

const { render } = await setupDom();

/** The title's line: a face or a logo and the heading, then what stands beside them. */
const lineOf = (heading: HTMLElement) =>
  heading.closest("[data-slot=page-title]")?.parentElement ?? null;

describe("PageHeader", () => {
  test("제목은 페이지의 h1이고 설명이 그 h1의 설명으로 이어진다", () => {
    const { getByRole } = render(
      <PageHeader
        title="세션"
        description="에이전트가 맡은 일을 봅니다."
        actions={<button type="button">새로 만들기</button>}
      />,
    );
    const heading = getByRole("heading", { level: 1, name: "세션" });
    const describedBy = heading.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      "에이전트가 맡은 일을 봅니다.",
    );
    expect(getByRole("button", { name: "새로 만들기" })).toBeTruthy();
  });

  test("설명이 없으면 비어 있는 설명을 가리키지 않는다", () => {
    const { getByRole, container } = render(
      <PageHeader title="설정" description="" />,
    );
    expect(
      getByRole("heading", { level: 1 }).hasAttribute("aria-describedby"),
    ).toBe(false);
    expect(container.querySelector("p")).toBeNull();
    // No empty actions box either: it would add a gap on the right.
    expect(
      container.querySelector('[data-slot="page-header"]')?.children,
    ).toHaveLength(1);
  });

  test("좁은 폭에서는 동작이 제목·설명 아래로 가고, 넓으면 오른쪽에 선다", () => {
    const head = (stackBelow?: "md" | "lg") => {
      const { container } = render(
        <PageHeader
          title="세션"
          description="요약"
          actions={<button type="button">새로 만들기</button>}
          stackBelow={stackBelow}
        />,
      );
      const header = container.querySelector('[data-slot="page-header"]');
      return {
        head: header?.className.split(" ") ?? [],
        actions: header?.lastElementChild?.className.split(" ") ?? [],
      };
    };
    const md = head();
    expect(md.head).toContain("flex-col");
    expect(md.head).toContain("md:flex-row");
    expect(md.head).not.toContain("justify-between");
    expect(md.actions).toContain("flex-wrap");
    expect(md.actions).toContain("md:flex-none");
    const lg = head("lg");
    expect(lg.head).toContain("lg:flex-row");
    expect(lg.head).not.toContain("md:flex-row");
  });

  test("breadcrumb은 제목 위 줄에 위치 nav로 놓이고, 위쪽 길만 적는다", () => {
    const { getByRole } = render(
      <PageHeader
        title="2.1.0"
        breadcrumb={
          <PageBreadcrumb label="위치">
            <PageBreadcrumbLink href="/skills">스킬</PageBreadcrumbLink>
            <PageBreadcrumbLink href="/skills/deploy-check">
              deploy-check
            </PageBreadcrumbLink>
          </PageBreadcrumb>
        }
        actions={<button type="button">주 버튼</button>}
      />,
    );
    const nav = getByRole("navigation", { name: "위치" });
    const heading = getByRole("heading", { level: 1, name: "2.1.0" });
    // Above the title in the same column; the actions stay the page's own.
    expect(nav.nextElementSibling === lineOf(heading)).toBe(true);
    expect(nav.contains(getByRole("button", { name: "주 버튼" }))).toBe(false);
    // The title names the page: no crumb repeats it or claims to be it.
    expect([...nav.querySelectorAll("li")].map((li) => li.textContent)).toEqual(
      ["스킬", "", "deploy-check"],
    );
    expect(nav.querySelector("[aria-current]")).toBeNull();
    // The separator is drawn, not read.
    const separators = nav.querySelectorAll("li[aria-hidden=true]");
    expect(separators).toHaveLength(1);
    expect(separators[0]?.querySelector("svg")).not.toBeNull();
    const back = getByRole("link", { name: "deploy-check" });
    expect(back.getAttribute("href")).toBe("/skills/deploy-check");
    // The trail's quiet colour, not a link's blue.
    expect(back.className.split(" ")).toContain("text-subtle-foreground");
    expect(back.className.split(" ")).not.toContain("text-link");
  });

  test("경로가 없으면 제목이 첫 줄이다", () => {
    const { getByRole } = render(<PageHeader title="세션" />);
    const heading = getByRole("heading", { level: 1, name: "세션" });
    const line = lineOf(heading);
    expect(line?.parentElement?.firstElementChild === line).toBe(true);
  });

  test("위에서 넘겨받은 경로를 제목 위에 그리고, 자기 breadcrumb이 있으면 그것이 대신한다", () => {
    const shell = (
      <PageBreadcrumb label="셸 경로">
        <PageBreadcrumbLink href="/agents">에이전트</PageBreadcrumbLink>
      </PageBreadcrumb>
    );
    const inherited = render(
      <PageBreadcrumbProvider breadcrumb={shell}>
        <PageHeader title="결제 담당" />
      </PageBreadcrumbProvider>,
    );
    const nav = inherited.getByRole("navigation", { name: "셸 경로" });
    const heading = inherited.getByRole("heading", {
      level: 1,
      name: "결제 담당",
    });
    expect(nav.nextElementSibling === lineOf(heading)).toBe(true);
    inherited.unmount();

    const own = render(
      <PageBreadcrumbProvider breadcrumb={shell}>
        <PageHeader
          title="deploy-check"
          breadcrumb={
            <PageBreadcrumb label="자기 경로">
              <PageBreadcrumbLink href="/skills">스킬</PageBreadcrumbLink>
            </PageBreadcrumb>
          }
        />
      </PageBreadcrumbProvider>,
    );
    // One line, never both.
    expect(own.getAllByRole("navigation")).toHaveLength(1);
    expect(own.getByRole("navigation", { name: "자기 경로" })).toBeTruthy();
    own.unmount();

    // `null` is a head that wants no line, not one that left it to the shell.
    const none = render(
      <PageBreadcrumbProvider breadcrumb={shell}>
        <PageHeader title="찾을 수 없음" breadcrumb={null} />
      </PageBreadcrumbProvider>,
    );
    expect(none.queryByRole("navigation")).toBeNull();
  });

  test("자기 머리를 그리는 화면은 usePageBreadcrumb으로 같은 경로를 받고, 넘긴 것이 없으면 아무것도 없다", () => {
    function OwnHead() {
      return (
        <div>
          {usePageBreadcrumb()}
          <h1>결제 점검</h1>
        </div>
      );
    }
    const inherited = render(
      <PageBreadcrumbProvider
        breadcrumb={
          <PageBreadcrumb label="셸 경로">
            <PageBreadcrumbLink href="/sessions">세션</PageBreadcrumbLink>
          </PageBreadcrumb>
        }
      >
        <OwnHead />
      </PageBreadcrumbProvider>,
    );
    expect(
      inherited.getByRole("navigation", { name: "셸 경로" }).nextElementSibling,
    ).toBe(inherited.getByRole("heading", { level: 1 }));
    inherited.unmount();

    const alone = render(<OwnHead />);
    expect(alone.queryByRole("navigation")).toBeNull();
    expect(alone.getByRole("heading", { level: 1 }).previousSibling).toBeNull();
  });

  test("titleAside는 제목 줄에 놓이지만 h1의 이름에는 들지 않는다", () => {
    const { getByRole, getByText } = render(
      <PageHeader title="결제 담당" titleAside={<span>활성</span>} />,
    );
    const heading = getByRole("heading", { level: 1, name: "결제 담당" });
    const tag = getByText("활성");
    expect(heading.contains(tag)).toBe(false);
    expect(lineOf(heading)?.contains(tag)).toBe(true);
  });
});
