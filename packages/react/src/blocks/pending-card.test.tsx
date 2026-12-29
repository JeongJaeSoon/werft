import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ApiClientOptions, createApiClient } from "@werft-ai/client";
import {
  type PendingRequest,
  presentPendingRequest,
} from "@werft-ai/contracts";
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

/** A server whose answers come back only by `reply`. */
function silentServer() {
  const posted: unknown[] = [];
  let answer: (response: Response) => void = () => {};
  const reply = (status: number, body: unknown) =>
    act(async () => {
      answer(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  const fakeFetch = async (request: Request) => {
    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({ error: { code: "NOT_FOUND", message: request.url } }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    posted.push(await request.json());
    return new Promise<Response>((resolve) => {
      answer = resolve;
    });
  };
  const client = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  return { client, posted, reply };
}

function show(
  items: PendingRequest[],
  layout: "card" | "composer" = "card",
  first?: string,
) {
  const server = silentServer();
  const queries = new QueryClient();
  const draw = (listed: PendingRequest[]) => (
    <QueryClientProvider client={queries}>
      <WerftProvider
        client={server.client}
        locale="en"
        renderLink={({ id, children, ...rest }) => (
          <a href={`/sessions/${id}`} {...rest}>
            {children}
          </a>
        )}
      >
        <PendingAnswers
          sessionId={SESSION_ID}
          items={listed}
          first={first}
          answerable
          layout={layout}
        />
      </WerftProvider>
    </QueryClientProvider>
  );
  const view = render(draw(items));
  return {
    ...server,
    view,
    list: (listed: PendingRequest[]) => view.rerender(draw(listed)),
  };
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
  test("sends it at one press, with nowhere to write why", async () => {
    const { view, posted } = show([permission(ago(1))]);
    expect(view.queryByRole("textbox")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /^Deny$/ }));
    await settle();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ action: "deny" });
    expect(posted[0]).not.toHaveProperty("reason");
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

describe("requests over the message box", () => {
  const run = (command: string): PendingRequest => ({
    ...(permission(ago(1)) as Extract<PendingRequest, { kind: "permission" }>),
    request_id: command,
    input: { command },
    summary: presentPendingRequest("Bash", { command }),
  });
  const three = [run("one"), run("two"), run("three")];
  type View = ReturnType<typeof show>["view"];
  const shown = (view: View) =>
    [...view.container.querySelectorAll("li[data-request]:not([hidden])")].map(
      (line) => line.getAttribute("data-request"),
    );
  const said = (view: View) =>
    view
      .getAllByRole("status")
      .map((line) => line.textContent)
      .filter((words) => words !== "");

  test("stand one at a time, and only the one in sight is answered", async () => {
    const { view, posted } = show(three, "composer");
    expect(shown(view)).toEqual(["one"]);
    expect(view.getByText("3 requests waiting")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Next request" }));
    expect(shown(view)).toEqual(["two"]);
    expect(posted).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: "Allow: two" }));
    await settle();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ request_id: "two", action: "allow" });
    expect(posted[0]).not.toHaveProperty("remember");
  });

  test("the one the reader came for is in sight first, and one that is gone changes nothing", () => {
    expect(shown(show(three, "composer", "two").view)).toEqual(["two"]);
    expect(shown(show(three, "composer", "gone").view)).toEqual(["one"]);
  });

  test("the pager stops at either end, and one alone has none", () => {
    const { view, list } = show(three, "composer");
    fireEvent.click(view.getByRole("button", { name: "Previous request" }));
    expect(shown(view)).toEqual(["one"]);
    for (const _ of three)
      fireEvent.click(view.getByRole("button", { name: "Next request" }));
    expect(shown(view)).toEqual(["three"]);
    list([run("one")]);
    expect(shown(view)).toEqual(["one"]);
    expect(view.queryByRole("button", { name: "Next request" })).toBeNull();
  });

  test("a new one is read out once and does not take the place of the one in sight", () => {
    const { view, list } = show([run("one")], "composer");
    expect(said(view)).toEqual([]);
    list([run("one"), run("two")]);
    expect(said(view)).toEqual(["New request: two"]);
    expect(shown(view)).toEqual(["one"]);
    list([run("one"), run("two")]);
    expect(said(view)).toEqual(["New request: two"]);
  });

  test("one just answered stays where it was until its answer is in, and one refused stays with why", async () => {
    const { view, list, reply } = show(three, "composer");
    fireEvent.click(view.getByRole("button", { name: "Next request" }));
    const allow = view.getByRole("button", { name: "Allow: two" });
    allow.focus();
    fireEvent.click(allow);
    // The list drops an answered request before its answer is in.
    list([run("one"), run("three")]);
    await settle();
    expect(shown(view)).toEqual(["two"]);
    expect(view.getByText("3 requests waiting")).toBeTruthy();
    expect(allow.querySelector('[data-slot="busy"]')).not.toBeNull();
    await reply(403, { error: { code: "FORBIDDEN", message: "No." } });
    list(three);
    expect(shown(view)).toEqual(["two"]);
    expect(allow.isConnected).toBe(true);
    expect(document.activeElement === allow).toBe(true);
    expect(view.getAllByRole("alert")).toHaveLength(1);
  });

  test("once one is answered the next is in sight and holds the keyboard", async () => {
    const { view, list, reply } = show(three, "composer");
    const deny = view.getByRole("button", { name: "Deny: one" });
    deny.focus();
    fireEvent.click(deny);
    list([run("two"), run("three")]);
    await settle();
    await reply(200, { accepted: true });
    expect(shown(view)).toEqual(["two"]);
    expect(
      document.activeElement
        ?.closest("[data-request]")
        ?.getAttribute("data-request"),
    ).toBe("two");
  });

  test("an allow for the session is sent as one", async () => {
    const { view, posted } = show(
      [
        {
          ...run("git push"),
          session_allow: [{ tool_name: "Bash", rule_content: "git push:*" }],
        } as PendingRequest,
      ],
      "composer",
    );
    fireEvent.click(view.getByRole("button", { name: "Other ways to allow" }));
    fireEvent.click(view.getByText(/^Always allow in this session: /));
    await settle();
    expect(posted[0]).toMatchObject({ action: "allow", remember: "session" });
  });

  test.each(["composer", "card"] as const)(
    "an option of the call's MCP server is sent as the choice, in the %s layout",
    async (layout) => {
      const { view, posted } = show(
        [
          {
            ...run("trash"),
            confirm: {
              server: "google-drive",
              message: "Go on?",
              options: [
                { value: "ALLOW_ONCE", label: "Allow once", kind: "once" },
                { value: "ALLOW_FILE", label: "Always allow", kind: "lasting" },
              ],
              account: { owner: "agent" },
              lasting_answerable: true,
            },
          } as PendingRequest,
        ],
        layout,
      );
      fireEvent.click(
        view.getByRole("button", { name: "Other ways to allow" }),
      );
      fireEvent.click(view.getByText("Always allow"));
      await settle();
      expect(posted[0]).toMatchObject({
        action: "allow",
        choice: "ALLOW_FILE",
      });
    },
  );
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
