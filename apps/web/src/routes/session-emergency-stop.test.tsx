import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { setupUser, setViewport, whyNot } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { sessionCommand, sessionMenu } from "../test-support/session-parts.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-24T03:00:00.000Z";
const base = workSessionDetail(workSession("웹훅 고치기", "idle"));
const STOP = `/v1/workspace/sessions/${base.id}/execution-revocation`;
const LIFT = `/v1/workspace/sessions/${base.id}/execution-restore`;
type Stop = NonNullable<SessionDetail["execution_revocation"]>;
const stopOf = (over: Partial<Stop> = {}): Stop => ({
  at: AT,
  by: "owner",
  reason: "secret_exposed",
  execution_gone: true,
  ...over,
});
const admin = () => {
  const who = me();
  return {
    ...who,
    permissions: [
      ...who.permissions.filter((one) => one !== "session.execution_revoke"),
      "session.execution_revoke" as const,
    ],
  };
};

const open = (
  session: () => SessionDetail,
  routes: Routes = {},
  who = admin(),
) =>
  renderAt(`/sessions/${base.id}`, {
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/sessions/${base.id}`]: () => json(200, session()),
    ...routes,
  });
const commands = async () =>
  within(await sessionMenu())
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
const band = () =>
  document.querySelector<HTMLElement>(
    "[data-status=session-emergency-stopped]",
  );
const theBand = () =>
  waitFor(() => {
    const found = band();
    if (!found) throw new Error("no band yet");
    return found;
  });
const composer = () =>
  screen.getByRole("textbox", { name: "다음 지시" }) as HTMLTextAreaElement;

describe("세션 하나의 긴급 정지", () => {
  test("오너가 메뉴에서 이유를 골라 멈추고, 띠의 [풀기]로 푼다", async () => {
    let now = base;
    const { api } = open(() => now, {
      [`POST ${STOP}`]: () => {
        now = { ...base, execution_revocation: stopOf() };
        return json(200, {
          session_id: base.id,
          state: "revoked",
          revoked_at: AT,
          receipt_id: null,
          receipt_status: null,
        });
      },
      [`POST ${LIFT}`]: () => {
        now = base;
        return json(200, { session_id: base.id, state: "restored" });
      },
    });
    const user = await setupUser();
    expect((await commands()).at(-1)).toBe("긴급 정지");
    await user.click(await sessionCommand("긴급 정지"));
    const asked = within(
      await screen.findByRole("alertdialog", {
        name: "이 세션 긴급 정지: 웹훅 고치기",
      }),
    );
    expect(
      await whyNot(user, asked.getByRole("button", { name: "긴급 정지" })),
    ).toBe("이유를 고르세요.");
    await user.click(
      asked.getByRole("radio", { name: "비밀 값이나 개인정보가 나옴" }),
    );
    await user.click(asked.getByRole("button", { name: "긴급 정지" }));

    const said = await theBand();
    expect(said.textContent).toContain(
      "오너가 이 세션을 긴급 정지했습니다. 이유: 비밀 값이나 개인정보가 나옴",
    );
    expect(composer().disabled).toBe(true);
    expect(
      screen.getByText("오너가 풀 때까지 글을 보낼 수 없습니다."),
    ).toBeTruthy();
    expect(await commands()).not.toContain("긴급 정지");
    await user.keyboard("{Escape}");

    await user.click(within(said).getByRole("button", { name: "풀기" }));
    const lifting = within(
      await screen.findByRole("dialog", {
        name: "이 세션 긴급 정지 풀기: 웹훅 고치기",
      }),
    );
    await user.click(lifting.getByRole("radio", { name: "문제가 아니었음" }));
    await user.click(lifting.getByRole("button", { name: "풀기" }));
    await screen.findByText("긴급 정지를 풀었습니다. 글을 쓰면 이어집니다.");
    await waitFor(() => expect(band() === null).toBe(true));
    expect(
      api.calls
        .filter(({ method }) => method === "POST")
        .map(({ path, body }) => [path, body]),
    ).toEqual([
      [STOP, { reason: "secret_exposed" }],
      [LIFT, { reason: "not_a_problem" }],
    ]);
  });

  test("취소하면 초점이 메뉴 단추로 돌아온다", async () => {
    open(() => base);
    const user = await setupUser();
    await user.click(await sessionCommand("긴급 정지"));
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "세션 메뉴",
      ),
    );
  });

  test("멤버에게는 긴급 정지도 [풀기]도 없고, 까닭은 보인다", async () => {
    let now = base;
    const { services } = open(() => now, {}, memberMe());
    expect(await commands()).toEqual(["새로 시작", "세션 종료"]);
    now = { ...base, execution_revocation: stopOf({ reason: "stop_other" }) };
    await services.queryClient.invalidateQueries();
    const said = await theBand();
    expect(said.textContent).toContain("이유: 그 밖");
    expect(within(said).queryAllByRole("button")).toHaveLength(0);
  });

  test("하던 일이 끝나는 중이면 [풀기]가 없고 그렇게 말한다", async () => {
    open(() => ({
      ...base,
      execution_revocation: stopOf({ execution_gone: false }),
    }));
    const said = await theBand();
    expect(said.textContent).toContain(
      "하던 일이 끝나는 중입니다. 끝난 것이 확인되면 풀 수 있습니다.",
    );
    expect(within(said).queryAllByRole("button")).toHaveLength(0);
  });

  test("끝난 세션에는 긴급 정지가 없다", async () => {
    open(() => ({
      ...base,
      admission_state: "closed",
      status: "stopped",
      available_actions: [],
    }));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "세션 메뉴" })).toBeNull();
  });

  test.each([
    ["operator", "전에 서버에서 멈춘 세션입니다."],
    [null, "누가 멈췄는지 기록이 없습니다."],
  ] as const)(
    "오너가 멈춘 것이 아니면(%p) 띠는 오너라 하지 않고, 푸는 창이 그렇게 말한다",
    async (by, line) => {
      open(() => ({
        ...base,
        execution_revocation: stopOf({ by, reason: "token leak drill" }),
      }));
      const said = await theBand();
      expect(said.textContent).toContain(
        "이 세션은 긴급 정지되었습니다. 이유: token leak drill",
      );
      await (await setupUser()).click(
        within(said).getByRole("button", { name: "풀기" }),
      );
      expect((await screen.findByRole("dialog")).textContent).toContain(line);
    },
  );
});

describe("세션 ID로 긴급 정지하거나 풀기", () => {
  const list = (routes: Routes = {}, who = admin()) =>
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, who),
      ...routes,
    });
  const NAME = "세션 ID로 긴급 정지하거나 풀기";
  const NONE =
    "이 ID로 찾은 세션이 없습니다. 앞부분만 넣었다면 전체를 넣어 주세요.";
  const ask = async (id: string) => {
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: NAME }));
    const dialog = within(await screen.findByRole("dialog", { name: NAME }));
    if (id) await user.type(dialog.getByLabelText("세션 ID 전체"), id);
    return { user, dialog };
  };

  test("휴대폰에서는 더 보기 메뉴에 있다", async () => {
    setViewport({ width: 390, height: 844 });
    try {
      list();
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: "더 보기" }));
      await user.click(await screen.findByRole("menuitem", { name: NAME }));
      await screen.findByRole("dialog", { name: NAME });
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });

  test("볼 수 없는 세션은 무엇인지 말하지 않고 그 자리에서 멈춘다", async () => {
    const { api } = list({
      [`GET /v1/sessions/${base.id}`]: () => apiError(404, "NOT_FOUND", "no"),
      [`POST ${STOP}`]: () =>
        json(200, {
          session_id: base.id,
          state: "revoked",
          revoked_at: AT,
          receipt_id: null,
          receipt_status: null,
        }),
    });
    const { user, dialog } = await ask(` ${base.id.toUpperCase()} `);
    await user.click(dialog.getByRole("button", { name: "다음" }));
    const reason = await screen.findByRole("alertdialog", {
      name: `이 세션 긴급 정지: ${base.id}`,
    });
    expect(reason.textContent).toContain(
      "내가 볼 수 없는 세션입니다. 내용도, 누구의 세션인지도 보이지 않습니다.",
    );
    await user.click(
      within(reason).getByRole("radio", {
        name: "하면 안 되는 일을 하고 있음",
      }),
    );
    await user.click(within(reason).getByRole("button", { name: "긴급 정지" }));
    await screen.findByText(
      `세션 ${base.id}의 긴급 정지를 걸었습니다. 풀 때도 같은 ID로 찾습니다.`,
    );
    expect(api.calls.find(({ path }) => path === STOP)?.body).toEqual({
      reason: "unwanted_work",
    });
  });

  test("볼 수 있는 세션은 그 세션을 연다", async () => {
    const { history } = list({
      [`GET /v1/sessions/${base.id}`]: () => json(200, base),
    });
    const { user, dialog } = await ask(base.id);
    await user.click(dialog.getByRole("button", { name: "다음" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${base.id}`),
    );
  });

  test("앞부분만 넣은 ID와 없는 ID는 같은 말로 답하고, 앞부분은 찾지도 않는다", async () => {
    const { api } = list({
      [`GET /v1/sessions/${base.id}`]: () => apiError(404, "NOT_FOUND", "no"),
      [`POST ${LIFT}`]: () => apiError(404, "NOT_FOUND", "no"),
    });
    const { user, dialog } = await ask(base.id.slice(0, 8));
    await user.click(dialog.getByRole("radio", { name: "풀기" }));
    await user.click(dialog.getByRole("button", { name: "다음" }));
    await dialog.findByText(NONE);
    expect(
      api.calls.some(({ path }) => path.startsWith("/v1/sessions/0")),
    ).toBe(false);
    await user.type(dialog.getByLabelText("세션 ID 전체"), base.id.slice(8));
    await user.click(dialog.getByRole("button", { name: "다음" }));
    const reason = within(
      await screen.findByRole("dialog", {
        name: `이 세션 긴급 정지 풀기: ${base.id}`,
      }),
    );
    await user.click(reason.getByRole("radio", { name: "그 밖" }));
    await user.click(reason.getByRole("button", { name: "풀기" }));
    const again = within(await screen.findByRole("dialog", { name: NAME }));
    expect(again.getByText(NONE)).toBeTruthy();
  });

  test("찾지 못한 까닭은 누른 [다음] 곁에 나오고, 창은 그대로 있다", async () => {
    list({
      [`GET /v1/sessions/${base.id}`]: () => apiError(403, "FORBIDDEN", "no"),
    });
    const { user, dialog } = await ask(base.id);
    const next = dialog.getByRole("button", { name: "다음" });
    await user.click(next);
    const note = await screen.findByRole("alert");
    expect(note.hasAttribute("data-refusal-note")).toBe(true);
    expect(note.textContent).not.toBe("");
    expect(next.isConnected).toBe(true);
  });

  test("빈 칸이면 넣으라고 한다", async () => {
    list();
    const { user, dialog } = await ask("");
    await user.click(dialog.getByRole("button", { name: "다음" }));
    await dialog.findByText("세션 ID를 넣어 주세요.");
  });

  test("멤버에게는 단추가 없다", async () => {
    list({}, memberMe());
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: NAME }) === null).toBe(true);
  });
});
