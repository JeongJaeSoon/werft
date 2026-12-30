import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

type Calls = ReturnType<typeof renderAt>["api"]["calls"];
const callsTo = (calls: Calls, path: string) =>
  calls.filter((call) => call.path === path);

const CHECK = "/v1/auth/password-reset/check";
const CREATE = "/v1/auth/password-reset";
const token = crypto.randomUUID();
const LINK = `/password#reset=${token}`;
const FIELD = "새 비밀번호";
const CLOSED =
  "로그인은 지금처럼 회사 로그인으로 합니다. 이 비밀번호는 본인 확인에 입력합니다.";

const routes = (
  over: Parameters<typeof renderAt>[1] = {},
  password: "on" | "emergency_only" = "on",
) => ({
  "GET /v1/auth/login-methods": () => json(200, { password, providers: [] }),
  [`POST ${CHECK}`]: () => json(200, { primary_owner: false }),
  ...over,
});
const PRIMARY = {
  [`POST ${CHECK}`]: () => json(200, { primary_owner: true }),
};
const create = async () => {
  const typed = crypto.randomUUID();
  const user = await setupUser();
  await user.type(await screen.findByLabelText(FIELD), typed);
  await user.click(screen.getByRole("button", { name: "비밀번호 만들기" }));
  return typed;
};
const unusable = async () => {
  expect((await screen.findByRole("alert")).textContent).toContain(
    "이 링크는 쓸 수 없습니다",
  );
  expect(screen.queryByLabelText(FIELD) === null).toBe(true);
  expect(
    screen.getByRole("link", { name: "로그인 화면으로" }).getAttribute("href"),
  ).toBe("/login");
};

describe("the link that sets a new password", () => {
  test("checks the link, sets the password and ends on the login form, with the token off the address", async () => {
    const { api, history } = renderAt(
      LINK,
      routes({
        [`POST ${CREATE}`]: () =>
          json(200, {
            user_id: crypto.randomUUID(),
            receipt_id: crypto.randomUUID(),
          }),
      }),
    );
    const typed = await create();
    await screen.findByText("새 비밀번호를 만들었습니다. 다시 로그인하세요.");
    expect(history.location.pathname).toBe("/login");
    expect(history.location.href.includes(token)).toBe(false);
    expect(callsTo(api.calls, CHECK).map((call) => call.body)).toEqual([
      { token },
    ]);
    expect(callsTo(api.calls, CREATE).map((call) => call.body)).toEqual([
      { token, password: typed },
    ]);
  });

  test("says what the password is for only while password login is closed", async () => {
    renderAt(LINK, routes({}, "emergency_only"));
    await screen.findByText(CLOSED);
  });

  test("tells the primary owner of the emergency login too while password login is closed", async () => {
    renderAt(LINK, routes(PRIMARY, "emergency_only"));
    await screen.findByText(
      `${CLOSED} 회사 로그인이 안 될 때의 비상 로그인에도 씁니다.`,
    );
  });

  test("says nothing of confirming while password login is open", async () => {
    const { api } = renderAt(LINK, routes(PRIMARY));
    await screen.findByLabelText(FIELD);
    await waitFor(() =>
      expect(callsTo(api.calls, "/v1/auth/login-methods")).toHaveLength(1),
    );
    expect(screen.queryByText(/비상 로그인|본인 확인/) === null).toBe(true);
  });

  test("an address without a token is a link that cannot be used", async () => {
    const { api } = renderAt("/password", routes());
    await unusable();
    expect(callsTo(api.calls, CHECK)).toEqual([]);
  });

  test.each([
    [400, "BAD_REQUEST"],
    [401, "UNAUTHORIZED"],
  ] as const)(
    "a used, expired, replaced or broken link shows no form (%d)",
    async (status, code) => {
      renderAt(
        LINK,
        routes({ [`POST ${CHECK}`]: () => apiError(status, code, "refused") }),
      );
      await unusable();
    },
  );

  test.each([
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
  ] as const)(
    "a link that died before it was sent takes the form away (%d)",
    async (status, code) => {
      const { history } = renderAt(
        LINK,
        routes({
          [`POST ${CREATE}`]: () => apiError(status, code, "refused"),
        }),
      );
      await create();
      await unusable();
      expect(history.location.pathname).toBe("/password");
    },
  );

  test("another failure keeps the form and says why", async () => {
    renderAt(
      LINK,
      routes({
        [`POST ${CREATE}`]: () => apiError(400, "BAD_REQUEST", "refused"),
      }),
    );
    await create();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "입력을 확인하고 다시 보내세요.",
    );
    expect(screen.queryByLabelText(FIELD) === null).toBe(false);
  });
});
