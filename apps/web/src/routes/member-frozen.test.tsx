import { describe, expect, test } from "bun:test";
import {
  ENDED_ADMISSION_STATES,
  type ListFrozenSessionsResponse,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { ja } from "../i18n/ja.ts";
import { ko } from "../i18n/ko.ts";
import { apiError, json, me, memberPage } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const MATE_ID = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const ENDED_SESSION = crypto.randomUUID();
const PAGE = `/members/${MATE_ID}/frozen`;
const LIST = "GET /v1/workspace/frozen-sessions";
const END = `POST /v1/workspace/sessions/${SESSION}/terminate`;
const CLOSE = `POST /v1/workspace/sessions/${SESSION}/pull-requests/close`;
const PULL = { number: 7, url: "https://github.com/acme/app/pull/7" };

const row = (
  session_id: string,
  extra: Partial<ListFrozenSessionsResponse["items"][number]> = {},
): ListFrozenSessionsResponse["items"][number] => ({
  session_id,
  agent_id: null,
  departed_user_id: MATE_ID,
  status: "idle",
  admission_state: "active",
  revision: 4,
  created_at: "2026-10-02T00:00:00.000Z",
  frozen_at: "2026-10-03T00:00:00.000Z",
  open_pull_requests: [PULL],
  ...extra,
});

const listed = (items: ListFrozenSessionsResponse["items"]) => () =>
  json(200, { items, total: items.length });

const routes = (
  extra: Record<string, () => Response | Promise<Response>> = {},
  who = me(),
) => ({
  "GET /v1/auth/me": () => json(200, who),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [], next_cursor: null })),
  "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
  [LIST]: listed([
    row(SESSION),
    row(ENDED_SESSION, {
      admission_state: "stopped",
      open_pull_requests: [],
    }),
    row(crypto.randomUUID(), { departed_user_id: crypto.randomUUID() }),
  ]),
  ...extra,
});

async function giveReason(
  user: Awaited<ReturnType<typeof setupUser>>,
  confirm: string,
  say: Record<
    | "members.frozen.noRead"
    | "members.frozen.reason"
    | "members.frozen.reasonRequired",
    string
  > = ko,
) {
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain(say["members.frozen.noRead"]);
  await user.click(within(dialog).getByRole("button", { name: confirm }));
  expect(
    within(dialog).getByText(say["members.frozen.reasonRequired"]),
  ).toBeDefined();
  await user.type(
    within(dialog).getByRole("textbox", {
      name: say["members.frozen.reason"],
    }),
    "퇴사",
  );
  await user.click(within(dialog).getByRole("button", { name: confirm }));
  return dialog;
}

