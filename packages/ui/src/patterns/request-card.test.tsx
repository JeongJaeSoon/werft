import { describe, expect, test } from "bun:test";
import { ShieldCheck } from "lucide-react";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { RequestCard } = await import("./request-card.tsx");

function card(variant?: "card" | "plain"): HTMLElement {
  const { container } = render(
    <RequestCard
      titleId="t"
      icon={ShieldCheck}
      title="승인 대기"
      slot="approval-card"
      {...(variant === undefined ? {} : { variant })}
    >
      본문
    </RequestCard>,
  );
  return container.querySelector("article") as HTMLElement;
}

describe("RequestCard", () => {
  test("card 꼴은 안쪽 16 네 변에 폭 min(680px,100%)이다", () => {
    const classes = card().className.split(" ");
    expect(classes).toContain("p-4");
    expect(classes).not.toContain("py-3");
    expect(classes).not.toContain("px-4");
    expect(classes).toContain("w-[min(680px,100%)]");
    expect(classes).not.toContain("w-full");
  });

  test("plain 꼴은 틀 class가 없다", () => {
    const classes = card("plain").className.split(" ");
    expect(classes).not.toContain("border");
    expect(classes).not.toContain("p-4");
    expect(classes).not.toContain("w-[min(680px,100%)]");
  });
});
