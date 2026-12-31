import { describe, expect, mock, test } from "bun:test";

import {
  CONFIRMED_ANSWER_REQUEST_TOOL,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import { MESSAGES, REQUEST } from "../../test-support/approval-fixtures.ts";

const { render, waitFor } = await setupDom();
// After setupDom: this loads @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalRow } = await import("./approval-row.tsx");

const NOW = Date.parse("2026-10-21T01:00:00.000Z");

const ALLOW = "Allow: Bash · 0192f0c4";
const DENY = "Deny: Bash · 0192f0c4";

describe("ApprovalRow", () => {
  test("자동 모드가 막은 호출은 줄 아래에 이유와 한 번 다시 실행된다는 안내를 보인다", () => {
    const view = render(
      <ApprovalRow
        request={{
          ...REQUEST,
          classifier: {
            verdict: "unavailable",
            reason: "Classifier unavailable",
          },
        }}
        messages={{
          ...MESSAGES,
          classifier: {
            blocked: "blocked",
            unavailable: "not judged",
            reason: (reason) => `Why: ${reason}`,
            unavailableReason: "no verdict",
            limit: () => "limit",
            once: "once more",
          },
        }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const note = view.container.querySelector(
      '[data-slot="classifier-note"]',
    ) as HTMLElement;
    // The engine's words stay in the audit; the card says it in its language.
    expect(note.textContent).toBe("not judgedno verdictonce more");
    // The answer buttons stay the two of any request.
    expect(view.getByRole("button", { name: ALLOW })).toBeTruthy();
    expect(view.getByRole("button", { name: DENY })).toBeTruthy();
    expect(view.getAllByRole("button")).toHaveLength(2);
  });

  test.each([undefined, "Needs you"])(
    "다른 에이전트에게 보내는 요청은 그 안내를 한 번 보인다 (heading %s)",
    (heading) => {
      const drawn = (tool: string) =>
        render(
          <ApprovalRow
            request={{ ...REQUEST, tool }}
            messages={{ ...MESSAGES, toAgent: "Not asked again" }}
            heading={heading}
            onAllow={() => {}}
            onDeny={() => {}}
            now={NOW}
          />,
        );
      const note = '[data-slot="to-agent-note"]';
      const asked = drawn(CONFIRMED_ANSWER_REQUEST_TOOL).container;
      const other = drawn("Bash").container;
      expect(asked.querySelectorAll(note)).toHaveLength(1);
      expect(other.querySelectorAll(note)).toHaveLength(0);
      // What is sent lies open from the start.
      expect(asked.querySelector("details")?.open).toBe(true);
      expect(asked.querySelectorAll("pre")).toHaveLength(1);
      expect(other.querySelectorAll("pre")).toHaveLength(0);
    },
  );

  test.each([undefined, "Needs you"])(
    "스레드에 올릴 글은 처음부터 줄 바꿈째 펼쳐 보이고, 다른 에이전트에게 보낸다는 안내는 없다 (heading %s)",
    (heading) => {
      const { container } = render(
        <ApprovalRow
          request={{
            ...REQUEST,
            tool: THREAD_POST_REQUEST_TOOL,
            input: { text: "First.\n\nLast." },
          }}
          messages={{ ...MESSAGES, toAgent: "Not asked again" }}
          heading={heading}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );
      expect(container.querySelector("details")?.open).toBe(true);
      expect(container.querySelector("pre")?.textContent).toBe(
        "text:\nFirst.\n\nLast.",
      );
      expect(container.querySelector('[data-slot="to-agent-note"]')).toBeNull();
    },
  );

  test.each([undefined, "Needs you"])(
    "비서가 부르는 도구의 입력은 처음부터 모두 펼쳐 보인다 (heading %s)",
    (heading) => {
      const input = { text: "Hello\nto: me", to: "team" };
      const { container } = render(
        <ApprovalRow
          request={{
            ...REQUEST,
            tool: "mcp__notes__keep",
            input,
            read_whole: true,
          }}
          messages={MESSAGES}
          heading={heading}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );
      expect(container.querySelector("details")?.open).toBe(true);
      expect(
        JSON.parse(container.querySelector("pre")?.textContent ?? ""),
      ).toEqual(input);
    },
  );

  test("답 버튼은 보이는 글자로 시작하고 무엇을 승인하는지 이름에 담는다", () => {
    const { getByRole } = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const allow = getByRole("button", { name: ALLOW });
    expect(allow.textContent).toBe("Allow");
    expect(getByRole("button", { name: DENY }).textContent).toBe("Deny");
    // One article per request, named by its title, as the card is.
    expect(getByRole("article", { name: "Bash asks" })).toBeTruthy();
  });

  test("제목·대상·기한·입력 보기와 답 버튼이 한 줄에 있고, 버튼은 줄 끝에 있다", () => {
    const view = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        locale="en"
        subject={<a href="#s">s-1…</a>}
      />,
    );
    // The title line reads as the card's does.
    const title = view.getByText("Bash asks").parentElement as HTMLElement;
    expect(title.textContent).toMatch(/^Bash asks·s-1…·expires [^·]+$/);
    const text = title.parentElement as HTMLElement;
    expect(text.contains(view.getByText("input"))).toBe(true);
    const buttons = view.getByRole("button", { name: ALLOW })
      .parentElement as HTMLElement;
    const line = buttons.parentElement as HTMLElement;
    expect(text.parentElement === line).toBe(true);
    expect(line.lastElementChild === buttons).toBe(true);
    expect(line.className).toContain("justify-end");
  });

  test("메타가 줄을 바꾸면 구분점은 첫 줄 끝에 남고, 둘째 줄은 구분점으로 시작하지 않는다", () => {
    const view = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        locale="en"
        heading="Deploy check"
        meta="Started by me"
      />,
    );
    // Each child of the meta line wraps as a whole; the dot rides with the
    // item before it.
    const line = view.getByText(/^expires /).parentElement as HTMLElement;
    expect(line.className).toContain("flex-wrap");
    const parts = [...line.children].map((part) => part.textContent ?? "");
    expect(parts).toHaveLength(2);
    expect(parts[0]?.endsWith("·")).toBe(true);
    expect(parts[1]?.startsWith("expires ")).toBe(true);
  });

  test("heading이 있으면 좁은 줄에서 배지가 제목 아래로 내려가고 둘 다 줄 폭을 넘지 않는다", () => {
    const view = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        locale="en"
        heading="Deploy check"
      />,
    );
    const heading = view.getByText("Deploy check");
    const line = heading.parentElement as HTMLElement;
    expect(line.className).toContain("flex-wrap");
    expect(heading.className).toContain("max-w-full");
    const badge = view.getByText("Bash asks").parentElement as HTMLElement;
    expect(badge.parentElement === line).toBe(true);
    expect(badge.className).toContain("max-w-full");
  });

  test("입력은 펼칠 때만 줄 아래에 보이고, 입력 보기는 줄에 남는다", async () => {
    const user = await setupUser();
    const view = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    expect(view.container.querySelector("pre")).toBeNull();
    const summary = view.getByText("input");
    await user.click(summary);
    const pre = (await view.findByText(/echo alpha/)).closest(
      "pre",
    ) as HTMLElement;
    expect(pre.getAttribute("data-slot")).toBe("code-block");
    // Long input wraps, and a tall one scrolls inside its own box.
    for (const name of ["whitespace-pre-wrap", "max-h-60", "overflow-y-auto"])
      expect(pre.className.split(" ")).toContain(name);
    const line = view.getByRole("button", { name: ALLOW }).parentElement
      ?.parentElement as HTMLElement;
    expect(line.contains(summary)).toBe(true);
    expect(line.contains(pre)).toBe(false);
    expect(summary.getAttribute("aria-controls")).toBe(
      (pre.closest("[id]") as HTMLElement).id,
    );
  });

  test("키보드만으로 허용한다", async () => {
    const user = await setupUser();
    const onAllow = mock(() => {});
    render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={onAllow}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    // The folded input is the first stop, then the actions. happy-dom does
    // not open <details> from the keyboard, so opening it is not checked here.
    await user.tab();
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    await user.tab();
    expect(document.activeElement?.getAttribute("aria-label")).toBe(ALLOW);
    await user.keyboard("{Enter}");
    expect(onAllow).toHaveBeenCalledTimes(1);
  });

  test("만료되면 답할 버튼 없이 만료로 읽힌다", () => {
    const { container } = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={Date.parse(REQUEST.expires_at)}
      />,
    );
    expect(container.textContent).toContain("expired");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  test("허용 버튼에 포커스를 둔 채 만료되면 포커스가 만료 안내로 간다", async () => {
    const now = Date.now();
    const { getByRole, getByText, container } = render(
      <ApprovalRow
        request={{
          ...REQUEST,
          expires_at: new Date(now + 50).toISOString(),
        }}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={now}
      />,
    );
    expect(container.querySelectorAll("button").length).toBe(2);
    getByRole("button", { name: ALLOW }).focus();
    await waitFor(() =>
      expect(document.activeElement === getByText("expired")).toBe(true),
    );
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  test("포커스가 행 밖에 있으면 만료가 포커스를 가져가지 않는다", async () => {
    const now = Date.now();
    const { getByRole, getByText } = render(
      <>
        <button type="button">elsewhere</button>
        <ApprovalRow
          request={{
            ...REQUEST,
            expires_at: new Date(now + 50).toISOString(),
          }}
          messages={MESSAGES}
          onAllow={() => {}}
          onDeny={() => {}}
          now={now}
        />
      </>,
    );
    const elsewhere = getByRole("button", { name: "elsewhere" });
    elsewhere.focus();
    await waitFor(() => expect(getByText("expired")).toBeTruthy());
    expect(document.activeElement === elsewhere).toBe(true);
  });

  test("보내는 중·답할 수 없을 때는 버튼이 막히고 거절 이유가 경고로 보인다", () => {
    const { getByRole, rerender } = render(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        pending
        error="request expired"
      />,
    );
    expect(
      getByRole("button", { name: ALLOW }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(getByRole("article").getAttribute("aria-busy")).toBe("true");
    expect(getByRole("alert").textContent).toBe("request expired");
    rerender(
      <ApprovalRow
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        disabled
      />,
    );
    expect(
      (getByRole("button", { name: DENY }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
