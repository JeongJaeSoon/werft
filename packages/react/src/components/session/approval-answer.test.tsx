import { describe, expect, mock, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactElement } from "react";
import { MESSAGES, REQUEST } from "../../test-support/approval-fixtures.ts";
import type { ApprovalCardProps } from "./approval-card.tsx";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");
const { ApprovalRow } = await import("./approval-row.tsx");

const NOW = Date.parse("2026-10-21T01:00:00.000Z");

type Props = Omit<ApprovalCardProps, "messages">;

// The card and the row draw their own buttons over one reason field; every
// answer behaviour is asserted the same way on both.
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

for (const surface of SURFACES) {
  describe(`${surface.name}의 답`, () => {
    const props = (over: Partial<Props> = {}): Props => ({
      request: REQUEST,
      onAllow: () => {},
      onDeny: () => {},
      now: NOW,
      ...over,
    });

    test("승인은 한 번 눌러 글 없이 보낸다", async () => {
      const user = await setupUser();
      const onAllow = mock((..._args: unknown[]) => {});
      const view = render(surface.draw(props({ onAllow })));
      await user.click(view.getByRole("button", { name: surface.allow }));
      expect(onAllow).toHaveBeenCalledTimes(1);
      expect(onAllow.mock.calls[0]).toEqual([]);
      // The only field is the denial's optional reason.
      expect(view.getAllByRole("textbox")).toHaveLength(1);
      // The card also has its input toggle; the row folds that away.
      expect(
        view
          .getAllByRole("button")
          .map((b) => b.textContent)
          .filter((text) => text !== "input"),
      ).toEqual(["Allow", "Deny"]);
    });

    test("거절은 확인 단계 없이 비운 까닭으로 바로 간다", async () => {
      const user = await setupUser();
      const onDeny = mock((_reason: string) => {});
      const view = render(surface.draw(props({ onDeny })));
      await user.click(view.getByRole("button", { name: surface.deny }));
      expect(onDeny.mock.calls).toEqual([[""]]);
    });

    test("까닭을 적으면 앞뒤 공백을 뺀 글이 거절과 함께 간다", async () => {
      const user = await setupUser();
      const onDeny = mock((_reason: string) => {});
      const view = render(surface.draw(props({ onDeny })));
      await user.type(
        view.getByRole("textbox", { name: "Reason" }),
        "  not this file  ",
      );
      await user.click(view.getByRole("button", { name: surface.deny }));
      expect(onDeny.mock.calls).toEqual([["not this file"]]);
    });

    test("공백만 적으면 까닭 없이 거절한다", async () => {
      const user = await setupUser();
      const onDeny = mock((_reason: string) => {});
      const view = render(surface.draw(props({ onDeny })));
      await user.type(view.getByRole("textbox", { name: "Reason" }), "   ");
      await user.click(view.getByRole("button", { name: surface.deny }));
      expect(onDeny.mock.calls).toEqual([[""]]);
    });

    test("보내기가 거절되면 적은 까닭이 칸에 남아 다시 보낼 수 있다", async () => {
      const user = await setupUser();
      const onDeny = mock((_reason: string) => {});
      const view = render(surface.draw(props({ onDeny })));
      await user.type(
        view.getByRole("textbox", { name: "Reason" }),
        "not this file",
      );
      await user.click(view.getByRole("button", { name: surface.deny }));
      view.rerender(surface.draw(props({ onDeny, pending: true })));
      view.rerender(surface.draw(props({ onDeny, error: "refused" })));
      const reason = view.getByRole("textbox", { name: "Reason" });
      expect((reason as HTMLInputElement).value).toBe("not this file");
      await user.click(view.getByRole("button", { name: surface.deny }));
      expect(onDeny.mock.calls).toEqual([["not this file"], ["not this file"]]);
    });

    test("한 요청에 적은 까닭은 다른 요청 칸에 가지 않는다", async () => {
      const user = await setupUser();
      const other = { ...REQUEST, request_id: "req_2" };
      const view = render(
        <>
          <div data-testid="one">{surface.draw(props())}</div>
          <div data-testid="two">{surface.draw(props({ request: other }))}</div>
        </>,
      );
      const one = within(view.getByTestId("one"));
      const two = within(view.getByTestId("two"));
      await user.type(one.getByRole("textbox", { name: "Reason" }), "first");
      expect(
        (two.getByRole("textbox", { name: "Reason" }) as HTMLInputElement)
          .value,
      ).toBe("");
    });

    test("보내는 중에는 두 번 보내지 않고 까닭 칸을 잠근다", async () => {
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
      // Text typed while the denial is on its way would be dropped.
      expect(
        (sending.getByRole("textbox", { name: "Reason" }) as HTMLInputElement)
          .readOnly,
      ).toBe(true);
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

    test("만료되면 까닭 칸이 사라지고 초점이 만료 안내로 간다", async () => {
      const view = render(surface.draw(props()));
      expect(view.getByRole("textbox", { name: "Reason" })).toBeTruthy();
      view.getByRole("textbox", { name: "Reason" }).focus();
      // The screen's clock at the expiry lapses the request at once, so the
      // test needs no real time; the timer path has its own tests.
      view.rerender(
        surface.draw(props({ now: Date.parse(REQUEST.expires_at) })),
      );
      expect(view.queryByRole("textbox")).toBeNull();
      expect(document.activeElement === view.getByText("expired")).toBe(true);
    });
  });
}
