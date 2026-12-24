import { describe, expect, test } from "bun:test";
import {
  API_KEY_REVOKE_REASON_MAX,
  type ListMemberApiKeysResponse,
  type MemberView,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { ja } from "../i18n/ja.ts";
import { ko } from "../i18n/ko.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  openActions,
  RECEIPT_ID,
  refusedActions,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { REVOKE_REASON_MAX } from "./member-keys.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const MATE_ID = crypto.randomUUID();
const KEY_ID = crypto.randomUUID();
const PAGE = `/members/${MATE_ID}/keys`;
const LIST = `GET /v1/members/${MATE_ID}/api-keys`;
const REVOKE = `POST /v1/members/${MATE_ID}/api-keys/${KEY_ID}/revoke`;

const listed = (names: readonly string[]): ListMemberApiKeysResponse => ({
  member: { display_name: "Mate" },
  items: names.map((name, index) => ({
    id: index === 0 ? KEY_ID : crypto.randomUUID(),
    name,
    created_at: "2026-10-02T00:00:00.000Z",
    last_used_at: null,
  })),
  next_cursor: null,
});

function routes(revoke?: () => Response) {
  let names = ["deploy check", "laptop"];
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [LIST]: () => json(200, listed(names)),
    [REVOKE]: () => {
      if (revoke) return revoke();
      names = ["laptop"];
      return json(200, { receipt_id: RECEIPT_ID });
    },
  };
}

type User = Awaited<ReturnType<typeof setupUser>>;

async function ask(user: User) {
  await user.click(
    await screen.findByRole("button", { name: "deploy check 폐기" }),
  );
  return screen.findByRole("alertdialog", { name: "키 폐기: deploy check" });
}

const confirm = (user: User, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "키 폐기" }));

