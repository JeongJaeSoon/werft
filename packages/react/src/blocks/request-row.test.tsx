import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createApiClient } from "@werft-ai/client";
import {
  type PendingRequest,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { fireEvent, render } = await setupDom();
const { WerftProvider } = await import("../provider.tsx");
const { InboxRowAnswer } = await import("./inbox-request.tsx");
const { PermissionRow } = await import("./request-row.tsx");

type Permission = Extract<PendingRequest, { kind: "permission" }>;
type Summary = NonNullable<Permission["summary"]>;

const asked = (
  tool: string,
  input: unknown,
  summary: { key: string; target: string | null },
  more: Partial<Permission> = {},
) =>
  ({
    request_id: "req_1",
    turn_id: "1",
    attempt_id: "att_1",
    kind: "permission",
    tool,
    input,
    summary: {
      verb: { key: summary.key },
      target: summary.target,
      values: [],
    } as unknown as Summary,
    created_at: "2026-10-21T00:59:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    ...more,
  }) as Permission;

const RUN = "action.tool.runCommand";
const MERGE = "gh pr merge 214 --squash\ngit push origin --delete fix/retry";

const show = (body: ReactNode) => {
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: (() => new Promise<Response>(() => {})) as unknown as typeof fetch,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider client={client} locale="en" renderLink={() => null}>
        {body}
      </WerftProvider>
    </QueryClientProvider>,
  );
};

const row = (request: Permission) => {
  const onAllow = mock(() => {});
  const onDeny = mock((_: string) => {});
  const view = show(
    <PermissionRow
      request={request}
      pending={false}
      blocked={false}
      readOnly={false}
      reason={undefined}
      error={undefined}
      expiredText="lapsed"
      arrived={false}
      onAllow={onAllow}
      onDeny={onDeny}
    />,
  );
  const title = view.container.querySelector(
    "[data-request-title]",
  ) as HTMLElement;
  const command = () =>
    view.container.querySelector('[data-slot="command-text"]')?.textContent;
  return { view, title, command, onAllow, onDeny };
};

/** The words of a title without the mark that ends it. */
const words = (title: HTMLElement) =>
  title.textContent?.replaceAll("\u2060", "");

describe("a request to run a command", () => {
  test("is named by what it is for, over the whole command it would run", () => {
    // The two need not agree, so the command is on the screen without a press.
    const { title, command } = row(
      asked(
        "Bash",
        { command: MERGE, description: "Look at the open pull requests" },
        { key: RUN, target: "Look at the open pull requests" },
      ),
    );
    expect(words(title)).toBe("Look at the open pull requests");
    expect(title.getAttribute("aria-expanded")).toBe("true");
    expect(command()).toBe(MERGE);
  });

  test("is named by the command's first line when nothing says what it is for", () => {
    const { title, command } = row(
      asked(
        "Bash",
        { command: MERGE },
        { key: RUN, target: "gh pr merge 214 --squash" },
      ),
    );
    expect(words(title)).toBe("gh pr merge 214 --squash");
    expect(title.querySelector("code")).not.toBeNull();
    expect(command()).toBe(MERGE);
  });

  test("shows markup in either as the letters it is", () => {
    const markup = 'echo "<img src=x onerror=alert(1)>"';
    const { view, title, command } = row(
      asked(
        "Bash",
        { command: markup, description: "<b>Safe</b>" },
        { key: RUN, target: "<b>Safe</b>" },
      ),
    );
    expect(words(title)).toBe("<b>Safe</b>");
    expect(command()).toBe(markup);
    expect(view.container.querySelector("img")).toBeNull();
  });
});

test("another call is a sentence, closed until it is opened", () => {
  const { title } = row(
    asked(
      "WebFetch",
      { url: "https://example.com" },
      { key: "action.tool.useTool", target: "example.com" },
    ),
  );
  expect(title.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(title);
  expect(title.getAttribute("aria-expanded")).toBe("true");
});

test("the row denies at one press, and with a reason once one is written", () => {
  const { view, onDeny, onAllow } = row(
    asked("Bash", { command: "ls" }, { key: RUN, target: "ls" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Deny: / }));
  expect(onDeny.mock.calls).toEqual([[""]]);
  fireEvent.click(view.getByRole("button", { name: "Deny with a reason" }));
  const field = view.getByRole("textbox");
  fireEvent.change(field, { target: { value: " not now " } });
  // An Enter that ends a composition writes the letters, and sends nothing.
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(onDeny).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onDeny.mock.calls[1]).toEqual(["not now"]);
  expect(onAllow).not.toHaveBeenCalled();
});

describe("the end of a request's row in a list", () => {
  const answers = (request: Permission) =>
    show(
      <InboxRowAnswer
        sessionId="0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01"
        request={request}
        onOpen={() => {}}
      />,
    )
      .queryAllByRole("button")
      .map((button) => button.textContent);

  test.each([
    ["a command", asked("Bash", { command: "ls" }, { key: RUN, target: "ls" })],
    [
      "what a file is changed to",
      asked(
        "Write",
        { file_path: "a.ts", content: "x" },
        { key: "action.tool.writeFile", target: "a.ts" },
      ),
    ],
    [
      "a text that leaves",
      asked(
        THREAD_POST_REQUEST_TOOL,
        { text: "Hello" },
        { key: "action.tool.useTool", target: null },
      ),
    ],
    [
      "a call auto mode refused",
      asked(
        "WebFetch",
        { url: "https://example.com" },
        { key: "action.tool.useTool", target: "example.com" },
        {
          classifier: { verdict: "blocked" } as unknown as NonNullable<
            Permission["classifier"]
          >,
        },
      ),
    ],
  ])("offers to open %s, and no allow", (_, request) => {
    expect(answers(request)).toEqual(["Review"]);
  });

  test("denies or allows a call its sentence tells in full", () => {
    expect(
      answers(
        asked(
          "WebFetch",
          { url: "https://example.com" },
          { key: "action.tool.useTool", target: "example.com" },
        ),
      ),
    ).toEqual(["Deny", "Allow"]);
  });

  test("has nothing for who may not answer", () => {
    expect(
      answers(
        asked(
          "WebFetch",
          { url: "https://example.com" },
          { key: "action.tool.useTool", target: "example.com" },
          { answerable: false },
        ),
      ),
    ).toEqual([]);
  });
});
