import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type ReactNode, useState } from "react";

import { setupDom, setupUser, setViewport } from "../test-support/dom.ts";
import type { SettingRowProps } from "./setting-row.tsx";

const { render, screen, waitFor, within } = await setupDom();
// Radix decides at import time whether a DOM exists; see test-support/dom.ts.
const {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  focusBack,
  RowAction,
  RowList,
  Switch,
} = await import("../index.ts");
const { SettingRow } = await import("./setting-row.tsx");

const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
beforeEach(() => setViewport(PC));
afterEach(() => setViewport(PC));

const SWITCH_ID = "receive-dms";
const REFUSED_ID = "refused";

const list = (children: ReactNode) => (
  <RowList variant="joined">{children}</RowList>
);

function describedBy(element: HTMLElement): string[] {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? `missing:${id}`);
}

const MODES = [
  { value: "off", label: "쓰지 않음" },
  { value: "read", label: "읽기만" },
  { value: "write", label: "읽고 쓰기", hint: "파일을 새로 만듭니다." },
] as const;

describe("PC", () => {
  test("RowList joined 안의 <li>로 그리고 높이는 토큰 하나가 정한다", () => {
    const { container } = render(
      list(
        <>
          <SettingRow title="Slack 연결" />
          <SettingRow title="DM 받기" description="설명" />
        </>,
      ),
    );
    const rows = Array.from(container.querySelector("ul")?.children ?? []);
    expect(rows.map((row) => row.tagName)).toEqual(["LI", "LI"]);
    for (const row of rows) {
      expect(row.getAttribute("data-slot")).toBe("setting-row");
      expect(row.className).toContain(
        "min-h-(--werft-setting-row-height)! py-(--werft-setting-row-padding-y)!",
      );
    }
  });

  test("스위치는 제목이 이름, 설명이 설명이고 제목을 눌러도 바뀐다", async () => {
    const user = await setupUser();
    render(
      list(
        <SettingRow
          title="DM 받기"
          badge={<Badge variant="gray">새 기능</Badge>}
          description="에이전트가 DM으로도 답합니다."
          meta="마지막 변경 3분 전"
          control={<Switch id={SWITCH_ID} />}
        />,
      ),
    );
    const control = screen.getByRole("switch", { name: "DM 받기" });
    expect(control.id).toBe(SWITCH_ID);
    expect(describedBy(control)).toEqual([
      "에이전트가 DM으로도 답합니다. · 마지막 변경 3분 전",
    ]);
    await user.click(screen.getByText("DM 받기"));
    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  test("누를 수 있는 스위치 옆에는 상태 글자가 없고, 바꿀 수 없으면 글자로 남는다", () => {
    const row = (control: ReturnType<typeof Switch>) =>
      list(<SettingRow title="DM 받기" status="끔" control={control} />);
    const { queryByText, rerender } = render(row(<Switch />));
    expect(queryByText("끔")).toBeNull();
    rerender(row(<Switch disabled />));
    expect(queryByText("끔")).not.toBeNull();
  });

  test("고르기는 제목이 이름이고, 고르면 바로 알린다", async () => {
    const user = await setupUser();
    const picked: string[] = [];
    const row = (side: boolean, busy = false) =>
      list(
        <SettingRow
          title="기억"
          choice={{
            value: "off",
            options: MODES,
            onChange: (value) => picked.push(value),
            side,
            busy,
          }}
        />,
      );
    const { rerender } = render(row(false));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "기억" }),
      "읽기만",
    );
    rerender(row(true));
    const group = screen.getByRole("group", { name: "기억" });
    await user.click(within(group).getByText("읽고 쓰기"));
    expect(picked).toEqual(["read", "write"]);
    rerender(row(true, true));
    await user.click(within(group).getByText("읽기만"));
    expect(picked).toEqual(["read", "write"]);
  });

  test("버튼은 자기 이름을 지킨다", () => {
    const { container } = render(
      list(
        <SettingRow
          title="앱"
          description="설명"
          actions={<Button type="button">다시 설치</Button>}
        />,
      ),
    );
    expect(screen.getByRole("button", { name: "다시 설치" })).toBeTruthy();
    expect(container.querySelector("label")).toBeNull();
  });

  test("잠그면 까닭이 줄에 보이고 컨트롤이 그 까닭을 말한다", () => {
    const why = "워크스페이스 오너만 바꿀 수 있습니다.";
    const { container } = render(
      list(
        <>
          <SettingRow title="검색" locked={why} control={<Switch />} />
          <SettingRow
            title="주소"
            locked={why}
            actions={<Button type="button">변경</Button>}
          />
        </>,
      ),
    );
    for (const control of [
      screen.getByRole("switch", { name: "검색" }),
      screen.getByRole("button", { name: "변경" }),
    ]) {
      expect(control.hasAttribute("disabled")).toBe(true);
      expect(describedBy(control)).toEqual([why]);
    }
    const lines = container.querySelectorAll("[data-slot=setting-row-below]");
    expect([...lines].map((line) => line.textContent)).toEqual([why, why]);
    expect(
      container.querySelectorAll("[data-slot=setting-row-lock]"),
    ).toHaveLength(2);
  });

  test("잠근 까닭은 설명의 맨 앞에 서고, 컨트롤은 둘을 한 번씩 말한다", () => {
    const why = "워크스페이스에서 꺼 두었습니다.";
    const { container } = render(
      list(
        <SettingRow
          title="병합"
          description="PR을 병합합니다."
          locked={why}
          control={<Switch />}
        />,
      ),
    );
    expect(
      container.querySelector("[data-slot=setting-row-below]")?.textContent,
    ).toBe(`${why} PR을 병합합니다.`);
    expect(describedBy(screen.getByRole("switch")).sort()).toEqual(
      ["PR을 병합합니다.", why].sort(),
    );
  });

  test("actionsStay면 스위치만 잠기고 버튼은 눌린다", async () => {
    const user = await setupUser();
    let pressed = 0;
    render(
      list(
        <SettingRow
          title="규칙"
          locked="값을 먼저 고쳐야 합니다."
          actionsStay
          control={<Switch />}
          actions={<RowAction onClick={() => pressed++}>변경</RowAction>}
        />,
      ),
    );
    expect(screen.getByRole("switch").hasAttribute("disabled")).toBe(true);
    await user.click(screen.getByRole("button", { name: "변경" }));
    expect(pressed).toBe(1);
  });

  test("줄에 자리가 없는 것은 [자세히]가 창에서 모두 보인다", async () => {
    const user = await setupUser();
    render(
      list(
        <SettingRow
          title="검색"
          description="공개 채널의 글도 찾습니다."
          meta="3분 전"
          details={<p>앱을 한 번 더 승인해야 합니다.</p>}
          locked="오너만 바꿀 수 있습니다."
          control={<Switch />}
        />,
      ),
    );
    expect(screen.queryByText("앱을 한 번 더 승인해야 합니다.")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Details ?: 검색$/ }));
    const window = screen.getByRole("dialog", { name: "검색" });
    for (const words of [
      "공개 채널의 글도 찾습니다.",
      "3분 전",
      "앱을 한 번 더 승인해야 합니다.",
      "오너만 바꿀 수 있습니다.",
    ]) {
      expect(window.textContent).toContain(words);
    }
  });

  test("[자세히]는 어느 줄의 것인지 말하고, 창을 닫으면 초점을 돌려받는다", async () => {
    const user = await setupUser();
    render(list(<SettingRow title="결과 파일" details={<p>30일 뒤</p>} />));
    const more = screen.getByRole("button", { name: /^\S+: 결과 파일$/ });
    await user.click(more);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement === more).toBe(true));
  });

  test("고르는 칸은 설명과, 거절이나 잠긴 까닭을 말한다", () => {
    const choice = { value: "read", options: MODES, onChange: () => {} };
    const row = (props: Partial<SettingRowProps>) => (
      <>
        <p id={REFUSED_ID}>저장하지 못했습니다.</p>
        {list(<SettingRow title="기억" description="설명" {...props} />)}
      </>
    );
    const { rerender } = render(
      row({ choice: { ...choice, refusedBy: REFUSED_ID } }),
    );
    const select = screen.getByRole("combobox", { name: "기억" });
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(select)).toEqual(["설명", "저장하지 못했습니다."]);
    rerender(row({ choice, locked: "오너만" }));
    expect(describedBy(screen.getByRole("combobox"))).toEqual([
      "설명",
      "오너만",
    ]);
    rerender(row({ choice: { ...choice, side: true }, locked: "오너만" }));
    expect(describedBy(screen.getByRole("group", { name: "기억" }))).toEqual([
      "설명",
      "오너만",
    ]);
  });

  test("경고는 값 뒤에 괄호로, 값이 없으면 그대로 선다", () => {
    const { container, rerender } = render(
      list(<SettingRow title="접속" status="차단" warning="셸 제외" />),
    );
    const value = () =>
      container.querySelector("[data-slot=setting-row-value]")?.textContent;
    expect(value()).toBe("차단 (셸 제외)");
    rerender(list(<SettingRow title="접속" warning="셸 제외" />));
    expect(value()).toBe("셸 제외");
  });

  test("결과는 줄 바로 아래에 선다", () => {
    const { container } = render(
      list(<SettingRow title="검색" result={<p>저장하지 못했습니다.</p>} />),
    );
    const [row, result] = container.querySelectorAll("li");
    expect(row?.textContent).toBe("검색");
    expect(result?.textContent).toBe("저장하지 못했습니다.");
  });
});

