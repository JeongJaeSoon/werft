import { describe, expect, mock, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactElement } from "react";
import { MESSAGES, REQUEST } from "../../test-support/approval-fixtures.ts";
import type { ApprovalCardProps } from "./approval-card.tsx";

const { render, fireEvent, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");
const { ApprovalRow } = await import("./approval-row.tsx");

const NOW = Date.parse("2026-10-21T01:00:00.000Z");
const WRITE = "Write a reason";

type Props = Omit<ApprovalCardProps, "messages">;

// The card and the row draw their own buttons; every answer behaviour is
// asserted the same way on both. Only the card can carry a denial's reason.
const SURFACES: readonly {
  readonly name: string;
  readonly draw: (props: Props) => ReactElement;
  readonly allow: string;
  readonly deny: string;
}[] = [
  {
    name: "ApprovalCard",
    draw: (props) => <ApprovalCard {...props} messages={MESSAGES} />,
    allow: "Allow",
    deny: "Deny",
  },
  {
    name: "ApprovalRow",
    draw: (props) => <ApprovalRow {...props} messages={MESSAGES} />,
    allow: "Allow: Bash · 0192f0c4",
    deny: "Deny: Bash · 0192f0c4",
  },
];

const CARD = SURFACES[0] as (typeof SURFACES)[number];
const ROW = SURFACES[1] as (typeof SURFACES)[number];

const props = (over: Partial<Props> = {}): Props => ({
  request: REQUEST,
  onAllow: () => {},
  onDeny: () => {},
  now: NOW,
  ...over,
});

for (const surface of SURFACES) {
  describe(`${surface.name}의 답`, () => {
    test("승인은 한 번 눌러 글 없이 보낸다", async () => {
      const user = await setupUser();
      const onAllow = mock((..._args: unknown[]) => {});
      const view = render(surface.draw(props({ onAllow })));
      await user.click(view.getByRole("button", { name: surface.allow }));
      expect(onAllow).toHaveBeenCalledTimes(1);
      expect(onAllow.mock.calls[0]).toEqual([]);
      // Nothing to type until a reason is asked for.
      expect(view.queryAllByRole("textbox")).toHaveLength(0);
      // The card also has its input and reason toggles; the row folds them away.
      expect(
        view
          .getAllByRole("button")
          .map((b) => b.textContent)
          .filter((text) => text !== "input" && text !== WRITE),
      ).toEqual(["Allow", "Deny"]);
    });

    test("거절은 확인 단계 없이 비운 까닭으로 바로 간다", async () => {
      const user = await setupUser();
      const onDeny = mock((_reason: string) => {});
      const view = render(surface.draw(props({ onDeny })));
      await user.click(view.getByRole("button", { name: surface.deny }));
      expect(onDeny.mock.calls).toEqual([[""]]);
    });

    test("보내는 중에는 두 번 보내지 않는다", async () => {
      const user = await setupUser();
      const onAllow = mock((..._args: unknown[]) => {});
      const onDeny = mock((_reason: string) => {});
      const sending = render(
        surface.draw(props({ onAllow, onDeny, pending: true })),
      );
      for (const name of [surface.allow, surface.deny]) {
        const button = sending.getByRole("button", { name });
        expect(button.getAttribute("aria-disabled")).toBe("true");
        await user.click(button);
      }
      expect(onAllow).not.toHaveBeenCalled();
      expect(onDeny).not.toHaveBeenCalled();
    });

    test("보내는 동안 초점이 누른 버튼에 남는다", async () => {
      const user = await setupUser();
      for (const name of [surface.allow, surface.deny]) {
        const view = render(surface.draw(props()));
        const button = view.getByRole("button", { name });
        button.focus();
        await user.keyboard("{Enter}");
        // As the block draws the request on its way: pending, and the rest off.
        view.rerender(surface.draw(props({ pending: true, disabled: true })));
        // This DOM keeps focus on a disabled button where Chrome drops it, so
        // the button must also not be disabled.
        expect((button as HTMLButtonElement).disabled).toBe(false);
        expect(document.activeElement === button).toBe(true);
        view.unmount();
      }
    });
  });
}

describe("ApprovalRow의 거절", () => {
  test("까닭 칸도 까닭 쓰기 단추도 없다", () => {
    const view = render(ROW.draw(props()));
    expect(view.queryByRole("button", { name: WRITE })).toBeNull();
    expect(view.queryAllByRole("textbox")).toHaveLength(0);
  });
});

describe("ApprovalCard의 거절 까닭", () => {
  const open = async (
    user: Awaited<ReturnType<typeof setupUser>>,
    view: ReturnType<typeof render>,
  ) => {
    await user.click(view.getByRole("button", { name: WRITE }));
    return view.getByRole("textbox", { name: "Reason" });
  };

  test("접혀 있으면 칸이 없고, 펼치면 칸이 나오며 단추가 펼침을 알린다", async () => {
    const user = await setupUser();
    const view = render(CARD.draw(props()));
    const toggle = view.getByRole("button", { name: WRITE });
    expect(view.queryByRole("textbox")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const field = await open(user, view);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(field.id);
  });

  test.each([
    ["Enter로", "{Enter}"],
    ["Space로", "[Space]"],
    ["클릭으로", ""],
  ])("세션 카드에서 %s 펼치면 까닭 칸에 초점이 간다", async (_, press) => {
    const user = await setupUser();
    const initialFocus = document.activeElement;
    const view = render(CARD.draw(props()));
    const toggle = view.getByRole("button", { name: WRITE });
    expect(document.activeElement === initialFocus).toBe(true);

    if (press) {
      toggle.focus();
      await user.keyboard(press);
    } else {
      await user.click(toggle);
    }
    const field = view.getByRole("textbox", { name: "Reason" });
    expect(document.activeElement === field).toBe(true);

    fireEvent.click(toggle);
    expect(view.queryByRole("textbox", { name: "Reason" })).toBeNull();
    expect(document.activeElement === toggle).toBe(true);
  });

  test("펼쳐서 적으면 앞뒤 공백을 뺀 글이 거절과 함께 간다", async () => {
    const user = await setupUser();
    const onDeny = mock((_reason: string) => {});
    const view = render(CARD.draw(props({ onDeny })));
    await user.type(await open(user, view), "  not this file  ");
    await user.click(view.getByRole("button", { name: CARD.deny }));
    expect(onDeny.mock.calls).toEqual([["not this file"]]);
  });

  test("적고 다시 접으면 그 글은 가지 않는다", async () => {
    const user = await setupUser();
    const onDeny = mock((_reason: string) => {});
    const view = render(CARD.draw(props({ onDeny })));
    await user.type(await open(user, view), "not this file");
    await user.click(view.getByRole("button", { name: WRITE }));
    await user.click(view.getByRole("button", { name: CARD.deny }));
    expect(onDeny.mock.calls).toEqual([[""]]);
  });

  test("공백만 적으면 까닭 없이 거절한다", async () => {
    const user = await setupUser();
    const onDeny = mock((_reason: string) => {});
    const view = render(CARD.draw(props({ onDeny })));
    await user.type(await open(user, view), "   ");
    await user.click(view.getByRole("button", { name: CARD.deny }));
    expect(onDeny.mock.calls).toEqual([[""]]);
  });

  test("보내기가 거절되면 적은 까닭이 칸에 남아 다시 보낼 수 있다", async () => {
    const user = await setupUser();
    const onDeny = mock((_reason: string) => {});
    const view = render(CARD.draw(props({ onDeny })));
    await user.type(await open(user, view), "not this file");
    await user.click(view.getByRole("button", { name: CARD.deny }));
    view.rerender(CARD.draw(props({ onDeny, pending: true })));
    view.rerender(CARD.draw(props({ onDeny, error: "refused" })));
    const reason = view.getByRole("textbox", { name: "Reason" });
    expect((reason as HTMLInputElement).value).toBe("not this file");
    await user.click(view.getByRole("button", { name: CARD.deny }));
    expect(onDeny.mock.calls).toEqual([["not this file"], ["not this file"]]);
  });

  test("한 요청에 적은 까닭은 다른 요청 칸에 가지 않는다", async () => {
    const user = await setupUser();
    const other = { ...REQUEST, request_id: "req_2" };
    const view = render(
      <>
        <div data-testid="one">{CARD.draw(props())}</div>
        <div data-testid="two">{CARD.draw(props({ request: other }))}</div>
      </>,
    );
    const one = within(view.getByTestId("one"));
    const two = within(view.getByTestId("two"));
    await user.click(one.getByRole("button", { name: WRITE }));
    await user.click(two.getByRole("button", { name: WRITE }));
    await user.type(one.getByRole("textbox", { name: "Reason" }), "first");
    expect(
      (two.getByRole("textbox", { name: "Reason" }) as HTMLInputElement).value,
    ).toBe("");
  });

  test("보내는 중에는 까닭 칸을 잠근다", async () => {
    const user = await setupUser();
    const view = render(CARD.draw(props()));
    await open(user, view);
    view.rerender(CARD.draw(props({ pending: true })));
    // Text typed while the denial is on its way would be dropped.
    expect(
      (view.getByRole("textbox", { name: "Reason" }) as HTMLInputElement)
        .readOnly,
    ).toBe(true);
  });

  test("만료되면 까닭 칸과 단추가 사라지고 초점이 만료 안내로 간다", async () => {
    const user = await setupUser();
    const view = render(CARD.draw(props()));
    const field = await open(user, view);
    field.focus();
    // The screen's clock at the expiry lapses the request at once, so the
    // test needs no real time; the timer path has its own tests.
    view.rerender(CARD.draw(props({ now: Date.parse(REQUEST.expires_at) })));
    expect(view.queryByRole("textbox")).toBeNull();
    expect(view.queryByRole("button", { name: WRITE })).toBeNull();
    expect(document.activeElement === view.getByText("expired")).toBe(true);
  });
});
