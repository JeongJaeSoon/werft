import { describe, expect, test } from "bun:test";

import {
  CLOSE_OTHER_PULL_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  MERGE_PULL_REQUEST_TOOL,
  presentPendingRequest,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type {
  ApprovalCardMessages,
  PermissionRequest,
} from "./approval-card.tsx";

const { render } = await setupDom();
// After setupDom: this loads @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");
const { ApprovalRow } = await import("./approval-row.tsx");
const { InputView } = await import("./input-view.tsx");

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
  inputNames: {
    tool: "Tool",
    reason: "Why",
    rest: "Rest",
  },
  expires: (at) => `expires ${at}`,
  expired: "expired",
  allow: "Allow",
  deny: "Deny",
};

const CLASSIFIER = {
  blocked: "Auto mode blocked it",
  unavailable: "Auto mode could not judge it",
  reason: (reason: string) => `Why: ${reason}`,
  unavailableReason: "It gave no verdict",
  limit: () => "limit",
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

  test("시간이 지난 요청에는 허용하면 무엇이 되는지 말하지 않는다", () => {
    const view = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          classifier: { verdict: "blocked", reason: "r" },
        }}
        messages={{ ...MESSAGES, classifier: CLASSIFIER }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={Date.parse(REQUEST.expires_at) + 1}
      />,
    );
    const note = view.container.querySelector('[data-slot="classifier-note"]');
    expect(note?.textContent).toBe(`${CLASSIFIER.blocked}Why: r`);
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

  test("허용·거절·입력 보기는 머리 아래 한 줄에 서고, 입력 원문은 그 줄 아래에 펼쳐진다", async () => {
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
    const toggle = view.getByRole("button", { name: "input" });
    const row = view.getByRole("button", { name: "Allow" })
      .parentElement as HTMLElement;

    expect(toggle.parentElement === row).toBe(true);
    expect(
      view.getByRole("button", { name: "Deny" }).parentElement === row,
    ).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    await user.click(toggle);
    const pre = (await view.findByText(/echo alpha/)).closest("pre");
    const panel = pre?.closest("[id]") as HTMLElement;

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(panel.id);
    expect(row.contains(panel)).toBe(false);
    expect(
      row.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("입력 원문 영역은 접히면 hidden, 펼치면 flex이고 화살표는 펼쳤을 때만 rotate-90이다", async () => {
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
    const toggle = view.getByRole("button", { name: "input" });
    const panel = document.getElementById(
      toggle.getAttribute("aria-controls") as string,
    ) as HTMLElement;
    const arrow = toggle.querySelector("svg") as SVGElement;

    expect(panel.classList.contains("hidden")).toBe(true);
    expect(panel.classList.contains("flex")).toBe(false);
    expect(arrow.classList.contains("rotate-90")).toBe(false);

    await user.click(toggle);
    expect(panel.classList.contains("flex")).toBe(true);
    expect(panel.classList.contains("hidden")).toBe(false);
    expect(arrow.classList.contains("rotate-90")).toBe(true);

    await user.click(toggle);
    expect(panel.classList.contains("hidden")).toBe(true);
    expect(arrow.classList.contains("rotate-90")).toBe(false);
  });

  test("만료된 카드는 단추와 토글 없이 입력 원문을 바로 보인다", () => {
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={Date.parse(REQUEST.expires_at)}
      />,
    );
    const pre = view.getByText(/echo alpha/).closest("pre");
    const panel = pre?.closest("[id]") as HTMLElement;

    expect(view.queryAllByRole("button")).toHaveLength(0);
    expect(panel.classList.contains("flex")).toBe(true);
    expect(panel.classList.contains("hidden")).toBe(false);
  });

  test("카드가 여럿이면 토글은 각자 자기 카드 안의 서로 다른 영역을 가리킨다", () => {
    const view = render(
      <>
        <ApprovalCard
          request={REQUEST}
          messages={MESSAGES}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />
        <ApprovalCard
          request={{ ...REQUEST, request_id: "req_2" }}
          messages={MESSAGES}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />
      </>,
    );
    const cards = Array.from(
      view.container.querySelectorAll('[data-slot="approval-card"]'),
    );
    const controls = cards.map((card) => {
      const id = card
        .querySelector("button[aria-controls]")
        ?.getAttribute("aria-controls") as string;
      expect(card.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
      return id;
    });

    expect(cards).toHaveLength(2);
    expect(controls[0]).not.toBe(controls[1]);
  });

  test("단추 줄은 위에 mt-1을 더하고, 허용·거절 단추 안쪽은 좌우 10이다", () => {
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const allow = view.getByRole("button", { name: "Allow" });
    const deny = view.getByRole("button", { name: "Deny" });

    expect(allow.parentElement?.classList.contains("mt-1")).toBe(true);
    expect(allow.classList.contains("px-2.5")).toBe(true);
    expect(deny.classList.contains("px-2.5")).toBe(true);
    // The allow button keeps a transparent 1px border so both buttons are as
    // wide as the deny one; deny draws the stronger border color.
    expect(allow.classList.contains("border")).toBe(true);
    expect(allow.classList.contains("border-transparent")).toBe(true);
    expect(deny.classList.contains("border-border-strong")).toBe(true);
  });

  test("입력 보기 토글은 세로 안쪽 1과 화살표 12를 쓴다", () => {
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const toggle = view.getByRole("button", { name: "input" });
    expect(toggle.classList.contains("py-px")).toBe(true);
    const arrow = toggle.querySelector("svg") as SVGElement;
    expect(arrow.classList.contains("size-3")).toBe(true);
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
    expect(view.getByText("verb:action.tool.writeFile")).toBeTruthy();
    expect(view.getByText("src/a.ts").tagName).toBe("CODE");
    expect(view.getByText("line one")).toBeTruthy();
  });

  describe("a request to write to another agent", () => {
    const request = `Add up the sales.\n${"Every line counts.\n".repeat(400)}End.`;
    const drawn = (tool = CONFIRMED_HAND_OFF_REQUEST_TOOL) =>
      render(
        <ApprovalCard
          request={{
            ...REQUEST,
            tool,
            input: { agent_id: "019a", title: "Sales", request },
            summary: {
              verb: { key: "action.tool.handOffWork" },
              target: "Reporter",
              excerpt: "Add up the sales.",
            },
          }}
          messages={{
            ...MESSAGES,
            summary: (verb) => verb.key,
            toAgent: "Not asked again",
          }}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );

    test("names the agent, holds the whole text, and says before the buttons what an allow does", () => {
      const view = drawn();
      expect(view.getByText("Reporter")).toBeTruthy();
      const [, whole] = view.container.querySelectorAll("pre");
      expect(whole?.textContent).toBe(
        `agent_id: 019a\ntitle: Sales\nrequest:\n${request}`,
      );
      const note = view.getByText("Not asked again");
      const allow = view.getByRole("button", { name: "Allow" });
      expect(
        note.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    test("another tool's card has no such line", () => {
      expect(drawn("Bash").queryByText("Not asked again")).toBeNull();
    });

    test("lies open from the start, and folds; another tool's is folded", async () => {
      const toggle = (view: ReturnType<typeof drawn>) =>
        view.getByRole("button", { name: MESSAGES.input });
      const view = drawn();
      const open = toggle(view);
      expect(open.getAttribute("aria-expanded")).toBe("true");
      const user = await setupUser();
      await user.click(open);
      expect(open.getAttribute("aria-expanded")).toBe("false");
      view.unmount();
      expect(toggle(drawn("Bash")).getAttribute("aria-expanded")).toBe("false");
    });
  });

  test("what the assistant writes with a connected tool lies open from the start", () => {
    const opened = (more: { read_whole?: true }) => {
      const view = render(
        <ApprovalCard
          request={{ ...REQUEST, tool: "mcp__notes__keep", ...more }}
          messages={MESSAGES}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );
      const toggle = view.getByRole("button", { name: MESSAGES.input });
      const open = toggle.getAttribute("aria-expanded");
      view.unmount();
      return open;
    };
    expect(opened({ read_whole: true })).toBe("true");
    expect(opened({})).toBe("false");
  });

  test("a post to the thread lies open from the start as it is written, and folds", async () => {
    const text = `The sales are up.\n${"Every line counts.\n".repeat(400)}End.`;
    const view = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          tool: THREAD_POST_REQUEST_TOOL,
          input: { text },
        }}
        messages={{ ...MESSAGES, toAgent: "Not asked again" }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const toggle = view.getByRole("button", { name: MESSAGES.input });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.container.querySelector("pre")?.textContent).toBe(
      `text:\n${text}`,
    );
    // It goes to a thread, not to another agent.
    expect(view.queryByText("Not asked again")).toBeNull();
    const user = await setupUser();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  test.each([
    [CLOSE_OTHER_PULL_REQUEST_TOOL, "closePullRequest"],
    [MERGE_PULL_REQUEST_TOOL, "mergePullRequest"],
  ])(
    "%s shows the pull request's title and who opened it from the start",
    (tool, action) => {
      const input = { number: 7, title: "Try it", opened_by: "octocat" };
      const view = render(
        <ApprovalCard
          request={{
            ...REQUEST,
            tool,
            input,
            summary: presentPendingRequest(tool, input, {
              repository: "acme/app",
            }),
          }}
          messages={{ ...MESSAGES, summary: ({ key }) => key }}
          onAllow={() => {}}
          onDeny={() => {}}
          now={NOW}
        />,
      );
      expect(
        view
          .getByRole("button", { name: MESSAGES.input })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      const shown = view.container.textContent ?? "";
      for (const said of [
        `action.tool.${action} acme/app #7`,
        "titleTry it",
        "opened_byoctocat",
      ]) {
        expect(shown).toContain(said);
      }
    },
  );

  describe("what decides a call", () => {
    const REVIEW = "mcp__github__submit_review";
    const body = `Looks right.\n${"A long line of the review.\n".repeat(400)}End.`;
    const drawn = (tool: string, input: PermissionRequest["input"]) => {
      const request: PermissionRequest = {
        ...REQUEST,
        tool,
        input,
        summary: presentPendingRequest(tool, input),
      };
      const names = MESSAGES.inputNames;
      const { container } = render(
        <InputView request={request} names={names} />,
      );
      const list = container.querySelector("dl") as HTMLElement;
      return {
        fields: Array.from(list.children).map((cell) => cell.textContent),
        text: container.querySelector("pre"),
        list,
        rest: container.textContent?.includes("Rest") ?? false,
      };
    };

    test("comes first and whole, and the rest is under it to its end", () => {
      const event = "x".repeat(6000);
      const shown = drawn(REVIEW, { body, event, number: 7 });
      expect(shown.fields).toEqual([
        "Tool",
        REVIEW,
        "number",
        "7",
        "event",
        event,
      ]);
      expect(shown.rest).toBe(true);
      expect(shown.text?.textContent).toBe(`body:\n${body}`);
      expect(
        shown.list.compareDocumentPosition(shown.text as Element) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    test("of a file tool is its path, which the line above says when it fits", () => {
      const content = "one\ntwo\n";
      const short = drawn("Write", { file_path: "src/a.ts", content });
      expect(short.fields).toEqual(["Tool", "Write"]);
      expect(short.text?.textContent).toBe(`content:\n${content}`);
      const path = `src/${"deep/".repeat(80)}a.ts`;
      const long = drawn("Write", { file_path: path, content });
      expect(long.fields).toEqual(["Tool", "Write", "file_path", path]);
    });

    test("has nothing under it when no text goes with the call", () => {
      const shown = drawn("mcp__github__dispatch_workflow", {
        workflow: "ci.yml",
        ref: "main",
      });
      expect(shown.fields).toEqual([
        "Tool",
        "mcp__github__dispatch_workflow",
        "workflow",
        "ci.yml",
        "ref",
        "main",
      ]);
      expect(shown.text).toBeNull();
      expect(shown.rest).toBe(false);
    });

    test("is not known of another tool: all of its input is shown to its end", () => {
      const command = `echo ${"x".repeat(20_000)}`;
      const shown = drawn("Bash", { command });
      expect(shown.fields).toEqual(["Tool", "Bash"]);
      expect(shown.rest).toBe(false);
      expect(shown.text?.textContent).toBe(
        JSON.stringify({ command }, null, 2),
      );
    });
  });

  test("the input view lists named values", () => {
    const view = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          summary: {
            verb: { key: "action.tool.runCommand" },
            target: "git push",
            excerpt: null,
            details: [{ name: "reason", value: "Push the fix" }],
          },
        }}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const list = view.container.querySelector("dl") as HTMLElement;
    expect(Array.from(list.children).map((cell) => cell.textContent)).toEqual([
      "Tool",
      "Bash",
      "Why",
      "Push the fix",
    ]);
    // The raw input stays: the target line may have cut a long command short.
    expect(view.container.querySelector("pre")).not.toBeNull();
  });

  test.each([
    ["payments/", "payments/"],
    [".", "Top"],
    [null, "Outside"],
    [undefined, undefined],
  ])(
    "the folder %p is read without opening the input, and once: on a card, on a row and in an input that is always open",
    (folder, words) => {
      const request: PermissionRequest = {
        ...REQUEST,
        summary: {
          verb: { key: "action.tool.runCommand" },
          target: "git push",
          excerpt: null,
          ...(folder === undefined ? {} : { folder }),
          details: [{ name: "reason", value: "Push the fix" }],
        },
      };
      const messages = {
        ...MESSAGES,
        inputNames: {
          ...MESSAGES.inputNames,
          folder: { label: "Folder", root: "Top", outside: "Outside" },
        },
        allowName: () => "Allow",
        denyName: () => "Deny",
      };
      const asked = {
        request,
        messages,
        onAllow: () => {},
        onDeny: () => {},
        now: NOW,
      };
      for (const drawn of [
        <ApprovalCard key="card" {...asked} />,
        <ApprovalRow key="row" {...asked} />,
        <ApprovalRow key="line" heading="Needs you" {...asked} />,
      ]) {
        const view = render(drawn);
        const line = view.container.querySelector('[data-slot="folder-line"]');
        expect(line?.textContent).toBe(words && `Folder ${words}`);
        expect(line?.closest(".hidden") ?? null).toBeNull();
        expect(view.queryAllByText(/Folder/)).toHaveLength(words ? 1 : 0);
        view.unmount();
      }
      const view = render(
        <InputView request={request} names={messages.inputNames} />,
      );
      const list = view.container.querySelector("dl") as HTMLElement;
      expect(Array.from(list.children).map((cell) => cell.textContent)).toEqual(
        [
          "Tool",
          "Bash",
          ...(words === undefined ? [] : ["Folder", words]),
          "Why",
          "Push the fix",
        ],
      );
    },
  );

  test("a request without named values keeps the raw input beside its tool", () => {
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={MESSAGES}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    expect(view.container.querySelector("dd")?.textContent).toBe("Bash");
    expect(view.container.querySelector("pre")?.textContent).toContain(
      "echo alpha",
    );
  });

  test("a request waiting over an hour shows the warning tone", () => {
    const messages = { ...MESSAGES, waited: (m: number) => `waited ${m}m` };
    const at = (created_at: string) => (
      <ApprovalCard
        request={{ ...REQUEST, created_at }}
        messages={messages}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />
    );
    const fresh = render(at("2026-10-21T00:48:00.000Z"));
    const notice = fresh.getByText(/waited 12m/);
    expect(notice.textContent?.startsWith("waited 12m · expires ")).toBe(true);
    expect(notice.getAttribute("data-late")).toBeNull();
    fresh.unmount();

    const late = render(at("2026-10-20T23:55:00.000Z"));
    const warned = late.getByText(/waited 65m/);
    expect(warned.getAttribute("data-late")).toBe("true");
    expect(warned.className).toContain("text-[var(--werft-tone-attention-fg)]");
    late.unmount();

    // Exactly an hour is not yet late.
    const edge = render(at("2026-10-21T00:00:00.000Z"));
    expect(edge.getByText(/waited 60m/).getAttribute("data-late")).toBeNull();
  });

  test("a lapsed request waiting over an hour says only that it expired, with no warning tone", () => {
    const view = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          created_at: "2026-10-20T22:00:00.000Z",
          expires_at: "2026-10-21T00:30:00.000Z",
        }}
        messages={{ ...MESSAGES, waited: (m: number) => `waited ${m}m` }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    const notice = view.getByText("expired");
    expect(notice.getAttribute("data-late")).toBeNull();
    expect(notice.className).not.toContain("attention");
  });

  test("a request held after its deadline shows no wait", () => {
    const view = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          created_at: "2026-10-20T22:00:00.000Z",
          expires_at: "2026-10-21T00:30:00.000Z",
          expired: true,
        }}
        messages={{ ...MESSAGES, waited: (m: number) => `waited ${m}m` }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    expect(view.container.textContent).not.toContain("waited");
    expect(view.getByText(/^expires /)).toBeTruthy();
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
