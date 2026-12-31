import { afterEach, describe, expect, test } from "bun:test";
import type {
  MaskingRepository,
  MaskingRule,
  MaskingRulePreview,
} from "@werft-ai/contracts";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";
import type { ComponentProps } from "react";
import type { Routes } from "../test-support/render-app.tsx";
import type { OpenRule } from "./masking-rules-data.ts";

const { cleanup, render, screen, waitFor, within } = await setupDom();
// After the DOM: the route modules pull in the UI.
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { createApiClient } = await import("@werft-ai/client");
const { QueryScopeProvider, WerftProvider } = await import("@werft-ai/react");
const { useState } = await import("react");
const { ToastProvider } = await import("../components/toast.tsx");
const { I18nProvider } = await import("../i18n/i18n.tsx");
const { apiError, fakeApi, json, me } = await import(
  "../test-support/fake-api.ts"
);
const { MaskingRules } = await import("./masking-rules.tsx");
const { regexLike } = await import("./masking-rules-data.ts");

afterEach(cleanup);

const LIST = "/v1/workspace/masking-rules";
const PREVIEW = `POST ${LIST}/preview`;

const rule = (name: string, over: Partial<MaskingRule> = {}): MaskingRule => ({
  id: crypto.randomUUID(),
  name,
  regex: "HB[0-9]{5}",
  blocks_push: false,
  revision: 3,
  overridden: false,
  updated_by: null,
  updated_at: "2026-12-27T03:00:00.000Z",
  ...over,
});
const company = (over: Partial<MaskingRepository> = {}): MaskingRepository => ({
  full_name: "hanbit/werft",
  branch: "main",
  state: "ok",
  commit: "a".repeat(40),
  applied_at: "2026-12-27T03:00:00.000Z",
  checked_at: "2026-12-27T03:00:00.000Z",
  issues: [],
  rules: [{ name: "고객 번호", regex: "CUST-[0-9]{6}", blocks_push: false }],
  ...over,
});
const found = (over: Partial<MaskingRulePreview> = {}): MaskingRulePreview => ({
  covers_example: null,
  texts: 40,
  matched: 0,
  too_wide: false,
  since: "2026-12-21T03:00:00.000Z",
  complete: true,
  hits: [],
  ...over,
});

