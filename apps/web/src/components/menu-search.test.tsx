import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, render, screen, waitFor, within, fireEvent } =
  await appHarness();

const signedIn = { "GET /v1/auth/me": () => json(200, me()) };

const searchRow = () => screen.getByRole("button", { name: "검색" });
const input = () =>
  document.querySelector<HTMLInputElement>(
    '[data-slot="command-search"] [role="combobox"]',
  );
// Each row's label and the quiet words after it, if any.
const found = () =>
  Array.from(
    document.querySelectorAll('[data-slot="command-search-item"] > span'),
  ).map((span) => [
    span.firstChild?.textContent,
    span.querySelector("span")?.textContent ?? null,
  ]);

async function ready() {
  const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
  await waitFor(() =>
    expect(within(nav).getAllByRole("link").length).toBeGreaterThan(0),
  );
  return nav;
}

async function openByRow() {
  const user = await setupUser();
  await user.click(searchRow());
  await waitFor(() => expect(document.activeElement).toBe(input()));
  return user;
}

// Both sides' menus, then the workspace settings by group, then the
// personal settings, each settings page with its group's name.
const OWNER_FOUND = [
  ["수신함", null],
  ["홈", null],
  ["에이전트", null],
  ["세션", null],
  ["사용량·한도", null],
  ["성과", null],
  ["구성원", null],
  ["워크스페이스 설정", null],
  ["일반", "워크스페이스"],
  ["성과 규칙", "워크스페이스"],
  ["로그인", "워크스페이스"],
  ["실행 설정", "워크스페이스"],
  ["조직 관리 키", "워크스페이스"],
  ["관리자 지정 필요", "워크스페이스"],
  ["감사 기록", "워크스페이스"],
  ["앱 연동", "연결·도구"],
  ["모델 프로바이더", "연결·도구"],
  ["MCP 서버", "연결·도구"],
  ["외부 접속 주소", "연결·도구"],
  ["스킬 라이브러리", "연결·도구"],
  ["패키지", "연결·도구"],
  ["언어·테마", "개인 설정"],
  ["연동 계정", "개인 설정"],
  ["로그인 세션", "개인 설정"],
  ["API 키", "개인 설정"],
];

// The keys depend on the platform, read when a key is pressed.
const platform = (name: string) =>
  Object.defineProperty(navigator, "platform", {
    value: name,
    configurable: true,
  });

