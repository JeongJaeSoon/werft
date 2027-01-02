import { describe, expect, mock, test } from "bun:test";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { render } = await setupDom();
const { CopyField, StepActions, Steps } = await import("./steps.tsx");

const circle = (step: HTMLElement | undefined) =>
  step?.querySelector('[aria-hidden="true"].grid');
const spoken = (step: HTMLElement | undefined) =>
  step?.querySelector(".sr-only")?.textContent;

describe("Steps", () => {
  test("끝난 단계와 지금 할 단계는 기호가 아니라 글자로 읽히고, 지금 할 단계만 현재 단계다", () => {
    const { getByRole, getAllByRole } = render(
      <Steps
        nowLabel="지금 할 단계"
        items={[
          { id: "a", title: "토큰", state: "done" },
          { id: "b", title: "앱 설치", description: "설명", state: "now" },
          { id: "c", title: "홈 채널", state: "todo" },
          { id: "d", title: "알림 앱" },
        ]}
      />,
    );
    expect(getByRole("list").tagName).toBe("OL");
    const steps = getAllByRole("listitem");
    expect(steps.map((step) => step.dataset.state)).toEqual([
      "done",
      "now",
      "todo",
      "open",
    ]);
    expect(steps.map((step) => circle(step)?.textContent)).toEqual([
      "✓",
      "2",
      "3",
      "4",
    ]);
    expect(steps.map(spoken)).toEqual([
      ", 완료",
      ", 지금 할 단계",
      undefined,
      undefined,
    ]);
    expect(steps.map((step) => step.getAttribute("aria-current"))).toEqual([
      null,
      "step",
      null,
      null,
    ]);
  });

  test("확인하지 못한 단계는 그렇다고 한 번 읽히고, 화면에서는 설명 뒤에 보인다", () => {
    const { getAllByRole } = render(
      <Steps
        items={[
          {
            id: "a",
            title: "활성화",
            description: "연결 상태를 불러오지 못했습니다.",
            state: "unknown",
          },
          { id: "b", title: "알림", state: "unknown" },
        ]}
      />,
    );
    const [described, bare] = getAllByRole("listitem");
    expect(circle(described)?.textContent).toBe("?");
    expect(circle(described)?.getAttribute("title")).toBe("확인할 수 없음");
    expect(spoken(described)).toBe(", 확인할 수 없음");
    expect(described?.textContent).toContain(
      "연결 상태를 불러오지 못했습니다. · 확인할 수 없음",
    );
    expect(bare?.textContent).toBe("?알림, 확인할 수 없음확인할 수 없음");
  });

  test("버튼은 오른쪽 칸에, 복사할 값은 글 아래에 선다", async () => {
    const user = await setupUser();
    const onOpen = mock(() => {});
    const { getByRole, container } = render(
      <Steps
        items={[
          {
            id: "a",
            title: "클라이언트 만들기",
            body: (
              <>
                <StepActions>
                  <button type="button" onClick={onOpen}>
                    열기
                  </button>
                </StepActions>
                <CopyField
                  value="https://werft.example/callback"
                  name="리디렉션 URI"
                  label="복사"
                  copiedLabel="복사됨"
                />
              </>
            ),
          },
        ]}
      />,
    );
    await user.click(getByRole("button", { name: "열기" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector("[data-slot=steps-actions]")?.textContent,
    ).toBe("열기");
    const value = container.querySelector("[data-slot=steps-body] code");
    expect(value?.textContent).toBe("https://werft.example/callback");
    expect(container.querySelectorAll("[data-slot=copy-field]")).toHaveLength(
      1,
    );
  });
});
