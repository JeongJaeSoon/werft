import { describe, expect, mock, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ReactElement } from "react";
import { MESSAGES, REQUEST } from "../../test-support/approval-fixtures.ts";
import type { ApprovalCardProps } from "./approval-card.tsx";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");
const { ApprovalRow } = await import("./approval-row.tsx");

const NOW = Date.parse("2026-10-21T01:00:00.000Z");

type Props = Omit<ApprovalCardProps, "messages">;

// The card and the row draw their own buttons; every answer behaviour is
// asserted the same way on both.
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
      expect(view.queryAllByRole("textbox")).toHaveLength(0);
      // The card also has its input toggle; the row folds it away.
      expect(
        view
          .getAllByRole("button")
          .map((b) => b.textContent)
          .filter((text) => text !== "input"),
      ).toEqual(["Allow", "Deny"]);
    });

    test("거절은 확인 단계 없이 바로 간다", async () => {
      const user = await setupUser();
      const onDeny = mock((..._args: unknown[]) => {});
      const view = render(surface.draw(props({ onDeny })));
      await user.click(view.getByRole("button", { name: surface.deny }));
      expect(onDeny.mock.calls).toEqual([[]]);
    });

    test("보내는 중에는 두 번 보내지 않는다", async () => {
      const user = await setupUser();
      const onAllow = mock((..._args: unknown[]) => {});
      const onDeny = mock(() => {});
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

test("만료되면 단추가 사라지고 초점이 만료 안내로 간다", () => {
  const view = render(CARD.draw(props()));
  view.getByRole("button", { name: CARD.deny }).focus();
  // The screen's clock at the expiry lapses the request at once, so the
  // test needs no real time; the timer path has its own tests.
  view.rerender(CARD.draw(props({ now: Date.parse(REQUEST.expires_at) })));
  expect(view.queryByRole("button", { name: CARD.deny })).toBeNull();
  expect(document.activeElement === view.getByText("expired")).toBe(true);
});
