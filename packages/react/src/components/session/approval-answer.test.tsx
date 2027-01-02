import { describe, expect, mock, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import { MESSAGES, REQUEST } from "../../test-support/approval-fixtures.ts";
import type { ApprovalCardProps } from "./approval-card.tsx";

const { render, waitFor } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");

const NOW = Date.parse("2026-10-21T01:00:00.000Z");

const card = (over: Partial<ApprovalCardProps> = {}) => (
  <ApprovalCard
    request={REQUEST}
    messages={MESSAGES}
    onAllow={() => {}}
    onDeny={() => {}}
    now={NOW}
    {...over}
  />
);

describe("ApprovalCard의 답", () => {
  test("승인은 한 번 눌러 글 없이 보낸다", async () => {
    const user = await setupUser();
    const onAllow = mock((..._args: unknown[]) => {});
    const view = render(card({ onAllow }));
    await user.click(view.getByRole("button", { name: "Allow" }));
    expect(onAllow.mock.calls).toEqual([[]]);
    expect(view.queryAllByRole("textbox")).toHaveLength(0);
    expect(view.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Allow",
      "Deny",
      "input",
    ]);
  });

  test("거절은 확인 단계 없이 바로 간다", async () => {
    const user = await setupUser();
    const onDeny = mock((..._args: unknown[]) => {});
    const view = render(card({ onDeny }));
    await user.click(view.getByRole("button", { name: "Deny" }));
    expect(onDeny.mock.calls).toEqual([[]]);
  });

  test("보내는 중에는 두 번 보내지 않는다", async () => {
    const user = await setupUser();
    const onAllow = mock(() => {});
    const onDeny = mock(() => {});
    const sending = render(card({ onAllow, onDeny, pending: true }));
    for (const name of ["Allow", "Deny"]) {
      const button = sending.getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.click(button);
    }
    expect(onAllow).not.toHaveBeenCalled();
    expect(onDeny).not.toHaveBeenCalled();
  });

  test("보내는 동안 초점이 누른 버튼에 남는다", async () => {
    const user = await setupUser();
    for (const name of ["Allow", "Deny"]) {
      const view = render(card());
      const button = view.getByRole("button", { name });
      button.focus();
      await user.keyboard("{Enter}");
      // As the block draws the request on its way: pending, and the rest off.
      view.rerender(card({ pending: true, disabled: true }));
      // This DOM keeps focus on a disabled button where Chrome drops it, so
      // the button must also not be disabled.
      expect((button as HTMLButtonElement).disabled).toBe(false);
      expect(document.activeElement === button).toBe(true);
      view.unmount();
    }
  });
});

describe("ApprovalCard의 만료", () => {
  test("만료되면 단추가 사라지고 초점이 만료 안내로 간다", () => {
    const view = render(card());
    view.getByRole("button", { name: "Deny" }).focus();
    // The screen's clock at the expiry lapses the request at once, so the
    // test needs no real time; the timer path has its own tests.
    view.rerender(card({ now: Date.parse(REQUEST.expires_at) }));
    expect(view.queryByRole("button", { name: "Deny" })).toBeNull();
    expect(document.activeElement === view.getByText("expired")).toBe(true);
  });

  const soon = () => {
    const now = Date.now();
    const expires_at = new Date(now + 50).toISOString();
    return card({ request: { ...REQUEST, expires_at }, now });
  };

  test("단추에 포커스를 둔 채 시간이 되면 포커스가 만료 안내로 간다", async () => {
    const view = render(soon());
    view.getByRole("button", { name: "Allow" }).focus();
    await waitFor(() =>
      expect(document.activeElement === view.getByText("expired")).toBe(true),
    );
  });

  test("포커스가 카드 밖에 있으면 만료가 포커스를 가져가지 않는다", async () => {
    const view = render(
      <>
        <button type="button">elsewhere</button>
        {soon()}
      </>,
    );
    const elsewhere = view.getByRole("button", { name: "elsewhere" });
    elsewhere.focus();
    await waitFor(() => expect(view.getByText("expired")).toBeTruthy());
    expect(document.activeElement === elsewhere).toBe(true);
  });
});
