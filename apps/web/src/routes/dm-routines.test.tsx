import { describe, expect, test } from "bun:test";
import type { PersonRoutine } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { assistantKo } from "../i18n/assistant.ts";
import { apiError, json, RECEIPT_ID } from "../test-support/fake-api.ts";
import {
  ASSISTANT_ID,
  assistantWorld,
  fakeRoutine,
} from "../test-support/fake-assistant.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const AT = `/dm/${ASSISTANT_ID}?view=routines`;
const LONG = `${"첫 줄입니다. ".repeat(40)}\n\n\n끝 줄의 https://example.com/x`;

function open(routines: PersonRoutine[], over: Routes = {}) {
  return renderAt(AT, {
    ...assistantWorld(),
    "GET /v1/assistant/routines": () => json(200, { routines }),
    ...over,
  });
}

const words = (of: Element | null | undefined) =>
  of?.querySelector('[data-slot="routine-instructions"]')?.textContent;

const changes = (api: ReturnType<typeof open>["api"]) =>
  api.calls.filter(
    ({ method, path }) =>
      method !== "GET" && path.startsWith("/v1/assistant/routines/"),
  );

describe("내 루틴", () => {
  test("초안은 작업 내용을 접거나 자르지 않고 보여 주고, 시작은 본 판을 보낸다", async () => {
    const routine = fakeRoutine({
      state: "draft",
      instructions: LONG,
      revision: 4,
    });
    const { api } = open([routine], {
      [`POST /v1/assistant/routines/${routine.id}/start`]: () =>
        json(200, {
          routine: { ...routine, state: "on" },
          receipt_id: RECEIPT_ID,
        }),
    });
    const start = await screen.findByRole("button", {
      name: "아침 정리 시작",
    });
    const card = start.closest('[data-slot="routine-draft"]');
    expect(words(card)).toBe(LONG);
    expect(card?.querySelector("details")).toBeNull();
    await (await setupUser()).click(start);
    await screen.findByText(assistantKo["assistant.routines.started"]);
    expect(changes(api).map(({ body }) => body)).toEqual([{ revision: 4 }]);
  });

  test("멈춘 루틴도 작업 내용을 모두 보이고서 다시 시작하고, 켜진 루틴에는 시작이 없다", async () => {
    open([
      fakeRoutine({
        name: "멈춘 것",
        state: "paused",
        paused_reason: "misses",
        instructions: LONG,
      }),
      fakeRoutine({ name: "켜진 것" }),
      fakeRoutine({ name: "끝난 것", state: "ended" }),
    ]);
    const again = await screen.findByRole("button", {
      name: "멈춘 것 다시 시작",
    });
    const row = again.closest("li");
    expect(words(row)).toBe(LONG);
    expect(row?.querySelector("details")).toBeNull();
    expect(
      within(row as HTMLElement).getByText(
        assistantKo["assistant.routines.pausedWhy.misses"],
      ),
    ).toBeTruthy();
    expect(
      screen
        .getAllByRole("button", { name: /시작$/ })
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["멈춘 것 다시 시작"]);
    expect(
      screen
        .getAllByRole("button", { name: /멈춤$/ })
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["켜진 것 멈춤"]);
    const on = screen.getByRole("button", { name: "켜진 것 멈춤" });
    expect(on.closest("li")?.querySelector("summary")?.textContent).toBe(
      "작업 내용",
    );
  });

  test("그사이 내용이 바뀌었으면 시작하지 않고 바뀐 내용을 다시 읽어 보여 준다", async () => {
    let now = fakeRoutine({ state: "draft", instructions: "처음 내용" });
    const { api } = open([], {
      "GET /v1/assistant/routines": () => json(200, { routines: [now] }),
      [`POST /v1/assistant/routines/${now.id}/start`]: () => {
        now = { ...now, instructions: "바뀐 내용", revision: 2 };
        return apiError(409, "REVISION_CONFLICT", "changed");
      },
    });
    await (await setupUser()).click(
      await screen.findByRole("button", { name: "아침 정리 시작" }),
    );
    const why = await screen.findByText(
      assistantKo["assistant.routines.changed"],
    );
    expect(why.closest("[data-refusal-note]")).not.toBeNull();
    await screen.findByText("바뀐 내용");
    expect(screen.queryByText("처음 내용")).toBeNull();
    expect(changes(api)).toHaveLength(1);
  });

  test("바꾸는 초안은 어느 루틴이 바뀌는지 말한다", async () => {
    const now = fakeRoutine({ name: "아침 정리" });
    open([
      now,
      fakeRoutine({
        name: "아침 정리 새로",
        state: "draft",
        replaces_id: now.id,
      }),
    ]);
    await screen.findByText(
      "시작하면 “아침 정리” 루틴이 이 내용으로 바뀝니다.",
    );
  });

  test("멈춤은 한 번에 한 요청을 보내고, 삭제는 확인한 뒤에만 한다", async () => {
    const routine = fakeRoutine();
    const { api } = open([routine], {
      [`POST /v1/assistant/routines/${routine.id}/pause`]: () =>
        json(200, {
          routine: { ...routine, state: "paused", paused_reason: "person" },
          receipt_id: RECEIPT_ID,
        }),
      [`DELETE /v1/assistant/routines/${routine.id}`]: () =>
        json(200, { receipt_id: RECEIPT_ID }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "아침 정리 멈춤" }),
    );
    await screen.findByText(assistantKo["assistant.routines.paused"]);
    expect(changes(api)[0]?.headers.get("Idempotency-Key")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "아침 정리 삭제" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    await user.click(screen.getByRole("button", { name: "아침 정리 삭제" }));
    const ask = await screen.findByRole("dialog");
    expect(changes(api)).toHaveLength(1);
    await user.click(within(ask).getByRole("button", { name: "삭제" }));
    await screen.findByText(assistantKo["assistant.routines.deleted"]);
    expect(changes(api).map(({ method }) => method)).toEqual([
      "POST",
      "DELETE",
    ]);
  });

  test("삭제가 거절되면 확인 창을 닫고 까닭을 말한다", async () => {
    const routine = fakeRoutine();
    open([routine], {
      [`DELETE /v1/assistant/routines/${routine.id}`]: () =>
        apiError(409, "REVISION_CONFLICT", "changed"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "아침 정리 삭제" }),
    );
    const ask = await screen.findByRole("dialog");
    await user.click(within(ask).getByRole("button", { name: "삭제" }));
    await screen.findByText(assistantKo["assistant.routines.changed"]);
    expect(ask.isConnected).toBe(false);
  });

  test("답을 하고 저장하지 못한 회차는 끝났다고만 하지 않고 그렇게 말한다", async () => {
    const last = (answer_not_saved?: boolean) => ({
      scheduled_at: "2026-12-25T00:00:00.000Z",
      state: "ended" as const,
      reason: null,
      missed_count: 0,
      session_id: null,
      ...(answer_not_saved === undefined ? {} : { answer_not_saved }),
    });
    const said = "답은 나왔지만 작업 기록을 저장하지 못했습니다.";
    for (const [told, run] of [
      [1, last(true)],
      [0, last(false)],
      [0, last()],
    ] as const) {
      open([fakeRoutine({ last_run: run })]);
      await screen.findByText(/^지난번 /);
      expect(screen.queryAllByText(new RegExp(said))).toHaveLength(told);
      cleanup();
    }
  });

  test("루틴이 없으면 대화에서 어떻게 만드는지 말한다", async () => {
    open([]);
    await screen.findByText(assistantKo["assistant.routines.noneHow"]);
  });
});