describe("휴대폰", () => {
  beforeEach(() => setViewport(PHONE));

  test("줄은 이름과 지금 값을 말하는 버튼 하나다", () => {
    const { container } = render(
      list(
        <>
          <SettingRow
            title="DM 받기"
            description="DM으로도 답합니다."
            control={<Switch checked />}
          />
          <SettingRow
            title="기억"
            choice={{ value: "read", options: MODES, onChange: () => {} }}
          />
          <SettingRow title="역할" status="멤버" />
        </>,
      ),
    );
    expect(
      screen.getAllByRole("button").map((button) =>
        button
          .getAttribute("aria-labelledby")
          ?.split(" ")
          .map((id) => document.getElementById(id)?.textContent)
          .join(" "),
      ),
    ).toEqual(["DM 받기 On", "기억 읽기만"]);
    expect(container.textContent).not.toContain("DM으로도 답합니다.");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  test("켜고 끄기는 고르면 바로 저장하고 닫는다", async () => {
    const user = await setupUser();
    const changed: boolean[] = [];
    render(
      list(
        <SettingRow
          title="DM 받기"
          description="DM으로도 답합니다."
          control={
            <Switch checked onCheckedChange={(on) => changed.push(on)} />
          }
        />,
      ),
    );
    await user.click(screen.getByRole("button", { name: "DM 받기 On" }));
    const window = screen.getByRole("dialog", { name: "DM 받기" });
    expect(window.textContent).toContain("DM으로도 답합니다.");
    expect(
      within(window)
        .getByRole("button", { name: "On" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(within(window).getByRole("button", { name: "Off" }));
    expect(changed).toEqual([false]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("하나 고르기도 같고, 지금 값을 다시 고르면 저장하지 않는다", async () => {
    const user = await setupUser();
    const picked: string[] = [];
    render(
      list(
        <SettingRow
          title="기억"
          choice={{
            value: "read",
            options: MODES,
            onChange: (value) => picked.push(value),
          }}
        />,
      ),
    );
    const open = () =>
      user.click(screen.getByRole("button", { name: "기억 읽기만" }));
    await open();
    await user.click(screen.getByRole("button", { name: "읽기만" }));
    expect(picked).toEqual([]);
    await open();
    await user.click(
      screen.getByRole("button", { name: "읽고 쓰기 파일을 새로 만듭니다." }),
    );
    expect(picked).toEqual(["write"]);
  });

  test("잠근 줄은 자물쇠와 값을 보이고, 창에는 까닭만 있다", async () => {
    const user = await setupUser();
    const { container } = render(
      list(
        <SettingRow
          title="검색"
          locked="오너만 바꿀 수 있습니다."
          control={<Switch checked />}
        />,
      ),
    );
    expect(
      container.querySelector("[data-slot=setting-row-lock]"),
    ).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "검색 On" }));
    const window = screen.getByRole("dialog", { name: "검색" });
    expect(window.textContent).toContain("오너만 바꿀 수 있습니다.");
    // The window's own, at its corner and its foot.
    expect(
      within(window)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).not.toContain("Off");
  });

  test("경고는 줄어들지 않고, 그 앞의 값만 줄어든다", () => {
    const { container } = render(
      list(
        <>
          <SettingRow
            title="접속"
            description="설명"
            status="차단"
            warning="셸 제외"
          />
          <SettingRow title="기간" warning="쓸 수 없는 값" />
        </>,
      ),
    );
    expect(
      [...container.querySelectorAll("[data-slot=setting-row-warning]")].map(
        (one) => [one.textContent, one.closest(".truncate")],
      ),
    ).toEqual([
      [" (셸 제외)", null],
      ["쓸 수 없는 값", null],
    ]);
    expect(screen.getByText("차단").className).toContain("truncate");
    expect(
      screen.getByRole("button", { name: "접속 차단 (셸 제외)" }),
    ).toBeTruthy();
  });

  test("설명이 곧 값이면 값의 자리에 보이고, 없으면 상태가 선다", () => {
    const row = (description: string | undefined) =>
      list(
        <SettingRow
          title="설명"
          description={description}
          describesValue
          status={description ? undefined : "없음"}
        />,
      );
    const { container, rerender } = render(row("고객 문의를 분류합니다."));
    const value = () =>
      container.querySelector("[data-slot=setting-row-value]")?.textContent;
    expect(value()).toBe("고객 문의를 분류합니다.");
    rerender(row(undefined));
    expect(value()).toBe("없음");
  });

  test("할 말이 이름뿐이면 버튼의 일로 바로 가고, 더 있으면 창이 먼저다", async () => {
    const user = await setupUser();
    const pressed: string[] = [];
    const change = (name: string) => (
      <RowAction onClick={() => pressed.push(name)}>변경</RowAction>
    );
    render(
      list(
        <>
          <SettingRow title="이름" status="Werft" actions={change("이름")} />
          <SettingRow
            title="주소"
            description="설명"
            actions={change("주소")}
          />
          <SettingRow
            title="예산"
            description="설명"
            opensAll
            actions={change("예산")}
          />
        </>,
      ),
    );
    await user.click(screen.getByRole("button", { name: "이름 Werft" }));
    await user.click(screen.getByRole("button", { name: "예산" }));
    expect(pressed).toEqual(["이름", "예산"]);
    await user.click(screen.getByRole("button", { name: "주소" }));
    expect(pressed).toEqual(["이름", "예산"]);
    await user.click(
      within(screen.getByRole("dialog", { name: "주소" })).getByRole("button", {
        name: "변경",
      }),
    );
    expect(pressed).toEqual(["이름", "예산", "주소"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("줄의 버튼이 연 창에서 저장해도 그 창이 도중에 사라지지 않는다", async () => {
    const user = await setupUser();
    function Rename() {
      const [saved, setSaved] = useState(false);
      return (
        <Dialog>
          <DialogTrigger asChild>
            <Button type="button">변경</Button>
          </DialogTrigger>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>이름 바꾸기</DialogTitle>
            <Button type="button" onClick={() => setSaved(true)}>
              저장
            </Button>
            {saved ? "저장하는 중" : null}
          </DialogContent>
        </Dialog>
      );
    }
    render(list(<SettingRow title="이름" actions={<Rename />} />));
    await user.click(screen.getByRole("button", { name: "이름" }));
    await user.click(screen.getByRole("button", { name: "변경" }));
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(screen.getByText("저장하는 중")).toBeTruthy();
  });

  test("줄의 창에서 연 창을 닫으면 초점은 줄로 돌아온다", async () => {
    const user = await setupUser();
    function Renaming() {
      const [opener, setOpener] = useState<HTMLElement | null>(null);
      const [open, setOpen] = useState(false);
      return (
        <>
          {list(
            <SettingRow
              title="이름"
              description="설명"
              actions={
                <RowAction
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setOpen(true);
                  }}
                >
                  변경
                </RowAction>
              }
            />,
          )}
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent
              aria-describedby={undefined}
              onCloseAutoFocus={focusBack(opener)}
            >
              <DialogTitle>이름 변경</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Renaming />);
    const row = screen.getByRole("button");
    await user.click(row);
    await user.click(screen.getByRole("button", { name: "변경" }));
    await screen.findByRole("dialog", { name: "이름 변경" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement === row).toBe(true));
  });

  test("위험 구역의 줄은 누르기 전에 설명을 모두 보인다", () => {
    render(
      list(
        <SettingRow
          danger
          title="워크스페이스 삭제"
          description="되돌릴 수 없습니다."
          meta="세션 3개"
          actions={<RowAction>삭제</RowAction>}
        />,
      ),
    );
    const row = screen.getByRole("button", { name: "워크스페이스 삭제" });
    expect(describedBy(row)).toEqual(["되돌릴 수 없습니다.세션 3개"]);
    expect(screen.getByRole("listitem").getAttribute("data-slot")).toBe(
      "danger-zone-row",
    );
  });
});