describe("a disabled member's frozen sessions", () => {
  test("frozen sessions: metadata only", async () => {
    renderAt(PAGE, routes());
    const table = await screen.findByRole("table", { name: "동결된 세션" });
    // Another member's row is not listed; an ended one offers no ending.
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table.textContent).toContain(SESSION);
    expect(table.textContent).toContain("얼림");
    // Fails on two: a page says once where it is.
    const trail = screen.getByRole("navigation", {
      name: ko["shell.breadcrumb"],
    });
    expect(
      within(trail)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([["멤버", "/members"]]);
    expect(
      within(table).getByRole("link", { name: /^acme\/app #7.*새 탭/ }),
    ).toBeDefined();
    expect(
      within(table).queryByRole("button", {
        name: `${ENDED_SESSION} 세션 끝내기`,
      }),
    ).toBeNull();
  });

  // The owner's end leaves a session stopped; only a recovery closes it.
  test.each(ENDED_ADMISSION_STATES)(
    "a %s session offers the pull request close alone",
    async (admission_state) => {
      renderAt(
        PAGE,
        routes({
          [LIST]: listed([row(ENDED_SESSION, { admission_state })]),
        }),
      );
      const table = await screen.findByRole("table", { name: "동결된 세션" });
      expect(table.textContent).toContain("끝남");
      expect(table.textContent).not.toContain("얼림");
      expect(
        within(table)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual([`${ENDED_SESSION}의 PR 닫기`]);
    },
  );

  test("says rows were cut when the list is full, whatever it counts", async () => {
    const full = Array.from({ length: 200 }, () =>
      row(crypto.randomUUID(), { departed_user_id: crypto.randomUUID() }),
    );
    renderAt(
      PAGE,
      routes({ [LIST]: () => json(200, { items: full, total: 0 }) }),
    );
    expect(await screen.findByText(/200개 안에서만/)).toBeDefined();
  });

  test("ending asks for a reason and sends the session's revision", async () => {
    const { api } = renderAt(
      PAGE,
      routes({ [END]: () => json(202, {}) }),
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: `${SESSION} 세션 끝내기` }),
    );
    await giveReason(user, "세션 끝내기");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      api.calls.find((call) => call.path.endsWith("/terminate"))?.body,
    ).toEqual({ expected_revision: 4, justification: "퇴사" });
  });

  test("the try after a conflict sends the revision read since", async () => {
    let revision = 4;
    const { api } = renderAt(
      PAGE,
      routes({
        [LIST]: () => listed([row(SESSION, { revision })])(),
        [END]: () => {
          revision = 5;
          return apiError(409, "REVISION_CONFLICT", "moved on");
        },
      }),
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: `${SESSION} 세션 끝내기` }),
    );
    const dialog = await giveReason(user, "세션 끝내기");
    const sent = () =>
      api.calls.filter((call) => call.path.endsWith("/terminate"));
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path.endsWith("/frozen-sessions")),
      ).toHaveLength(2),
    );
    await waitFor(async () => {
      await user.click(
        within(dialog).getByRole("button", { name: "세션 끝내기" }),
      );
      expect(sent().at(-1)?.body).toMatchObject({ expected_revision: 5 });
    });
  });

  test.each([
    ["ko", "PR 닫기", "확인"],
    ["en", "Close PRs", "OK"],
    ["ja", "PR をクローズ", "OK"],
  ] as const)(
    "the results replace the notes and the reason, with one plain button (%s)",
    async (locale, close, ok) => {
      const say = { ko, en, ja }[locale];
      for (const states of [
        [],
        ["closed", "closed"],
        ["closed", "open"],
        ["open", "merged"],
      ] as const) {
        const { api } = renderAt(
          PAGE,
          routes({
            [CLOSE]: () =>
              json(200, {
                pull_requests: states.map((state, at) => ({
                  number: 7 + at,
                  state,
                })),
              }),
          }),
          locale,
        );
        const user = await setupUser();
        await user.click(
          await screen.findByRole("button", {
            name: say["members.frozen.closeFor"].replace("{id}", SESSION),
          }),
        );
        const dialog = await giveReason(user, close, say);
        const button = await within(dialog).findByRole("button", { name: ok });
        expect(within(dialog).getAllByRole("button")).toHaveLength(1);
        expect(dialog.getAttribute("data-tone")).toBe("default");
        expect(within(dialog).queryByRole("textbox") === null).toBe(true);
        const text = dialog.textContent;
        expect(text).not.toContain(say["members.frozen.noRead"]);
        expect(text).not.toContain(say["members.frozen.closeOnly"]);
        for (const [at, state] of states.entries()) {
          expect(text).toContain(
            `#${7 + at} ${say[`members.frozen.result.${state}`]}`,
          );
        }
        expect(text.includes(say["members.frozen.result.none"])).toBe(
          states.length === 0,
        );
        await user.click(button);
        expect(screen.queryByRole("alertdialog") === null).toBe(true);
        expect(
          api.calls.filter((call) => call.path.endsWith("/close")),
        ).toHaveLength(1);
        cleanup();
      }
    },
  );

  test("during an emergency stop each one left open links to GitHub, and the dialog only closes", async () => {
    const urls = ["app", "docs"].map(
      (repository) => `https://github.com/acme/${repository}/pull/7`,
    );
    const { api } = renderAt(
      PAGE,
      routes({
        [CLOSE]: () =>
          json(200, {
            pull_requests: [
              ...urls.map((url) => ({
                number: 7,
                url,
                state: "open",
                emergency_stopped: true,
              })),
              { number: 8, url: `${urls[0]}8`, state: "merged" },
            ],
          }),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: `${SESSION}의 PR 닫기` }),
    );
    const dialog = await giveReason(user, "PR 닫기");
    expect(
      await within(dialog).findByText(
        "긴급 정지 중이라 여기서는 PR을 닫을 수 없습니다. GitHub에서 직접 닫을 수 있습니다.",
      ),
    ).toBeDefined();
    expect(
      within(dialog)
        .getAllByRole("link", { name: /^GitHub에서 열기/ })
        .map((link) => link.getAttribute("href")),
    ).toEqual(urls);
    expect(dialog.textContent).not.toContain("종료된 세션입니다");
    expect(within(dialog).getAllByRole("button")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "확인" }));
    expect(screen.queryByRole("alertdialog") === null).toBe(true);
    expect(
      api.calls.filter((call) => call.path.endsWith("/close")),
    ).toHaveLength(1);
  });

  const PULLS = ["app/pull/7", "docs/pull/7", "app/pull/8", "app/pull/9"].map(
    (path) => ({
      number: Number(path.split("/").at(-1)),
      url: `https://github.com/acme/${path}`,
    }),
  );
  const openClose = async (
    answers: Array<() => Response | Promise<Response>>,
    locale: "ko" | "en" | "ja" = "ko",
  ) => {
    const say = { ko, en, ja }[locale];
    const { api } = renderAt(
      PAGE,
      routes({
        [CLOSE]: () => answers.shift()?.() ?? apiError(500, "INTERNAL", "over"),
      }),
      locale,
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: say["members.frozen.closeFor"].replace("{id}", SESSION),
      }),
    );
    const dialog = await giveReason(user, say["members.frozen.close"], say);
    const names = () =>
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.textContent);
    await waitFor(() => expect(names()).toContain(say["members.frozen.done"]));
    return {
      user,
      dialog,
      names,
      sent: () =>
        api.calls
          .filter((call) => call.path.endsWith("/close"))
          .map((call) => call.body),
      links: () =>
        within(dialog)
          .queryAllByRole("link")
          .map((link) => link.getAttribute("href")),
    };
  };
  const answer = (...pulls: object[]) => json(200, { pull_requests: pulls });
  const [first, second, third, fourth] = PULLS;

  test("another try sends the same reason and only the ones that may close now, once, and answers in the same dialog", async () => {
    const waiting = Promise.withResolvers<Response>();
    const { user, dialog, names, sent, links } = await openClose([
      () =>
        answer(
          { ...first, state: "open", retryable: true },
          { ...second, state: "open", retryable: false },
          { ...third, state: "closed" },
          { ...fourth, state: "open", retryable: true },
        ),
      () => waiting.promise,
      () => answer({ ...first, state: "closed" }),
    ]);
    expect(names()).toEqual(["확인", "다시 시도"]);
    expect(dialog.getAttribute("data-tone")).toBe("danger");
    expect(links()).toEqual([second?.url ?? null]);
    const again = () =>
      within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "다시 시도",
      });
    await user.dblClick(again());
    expect(sent()).toEqual([
      { justification: "퇴사" },
      { justification: "퇴사", urls: [first?.url, fourth?.url] },
    ]);
    // The results stay while it runs, and nothing else can be pressed.
    expect(again().getAttribute("aria-disabled")).toBe("true");
    expect(dialog.textContent).toContain("#8 닫힘");
    waiting.resolve(
      answer(
        { ...fourth, state: "closed" },
        { ...first, state: "open", retryable: true },
      ),
    );
    await waitFor(() => expect(dialog.textContent).toContain("#9 닫힘"));
    expect(names()).toEqual(["확인", "다시 시도"]);
    await user.click(again());
    await waitFor(() => expect(names()).toEqual(["확인"]));
    expect(sent()[2]).toEqual({ justification: "퇴사", urls: [first?.url] });
    expect(dialog.textContent).toContain("#7 닫힘#7 닫지 못함 GitHub에서 열기");
    expect(links()).toEqual([second?.url ?? null]);
    await user.click(within(dialog).getByRole("button", { name: "확인" }));
    expect(screen.queryByRole("alertdialog") === null).toBe(true);
  });

  test.each([
    ["en", ["OK", "Try again"]],
    ["ja", ["OK", "再試行"]],
  ] as const)("another try is offered in %s", async (locale, both) => {
    const { names } = await openClose(
      [() => answer({ ...first, state: "open", retryable: true })],
      locale,
    );
    expect(names()).toEqual([...both]);
  });

  test("one button alone when none may close by asking again; GitHub is linked only where the server says so", async () => {
    for (const [pull, link] of [
      [{ ...first, state: "open", retryable: false }, true],
      // No longer frozen, and a server older than the fields.
      [{ ...first, state: "open" }, false],
      [{ number: 7, state: "open" }, false],
      [{ ...first, state: "closed" }, false],
    ] as const) {
      const { names, links } = await openClose([() => answer(pull)]);
      expect([pull, names(), links()]).toEqual([
        pull,
        ["확인"],
        link ? [first?.url ?? null] : [],
      ]);
      cleanup();
    }
  });

  test.each([
    [
      "ko",
      "확인",
      "PR을 닫는 동안 얼린 세션이 풀려서 나머지 PR은 닫지 않았습니다.",
    ],
    [
      "en",
      "OK",
      "The frozen session was released while its PRs were being closed, so the rest were not closed.",
    ],
    [
      "ja",
      "OK",
      "PR をクローズしている間にセッションの凍結が解除されたため、残りの PR はクローズしていません。",
    ],
  ] as const)(
    "a session released on the way is said once, read out with the results, and leaves one button (%s)",
    async (locale, ok, words) => {
      const { user, dialog, names, sent } = await openClose(
        [
          () =>
            answer(
              { ...first, state: "closed" },
              { ...second, state: "open", retryable: true },
              { ...third, state: "open" },
              { ...fourth, state: "open" },
            ),
        ],
        locale,
      );
      const line = within(dialog).getByText(words);
      expect(line.closest('[aria-live="polite"]')?.textContent).toContain("#9");
      expect(names()).toEqual([ok]);
      expect(within(dialog).queryByRole("textbox") === null).toBe(true);
      await user.click(within(dialog).getByRole("button", { name: ok }));
      expect(screen.queryByRole("alertdialog") === null).toBe(true);
      expect(sent()).toHaveLength(1);
    },
  );

  test("no release is spoken of when none was", async () => {
    for (const pull of [
      { ...first, state: "closed" },
      { ...first, state: "open", retryable: false },
      { ...first, state: "open", retryable: true },
      // From a server older than the fields.
      { number: 7, state: "open" },
    ]) {
      const { dialog } = await openClose([() => answer(pull)]);
      expect(dialog.textContent).not.toContain(ko["members.frozen.released"]);
      cleanup();
    }
  });

  test("an emergency stop leaves one button, whatever else may close", async () => {
    const { names, links } = await openClose([
      () =>
        answer(
          { ...first, state: "open", retryable: true },
          {
            ...third,
            state: "open",
            retryable: false,
            emergency_stopped: true,
          },
        ),
    ]);
    expect(names()).toEqual(["확인"]);
    expect(links()).toEqual([first?.url ?? null, third?.url ?? null]);
  });

  test("another try refused as a whole keeps the results, and is offered again only when it may pass", async () => {
    for (const [refusal, left] of [
      [apiError(503, "BACKEND_UNAVAILABLE", "down"), ["확인", "다시 시도"]],
      [apiError(429, "RATE_LIMITED", "wait", true), ["확인", "다시 시도"]],
      [apiError(404, "NOT_FOUND", "gone"), ["확인"]],
    ] as const) {
      const { user, dialog, names } = await openClose([
        () => answer({ ...first, state: "open", retryable: true }),
        () => refusal,
      ]);
      await user.click(
        within(dialog).getByRole("button", { name: "다시 시도" }),
      );
      expect(await screen.findByRole("alert")).toBeDefined();
      expect(names()).toEqual([...left]);
      expect(dialog.textContent).toContain("#7 닫지 못함");
      cleanup();
    }
  });

  test("an empty list says so", async () => {
    renderAt(PAGE, routes({ [LIST]: listed([]) }));
    expect(await screen.findByText("얼린 세션이 없습니다.")).toBeDefined();
  });

  test("only the primary owner is offered the audit view", async () => {
    renderAt(PAGE, routes());
    await screen.findByRole("table", { name: "동결된 세션" });
    expect(screen.queryByRole("link", { name: "감사 보기로 읽기" })).toBeNull();
  });

  test("the primary owner is offered the audit view", async () => {
    const who = me();
    renderAt(
      PAGE,
      routes({}, {
        ...who,
        user: { ...who.user, primary_owner: true },
      } as never),
      "ko",
      "warn",
    );
    expect(
      await screen.findByRole("link", { name: "감사 보기로 읽기" }),
    ).toBeDefined();
  });

  test("a failed list offers another read", async () => {
    renderAt(PAGE, routes({ [LIST]: () => apiError(500, "INTERNAL", "boom") }));
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
  });
});
