import { describe, expect, mock, test } from "bun:test";

import {
  setupDom,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import type {
  ApprovalCardMessages,
  PermissionRequest,
} from "./approval-card.tsx";
import type { ComposerMessages } from "./composer.tsx";

const { fireEvent, render, waitFor } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { ApprovalCard } = await import("./approval-card.tsx");
const { Composer } = await import("./composer.tsx");
const { Message } = await import("./message.tsx");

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

const APPROVAL: ApprovalCardMessages = {
  title: (tool) => `${tool} asks`,
  input: "input",
  inputNames: {
    tool: "Tool",
    change: "Change",
    reason: "Why",
    title: "Title",
    openedBy: "Opened by",
  },
  expires: (at) => `expires ${at}`,
  expired: "expired",
  allow: "Allow",
  deny: "Deny",
  denyReason: "Reason",
  denyReasonOpen: "Write a reason",
};

describe("ApprovalCard", () => {
  test("키보드만으로 허용한다", async () => {
    const user = await setupUser();
    const onAllow = mock(() => {});
    render(
      <ApprovalCard
        request={REQUEST}
        messages={APPROVAL}
        onAllow={onAllow}
        onDeny={() => {}}
        now={NOW}
      />,
    );
    // The actions come first, the input toggle after them.
    await user.tab();
    expect(document.activeElement?.textContent).toBe("Allow");
    await user.keyboard("{Enter}");
    expect(onAllow).toHaveBeenCalledTimes(1);
  });

  test("제목 줄에 승인 대기와 기한을 두고, 도구 이름 칩과 답 버튼은 각자 줄에 내용 폭으로 둔다", () => {
    const view = render(
      <ApprovalCard
        request={REQUEST}
        messages={{ ...APPROVAL, heading: "Awaiting" }}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        locale="en"
        subject={<a href="#s">s-1…</a>}
      />,
    );
    expect(view.getByRole("article", { name: "Bash asks" })).toBeTruthy();
    const title = view.getByText("Awaiting").parentElement as HTMLElement;
    expect(title.textContent).toMatch(/^Awaiting·s-1…expires /);
    expect(view.getByText("Bash", { selector: "span.font-mono" })).toBeTruthy();
    const allow = view.getByRole("button", { name: "Allow" });
    const deny = view.getByRole("button", { name: "Deny" });
    expect(allow.className).not.toContain("flex-1");
    expect(deny.className).not.toContain("flex-1");
    const row = allow.parentElement as HTMLElement;
    expect(row.contains(view.getByRole("button", { name: "input" }))).toBe(
      true,
    );
  });

  test("만료되면 답할 버튼 없이 만료로 읽힌다", () => {
    const { container } = render(
      <ApprovalCard
        request={REQUEST}
        messages={APPROVAL}
        onAllow={() => {}}
        onDeny={() => {}}
        now={Date.parse(REQUEST.expires_at)}
      />,
    );
    expect(container.textContent).toContain("expired");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  test("열어 둔 채 만료 시각이 지나면 다시 그리지 않아도 답할 버튼이 사라진다", async () => {
    const now = Date.now();
    const { container } = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          expires_at: new Date(now + 50).toISOString(),
        }}
        messages={APPROVAL}
        onAllow={() => {}}
        onDeny={() => {}}
        now={now}
      />,
    );
    // Allow, Deny, the reason toggle and the input toggle.
    expect(container.querySelectorAll("button").length).toBe(4);
    await waitFor(() => expect(container.textContent).toContain("expired"));
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  test("허용 버튼에 포커스를 둔 채 만료되면 포커스가 만료 안내로 간다", async () => {
    const now = Date.now();
    const { getByRole, getByText } = render(
      <ApprovalCard
        request={{
          ...REQUEST,
          expires_at: new Date(now + 50).toISOString(),
        }}
        messages={APPROVAL}
        onAllow={() => {}}
        onDeny={() => {}}
        now={now}
      />,
    );
    getByRole("button", { name: "Allow" }).focus();
    await waitFor(() =>
      expect(document.activeElement).toBe(getByText("expired")),
    );
  });

  test("포커스가 카드 밖에 있으면 만료가 포커스를 가져가지 않는다", async () => {
    const now = Date.now();
    const { getByRole, getByText } = render(
      <>
        <button type="button">elsewhere</button>
        <ApprovalCard
          request={{
            ...REQUEST,
            expires_at: new Date(now + 50).toISOString(),
          }}
          messages={APPROVAL}
          onAllow={() => {}}
          onDeny={() => {}}
          now={now}
        />
      </>,
    );
    const elsewhere = getByRole("button", { name: "elsewhere" });
    elsewhere.focus();
    await waitFor(() => expect(getByText("expired")).toBeTruthy());
    expect(document.activeElement).toBe(elsewhere);
  });

  test("보내는 중에는 버튼이 막히고 거절 이유가 경고로 보인다", () => {
    const { getByRole } = render(
      <ApprovalCard
        request={REQUEST}
        messages={APPROVAL}
        onAllow={() => {}}
        onDeny={() => {}}
        now={NOW}
        pending
        error="request expired"
      />,
    );
    expect(
      getByRole("button", { name: "Allow" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(getByRole("alert").textContent).toBe("request expired");
  });
});

const COMPOSER: ComposerMessages = {
  label: "Message",
  send: "Send",
  queued: "Waiting to send",
};

describe("Composer", () => {
  test("Tab으로 전송 버튼에 닿고, 접수된 뒤에만 입력을 비운다", async () => {
    const user = await setupUser();
    const onSend = mock((_text: string) => Promise.resolve());
    const { getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={onSend} />,
    );
    await user.tab();
    const field = getByLabelText("Message") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    await user.keyboard("run the tests");
    await user.tab();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Send");
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledWith("run the tests", []);
    await waitFor(() => expect(field.value).toBe(""));
  });

  test("응답 전에는 다시 보내지 않고, 그사이 새로 쓴 글은 지우지 않는다", async () => {
    const user = await setupUser();
    let accept = () => {};
    const onSend = mock(
      (_text: string) =>
        new Promise<void>((resolve) => {
          accept = resolve;
        }),
    );
    const { getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={onSend} />,
    );
    const field = getByLabelText("Message") as HTMLTextAreaElement;
    await user.click(field);
    await user.keyboard("first{Control>}{Enter}{Enter}{/Control}");
    expect(onSend).toHaveBeenCalledTimes(1);
    await user.clear(field);
    await user.keyboard("second");
    accept();
    await waitFor(() =>
      expect(
        (document.querySelector("button") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(field.value).toBe("second");
  });

  test("Enter로 보내고 Shift+Enter는 줄을 바꾼다", async () => {
    const user = await setupUser();
    const onSend = mock((_text: string) => Promise.resolve());
    const { getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={onSend} />,
    );
    const field = getByLabelText("Message") as HTMLTextAreaElement;
    await user.click(field);
    await user.keyboard("one{Shift>}{Enter}{/Shift}two");
    expect(onSend).toHaveBeenCalledTimes(0);
    expect(field.value).toBe("one\ntwo");
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledWith("one\ntwo", []);
  });

  test("한글을 조합하는 중의 Enter는 보내지 않고, 조합이 끝난 뒤의 Enter가 보낸다", () => {
    const onSend = mock((_text: string) => Promise.resolve());
    const { getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={onSend} />,
    );
    const field = getByLabelText("Message") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "안녕" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    // Safari ends the composition first and tells of the press by its code.
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(onSend).toHaveBeenCalledTimes(0);
    fireEvent.keyDown(field, { key: "Enter", keyCode: 13 });
    expect(onSend).toHaveBeenCalledWith("안녕", []);
  });

  test("폰에서 Enter는 줄을 바꾸고, 보내는 것은 단추다", async () => {
    setViewport({ width: 390, height: 844 });
    try {
      const user = await setupUser();
      const onSend = mock((_text: string) => Promise.resolve());
      const { getByLabelText, getByRole } = render(
        <Composer messages={COMPOSER} onSend={onSend} />,
      );
      const field = getByLabelText("Message") as HTMLTextAreaElement;
      await user.click(field);
      await user.keyboard("one{Enter}two");
      expect(onSend).toHaveBeenCalledTimes(0);
      expect(field.value).toBe("one\ntwo");
      await user.click(getByRole("button", { name: COMPOSER.send }));
      expect(onSend).toHaveBeenCalledWith("one\ntwo", []);
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });

  test("Ctrl+Enter로 보내고, 거절되면 쓴 글을 남긴다", async () => {
    const user = await setupUser();
    const onSend = mock((_text: string) => Promise.reject(new Error("no")));
    const { getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={onSend} />,
    );
    const field = getByLabelText("Message") as HTMLTextAreaElement;
    await user.click(field);
    await user.keyboard("keep me{Control>}{Enter}{/Control}");
    expect(onSend).toHaveBeenCalledWith("keep me", []);
    await Promise.resolve();
    expect(field.value).toBe("keep me");
  });

  test("보내기 단추는 입력 칸 테두리 상자 안에 있고 빈 입력에서는 꺼져 있다", () => {
    const { getByRole, getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={() => {}} />,
    );
    const button = getByRole("button", { name: "Send" }) as HTMLButtonElement;
    const box = getByLabelText("Message").parentElement;
    expect(button.parentElement).toBe(box);
    expect(button.disabled).toBe(true);
  });

  describe("while work runs", () => {
    const stopWith = (pending = false) => ({
      label: "Stop",
      pending,
      onStop: mock(() => {}),
    });

    test("the button stops an empty field's work, and sends once something is typed", async () => {
      const user = await setupUser();
      const stop = stopWith();
      const onSend = mock((_text: string) => Promise.resolve());
      const { getByRole, getByLabelText, queryByRole } = render(
        <Composer messages={COMPOSER} onSend={onSend} stop={stop} />,
      );
      await user.click(getByRole("button", { name: "Stop" }));
      expect(stop.onStop).toHaveBeenCalledTimes(1);
      expect(onSend).toHaveBeenCalledTimes(0);

      await user.type(getByLabelText("Message"), "wait");
      expect(queryByRole("button", { name: "Stop" })).toBeNull();
      await user.click(getByRole("button", { name: "Send" }));
      expect(onSend).toHaveBeenCalledWith("wait", []);
      expect(stop.onStop).toHaveBeenCalledTimes(1);
      // The field cleared, so the button is the stop again.
      await waitFor(() =>
        expect(queryByRole("button", { name: "Stop" }) === null).toBe(false),
      );
    });

    test("Enter in an empty field neither stops nor sends", async () => {
      const user = await setupUser();
      const stop = stopWith();
      const onSend = mock(() => {});
      const { getByLabelText } = render(
        <Composer messages={COMPOSER} onSend={onSend} stop={stop} />,
      );
      await user.type(getByLabelText("Message"), "{Enter}");
      expect(stop.onStop).toHaveBeenCalledTimes(0);
      expect(onSend).toHaveBeenCalledTimes(0);
    });

    test("a field that takes no messages can still stop the work", async () => {
      const user = await setupUser();
      const stop = stopWith();
      const { getByRole } = render(
        <Composer
          messages={COMPOSER}
          onSend={() => {}}
          stop={stop}
          disabled
          disabledReason="Held"
        />,
      );
      await user.click(getByRole("button", { name: "Stop" }));
      expect(stop.onStop).toHaveBeenCalledTimes(1);
    });

    test("a stop on its way is not sent again, and keeps the keyboard", async () => {
      const user = await setupUser();
      const stop = stopWith(true);
      const { getByRole } = render(
        <Composer messages={COMPOSER} onSend={() => {}} stop={stop} />,
      );
      const button = getByRole("button", { name: "Stop" });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.tab();
      await user.tab();
      expect(document.activeElement === button).toBe(true);
      await user.keyboard("{Enter}");
      expect(stop.onStop).toHaveBeenCalledTimes(0);
    });

    test("the keyboard moves to the field when the work ends under the button", async () => {
      const user = await setupUser();
      const composer = (stop?: ReturnType<typeof stopWith>) => (
        <Composer messages={COMPOSER} onSend={() => {}} stop={stop} />
      );
      const { getByLabelText, rerender } = render(composer(stopWith()));
      await user.tab();
      await user.tab();
      rerender(composer());
      expect(document.activeElement === getByLabelText("Message")).toBe(true);
    });
  });

  test("입력 상자·입력란·보내기 단추는 시안의 크기와 색 class를 갖는다", () => {
    const { getByRole, getByLabelText } = render(
      <Composer messages={COMPOSER} onSend={() => {}} />,
    );
    const field = getByLabelText("Message");
    const classes = (element: Element | null) => [
      ...(element?.classList ?? []),
    ];
    expect(classes(field.parentElement)).toEqual(
      expect.arrayContaining(
        "items-end gap-2 rounded-card border bg-card p-1.75 pl-3.25 has-[textarea:focus-visible]:border-subtle-foreground has-[textarea:disabled]:bg-surface-sunken".split(
          " ",
        ),
      ),
    );
    expect(classes(field)).toEqual(
      expect.arrayContaining(
        "min-h-8 max-md:min-h-10 py-1 leading-6 focus-visible:outline-0".split(
          " ",
        ),
      ),
    );
    expect(classes(getByRole("button", { name: "Send" }))).toEqual(
      expect.arrayContaining(
        "max-md:size-10 disabled:border-transparent disabled:bg-foreground/9 disabled:text-muted-foreground disabled:opacity-100".split(
          " ",
        ),
      ),
    );
  });

  test("빈 입력·막힌 세션은 보내지 않고 이유와 대기 목록을 보인다", () => {
    const { getByRole, getByLabelText } = render(
      <Composer
        messages={COMPOSER}
        onSend={() => {}}
        disabled
        disabledReason="session stopped"
        queued={[{ id: "q1", text: "then deploy" }]}
      />,
    );
    expect(
      (getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(getByLabelText("Message").getAttribute("aria-describedby")).toBe(
      document.querySelector('[data-slot="field-description"]')?.id ?? "",
    );
    expect(
      getByRole("list", { name: "Waiting to send" }).textContent,
    ).toContain("then deploy");
  });
});

describe("Message", () => {
  test("빈 본문은 그리지 않는다", () => {
    const { container } = render(
      <Message from="assistant" author="Agent" text={"  \n "} />,
    );
    expect(container.innerHTML).toBe("");
  });

  test("보낸 메시지는 접수 문구와 거절 이유를 함께 보인다", () => {
    const { getByRole } = render(
      <Message
        from="user"
        author="You"
        text="run the tests"
        receipt={{ status: "failed", label: "Not sent" }}
        error="session is paused"
      />,
    );
    const article = getByRole("article");
    expect(article.dataset.from).toBe("user");
    expect(article.textContent).toContain("Not sent");
    expect(article.textContent).toContain("session is paused");
  });
});
