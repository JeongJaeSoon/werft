import { describe, expect, test } from "bun:test";
import { createRef } from "react";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { Section, SettingRow } = await import("../index.ts");
const { SettingsSection } = await import("./settings-section.tsx");

describe("SettingsSection", () => {
  test("제목이 섹션의 이름이고 설명·행·하단이 순서대로 온다", () => {
    const { getByRole } = render(
      <SettingsSection
        title="모델"
        titleAs="h3"
        description="에이전트가 쓰는 모델입니다."
        descriptionId="model-desc"
        rows={<SettingRow title="기본 모델" />}
        foot={<button type="button">저장</button>}
      >
        <p>본문</p>
      </SettingsSection>,
    );
    const section = getByRole("region", { name: "모델" });
    expect(getByRole("heading", { level: 3, name: "모델" })).toBeTruthy();
    expect(document.getElementById("model-desc")?.textContent).toBe(
      "에이전트가 쓰는 모델입니다.",
    );
    const text = section.textContent ?? "";
    expect(text.indexOf("본문")).toBeLessThan(text.indexOf("기본 모델"));
    expect(text.indexOf("기본 모델")).toBeLessThan(text.indexOf("저장"));
    expect(section.querySelector("form")).toBeNull();
  });

  test("onSubmit이 있으면 본문·행·하단을 검증 없는 form으로 감싼다", () => {
    const sent: string[] = [];
    const { getByRole } = render(
      <SettingsSection
        title="보존 기간"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget as HTMLFormElement);
          sent.push(`${data.get("days")}/${data.get("notify")}`);
        }}
        rows={
          <SettingRow
            title="알림"
            control={<input name="notify" defaultValue="on" />}
          />
        }
        foot={<button type="submit">저장</button>}
      >
        <input name="days" defaultValue="90" />
      </SettingsSection>,
    );
    const form = getByRole("region", { name: "보존 기간" }).querySelector(
      "form",
    );
    expect(form?.noValidate).toBe(true);
    getByRole("button", { name: "저장" }).click();
    expect(sent).toEqual(["90/on"]);
  });

  test("actions는 제목과 같은 줄에 있고 본문보다 앞선다", () => {
    const { getByRole } = render(
      <SettingsSection
        title="앱"
        actions={<button type="button">앱 추가</button>}
        rows={<SettingRow title="행" />}
      />,
    );
    const heading = getByRole("heading", { name: "앱" });
    const add = getByRole("button", { name: "앱 추가" });
    expect(heading.parentElement?.parentElement).toBe(
      add.parentElement?.parentElement,
    );
    const text = getByRole("region", { name: "앱" }).textContent ?? "";
    expect(text.indexOf("앱 추가")).toBeLessThan(text.indexOf("행"));
    // 390px: a wide action wraps under the title instead of overflowing.
    expect(heading.parentElement?.parentElement?.className).toContain(
      "flex-wrap",
    );
    expect(add.parentElement?.className).toContain("flex-wrap");
  });

  test("rows는 목록 안에, box는 본문 위에 선을 둔다", () => {
    const { getByRole, container } = render(
      <SettingsSection title="상자" box rows={<SettingRow title="행" />}>
        <p>본문</p>
      </SettingsSection>,
    );
    expect(
      container
        .querySelector("[data-slot=row-list]")
        ?.getAttribute("data-framed"),
    ).toBe("true");
    const boxed = getByRole("region", { name: "상자" }).querySelector(
      "[data-slot=settings-box]",
    );
    expect(boxed?.textContent).toContain("본문");
    const plain = render(
      <SettingsSection title="맨몸">
        <p>본문</p>
      </SettingsSection>,
    );
    expect(
      plain.container.querySelectorAll("[data-slot=settings-box]"),
    ).toHaveLength(0);
  });

  test("tabIndex -1이면 섹션이 포커스를 받고 className을 더한다", () => {
    const { getByRole } = render(
      <SettingsSection title="채널" tabIndex={-1} className="scroll-mt-4">
        <p>본문</p>
      </SettingsSection>,
    );
    const section = getByRole("region", { name: "채널" });
    section.focus();
    expect(document.activeElement === section).toBe(true);
    expect(section.className).toContain("scroll-mt-4");
    expect(section.className).toContain("outline-none");
  });
});

describe("Section titleProps", () => {
  test("제목에 ref와 tabIndex를 넘겨 포커스를 옮길 수 있다", () => {
    const title = createRef<HTMLHeadingElement>();
    const { getByRole } = render(
      <Section
        title="카드"
        titleProps={{ ref: title, tabIndex: -1, className: "outline-none" }}
      >
        <p>본문</p>
      </Section>,
    );
    const heading = getByRole("heading", { level: 2, name: "카드" });
    title.current?.focus();
    expect(document.activeElement === heading).toBe(true);
    expect(heading.className).toContain("outline-none");
    expect(heading.className).toContain("font-semibold");
    expect(getByRole("region", { name: "카드" })).toBeTruthy();
  });
});
