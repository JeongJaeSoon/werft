import { describe, expect, test } from "bun:test";
import { createApiClient } from "@werft-ai/client";
import type { PendingRequest, SettledRequest } from "@werft-ai/contracts";
import { presentPendingRequest } from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { fireEvent, render } = await setupDom();
const { WerftProvider } = await import("../provider.tsx");
const { SettledRequestLine } = await import("./settled-request.tsx");

const COMMAND = "git push origin main\ngit push --tags";
const BASE = {
  turn_id: "1",
  attempt_id: "att_1",
  created_at: "2026-10-21T00:59:00.000Z",
  expires_at: "2026-10-21T01:59:00.000Z",
};
const RUN: PendingRequest = {
  ...BASE,
  request_id: "req_1",
  kind: "permission",
  tool: "Bash",
  input: { command: COMMAND, description: "Look around" },
  summary: presentPendingRequest("Bash", {
    command: COMMAND,
    description: "Look around",
  }),
};
const PICK: PendingRequest = {
  ...BASE,
  request_id: "req_q",
  kind: "question",
  questions: [
    {
      question_id: "q1",
      prompt: "Which branch?",
      multi_select: false,
      allow_free_text: true,
      options: [
        { option_id: "dev", label: "dev" },
        { option_id: "main", label: "main" },
      ],
    },
  ],
};
const BY = {
  user_id: "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  display_name: "Mina",
  active: true,
};

const line = (
  settled: Partial<SettledRequest>,
  locale: "en" | "ko" | "ja" = "en",
) =>
  render(
    <WerftProvider
      client={withQueryScope(
        createApiClient({ baseUrl: "https://console.test" }),
        { actor: "user:u-1", workspace: "w-1" },
      )}
      locale={locale}
      renderLink={() => null}
    >
      <SettledRequestLine
        settled={{
          request: RUN,
          outcome: "allowed",
          decided_at: "2026-10-21T01:00:00.000Z",
          decided_by: BY,
          ...settled,
        }}
        when="10:00"
      />
    </WerftProvider>,
  );

const words = (view: ReturnType<typeof line>) =>
  view.getByRole("button").textContent?.replace(/\s+/g, " ").trim();

describe("a request once it is settled", () => {
  test.each([
    ["allowed", "Allowed·git push origin main …·Mina 10:00", "done"],
    [
      "allowed_session",
      "Allowed for this session·git push origin main …·Mina 10:00",
      "done",
    ],
    ["denied", "Denied·git push origin main …·Mina 10:00", "refused"],
  ] as const)(
    "%s says how, the command, by whom and when",
    (outcome, text, mark) => {
      const view = line({ outcome });
      expect(words(view)).toBe(text);
      expect(
        view.container.querySelector("[data-mark]")?.getAttribute("data-mark"),
      ).toBe(mark);
    },
  );

  test.each([
    ["ALLOW_ONCE", "Allowed·git push origin main …·Mina 10:00"],
    [
      "ALLOW_FILE",
      "Allowed·git push origin main …·Always allow this file·Mina 10:00",
    ],
  ])(
    "allowed as its MCP server offers (%s) names only what goes on",
    (choice, text) => {
      const view = line({
        choice,
        request: {
          ...RUN,
          confirm: {
            server: "google-drive",
            message: "Go on?",
            options: [
              { value: "ALLOW_ONCE", label: "Allow once", kind: "once" },
              {
                value: "ALLOW_FILE",
                label: "Always allow this file",
                kind: "lasting",
              },
            ],
            account: { owner: "agent" },
          },
        } as PendingRequest,
      });
      expect(words(view)).toBe(text);
    },
  );

  test("one closed beside a denied one names no one, and says why", () => {
    const view = line(
      { outcome: "cancelled_beside_denied", decided_by: null },
      "ko",
    );
    expect(words(view)).toBe(
      "취소됨·git push origin main …·함께 기다리던 요청이 거절됨 10:00",
    );
  });

  test("opens to the whole command", () => {
    const view = line({});
    const command = () =>
      view.container.querySelector('[data-slot="command-text"]');
    expect(command()?.closest("[hidden]")).not.toBeNull();
    fireEvent.click(view.getByRole("button"));
    expect(command()?.closest("[hidden]")).toBeNull();
    expect(command()?.textContent).toBe(COMMAND);
  });

  test.each([
    [["main"], false, "Answered·Which branch?·main·Mina 10:00"],
    [[], true, "Answered·Which branch?·typed answer·Mina 10:00"],
  ])(
    "a question says what was picked (%p, typed %p)",
    (selected_option_ids, typed, text) => {
      const view = line({
        request: PICK,
        outcome: "answered",
        answers: [{ question_id: "q1", selected_option_ids, typed }],
      });
      expect(words(view)).toBe(text);
    },
  );

  test("a typed answer reads as it was written, where the server gives it", () => {
    const view = line({
      request: PICK,
      outcome: "answered",
      answers: [
        {
          question_id: "q1",
          selected_option_ids: ["main"],
          typed: true,
          text: "after the tag",
        },
      ],
    });
    expect(words(view)).toBe(
      "Answered·Which branch?·main, after the tag·Mina 10:00",
    );
  });

  test.each([
    ["en", "Allowed, but not run: permissions changed"],
    ["ko", "허용했지만 권한이 바뀌어 실행하지 않음"],
    ["ja", "許可しましたが、権限が変わったため実行していません"],
  ] as const)(
    "an allow whose call was not run says so, by whom and when (%s)",
    (locale, how) => {
      for (const outcome of ["allowed", "allowed_session"] as const) {
        const view = line({ outcome, not_run: true }, locale);
        expect(words(view)).toBe(`${how}·git push origin main …·Mina 10:00`);
        expect(
          view.container
            .querySelector("[data-mark]")
            ?.getAttribute("data-mark"),
        ).toBe("refused");
        view.unmount();
      }
    },
  );

  test.each([
    "allowed",
    "allowed_session",
    "denied",
    "cancelled_beside_denied",
  ] as const)(
    "%s: a call auto mode refused still says why, and nothing of what an allow would do",
    (outcome) => {
      const view = line({
        outcome,
        request: {
          ...RUN,
          classifier: { verdict: "blocked", reason: "Deletes files" },
        } as PendingRequest,
      });
      const note = view.container.querySelector(
        '[data-slot="classifier-note"]',
      );
      expect(note?.textContent).toBe(
        "Auto mode blocked this tool callAuto mode's reason: Deletes files",
      );
    },
  );
});
