import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import type { PendingRequest } from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import { act } from "react";

const { render, fireEvent } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../provider.tsx");
const { PendingAnswers } = await import("./session-actions.tsx");

const SESSION_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const MINUTE = 60_000;

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * MINUTE - 5_000).toISOString();

const permission = (created_at: string): PendingRequest => ({
  request_id: "req_1",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "permission",
  tool: "Bash",
  input: { command: "ls" },
  created_at,
  expires_at: "2099-01-01T00:00:00.000Z",
});

const question = (
  multi_select: boolean,
  allow_free_text = false,
): PendingRequest => ({
  request_id: "req_q",
  turn_id: "1",
  attempt_id: "att_1",
  kind: "question",
  created_at: ago(1),
  expires_at: "2099-01-01T00:00:00.000Z",
  questions: [
    {
      question_id: "q1",
      prompt: "Which branch?",
      multi_select,
      allow_free_text,
      options: [
        { option_id: "dev", label: "dev" },
        { option_id: "main", label: "main" },
      ],
    },
  ],
});

/** A server whose answers never come back, so a sent answer stays pending. */
function silentServer() {
  const posted: unknown[] = [];
  const fakeFetch = async (request: Request) => {
    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({ error: { code: "NOT_FOUND", message: request.url } }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    posted.push(await request.json());
    return new Promise<Response>(() => {});
  };
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  return { client, posted };
}

function show(
  items: PendingRequest[],
  layout: "card" | "summary" = "card",
  locale: "en" | "ko" = "en",
) {
  const server = silentServer();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={server.client}
        locale={locale}
        renderLink={({ id, children, ...rest }) => (
          <a href={`/sessions/${id}`} {...rest}>
            {children}
          </a>
        )}
      >
        <PendingAnswers
          sessionId={SESSION_ID}
          items={items}
          answerable
          layout={layout}
        />
      </WerftProvider>
    </QueryClientProvider>,
  );
  return { ...server, view };
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

describe("the wait a request card tells", () => {
  test.each([
    [0, "Waiting under a minute"],
    [7, "Waiting 7m"],
    [120, "Waiting 2h"],
    [135, "Waiting 2h 15m"],
  ])("after %d minutes it reads %s", (minutes, text) => {
    const { view } = show([permission(ago(minutes))]);
    expect(view.container.textContent).toContain(`${text} · Answer by`);
  });

  test("one full minute is one minute, not under a minute", () => {
    const { view } = show([permission(ago(1))]);
    expect(view.container.textContent).toContain("Waiting 1m ·");
  });
});

describe("denying from a request card", () => {
  test("a folded reason field sends the denial with no reason", async () => {
    const { view, posted } = show([permission(ago(1))]);
    expect(view.queryByLabelText("Why deny? (optional)")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /^Deny$/ }));
    await settle();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ action: "deny" });
    expect(posted[0]).not.toHaveProperty("reason");
  });

  test("an unfolded field sends what was written with the denial", async () => {
    const { view, posted } = show([permission(ago(1))]);
    const toggle = view.getByRole("button", { name: "Deny with a reason" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.change(view.getByLabelText("Why deny? (optional)"), {
      target: { value: "  too broad  " },
    });
    fireEvent.click(view.getByRole("button", { name: /^Deny$/ }));
    await settle();
    expect(posted[0]).toMatchObject({ action: "deny", reason: "too broad" });
  });

  test("a reason written and then folded away is not sent", async () => {
    const { view, posted } = show([permission(ago(1))]);
    const toggle = view.getByRole("button", { name: "Deny with a reason" });
    fireEvent.click(toggle);
    fireEvent.change(view.getByLabelText("Why deny? (optional)"), {
      target: { value: "too broad" },
    });
    fireEvent.click(toggle);
    fireEvent.click(view.getByRole("button", { name: /^Deny$/ }));
    await settle();
    expect(posted[0]).not.toHaveProperty("reason");
  });

  test("the home line has no reason field and no button for one", () => {
    const { view } = show([permission(ago(1))], "summary");
    expect(
      view.queryByRole("button", { name: "Deny with a reason" }),
    ).toBeNull();
    expect(view.queryByLabelText("Why deny? (optional)")).toBeNull();
  });

  test("while the denial is on its way, the spinner is on Deny, not Allow", async () => {
    const { view } = show([permission(ago(1))]);
    fireEvent.click(view.getByRole("button", { name: /^Deny$/ }));
    await settle();
    const deny = view.getByRole("button", { name: /^Deny$/ });
    const allow = view.getByRole("button", { name: /^Allow/ });
    expect(deny.querySelector('[data-slot="busy"]')).not.toBeNull();
    expect(allow.querySelector('[data-slot="busy"]')).toBeNull();
  });

  test("while an allow is on its way, the spinner is on Allow, not Deny", async () => {
    const { view } = show([permission(ago(1))]);
    fireEvent.click(view.getByRole("button", { name: /^Allow/ }));
    await settle();
    const deny = view.getByRole("button", { name: /^Deny$/ });
    const allow = view.getByRole("button", { name: /^Allow/ });
    expect(allow.querySelector('[data-slot="busy"]')).not.toBeNull();
    expect(deny.querySelector('[data-slot="busy"]')).toBeNull();
  });
});

describe("a question with options", () => {
  test("is a labelled group of answer buttons", () => {
    const { view } = show([question(false)]);
    const group = view.getByRole("group", { name: "Which branch?" });
    expect(
      Array.from(group.querySelectorAll("button")).map((b) => b.textContent),
    ).toEqual(["dev", "main"]);
  });

  test("that allows several picks stays a form, not a row of buttons", () => {
    const { view } = show([question(true)]);
    expect(view.queryByRole("button", { name: "dev" })).toBeNull();
    expect(view.container.querySelector("form")).not.toBeNull();
  });

  test("the spinner is on the send button when a typed answer is on its way", async () => {
    const { view } = show([question(false, true)]);
    fireEvent.click(view.getByRole("button", { name: "Write an answer" }));
    fireEvent.change(view.getByRole("textbox"), { target: { value: "hi" } });
    fireEvent.submit(view.container.querySelector("form") as HTMLElement);
    await settle();
    expect(
      view
        .getByRole("button", { name: "Send answer" })
        .querySelector('[data-slot="busy"]'),
    ).not.toBeNull();
    expect(
      view
        .getByRole("button", { name: "dev" })
        .querySelector('[data-slot="busy"]'),
    ).toBeNull();
  });

  test("the spinner is not on an open send button when an option was pressed", async () => {
    const { view } = show([question(false, true)]);
    fireEvent.click(view.getByRole("button", { name: "Write an answer" }));
    fireEvent.click(view.getByRole("button", { name: "dev" }));
    await settle();
    expect(
      view
        .getByRole("button", { name: "Send answer" })
        .querySelector('[data-slot="busy"]'),
    ).toBeNull();
  });

  test("the spinner is on the option that was pressed", async () => {
    const { view } = show([question(false)]);
    fireEvent.click(view.getByRole("button", { name: "main" }));
    await settle();
    expect(
      view
        .getByRole("button", { name: "main" })
        .querySelector('[data-slot="busy"]'),
    ).not.toBeNull();
    expect(
      view
        .getByRole("button", { name: "dev" })
        .querySelector('[data-slot="busy"]'),
    ).toBeNull();
  });
});