function show(routes: Routes, opened: OpenRule = null) {
  const api = fakeApi({
    "GET /v1/auth/me": () => json(200, me()),
    [PREVIEW]: () => json(200, found()),
    ...routes,
  });
  const client = createApiClient({
    baseUrl: "https://console.test",
    fetch: api.fetch,
  });
  function Screen() {
    const [open, setOpen] = useState<OpenRule>(opened);
    const [RuleLink] = useState(
      () =>
        ({
          rule: to,
          children,
          ...props
        }: ComponentProps<"a"> & { readonly rule: OpenRule }) => (
          <a
            {...props}
            href={`#${to ?? ""}`}
            onClick={(event) => {
              event.preventDefault();
              setOpen(to);
            }}
          >
            {children}
          </a>
        ),
    );
    return (
      <MaskingRules
        open={open}
        RuleLink={RuleLink}
        onLeave={() => setOpen(null)}
      />
    );
  }
  render(
    <I18nProvider locale="ko">
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider client={client} locale="ko" renderLink={() => null}>
          <QueryScopeProvider scope={{ actor: "user:u-1", workspace: "w-1" }}>
            <ToastProvider dismissLabel="알림 닫기">
              <Screen />
            </ToastProvider>
          </QueryScopeProvider>
        </WerftProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
  return api;
}

const listing =
  (items: MaskingRule[], repository: MaskingRepository | null = null) =>
  () =>
    json(200, { revision: 7, items, repository });

const group = async (name: string) =>
  within(await screen.findByRole("region", { name: new RegExp(name) }));
const rowsOf = async (name: string) =>
  (await group(name)).getAllByRole("listitem").map((row) => row.textContent);
const field = (name: string) => screen.findByLabelText(name);
const button = (name: string) => screen.findByRole("button", { name });

describe("the masking rules in the order they win", () => {
  test("the company's file is first, and a rule of its name says the file's is used", async () => {
    show({
      [`GET ${LIST}`]: listing(
        [rule("고객 번호", { overridden: true }), rule("사번")],
        company(),
      ),
    });
    expect(await rowsOf("hanbit/werft")).toEqual(["고객 번호CUST-[0-9]{6}"]);
    expect(await rowsOf("직접 추가한 규칙")).toEqual([
      "고객 번호같은 이름 · hanbit/werft 우선",
      "사번HB[0-9]{5}",
    ]);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual([
      expect.stringContaining("hanbit/werft"),
      "직접 추가한 규칙",
      "항상 가림",
    ]);
    expect(screen.queryByRole("searchbox")).toBeNull();
    const link = (await group("hanbit/werft")).getByRole("link");
    expect(link.getAttribute("href")).toBe(
      "https://github.com/hanbit/werft/blob/main/.werft/masking.toml",
    );
  });

  test("with nothing added, only the way to add one and what is always masked", async () => {
    show({
      [`GET ${LIST}`]: listing([], company({ state: "absent", rules: [] })),
    });
    await screen.findByRole("link", { name: "규칙 추가" });
    expect(screen.queryByText("hanbit/werft")).toBeNull();
    await screen.findByText("흔한 키와 토큰");
  });

  for (const [commit, words] of [
    ["a".repeat(40), "파일 오류 · 이전 규칙 적용 중"],
    [null, "파일 오류 · 적용한 규칙 없음"],
  ] as const)
    test(`a file that cannot be used, with ${commit === null ? "none" : "earlier rules"} in use, says so and why`, async () => {
      show({
        [`GET ${LIST}`]: listing(
          [],
          company({
            state: "invalid",
            commit,
            applied_at: commit === null ? null : "2026-12-27T03:00:00.000Z",
            rules: commit === null ? [] : company().rules,
            issues: [
              { line: 15, message: "duplicate name" },
              { line: null, message: "too large" },
            ],
          }),
        ),
      });
      const file = await group("hanbit/werft");
      file.getByText(words);
      expect(file.getAllByRole("term").map((term) => term.textContent)).toEqual(
        ["15번째 줄", "파일 전체"],
      );
      file.getByText("duplicate name");
      expect(file.queryByRole("button")).toBeNull();
    });

  test("more than ten are turned ten at a time and searched by name and pattern", async () => {
    const many = Array.from({ length: 23 }, (_, at) =>
      rule(`규칙 ${String(at + 1).padStart(2, "0")}`, { regex: `R${at + 1}X` }),
    );
    show({ [`GET ${LIST}`]: listing(many, company()) });
    const user = await setupUser();
    const mine = await group("직접 추가한 규칙");
    expect(mine.getByRole("status").textContent).toBe("1–10 / 23");
    await user.click(mine.getByRole("button", { name: "다음 규칙" }));
    await user.click(mine.getByRole("button", { name: "다음 규칙" }));
    expect(mine.getByRole("status").textContent).toBe("21–23 / 23");
    expect(await rowsOf("직접 추가한 규칙")).toHaveLength(3);
    // At the end the button stays, for the keyboard, and does nothing.
    await user.click(mine.getByRole("button", { name: "다음 규칙" }));
    expect(mine.getByRole("status").textContent).toBe("21–23 / 23");

    const search = screen.getByRole("searchbox");
    await user.type(search, "r7x");
    expect(await rowsOf("직접 추가한 규칙")).toEqual(["규칙 07R7X"]);
    expect(screen.queryByText("hanbit/werft")).toBeNull();
    await user.type(search, "z");
    await screen.findByText("찾는 규칙이 없습니다");
  });
});

describe("a repository that can't be seen", () => {
  const REPOSITORY = "DELETE /v1/workspace/masking-repository";
  const unseen = (names: string[]) =>
    company({
      state: "unreachable",
      rules: names.map((name) => ({ name, regex: "A", blocks_push: true })),
    });
  /** Opens the question; the window takes no press for its first moments. */
  async function ask(count: number) {
    const user = await setupUser();
    const file = await group("hanbit/werft");
    file.getByText("저장소를 볼 수 없음 · 이전 규칙 적용 중");
    file.getByText("GitHub 앱이 hanbit/werft 저장소를 볼 수 있게 해 주세요");
    expect(file.queryByRole("link")).toBeNull();
    await user.click(
      file.getByRole("button", { name: `규칙 ${count}개 삭제` }),
    );
    const dialog = within(
      await screen.findByRole("dialog", {
        name: `hanbit/werft의 규칙 ${count}개를 삭제할까요?`,
      }),
    );
    await new Promise((done) => setTimeout(done, 350));
    return {
      dialog,
      confirm: () => user.click(dialog.getByRole("button", { name: "삭제" })),
    };
  }

  test("says which rules stop and which added ones return, and deletes at the revision shown", async () => {
    const names = ["하나", "둘", "셋", "넷", "다섯", "여섯", "일곱"];
    const added = [rule("둘", { overridden: true }), rule("사번")];
    let answer = listing(added, unseen(names));
    const api = show({
      [`GET ${LIST}`]: () => answer(),
      [REPOSITORY]: () => {
        answer = listing([rule("둘"), rule("사번")]);
        return json(200, { names, receipt_id: crypto.randomUUID() });
      },
    });
    const { dialog, confirm } = await ask(7);
    dialog.getByText(
      "다음 글부터 이 규칙으로 가리지 않습니다: 하나, 둘, 셋, 넷, 다섯 외 2개",
    );
    dialog.getByText("직접 추가한 같은 이름의 규칙을 다시 씁니다: 둘");
    dialog.getByText(
      "저장소를 다시 볼 수 있게 되면 그 파일의 규칙을 다시 씁니다.",
    );
    await confirm();
    await waitFor(() => expect(screen.queryByText("hanbit/werft")).toBeNull());
    expect(await rowsOf("직접 추가한 규칙")).toEqual([
      "둘HB[0-9]{5}",
      "사번HB[0-9]{5}",
    ]);
    expect(
      api.calls
        .find(({ method }) => method === "DELETE")
        ?.headers.get("If-Match"),
    ).toBe("7");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("규칙 추가"),
    );
  });

  test("no added rule of the same name is not mentioned", async () => {
    show({ [`GET ${LIST}`]: listing([rule("사번")], unseen(["하나"])) });
    const { dialog } = await ask(1);
    expect(dialog.queryByText(/직접 추가한 같은 이름/)).toBeNull();
  });

  for (const [why, status, code, reason_code, words] of [
    [
      "seen again",
      409,
      "REVISION_CONFLICT",
      "masking_repository_visible",
      "저장소를 다시 볼 수 있어 삭제하지 않았습니다",
    ],
    [
      "not known to be seen",
      503,
      "BACKEND_UNAVAILABLE",
      "github_unreachable",
      "GitHub에서 저장소를 확인하지 못해 삭제하지 않았습니다. 잠시 뒤 다시 해 주세요.",
    ],
    [
      "of other rules by then",
      412,
      "VERSION_MISMATCH",
      undefined,
      "그 사이 규칙이 바뀌어 삭제하지 않았습니다. 다시 확인해 주세요.",
    ],
  ] as const)
    test(`one ${why} is left, and the list read again`, async () => {
      const api = show({
        [`GET ${LIST}`]: listing([], unseen(["하나"])),
        [REPOSITORY]: () =>
          apiError(status, code, "server words", false, { reason_code }),
      });
      const { confirm } = await ask(1);
      await confirm();
      await screen.findByText(words);
      await waitFor(() =>
        expect(
          api.calls.filter(({ path }) => path === LIST).length,
        ).toBeGreaterThan(1),
      );
    });

  test("with no rules of it in use, it is not listed", async () => {
    show({
      [`GET ${LIST}`]: listing(
        [],
        company({ state: "unreachable", commit: null, rules: [] }),
      ),
    });
    await screen.findByText("항상 가림");
    expect(screen.queryByText("hanbit/werft")).toBeNull();
  });
});

