import { afterEach, describe, expect, test } from "bun:test";
import { resizeViewport, setupUser } from "@werft-ai/ui/test-support/dom";
import { EMPTY_ACCOUNT, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const WIDTH = window.innerWidth;
afterEach(() => resizeViewport(WIDTH));

const open = (path: string) =>
  renderAt(path, {
    ...EMPTY_ACCOUNT,
    "GET /v1/auth/me": () => json(200, memberMe()),
  });
const title = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
/** The sections on show, of all the page has. */
const seen = () =>
  ["preferences", "linked-accounts", "login-sessions", "api-keys"].filter(
    (id) => document.getElementById(id)?.closest("[hidden]") === null,
  );
const menuRows = () => [
  ...document.querySelectorAll<HTMLElement>("nav a[data-slot=app-nav-item]"),
];
const current = () =>
  menuRows()
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

describe("a page kept in parts", () => {
  test("its own address opens the first part; the menu leads to the others, and what was open stays mounted", async () => {
    const { history } = open("/account");
    await title("내 정보");
    expect(seen()).toEqual(["preferences"]);
    expect(current()).toEqual(["내 정보"]);
    const before = document.getElementById("preferences");

    const user = await setupUser();
    const keys = menuRows().find((row) => row.textContent === "API 키");
    await user.click(keys as HTMLElement);
    await title("API 키");
    expect(history.location.href).toBe("/account#api-keys");
    expect(seen()).toEqual(["api-keys"]);
    expect(current()).toEqual(["API 키"]);
    expect(document.getElementById("preferences") === before).toBe(true);
  });

  test("the address of a section opens the part that holds it", async () => {
    open("/account#login-sessions");
    await title("로그인");
    expect(seen()).toEqual(["linked-accounts", "login-sessions"]);
    expect(current()).toEqual(["로그인"]);
  });

  test("the address of one setting's row opens the part it stands in", async () => {
    renderAt("/settings/workspace/limits#pending_request_ttl_sec", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    await title("시간과 비용");
  });

  test("on a phone its own address is the list of the parts, and back leads to it", async () => {
    await resizeViewport(390);
    const { history } = open("/account");
    await title("내 계정");
    expect(seen()).toEqual([]);
    const user = await setupUser();
    const main = within(screen.getByRole("main"));
    await user.click(main.getByRole("link", { name: /^로그인/ }));
    await title("로그인");
    expect(seen()).toEqual(["linked-accounts", "login-sessions"]);

    const back = document.querySelector<HTMLElement>(
      "header a[href='/account']",
    );
    await user.click(back as HTMLElement);
    await title("내 계정");
    expect(history.location.href).toBe("/account");
  });

  test("folded, the menu opens the parts beside the row's icon", async () => {
    const { history } = renderAt("/settings/workspace/limits", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    await title("시간과 비용");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "사이드바 접기" }));
    await user.click(screen.getByRole("button", { name: "세션 규칙" }));
    const parts = within(
      await screen.findByRole("dialog", { name: "세션 규칙" }),
    );
    expect(parts.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "시간과 비용",
      "보관과 삭제",
      "격리와 프로그램",
      "고급",
    ]);
    await user.click(parts.getByRole("link", { name: "보관과 삭제" }));
    await title("보관과 삭제");
    expect(history.location.href).toBe("/settings/workspace/limits#keep");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });
});