describe("a member's personal API keys", () => {
  test("lists each key by name with its times, under the member's name", async () => {
    renderAt(PAGE, routes());
    expect(await screen.findByText("deploy check")).toBeDefined();
    expect(
      screen.getByText(
        "Mate 님이 만든 키입니다. 키 값은 여기에 나오지 않습니다.",
      ),
    ).toBeDefined();
    expect(screen.getAllByText("없음")).toHaveLength(2);
    const trail = screen.getByRole("navigation", {
      name: ko["shell.breadcrumb"],
    });
    expect(within(trail).getByRole("link", { name: "구성원" })).toBeDefined();
    expect(within(trail).getByText("Mate")).toBeDefined();
    const tabs = screen.getByRole("navigation", { name: ko["members.tabs"] });
    expect(
      within(tabs)
        .getByRole("link", { name: "구성원" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  test("says so when the member has no key", async () => {
    renderAt(PAGE, {
      ...routes(),
      [LIST]: () => json(200, listed([])),
    });
    expect(await screen.findByText("개인 API 키가 없습니다.")).toBeDefined();
  });

  test("the confirmation names the key and what follows, and a reason is required", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, routes());
    const dialog = await ask(user);
    expect(dialog.textContent).toContain("되돌릴 수 없습니다.");
    expect(dialog.textContent).toContain(
      "키 주인의 API 키 화면에 까닭과 함께 표시됩니다.",
    );
    expect(dialog.textContent).toContain(
      "감사 기록에 남고 키 주인에게도 보입니다.",
    );
    await confirm(user, dialog);
    expect(await within(dialog).findByText("이유를 적으세요.")).toBeDefined();
    expect(
      within(dialog).getByRole("textbox").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  test("cancel closes the dialog, but nothing does while the key is being revoked", async () => {
    const user = await setupUser();
    const answer = Promise.withResolvers<Response>();
    renderAt(PAGE, { ...routes(), [REVOKE]: () => answer.promise });
    // A boolean, so that a failure does not print the whole document.
    const closed = () => screen.queryByRole("alertdialog") === null;
    await user.click(
      within(await ask(user)).getByRole("button", { name: "취소" }),
    );
    await waitFor(() => expect(closed()).toBe(true));

    const dialog = await ask(user);
    await user.type(within(dialog).getByRole("textbox"), "leaked");
    await confirm(user, dialog);
    await user.keyboard("{Escape}");
    expect(closed()).toBe(false);
    answer.resolve(json(200, { receipt_id: RECEIPT_ID }));
    await waitFor(() => expect(closed()).toBe(true));
  });

  test("a refused revoke says why instead of asking to try again", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      routes(() => apiError(404, "NOT_FOUND", "gone")),
    );
    const dialog = await ask(user);
    await user.type(within(dialog).getByRole("textbox"), "leaked");
    await confirm(user, dialog);
    expect(
      await within(dialog).findByText(ko["error.NOT_FOUND"]),
    ).toBeDefined();
  });

  test("a revoke sends the trimmed reason, says so and reads the list again", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, routes());
    const dialog = await ask(user);
    await user.type(within(dialog).getByRole("textbox"), "  leaked  ");
    await confirm(user, dialog);
    expect(
      await screen.findByText("deploy check 키를 폐기했습니다."),
    ).toBeDefined();
    await waitFor(() => expect(screen.queryByText("deploy check")).toBeNull());
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      reason: "leaked",
    });
  });

  test("an unanswered revoke claims nothing, keeps what was typed and reads the list again", async () => {
    const user = await setupUser();
    // The key went, and the answer that said so was lost.
    let names = ["deploy check", "laptop"];
    renderAt(PAGE, {
      ...routes(),
      [LIST]: () => json(200, listed(names)),
      [REVOKE]: () => {
        names = ["laptop"];
        return apiError(503, "UNAVAILABLE", "down");
      },
    });
    const dialog = await ask(user);
    const box = within(dialog).getByRole("textbox") as HTMLTextAreaElement;
    await user.type(box, "leaked");
    await confirm(user, dialog);
    expect(
      await within(dialog).findByText(
        "폐기됐는지 확인하지 못했습니다. 목록을 다시 불러와 확인하세요.",
      ),
    ).toBeDefined();
    expect(box.value).toBe("leaked");
    await waitFor(() =>
      expect(screen.queryByText("deploy check") === null).toBe(true),
    );
  });

  test("a revoke the server forbids says so", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      routes(() => apiError(403, "FORBIDDEN", "no")),
    );
    const dialog = await ask(user);
    await user.type(within(dialog).getByRole("textbox"), "leaked");
    await confirm(user, dialog);
    expect(
      await within(dialog).findByText(ko["error.FORBIDDEN"]),
    ).toBeDefined();
  });

  test("a reason over the limit is said and not sent", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, routes());
    const dialog = await ask(user);
    const box = within(dialog).getByRole("textbox");
    await user.click(box);
    await user.paste("a".repeat(REVOKE_REASON_MAX + 1));
    expect(
      within(dialog).getByText("1,000자까지 적을 수 있습니다."),
    ).toBeDefined();
    await confirm(user, dialog);
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  test("someone who may not manage members gets no list", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
    });
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
    expect(api.calls.filter((call) => call.path.includes("api-keys"))).toEqual(
      [],
    );
  });

  test("the primary owner's row offers only the keys", async () => {
    const person = (over: Partial<MemberView>): MemberView => ({
      user_id: USER_ID,
      email: "owner@example.com",
      display_name: "Owner",
      role: "admin",
      disabled_at: null,
      created_at: "2026-10-01T00:00:00.000Z",
      ...over,
    });
    const primary = {
      ...person({ user_id: MATE_ID, display_name: "Mate" }),
      primary_owner: true,
      actions: refusedActions("self_protected"),
    };
    const other = person({});
    const user = await setupUser();
    renderAt("/members", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [{ ...other, actions: openActions(other) }, primary],
            next_cursor: null,
          }),
        ),
      [LIST]: () => json(200, listed([])),
    });
    await user.click(await screen.findByRole("button", { name: "Mate 관리" }));
    const menu = await screen.findByRole("menu", { name: "Mate 관리" });
    const refused = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.getAttribute("aria-disabled") === "true");
    // 개인 API 키, 구성원으로 내리기, 비활성화
    expect(refused).toEqual([false, true, true]);
    await user.click(
      within(menu).getByRole("menuitem", { name: "개인 API 키" }),
    );
    expect(await screen.findByText("개인 API 키가 없습니다.")).toBeDefined();
  });

  test("the button says what the owner's own key screen says, in each language", () => {
    expect([ko, en, ja].map((words) => words["apiKeys.revoke"])).toEqual([
      "폐기",
      "Revoke",
      "失効",
    ]);
  });

  test("the reason's limit is the API's", () => {
    expect(REVOKE_REASON_MAX).toBe(API_KEY_REVOKE_REASON_MAX);
  });
});