describe("a rule's form", () => {
  test("the pattern follows the example until it is written, and the week shows what it masks", async () => {
    const api = show(
      {
        [`GET ${LIST}`]: listing([]),
        [PREVIEW]: () =>
          json(
            200,
            found({
              covers_example: true,
              matched: 12,
              too_wide: true,
              hits: [
                {
                  parts: [
                    { text: "송장 ", masked: false },
                    { text: "KR-88120345", masked: true },
                  ],
                },
              ],
            }),
          ),
      },
      "add",
    );
    const user = await setupUser();
    const pattern = (await field("정규식")) as HTMLInputElement;
    await user.type(await field("예시 값"), "KR-88120345");
    expect(pattern.value).toBe("KR-[0-9]{8}");
    await screen.findByText("12개에 걸립니다");
    await screen.findByText("너무 넓을 수 있음");
    expect(document.querySelector("mark")?.textContent).toBe("KR-88120345");
    expect(api.calls.filter(({ path }) => path.endsWith("/preview"))).toEqual([
      expect.objectContaining({
        body: {
          regex: "KR-[0-9]{8}",
          blocks_push: false,
          example: "KR-88120345",
        },
      }),
    ]);
    await user.type(pattern, "x");
    await user.type(await field("예시 값"), "9");
    expect(pattern.value).toBe("KR-[0-9]{8}x");
  });

  test("a new rule is saved as typed, and the list is shown again", async () => {
    const saved = rule("송장 번호", {
      regex: "KR-[0-9]{8}",
      blocks_push: true,
    });
    let items: MaskingRule[] = [];
    const api = show(
      {
        [`GET ${LIST}`]: () => listing(items)(),
        [`POST ${LIST}`]: () => {
          items = [saved];
          return json(201, { rule: saved, receipt_id: crypto.randomUUID() });
        },
      },
      "add",
    );
    const user = await setupUser();
    await user.type(await field("이름"), " 송장 번호 ");
    await user.type(await field("예시 값"), "KR-88120345");
    await user.click(await screen.findByRole("switch"));
    await user.click(await button("저장"));
    await waitFor(async () =>
      expect(await rowsOf("직접 추가한 규칙")).toEqual([
        "송장 번호KR-[0-9]{8}",
      ]),
    );
    expect(
      api.calls.find(({ method, path }) => method === "POST" && path === LIST)
        ?.body,
    ).toEqual({ name: "송장 번호", regex: "KR-[0-9]{8}", blocks_push: true });
  });

  test("a missing name, a taken one and a missing pattern are told before anything is sent", async () => {
    const api = show({ [`GET ${LIST}`]: listing([rule("사번")]) }, "add");
    const user = await setupUser();
    const name = await field("이름");
    // Its line stays for the control's description, hidden under the note.
    const told = (text: string) =>
      screen.findByText(text, { ignore: "[hidden]" });
    await user.click(await button("저장"));
    await told("이름을 써 주세요");
    expect(document.activeElement).toBe(name);
    await user.type(name, "사번");
    await user.click(await button("저장"));
    await told("같은 이름이 있습니다");
    await user.type(name, "2");
    await user.click(await button("저장"));
    await told("예시 값이나 정규식을 써 주세요");
    expect(document.activeElement).toBe(await field("정규식"));
    expect(api.calls.some(({ method }) => method === "POST")).toBe(false);
  });

  test("an example the pattern does not cover, and what the filter says of a pattern, stand by their fields", async () => {
    let refuses = false;
    show(
      {
        [`GET ${LIST}`]: listing([]),
        [PREVIEW]: () =>
          refuses
            ? apiError(400, "BAD_REQUEST", "server words", false, {
                reason_code: "regex_invalid",
                issues: ["unclosed group"],
              })
            : json(200, found({ covers_example: false })),
      },
      "add",
    );
    const user = await setupUser();
    await user.type(await field("예시 값"), "AB1");
    await screen.findByText("이 값을 다 가리지 못합니다");
    refuses = true;
    await user.type(await field("정규식"), "(");
    await screen.findByText("unclosed group");
    expect((await field("정규식")).getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText("지난 7일의 글")).toBeNull();
  });

  test("a week not wholly searched, or not at all, is said", async () => {
    let fails = false;
    show(
      {
        [`GET ${LIST}`]: listing([]),
        [PREVIEW]: () =>
          fails
            ? apiError(500, "INTERNAL_ERROR", "server words")
            : json(200, found({ complete: false })),
      },
      "add",
    );
    const user = await setupUser();
    await user.type(await field("정규식"), "A");
    await screen.findByText(/뒤의 글만 찾아봤습니다/);
    fails = true;
    await user.type(await field("정규식"), "B");
    await screen.findByText("지난 글에서 찾아보지 못했습니다.");
  });

  test("a saved rule's own pattern is not tried again", async () => {
    const held = rule("사번");
    const api = show({ [`GET ${LIST}`]: listing([held]) }, held.id);
    const user = await setupUser();
    await user.type(await field("예시 값"), "HB12345");
    await new Promise((done) => setTimeout(done, 500));
    expect(((await field("정규식")) as HTMLInputElement).value).toBe(
      held.regex,
    );
    expect(screen.queryByText("지난 7일의 글")).toBeNull();
    expect(api.calls.some(({ path }) => path.endsWith("/preview"))).toBe(false);
  });

  test("a rule changed meanwhile says by whom and what, and only the next save replaces it", async () => {
    const held = rule("사번");
    const theirs = {
      ...held,
      regex: "HB[0-9]{6}",
      revision: 4,
      updated_by: { user_id: crypto.randomUUID(), display_name: "정서윤" },
    };
    let now = held;
    const api = show(
      {
        [`GET ${LIST}`]: () => listing([now])(),
        [`PUT ${LIST}/${held.id}`]: (request) => {
          if (request.headers.get("If-Match") !== String(now.revision))
            return apiError(412, "VERSION_MISMATCH", "server words");
          return json(200, { rule: now, receipt_id: crypto.randomUUID() });
        },
      },
      held.id,
    );
    const user = await setupUser();
    const name = (await field("이름")) as HTMLInputElement;
    await user.type(name, "들");
    now = theirs;
    await user.click(await button("저장"));
    const note = await screen.findByText(
      "그 사이 정서윤님이 이 규칙을 바꿨습니다.",
    );
    const alert = within(note.closest("[role=alert]") as HTMLElement);
    expect(alert.getAllByRole("term").map((one) => one.textContent)).toEqual([
      "정규식",
    ]);
    alert.getByText("HB[0-9]{6}");
    expect(name.value).toBe("사번들");
    await user.click(await button("저장"));
    await screen.findByText("항상 가림");
    expect(
      api.calls
        .filter(({ method }) => method === "PUT")
        .map(({ headers }) => headers.get("If-Match")),
    ).toEqual(["3", "4"]);
  });

  test("a rule deleted meanwhile is said, and a save adds it anew", async () => {
    const held = rule("사번");
    let items = [held];
    const api = show(
      {
        [`GET ${LIST}`]: () => listing(items)(),
        [`PUT ${LIST}/${held.id}`]: () =>
          apiError(404, "NOT_FOUND", "server words"),
        [`POST ${LIST}`]: () =>
          json(201, { rule: held, receipt_id: crypto.randomUUID() }),
      },
      held.id,
    );
    const user = await setupUser();
    await field("이름");
    items = [];
    await user.click(await button("저장"));
    await screen.findByText(/그 사이 이 규칙이 삭제됐습니다/);
    expect(screen.queryByRole("button", { name: "삭제" })).toBeNull();
    await user.click(await button("저장"));
    await waitFor(() =>
      expect(
        api.calls.some(
          ({ method, path }) => method === "POST" && path === LIST,
        ),
      ).toBe(true),
    );
  });

  test("a delete says what is shown from then on, and is held to the revision read", async () => {
    const held = rule("사번");
    const api = show(
      {
        [`GET ${LIST}`]: listing([held]),
        [`DELETE ${LIST}/${held.id}`]: () =>
          json(200, {
            id: held.id,
            deleted: true,
            receipt_id: crypto.randomUUID(),
          }),
      },
      held.id,
    );
    const user = await setupUser();
    await user.click(await button("삭제"));
    const dialog = within(
      await screen.findByRole("dialog", { name: "‘사번’ 규칙을 삭제할까요?" }),
    );
    dialog.getByText("다음 글부터 이 값이 그대로 보입니다.");
    // The window takes no press for its first moments.
    await new Promise((done) => setTimeout(done, 350));
    await user.click(dialog.getByRole("button", { name: "삭제" }));
    await screen.findByText("항상 가림");
    expect(
      api.calls
        .find(({ method }) => method === "DELETE")
        ?.headers.get("If-Match"),
    ).toBe("3");
  });

  test("a link to a rule that is gone says so", async () => {
    show({ [`GET ${LIST}`]: listing([]) }, crypto.randomUUID());
    await screen.findByText("이 규칙은 없습니다. 삭제됐을 수 있습니다.");
  });
});

test("a pattern guessed from an example", () => {
  const random = crypto.randomUUID().replaceAll("-", "");
  for (const [example, regex] of [
    ["", ""],
    [" KR-88120345 ", "KR-[0-9]{8}"],
    ["HB2", "HB[0-9]"],
    ["a.b+c", "a\\.b\\+c"],
    ["123456789012", "[0-9]{12}"],
    [`dep_${random}`, "dep_[0-9a-z]{32}"],
    [`dep_${random}${random.toUpperCase()}`, "dep_[0-9A-Za-z]{64}"],
  ] as const)
    expect(regexLike(example)).toBe(regex);
});
