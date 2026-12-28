import { describe, expect, test } from "bun:test";
import { type Invite, inviteSchema } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberMe,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const invite = (over: Partial<Invite>): Invite =>
  inviteSchema.parse({
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE_ID,
    email: "late@example.com",
    role: "member",
    invited_by: USER_ID,
    status: "pending",
    expires_at: "2026-10-18T00:00:00.000Z",
    accepted_at: null,
    revoked_at: null,
    created_at: "2026-10-11T00:00:00.000Z",
    ...over,
  });

const waiting = invite({});
const adminWaiting = invite({ email: "boss@example.com", role: "admin" });
const expired = invite({ email: "old@example.com", status: "expired" });

const owner = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "admin" as const,
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
};

const routes = (invites: () => Response) => ({
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [owner], next_cursor: null })),
  "GET /v1/invites": invites,
});

const rowOf = (of: Invite) =>
  document.querySelector<HTMLElement>(
    `[data-invite-id="${of.id}"]`,
  ) as HTMLElement;

const shown = () =>
  [...document.querySelectorAll<HTMLElement>("[data-invite-id]")].map((row) =>
    row.querySelector("td [data-slot=text]")?.textContent?.trim(),
  );

const withdrawOf = (of: Invite) =>
  screen.findByRole("button", { name: `${of.email} 초대 거두기` });

describe("초대 탭", () => {
  test("기다리는 초대와 만료된 초대를 보이고, 거두기만 있고 다시 보내기는 없다", async () => {
    renderAt(
      "/members/invites",
      routes(() =>
        json(200, {
          items: [
            waiting,
            adminWaiting,
            expired,
            invite({ status: "accepted", accepted_at: waiting.created_at }),
            invite({ status: "revoked", revoked_at: waiting.created_at }),
          ],
        }),
      ),
    );
    await withdrawOf(waiting);
    // Accepted and withdrawn ones are history.
    expect(shown()).toEqual(
      [waiting, adminWaiting, expired].map((i) => i.email),
    );
    await waitFor(() =>
      expect(rowOf(waiting).querySelectorAll("td")[2]?.textContent).toBe(
        "Owner",
      ),
    );
    const status = (of: Invite) =>
      rowOf(of).querySelector("[data-slot=status-text]")?.textContent;
    expect([waiting, adminWaiting, expired].map(status)).toEqual([
      "초대 중",
      "초대 중",
      "만료",
    ]);
    // The role stands beside the address only when it is more than a member's.
    const badge = (of: Invite) =>
      rowOf(of).querySelector("[data-slot=badge]")?.textContent;
    expect([waiting, adminWaiting].map(badge)).toEqual([undefined, "어드민"]);
    // On a phone the sender and the expiry are in the line under the address.
    const line = rowOf(waiting).querySelector("[data-slot=table-summary]");
    expect(line?.textContent).toContain("초대 중 · 보낸 사람 Owner · 만료 ");
    expect(within(rowOf(expired)).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: /다시 보내기/ })).toBeNull();
    // The tab is current, and its count leaves the lapsed one out.
    expect(
      screen
        .getByRole("link", { name: "초대 기다리는 초대 2개" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByRole("button", { name: "초대" })).toBeDefined();
  });

  test("확인받고 거두며, 취소하면 아무것도 보내지 않는다", async () => {
    let gone = false;
    const { api } = renderAt("/members/invites", {
      ...routes(() => json(200, { items: gone ? [] : [waiting] })),
      [`DELETE /v1/invites/${waiting.id}`]: () => {
        gone = true;
        return new Response(null, { status: 204 });
      },
    });
    const deletes = () => api.calls.filter((c) => c.method === "DELETE").length;
    const user = await setupUser();
    await user.click(await withdrawOf(waiting));
    const asked = await screen.findByRole("dialog");
    expect(asked.textContent).toContain("보낸 링크로는 더 가입할 수 없습니다");
    await user.click(within(asked).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletes()).toBe(0);

    await user.click(await withdrawOf(waiting));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "거두기",
      }),
    );
    expect(
      await screen.findByText("late@example.com 초대를 거뒀습니다."),
    ).toBeDefined();
    expect(await screen.findByText("기다리는 초대가 없습니다.")).toBeDefined();
    expect(deletes()).toBe(1);
    // The row and the search left with the last invite.
    await waitFor(() =>
      expect(document.activeElement === document.querySelector("main")).toBe(
        true,
      ),
    );
  });

  test("거두는 동안 창은 닫히지 않고, 거절되면 그 까닭이 남고 초대는 그대로다", async () => {
    const answer = Promise.withResolvers<Response>();
    renderAt("/members/invites", {
      ...routes(() => json(200, { items: [waiting] })),
      [`DELETE /v1/invites/${waiting.id}`]: () => answer.promise,
    });
    const user = await setupUser();
    await user.click(await withdrawOf(waiting));
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "거두기" },
    ) as HTMLButtonElement;
    await user.click(confirm);
    try {
      await waitFor(() =>
        expect(confirm.getAttribute("aria-disabled")).toBe("true"),
      );
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog") === null).toBe(false);
    } finally {
      answer.resolve(
        apiError(
          403,
          "FORBIDDEN",
          "This principal does not hold member.manage",
        ),
      );
    }
    await screen.findByText(
      "구성원 관리 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
    expect(await withdrawOf(waiting)).toBeDefined();
  });

  test("이메일과 역할로 거른다", async () => {
    renderAt(
      "/members/invites",
      routes(() => json(200, { items: [waiting, adminWaiting, expired] })),
    );
    const user = await setupUser();
    await withdrawOf(waiting);
    const role = screen.getByRole("combobox", { name: "역할" });
    await user.selectOptions(role, "구성원");
    expect(shown()).toEqual(["late@example.com", "old@example.com"]);
    const box = screen.getByRole("searchbox", { name: "이메일로 찾기" });
    await user.type(box, " LATE");
    expect(shown()).toEqual(["late@example.com"]);
    await user.selectOptions(role, "어드민");
    expect(screen.getByText("검색어에 맞는 초대가 없습니다")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    expect(shown()).toEqual(["boss@example.com"]);
    expect(document.activeElement === box).toBe(true);
  });

  test("목록과 초대 버튼의 읽기가 함께 실패하면 다시 시도 하나로 둘 다 되찾는다", async () => {
    let fail = true;
    const boom = () => apiError(500, "INTERNAL", "boom");
    renderAt("/members/invites", {
      ...routes(() => (fail ? boom() : json(200, { items: [waiting] }))),
      "GET /v1/members": () =>
        fail
          ? boom()
          : json(200, memberPage({ items: [owner], next_cursor: null })),
    });
    const user = await setupUser();
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("button", { name: "초대" })).toBeNull();
    fail = false;
    await user.click(retry);
    await withdrawOf(waiting);
    expect(await screen.findByRole("button", { name: "초대" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("서버가 목록을 거절하면(403) 그 까닭을 말하고 다시 시도는 없다", async () => {
    renderAt(
      "/members/invites",
      routes(() =>
        apiError(
          403,
          "FORBIDDEN",
          "This principal does not hold member.manage",
        ),
      ),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "구성원 관리 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
    );
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("관리 권한이 없으면 초대를 묻지 않는다", async () => {
    const { api } = renderAt("/members/invites", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByText(
      "구성원 초대와 관리는 워크스페이스 어드민이 합니다.",
    );
    expect(api.calls.some((c) => c.path === "/v1/invites")).toBe(false);
  });
});
