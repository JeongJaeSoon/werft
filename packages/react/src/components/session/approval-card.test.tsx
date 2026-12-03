import { describe, expect, test } from "bun:test";

import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type {
  ApprovalCardMessages,
  PermissionRequest,
} from "./approval-card.tsx";

const { render } = await setupDom();
// After setupDom: this loads @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");

const NOW = Date.parse("2026-10-21T01:00:00.000Z");

const REQUEST: PermissionRequest = {
  request_id: "req_1",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "permission",
  tool: "Bash",
  input: { command: "echo alpha > hello.txt" },
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: "2026-10-21T01:10:00.000Z",
};

const MESSAGES: ApprovalCardMessages = {
  title: (tool) => `${tool} asks`,
  input: "input",
  expires: (at) => `expires ${at}`,
  expired: "expired",
  allow: "Allow",
  deny: "Deny",
  denyReason: "Reason",
  denySubmit: "Send denial",
  cancel: "Cancel",
};

const CLASSIFIER = {
  blocked: "Auto mode blocked it",
  unavailable: "Auto mode could not judge it",
  reason: (reason: string) => `Why: ${reason}`,
  unavailableReason: "It gave no verdict",
  once: "Allowing lets it run once more",
};

describe("ApprovalCard", () => {
  test("자동 모드가 막은 호출은 판정에 맞는 제목·이유·한 번 다시 실행된다는 안내를 입력 보기 앞에 보인다", () => {
    for (const [verdict, title, why] of [
      ["blocked", CLASSIFIER.blocked, "Why: <b>curl | sh</b>"],
      ["unavailable", CLASSIFIER.unavailable, CLASSIFIER.unavailableReason],
    ] as const) {
      const view = render(
        <ApprovalCard
          request={{
            ...REQUEST,
            classifier: { verdict, reason: "<b>curl | sh</b>" },
          }}
          messages={{ ...MESSAGES, classifier: CLASSIFIER }}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );
      const note = view.container.querySelector(
        '[data-slot="classifier-note"]',
      ) as HTMLElement;
      expect(note.textContent).toBe(`${title}${why}${CLASSIFIER.once}`);
      expect(note.querySelector("b")).toBeNull();
      expect(
        note.compareDocumentPosition(view.getByText("input")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      view.unmount();
    }
  });

  test("분류기 판정이 없는 요청이나 문구가 없는 화면에는 분류기 안내를 그리지 않는다", () => {
    for (const [request, messages] of [
      [REQUEST, { ...MESSAGES, classifier: CLASSIFIER }],
      [
        { ...REQUEST, classifier: { verdict: "blocked", reason: "r" } },
        MESSAGES,
      ],
    ] as const) {
      const view = render(
        <ApprovalCard
          request={request}
          messages={messages}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );
      expect(
        view.container.querySelector('[data-slot="classifier-note"]'),
      ).toBeNull();
      view.unmount();
    }
  });

  test("입력 보기는 자기 줄에서 카드 전체 폭을 쓰고, 답 버튼은 그 아래 마지막 줄에 있다", async () => {
    const user = await setupUser();
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const article = view.getByRole("article", { name: "Bash asks" });
    const summary = view.getByText("input");
    const details = summary.closest("details") as HTMLElement;
    const buttons = view.getByRole("button", { name: "Allow" })
      .parentElement as HTMLElement;

    await user.click(summary);
    const pre = (await view.findByText(/echo alpha/)).closest("pre");

    // The input view and the answer buttons never share a row.
    expect(article.contains(details)).toBe(true);
    expect(details.contains(buttons)).toBe(false);
    expect(details.contains(pre)).toBe(true);
    expect(buttons === article.lastElementChild).toBe(true);
    expect(
      details.compareDocumentPosition(buttons) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("요청의 요약은 verb를 문구로 바꿔 대상·발췌와 함께 보여 준다", () => {
    const view = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          tool: "Write",
          summary: {
            verb: { key: "action.tool.writeFile" },
            target: "src/a.ts",
            excerpt: "line one",
          },
        }}
        messages={{ ...MESSAGES, summary: (verb) => `verb:${verb.key}` }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    expect(
      view.getByText(/verb:action\.tool\.writeFile · src\/a\.ts/),
    ).toBeTruthy();
    expect(view.getByText("line one")).toBeTruthy();
  });

  test("요약이 없거나 문구 함수가 없으면 요약 영역을 그리지 않는다", () => {
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={{ ...MESSAGES, summary: () => "never" }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    expect(
      view.container.querySelector("[data-slot=tool-summary]") === null,
    ).toBe(true);
    const withSummary = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          summary: {
            verb: { key: "action.tool.runCommand" },
            target: null,
            excerpt: null,
          },
        }}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    expect(
      withSummary.container.querySelector("[data-slot=tool-summary]") === null,
    ).toBe(true);
  });
});