describe("menu search", () => {
  beforeEach(() => platform("MacIntel"));
  afterEach(() => Reflect.deleteProperty(navigator, "platform"));

  test("the search row sits between the switch and the list, keys shown at its end", async () => {
    renderAt("/", signedIn);
    const nav = await ready();
    const row = searchRow();
    expect(row.getAttribute("data-slot")).toBe("app-nav-item");
    expect(row.getAttribute("aria-haspopup")).toBe("dialog");
    expect(row.previousElementSibling?.getAttribute("data-slot")).toBe(
      "segmented-control",
    );
    expect(row.nextElementSibling).toBe(nav);
    expect(row.querySelector('[data-slot="app-nav-key"]')?.textContent).toMatch(
      /^(⌘K|Ctrl K)$/,
    );
  });

  test("the row opens the dialog with focus in its input, listing every screen the owner has", async () => {
    renderAt("/", signedIn);
    await ready();
    await openByRow();
    expect(input()?.getAttribute("placeholder")).toBe("화면 찾기");
    expect(
      screen.getByRole("dialog", { name: "검색" }).getAttribute("data-slot"),
    ).toBe("command-search");
    expect(
      Array.from(
        document.querySelectorAll('[data-slot="command-search-group"]'),
      ).map((head) => head.textContent),
    ).toEqual(["화면"]);
    expect(found()).toEqual(OWNER_FOUND);
  });

  test("a member finds only the rows the sidebar gives a member", async () => {
    renderAt("/agents", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await ready();
    await openByRow();
    expect(found()).toEqual([
      ["수신함", null],
      ["에이전트", null],
      ["세션", null],
      ["사용량·한도", null],
      ["성과", null],
      ["성과 규칙", "워크스페이스"],
      ["언어·테마", "개인 설정"],
      ["연동 계정", "개인 설정"],
      ["로그인 세션", "개인 설정"],
      ["API 키", "개인 설정"],
    ]);
  });

  test("typing narrows the rows, by a settings group's name as well", async () => {
    renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "연결·도구");
    expect(found().map(([label]) => label)).toEqual([
      "앱 연동",
      "모델 프로바이더",
      "MCP 서버",
      "외부 접속 주소",
      "스킬 라이브러리",
      "패키지",
    ]);
    await user.clear(input() as HTMLInputElement);
    await user.type(input() as HTMLInputElement, "없는 화면");
    expect(found()).toEqual([]);
    expect(
      within(screen.getByRole("dialog", { name: "검색" })).getByText(
        "찾은 것이 없습니다",
        { selector: "p" },
      ),
    ).toBeTruthy();
  });

  test("⌘K opens it from anywhere on a Mac; K alone or with Shift does not", async () => {
    renderAt("/", signedIn);
    await ready();
    fireEvent.keyDown(document.body, { key: "k" });
    fireEvent.keyDown(document.body, {
      key: "K",
      metaKey: true,
      shiftKey: true,
    });
    expect(input()).toBeNull();
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  test("off a Mac, Ctrl+K opens it and ⌘K does not", async () => {
    platform("Win32");
    renderAt("/", signedIn);
    await ready();
    expect(searchRow().textContent).toContain("Ctrl K");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  test("on a Mac, Ctrl+K does not open the menu", async () => {
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
  });

  test("⌘K pressed while composing is ignored", async () => {
    renderAt("/", signedIn);
    await ready();
    const composing = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(composing);
    const legacy = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(legacy);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(composing.defaultPrevented).toBe(false);
    expect(legacy.defaultPrevented).toBe(false);
  });

  test("Esc closes it and hands focus back to the search row", async () => {
    renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(searchRow()));
  });

  test("opened with ⌘K, Esc hands focus back to where it was", async () => {
    renderAt("/", signedIn);
    const nav = await ready();
    const agents = within(nav).getByRole("link", { name: "에이전트" });
    agents.focus();
    fireEvent.keyDown(agents, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
    const user = await setupUser();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(agents));
  });

  test("the arrows and Enter go to the row's address, with focus on its title", async () => {
    const { history } = renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "성과");
    expect(found().map(([label]) => label)).toEqual(["성과", "성과 규칙"]);
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(
        "/settings/workspace/achievement-rules",
      ),
    );
    expect(input()).toBeNull();
    const title = await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  test("choosing the page already shown leaves focus on the page, not lost", async () => {
    const { history } = renderAt("/agents", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "에이전트{Enter}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("main"));
    expect(history.location.pathname).toBe("/agents");
  });

  test("⌘K does nothing while another dialog is open", async () => {
    renderAt("/", signedIn);
    await ready();
    const other = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>다른 창</DialogTitle>
          <DialogDescription>다른 창입니다</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await screen.findByRole("dialog", { name: "다른 창" });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
    other.unmount();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  test("⌘K pressed again while the search is open keeps it open and stays the app's", async () => {
    renderAt("/", signedIn);
    await ready();
    await openByRow();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    expect(stroke.defaultPrevented).toBe(true);
    expect(input()).not.toBeNull();
  });

  test("Alt+⌘K does not open it and is left to the browser", async () => {
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
  });

  test("⌘K is taken from the browser when it opens the menu", async () => {
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    expect(stroke.defaultPrevented).toBe(true);
    await waitFor(() => expect(input()).not.toBeNull());
  });

  test("off a Mac, Ctrl+K is taken from the browser when it opens the menu", async () => {
    platform("Win32");
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    expect(stroke.defaultPrevented).toBe(true);
    await waitFor(() => expect(input()).not.toBeNull());
  });
});
