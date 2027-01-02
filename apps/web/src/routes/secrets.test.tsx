import { describe, expect, test } from "bun:test";
import {
  reasonOf,
  refusalNote,
  setupUser,
  whyNot,
} from "@werft-ai/ui/test-support/dom";
import { AGENT_ID } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import {
  older,
  requestLine,
  shared,
  WORKSPACE_LIST,
  WORKSPACE_LOG,
} from "../test-support/fake-secrets.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/secrets";
const ID = crypto.randomUUID();
// Typed in and never to be seen again, so nothing else may look like it.
const typed = `mark-${crypto.randomUUID()}`;

type List = readonly ReturnType<typeof shared>[];
const routes = (connections: List, destinations: readonly unknown[] = []) => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${WORKSPACE_LIST}`]: () => json(200, { connections }),
  "GET /v1/workspace/egress-destinations": () =>
    json(200, { items: destinations }),
});
const SEVEN = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
/** As the list tells of one that goes with every request. */
const EVERY = { methods: null, follows_allowed: false };
/** What the dialog tells it read, of each choice. */
const READS = {
  methods: ["GET", "HEAD", "OPTIONS"],
  path_patterns: [] as string[],
  follows_allowed: true,
};
const ALL = { ...EVERY, path_patterns: [] };
const allowed = (host: string) => ({
  id: crypto.randomUUID(),
  agent_id: null,
  host,
  port: 443,
  network: "public",
  created_by: null,
  created_at: "2026-12-01T09:00:00.000Z",
});

async function rows() {
  const table = await screen.findByRole("table", { name: "비밀 값" });
  return within(table).getAllByRole("row").slice(1);
}

async function openAdd() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "비밀 값 추가" }));
  const dialog = await screen.findByRole("dialog", { name: "비밀 값 추가" });
  const field = (name: string) => within(dialog).getByLabelText(name);
  const save = () =>
    user.click(within(dialog).getByRole("button", { name: "저장" }));
  return { user, dialog, field, save };
}

/** What a confirmation says will happen, line by line. */
const consequences = (confirm: HTMLElement) =>
  [...confirm.querySelectorAll("p > span")].map((line) => line.textContent);

async function openChange(name: string) {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: `${name} 변경` }));
  return { user, dialog: await screen.findByRole("dialog", { name }) };
}

const attachedTo = (dialog: HTMLElement) =>
  within(dialog).getByLabelText("붙는 요청") as HTMLSelectElement;

describe("[보안] the workspace's secrets", () => {
  test("a member is refused before anything is read", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([shared("SENTRY_TOKEN", "sentry.example.com")]),
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { name: "비밀 값" });
    expect(document.body.textContent).not.toContain("SENTRY_TOKEN");
    expect(api.calls.map(({ path }) => path)).not.toContain(WORKSPACE_LIST);
  });

  test("a row says the name, the address, the last day of use, when it changed and by whom", async () => {
    renderAt(
      PAGE,
      routes([
        shared("REPORT_API_KEY", "report.example.com"),
        shared("SENTRY_TOKEN", "sentry.example.com", {
          hosts: [
            {
              host: "sentry.example.com",
              port: 8443,
              closes_on_delete: true,
            },
          ],
          ...EVERY,
          last_used_on: "2026-12-09",
          updated_by: null,
          updated_by_name: null,
        }),
      ]),
    );
    const [report, sentry] = await rows();
    const cells = (row: HTMLElement | undefined) =>
      within(row as HTMLElement)
        .getAllByRole("cell")
        .slice(1, 5)
        .map((cell) => cell.textContent);
    // The changer's face is before the name; nobody known has none.
    expect(cells(report)).toEqual([
      "report.example.com",
      "읽기만",
      "없음",
      "12월 2일 ·서윤정서윤",
    ]);
    expect(cells(sentry)).toEqual([
      "sentry.example.com:8443",
      "모두",
      "12월 9일",
      "12월 2일 ·알 수 없음",
    ]);
    // A phone reads one line, and its window says when.
    expect(
      report
        ?.querySelector("[data-slot=table-summary]")
        ?.textContent?.replace(/\s+/g, " "),
    ).toBe("report.example.com · 읽기만");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "SENTRY_TOKEN 변경" }));
    expect(
      (await screen.findByRole("dialog")).querySelector("dl")?.textContent,
    ).toContain("마지막 사용12월 9일");
  });

  for (const [locale, label] of [
    ["ko", "변경일"],
    ["en", "Updated"],
    ["ja", "更新日"],
  ] as const)
    test(`${locale}: the list and the change window say it is the value that changed`, async () => {
      renderAt(
        PAGE,
        routes([shared("SENTRY_TOKEN", "sentry.example.com")]),
        locale,
      );
      const table = await screen.findByRole("table");
      expect(
        within(table).getByRole("columnheader", { name: label }),
      ).toBeDefined();
      const user = await setupUser();
      await user.click(within(table).getByRole("button"));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(label)).toBeDefined();
    });

  for (const [header, sent] of [
    [null, { placement: "bearer" }],
    [null, { placement: "basic_password" }],
    ["X-Api-Key", { placement: "header", param_name: "x-api-key" }],
  ] as const) {
    test(`adding one sends the name, the address and the value once (${sent.placement}), and the value is nowhere after`, async () => {
      let connections: List = [];
      const { api } = renderAt(PAGE, {
        ...routes([]),
        [`GET ${WORKSPACE_LIST}`]: () => json(200, { connections }),
        [`POST ${WORKSPACE_LIST}`]: () => {
          connections = [shared("BILLING_API_KEY", "billing.example.com")];
          return json(201, { id: ID });
        },
      });
      await screen.findByText(
        "아직 비밀 값이 없습니다. 추가하면 모든 에이전트가 씁니다.",
      );
      const { user, dialog, field, save } = await openAdd();
      await user.type(field("이름"), "BILLING_API_KEY");
      await user.type(field("값"), typed);
      await user.type(field("보낼 주소"), "https://Billing.example.com/");
      expect(dialog.textContent).toContain(
        "이 주소로 보낼 때만 진짜 값을 붙입니다.",
      );
      await user.click(within(dialog).getByRole("button", { name: /^고급/ }));
      await user.selectOptions(field("넣는 위치"), sent.placement);
      if (header !== null) await user.type(field("헤더 이름"), header);
      await save();
      expect(await rows()).toHaveLength(1);
      const writes = api.calls.filter(({ method }) => method === "POST");
      expect(writes.map(({ path, body }) => ({ path, body }))).toEqual([
        {
          path: WORKSPACE_LIST,
          body: {
            name: "BILLING_API_KEY",
            hosts: [{ host: "billing.example.com", port: 443 }],
            fields: [
              {
                field_no: 1,
                env_name: "BILLING_API_KEY",
                value: typed,
                ...sent,
              },
            ],
            methods: null,
          },
        },
      ]);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.documentElement.outerHTML).not.toContain(typed);
    });
  }

  const textIn = (field: HTMLElement) => (field as HTMLInputElement).value;
  const options = () =>
    screen.queryAllByRole("option").flatMap((one) => one.textContent ?? []);
  const FILES_TOO =
    "패키지를 내려받는 주소도 함께 열립니다. 그 주소로는 값을 보내지 않습니다.";

  test.each([
    [
      "npm.pkg.github.com",
      "NODE_AUTH_TOKEN",
      "Bearer 인증",
      { placement: "bearer" },
    ],
    [
      "rubygems.pkg.github.com",
      "BUNDLE_RUBYGEMS__PKG__GITHUB__COM",
      "Basic 인증의 비밀번호",
      { placement: "basic_password", fake_prefix: "werft:werft_fake_" },
    ],
    [
      "api.notion.com",
      "NOTION_API_KEY",
      "Bearer 인증",
      { placement: "bearer" },
    ],
    [
      "api.linear.app",
      "LINEAR_API_KEY",
      "Authorization 헤더",
      { placement: "header", param_name: "authorization" },
    ],
    ["sentry.io", "SENTRY_AUTH_TOKEN", "Bearer 인증", { placement: "bearer" }],
  ] as const)(
    "%s fills in the name and where the value goes, and the value is all there is left to type",
    async (host, env_name, way, sentAs) => {
      const { api } = renderAt(PAGE, {
        ...routes([]),
        [`POST ${WORKSPACE_LIST}`]: () => json(201, { id: ID }),
      });
      const { user, dialog, field, save } = await openAdd();
      await user.type(field("보낼 주소"), host);
      expect(textIn(field("이름"))).toBe(env_name);
      const fold = within(dialog).getByRole("button", { name: /^고급/ });
      expect(fold.textContent).toBe(`고급 ${way} · 읽기만`);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect(dialog.textContent?.includes(FILES_TOO)).toBe(
        host.endsWith(".pkg.github.com"),
      );
      await user.type(field("값"), typed);
      await save();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const [sent] = api.calls.filter(({ method }) => method === "POST");
      expect(sent?.body).toEqual({
        name: env_name,
        hosts: [{ host, port: 443 }],
        fields: [{ field_no: 1, env_name, value: typed, ...sentAs }],
        methods: null,
      });
    },
  );

  test("an address is picked from the keyboard, by what is typed of it or of its service", async () => {
    renderAt(PAGE, routes([]));
    const { user, field } = await openAdd();
    const address = field("보낼 주소");
    address.focus();
    await user.keyboard("{ArrowDown}");
    expect(options()).toEqual([
      "npm.pkg.github.comGitHub npm",
      "rubygems.pkg.github.comGitHub RubyGems",
      "api.notion.comNotion",
      "api.linear.appLinear",
      "sentry.ioSentry",
    ]);
    await user.keyboard("{Escape}");
    expect(options()).toEqual([]);
    expect(screen.queryByRole("dialog") === null).toBe(false);
    await user.keyboard("rubyg");
    expect(options()).toEqual(["rubygems.pkg.github.comGitHub RubyGems"]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(textIn(address)).toBe("rubygems.pkg.github.com");
    expect(textIn(field("이름"))).toBe("BUNDLE_RUBYGEMS__PKG__GITHUB__COM");
    expect(document.activeElement === address).toBe(true);
    expect(options()).toEqual([]);
    // Nothing fits: the text is an address of the reader's own.
    await user.clear(address);
    await user.keyboard("api.example.com");
    expect(address.getAttribute("aria-expanded")).toBe("false");
  });

  test("the address of the name typed is suggested first", async () => {
    renderAt(PAGE, routes([]));
    const { user, field } = await openAdd();
    await user.type(field("이름"), "LINEAR_API_KEY");
    await user.click(field("보낼 주소"));
    expect(options()[0]).toBe("api.linear.appLinear");
  });

  test("a name typed and a placement changed first stay whatever address is picked", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${WORKSPACE_LIST}`]: () => json(201, { id: ID }),
    });
    const { user, dialog, field, save } = await openAdd();
    await user.type(field("이름"), "MY_TOKEN");
    await user.click(within(dialog).getByRole("button", { name: /^고급/ }));
    await user.selectOptions(field("넣는 위치"), "header");
    await user.type(field("헤더 이름"), "X-Mine");
    for (const host of ["api.linear.app", "rubygems.pkg.github.com"]) {
      await user.clear(field("보낼 주소"));
      await user.type(field("보낼 주소"), host);
      expect(textIn(field("이름"))).toBe("MY_TOKEN");
      expect(textIn(field("넣는 위치"))).toBe("header");
      expect(textIn(field("헤더 이름"))).toBe("X-Mine");
    }
    await user.type(field("값"), typed);
    await save();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls.find(({ method }) => method === "POST")?.body,
    ).toMatchObject({
      name: "MY_TOKEN",
      fields: [{ placement: "header", param_name: "x-mine" }],
    });
  });

  test("what an address filled in goes with it, and a name emptied is filled in again", async () => {
    renderAt(PAGE, routes([]));
    const { user, field } = await openAdd();
    const address = field("보낼 주소");
    await user.type(address, "api.linear.app");
    await user.clear(address);
    await user.type(address, "sentry.io");
    expect(textIn(field("이름"))).toBe("SENTRY_AUTH_TOKEN");
    expect(textIn(field("넣는 위치"))).toBe("bearer");
    await user.clear(field("이름"));
    expect(textIn(field("이름"))).toBe("");
    await user.clear(address);
    await user.type(address, "api.notion.com");
    expect(textIn(field("이름"))).toBe("NOTION_API_KEY");
    await user.clear(address);
    await user.type(address, "api.example.com");
    expect(textIn(field("이름"))).toBe("");
  });

  test("[보안] of an address pasted whole only the host stays on the screen and is sent", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${WORKSPACE_LIST}`]: () => json(201, { id: ID }),
    });
    const { user, field, save } = await openAdd();
    const word = crypto.randomUUID();
    const login = ["someone", word].join(":");
    const address = field("보낼 주소");
    await user.click(address);
    await user.paste(`https://${login}@api.notion.com/v1?key=${word}#${word}`);
    expect(textIn(address)).toBe("api.notion.com");
    expect(textIn(field("이름"))).toBe("NOTION_API_KEY");
    expect(document.documentElement.outerHTML).not.toContain(word);
    // Typed, it is kept to the host once the field is left.
    await user.clear(address);
    await user.type(address, `https://${login}@api.example.com:8443/${word}`);
    await user.type(field("이름"), "MY_TOKEN");
    expect(textIn(address)).toBe("api.example.com:8443");
    await user.type(field("값"), typed);
    await save();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [sent] = api.calls.filter(({ method }) => method === "POST");
    expect(sent?.body).toMatchObject({
      hosts: [{ host: "api.example.com", port: 8443 }],
    });
    expect(JSON.stringify(api.calls)).not.toContain(word);
  });

  const openFold = async () => {
    const opened = await openAdd();
    await opened.user.type(opened.field("보낼 주소"), "npm.pkg.github.com");
    const fold = within(opened.dialog).getByRole("button", { name: /^고급/ });
    return {
      ...opened,
      unfolded: () => fold.getAttribute("aria-expanded") === "true",
      press: () => opened.user.click(fold),
    };
  };

  test("a header name that is missing or wrong is not folded away", async () => {
    renderAt(PAGE, routes([]));
    const { user, dialog, field, save, unfolded, press } = await openFold();
    await press();
    await user.selectOptions(field("넣는 위치"), "header");
    await press();
    expect(unfolded()).toBe(true);
    await user.type(field("헤더 이름"), "X Api Key");
    await press();
    expect(unfolded()).toBe(false);
    await user.type(field("값"), typed);
    await save();
    expect(unfolded()).toBe(true);
    expect(dialog.textContent).toContain("헤더 이름을 적으세요.");
    await press();
    expect(unfolded()).toBe(true);
  });

  test("a wrong name, value or address alone unfolds nothing", async () => {
    renderAt(PAGE, routes([shared("NODE_AUTH_TOKEN", "npm.pkg.github.com")]));
    await rows();
    const { user, dialog, field, save, unfolded } = await openFold();
    await user.type(field("값"), "short");
    await save();
    expect(dialog.textContent).toContain("이미 있는 이름입니다.");
    expect(dialog.textContent).toContain("8자에서 4096자까지");
    expect(unfolded()).toBe(false);
  });

  test.each([
    [400, "BAD_REQUEST", "unusable_header", true],
    [400, "BAD_REQUEST", "env_name_refused", false],
    [400, "BAD_REQUEST", "credential_route_host", false],
    [409, "ALREADY_EXISTS", undefined, false],
    [503, "BACKEND_UNAVAILABLE", undefined, false],
  ] as const)(
    "a save refused with %i %s %s leaves what is folded unfolded: %p",
    async (status, code, reason_code, unfolds) => {
      renderAt(PAGE, {
        ...routes([]),
        [`POST ${WORKSPACE_LIST}`]: () =>
          apiError(
            status,
            code,
            "no",
            false,
            reason_code === undefined ? undefined : { reason_code },
          ),
      });
      const { user, field, save, unfolded } = await openFold();
      await user.type(field("값"), typed);
      await save();
      await screen.findByRole("alert");
      expect(unfolded()).toBe(unfolds);
    },
  );

  test("an address an owner blocked is said to stay blocked, with nothing opened beside it", async () => {
    renderAt(
      PAGE,
      routes([], [{ ...allowed("npm.pkg.github.com"), kind: "block" }]),
    );
    const { dialog } = await openFold();
    expect(
      await within(dialog).findByText(/^아직 막힌 주소입니다/),
    ).toBeDefined();
    expect(dialog.textContent).not.toContain(FILES_TOO);
  });

  test("pressing a row opens what changes the secret", async () => {
    renderAt(PAGE, routes([shared("SENTRY_TOKEN", "sentry.example.com")]));
    const [row] = await rows();
    const user = await setupUser();
    await user.click(
      within(row as HTMLElement).getByText("sentry.example.com", {
        selector: "code",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "SENTRY_TOKEN" });
    expect(within(dialog).getByLabelText("새 값")).toBeDefined();
    expect(within(dialog).getByRole("button", { name: "삭제" })).toBeDefined();
  });

  test("what is wrong is each field's own reason, the first is said by the button, and nothing is sent", async () => {
    const { api } = renderAt(
      PAGE,
      routes([shared("SENTRY_TOKEN", "sentry.example.com")]),
    );
    await rows();
    const { user, dialog, field, save } = await openAdd();
    expect(
      await whyNot(user, within(dialog).getByRole("button", { name: "저장" })),
    ).toBe("필요한 항목을 먼저 채우거나 고르세요.");
    await user.type(field("이름"), "sentry");
    await user.type(field("값"), "short");
    await user.type(field("보낼 주소"), "http");
    await save();
    expect((await refusalNote()).textContent).toBe(
      "대문자로 시작하고 대문자, 숫자, 밑줄만 쓰세요. 64자까지 됩니다.",
    );
    expect(document.activeElement?.textContent).toBe("저장");
    for (const text of [
      "대문자로 시작하고 대문자, 숫자, 밑줄만 쓰세요. 64자까지 됩니다.",
      "8자에서 4096자까지, 빈칸 없이 영문·숫자·기호로 넣으세요.",
      "값을 보낼 서버의 주소를 적으세요. 예: api.example.com",
    ])
      expect(dialog.textContent).toContain(text);

    const refused = async (name: string, why: string) => {
      await user.clear(field("이름"));
      await user.type(field("이름"), name);
      await save();
      expect(dialog.textContent).toContain(why);
    };
    await refused("SENTRY_TOKEN", "이미 있는 이름입니다.");
    expect(field("보낼 주소").getAttribute("aria-invalid")).toBe("true");
    await user.click(within(dialog).getByRole("button", { name: /^고급/ }));
    await user.selectOptions(field("넣는 위치"), "header");
    await user.type(field("헤더 이름"), "X Api Key");
    await save();
    expect(dialog.textContent).toContain("헤더 이름을 적으세요. 예: X-API-Key");
    expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([]);
  });

  test.each([
    ["env_name_refused", "Werft가 쓰는 이름입니다. 다른 이름을 쓰세요."],
    [
      "unusable_header",
      "저장하지 못했습니다. 이름, 값, 주소, 붙이는 자리를 확인하세요.",
    ],
    [
      "credential_route_host",
      "Werft가 관리하는 자격 증명이 붙는 주소라 이 값을 쓸 수 없습니다. AI 모델의 주소라면 오너가 외부 사이트 접속에서 먼저 허용해야 합니다.",
    ],
  ])(
    "a save refused with %s keeps the dialog and says why, without the value",
    async (reason_code, why) => {
      renderAt(PAGE, {
        ...routes([]),
        [`POST ${WORKSPACE_LIST}`]: () =>
          apiError(400, "BAD_REQUEST", "no", false, { reason_code }),
      });
      const { user, dialog, field, save } = await openAdd();
      await user.type(field("이름"), "BILLING_API_KEY");
      await user.type(field("값"), typed);
      await user.type(field("보낼 주소"), "billing.example.com");
      await save();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(why);
      expect(dialog.isConnected).toBe(true);
      expect(document.body.textContent).not.toContain(typed);
    },
  );

  test("a saved one takes a new value only, and tells no part of the old one", async () => {
    const saved = shared("SENTRY_TOKEN", "sentry.example.com", { id: ID });
    const { api } = renderAt(PAGE, {
      ...routes([saved]),
      [`PUT ${WORKSPACE_LIST}/${ID}/key`]: () => json(200, { version: 2 }),
    });
    const { user, dialog } = await openChange("SENTRY_TOKEN");
    expect(within(dialog).queryAllByRole("textbox")).toEqual([]);
    const field = within(dialog).getByLabelText("새 값") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.value).toBe("");
    await user.type(field, `${typed}{Enter}`);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls
        .filter(({ method }) => method === "PUT")
        .map(({ body }) => body),
    ).toEqual([{ fields: [{ field_no: 1, value: typed }] }]);
    expect(document.documentElement.outerHTML).not.toContain(typed);
    // Closed, the dialog hands the keyboard back to the row's button.
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "SENTRY_TOKEN 변경",
    );
  });

  test("a new one is attached to reads, each choice with what it does, or to every request once picked", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${WORKSPACE_LIST}`]: () => json(201, { id: ID }),
    });
    const { user, dialog, field, save } = await openAdd();
    const fold = within(dialog).getByRole("button", { name: /^고급/ });
    await user.click(fold);
    expect(textIn(field("붙는 요청"))).toBe("read_only");
    expect(dialog.textContent).toContain(
      '가져오는 요청(GET, HEAD, OPTIONS)에만 붙습니다. "외부 사이트 접속"에서 이 주소를 더 넓게 허용했다면 그 요청에도 붙습니다.',
    );
    await user.type(field("이름"), "BILLING_API_KEY");
    await user.type(field("값"), typed);
    await user.type(field("보낼 주소"), "billing.example.com");
    await user.selectOptions(field("붙는 요청"), "모든 요청");
    expect(dialog.textContent).toContain(
      "보내거나 바꾸는 요청(POST 등)에도 붙습니다.",
    );
    expect(fold.textContent).toBe("고급 Bearer 인증 · 모든 요청");
    await save();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls.find(({ method }) => method === "POST")?.body,
    ).toMatchObject({ methods: SEVEN });
  });

  for (const [now, over, picked, methods] of [
    ["읽기만", {}, "모든 요청", SEVEN],
    ["모든 요청", EVERY, "읽기만", null],
  ] as const)
    test(`one attached to ${now} is changed to ${picked} with no value typed`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes([
          shared("SENTRY_TOKEN", "sentry.example.com", { id: ID, ...over }),
        ]),
        [`PATCH ${WORKSPACE_LIST}/${ID}`]: () => json(200, { id: ID }),
      });
      const { user, dialog } = await openChange("SENTRY_TOKEN");
      expect(dialog.textContent).toContain(
        "바꾼 것은 다음 요청부터 적용됩니다. 지금 값은 볼 수 없습니다.",
      );
      expect(dialog.textContent).toContain(
        "비워 두면 지금 값을 그대로 씁니다.",
      );
      const fold = within(dialog).getByRole("button", { name: /^고급/ });
      expect(fold.textContent).toBe(`고급 ${now}`);
      await user.click(fold);
      await user.selectOptions(attachedTo(dialog), picked);
      await user.click(within(dialog).getByRole("button", { name: "저장" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        api.calls
          .filter(({ method }) => method !== "GET")
          .map(({ method, body }) => [method, body]),
      ).toEqual([
        ["PATCH", { methods, expected_rules: now === "읽기만" ? READS : ALL }],
      ]);
    });

  test("[보안] rules changed elsewhere since the dialog opened stand: the reader is told, sees them, and saves the choice made over them", async () => {
    const stored = (over: object) =>
      shared("SENTRY_TOKEN", "sentry.example.com", { id: ID, ...over });
    let held = stored({});
    const { api, services } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${WORKSPACE_LIST}`]: () => json(200, { connections: [held] }),
      [`PATCH ${WORKSPACE_LIST}/${ID}`]: async (request: Request) => {
        const { expected_rules } = (await request.json()) as {
          expected_rules: typeof READS;
        };
        return expected_rules.path_patterns.length ===
          held.path_patterns?.length
          ? json(200, { id: ID })
          : apiError(409, "REVISION_CONFLICT", "changed", false, {
              reason_code: "settings_changed",
            });
      },
    });
    const { user, dialog } = await openChange("SENTRY_TOKEN");
    await user.selectOptions(attachedTo(dialog), "모든 요청");
    const theirs = {
      methods: ["GET"],
      path_patterns: ["^/api/"],
      follows_allowed: false,
    };
    held = stored(theirs);
    await act(() => services.queryClient.refetchQueries());
    const save = within(dialog).getByRole("button", { name: "저장" });
    await user.click(save);
    await within(dialog).findByText("다른 곳에서 지금 설정을 먼저 바꿨습니다", {
      selector: '[role="alert"] *',
    });
    expect(reasonOf(save)).toBe("다른 곳에서 지금 설정을 먼저 바꿨습니다");
    await user.click(
      within(dialog).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await within(dialog).findByText("지금은 이 메서드에만 붙습니다: GET");
    expect(dialog.textContent).toContain("지금은 이 경로에만 붙습니다: ^/api/");
    expect(attachedTo(dialog).value).toBe("all");
    expect(attachedTo(dialog).closest("[hidden]") === null).toBe(true);
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls.filter(({ method }) => method === "PATCH").map((c) => c.body),
    ).toEqual([
      { methods: SEVEN, expected_rules: READS },
      { methods: SEVEN, path_patterns: [], expected_rules: theirs },
    ]);
  });

  test("[보안] limits set through the API are shown, kept while no choice is made even as a new value is saved, and gone once one is", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([
        shared("SENTRY_TOKEN", "sentry.example.com", {
          id: ID,
          methods: ["GET", "POST"],
          path_patterns: ["^/api/"],
          follows_allowed: false,
        }),
      ]),
      [`PUT ${WORKSPACE_LIST}/${ID}/key`]: () => json(200, { version: 2 }),
      [`PATCH ${WORKSPACE_LIST}/${ID}`]: () => json(200, { id: ID }),
    });
    const [row] = await rows();
    expect(row?.textContent).toContain("GET, POST · ^/api/");
    const writes = () =>
      api.calls
        .filter(({ method }) => method !== "GET")
        .map(({ method, body }) => [method, body]);

    const first = await openChange("SENTRY_TOKEN");
    for (const says of [
      "지금은 이 메서드에만 붙습니다: GET, POST",
      "지금은 이 경로에만 붙습니다: ^/api/",
      '고르지 않고 저장하면 그대로 둡니다. "읽기만"이나 "모든 요청"을 고르면 이 제한은 없어집니다.',
    ])
      expect(first.dialog.textContent).toContain(says);
    const choice = attachedTo(first.dialog);
    expect(choice.selectedOptions[0]?.textContent).toBe("지금 제한 그대로");
    expect(choice.closest("[hidden]") === null).toBe(true);
    await first.user.type(
      within(first.dialog).getByLabelText("새 값"),
      `${typed}{Enter}`,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const valueSaved = ["PUT", { fields: [{ field_no: 1, value: typed }] }];
    expect(writes()).toEqual([valueSaved]);

    const { user, dialog } = await openChange("SENTRY_TOKEN");
    await user.selectOptions(attachedTo(dialog), "읽기만");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes()).toEqual([
      valueSaved,
      [
        "PATCH",
        {
          methods: null,
          path_patterns: [],
          expected_rules: {
            methods: ["GET", "POST"],
            path_patterns: ["^/api/"],
            follows_allowed: false,
          },
        },
      ],
    ]);
  });

  test("one with no value says so in the list, where a value is entered, and before it is deleted", async () => {
    renderAt(
      PAGE,
      routes([
        shared("BILLING_API_KEY", "billing.example.com", {
          has_key: false,
          hosts: [
            {
              host: "billing.example.com",
              port: 443,
              closes_on_delete: false,
            },
          ],
        }),
        shared("SENTRY_TOKEN", "sentry.example.com"),
      ]),
    );
    const [without, saved] = await rows();
    expect(without?.textContent).toContain("값 없음");
    expect(without?.textContent).toContain(
      "아직 값이 없어 요청에 붙지 않습니다. [변경]에서 값을 넣으세요.",
    );
    expect(saved?.textContent).not.toContain("값 없음");
    const { user, dialog } = await openChange("BILLING_API_KEY");
    expect(dialog.textContent).toContain(
      "아직 값이 없습니다. 저장하면 다음 요청부터 이 값이 붙습니다.",
    );
    expect(dialog.textContent).not.toContain("지금 값은 볼 수 없습니다.");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    expect(
      consequences(
        await screen.findByRole("dialog", {
          name: "BILLING_API_KEY 비밀 값을 삭제할까요?",
        }),
      ),
    ).toEqual([
      "아직 값이 없어 어느 요청에도 붙지 않는 비밀 값입니다.",
      "최근 7일에 쓴 에이전트가 없습니다.",
    ]);
  });

  test("an older API's list, which does not say what a delete closes, is not shown even where answers are not held to the contract", async () => {
    renderAt(
      PAGE,
      routes([older(shared("SENTRY_TOKEN", "sentry.example.com")) as never]),
      "ko",
      "warn",
    );
    await screen.findByText("불러오지 못했습니다");
    expect(document.body.textContent).not.toContain("SENTRY_TOKEN");
  });

  /** What deleting each one is said to do. */
  const said = async (name: string) => {
    const { user, dialog } = await openChange(name);
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    const confirm = await screen.findByRole("dialog", {
      name: `${name} 비밀 값을 삭제할까요?`,
    });
    const lines = consequences(confirm);
    await user.click(within(confirm).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return lines;
  };

  test("deleting always says what becomes of the address: shut to new agents only, or unchanged", async () => {
    const host = {
      host: "api.example.com",
      port: 443,
      closes_on_delete: false,
    };
    renderAt(
      PAGE,
      routes([
        shared("NEW_KEY", host.host, {
          hosts: [{ ...host, closes_to_new_agents: true }],
        }),
        shared("SAME_KEY", host.host, { hosts: [host] }),
      ]),
    );
    const every = "모든 에이전트가 다음 요청부터 이 값을 쓰지 못합니다.";
    const none = "최근 7일에 쓴 에이전트가 없습니다.";
    expect(await said("NEW_KEY")).toEqual([
      every,
      none,
      "api.example.com 주소는 지금 있는 에이전트에게는 다른 설정으로도 열려 있어 닫히지 않습니다. 나중에 만드는 에이전트에게는 닫힙니다.",
    ]);
    expect(await said("SAME_KEY")).toEqual([
      every,
      none,
      "api.example.com 주소의 접속 허용은 그대로입니다.",
    ]);
  });

  test.each([
    [
      "ko",
      "ghe.example.com 주소로 가는 요청에는 Werft가 관리하는 자격 증명이 붙어, 이 값은 쓰이지 않습니다.",
      "ghe.example.com 주소로 가는 요청에 Werft가 관리하는 자격 증명이 붙어, 이 값을 쓰지 않는 에이전트: ",
      " 외 4개",
    ],
    [
      "en",
      "Werft attaches credentials of its own to requests to ghe.example.com, so this value is not used.",
      "Werft attaches credentials of its own to requests to ghe.example.com, so this value is not used by: ",
      " and 4 more",
    ],
    [
      "ja",
      "ghe.example.com へのリクエストには Werft が管理する認証情報が付くため、この値は使われません。",
      "ghe.example.com へのリクエストに Werft が管理する認証情報が付くため、この値を使わないエージェント: ",
      " ほか4件",
    ],
  ] as const)(
    "a value not used at a GitHub Enterprise Server's address is listed with the reason, for all or by up to three names (%s)",
    async (locale, unused, unusedFor, more) => {
      const agents = ["가", "나", "다", "라", "마", "바", "사"].map((name) => ({
        agent_id: crypto.randomUUID(),
        name,
      }));
      const host = {
        host: "ghe.example.com",
        port: 443,
        closes_on_delete: true,
      };
      renderAt(
        PAGE,
        routes([
          shared("ALL_TOKEN", host.host, {
            hosts: [{ ...host, unused: true }],
          }),
          shared("THREE_TOKEN", host.host, {
            hosts: [{ ...host, unused_for: agents.slice(0, 3) }],
          }),
          shared("SEVEN_TOKEN", host.host, {
            hosts: [{ ...host, unused_for: agents }],
          }),
        ]),
        locale,
      );
      await screen.findByText(unused);
      await screen.findByText(`${unusedFor}가, 나, 다`);
      await screen.findByText(`${unusedFor}가, 나, 다${more}`);
    },
  );

  test("[보안] deleting a registry's last secret that reads says where its packages come from closes too", async () => {
    const npm = "npm.pkg.github.com";
    const gems = "rubygems.pkg.github.com";
    renderAt(
      PAGE,
      routes([
        shared("NPM_KEY", npm),
        shared("NPM_WRITE", npm, { methods: ["PUT"] }),
        shared("NPM_CLOSED", npm, { opens_hosts: false }),
        shared("NPM_EMPTY", npm, { has_key: false }),
        shared("NPM_PORT", npm, {
          hosts: [{ host: npm, port: 8443, closes_on_delete: true }],
        }),
        shared("GEM_ONE", gems),
        shared("GEM_TWO", gems),
        shared("OTHER_KEY", "api.example.com"),
      ]),
    );
    const files = async (name: string) =>
      (await said(name)).filter((line) => line?.includes("패키지를 내려받는"));
    expect(await files("NPM_KEY")).toEqual([
      "패키지를 내려받는 주소 pkg-npm.githubusercontent.com도 함께 닫힙니다. 같은 레지스트리의 다른 비밀 값을 쓰는 에이전트와 따로 허용한 주소는 그대로입니다.",
    ]);
    for (const name of [
      "NPM_WRITE",
      "NPM_CLOSED",
      "NPM_EMPTY",
      "NPM_PORT",
      "GEM_ONE",
      "OTHER_KEY",
    ])
      expect([name, await files(name)]).toEqual([name, []]);
  });

  test("deleting an address that stays open to some agents says it closes and names them, and one never used says that", async () => {
    const agent = { agent_id: crypto.randomUUID(), name: "배포 지기" };
    const host = { host: "api.github.com", port: 443, closes_on_delete: false };
    renderAt(
      PAGE,
      routes([
        shared("GITHUB_KEY", "api.github.com", {
          hosts: [{ ...host, stays_open_to: [agent] }],
        }),
        shared("SERVER_TOKEN", "ghe.example.com", {
          hosts: [{ ...host, host: "ghe.example.com", unused: true }],
        }),
      ]),
    );
    expect((await rows())[1]?.textContent).toContain("미사용");
    expect(await said("GITHUB_KEY")).toEqual([
      "모든 에이전트가 다음 요청부터 이 값을 쓰지 못합니다.",
      "최근 7일에 쓴 에이전트가 없습니다.",
      "이 값으로 열린 api.github.com도 닫힙니다. 다른 설정으로도 열려 있어 닫히지 않는 에이전트: 배포 지기",
    ]);
    expect(await said("SERVER_TOKEN")).toEqual([
      "ghe.example.com 주소로 가는 요청에는 Werft가 관리하는 자격 증명이 붙어, 이 값은 쓰이지 않습니다.",
      "최근 7일에 쓴 에이전트가 없습니다.",
    ]);
  });

  test("deleting says which agents are affected, which are shut out of an address and which are not, and only a confirmation deletes", async () => {
    const agent = (name: string) => ({ agent_id: crypto.randomUUID(), name });
    const address = { host: "sentry.example.com", port: 443 };
    let connections: List = [
      shared("SENTRY_TOKEN", "sentry.example.com", {
        id: ID,
        used_by: [agent("문서 지기"), agent("리뷰 도우미")],
        replaced_by: [
          { ...agent("배포 지기"), closes_on_delete: [address] },
          { ...agent("결제 담당"), closes_on_delete: [] },
        ],
      }),
    ];
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${WORKSPACE_LIST}`]: () => json(200, { connections }),
      [`DELETE ${WORKSPACE_LIST}/${ID}`]: () => {
        connections = [];
        return json(200, { id: ID });
      },
    });
    const { user, dialog } = await openChange("SENTRY_TOKEN");
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    const confirm = await screen.findByRole("dialog", {
      name: "SENTRY_TOKEN 비밀 값을 삭제할까요?",
    });
    // Said in a paragraph, which holds no list.
    expect(confirm.querySelector("p ul, p li, p div")).toBeNull();
    expect(consequences(confirm)).toEqual([
      "모든 에이전트가 다음 요청부터 이 값을 쓰지 못합니다.",
      "최근 7일에 쓴 에이전트: 문서 지기, 리뷰 도우미",
      "같은 이름의 비밀 값을 따로 둔 에이전트는 그대로입니다: 결제 담당",
      "이 값으로만 열린 요청에 자기 값을 붙여 보내던 에이전트는 그 요청을 더 이상 보내지 못합니다: 배포 지기 (sentry.example.com)",
      "이 값으로 열린 sentry.example.com도 닫힙니다. 따로 허용한 주소는 그대로입니다.",
    ]);
    expect(api.calls.some(({ method }) => method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "삭제" }));
    await screen.findByText(
      "아직 비밀 값이 없습니다. 추가하면 모든 에이전트가 씁니다.",
    );
    // The row and its button are gone: the keyboard stays on the page.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("비밀 값 추가"),
    );
  });

  for (const [locale, title, add] of [
    ["en", "Secrets", "Add a secret"],
    ["ja", "シークレット", "シークレットを追加"],
  ] as const) {
    test(`the screen reads in ${locale}`, async () => {
      renderAt(
        PAGE,
        routes([
          shared("SENTRY_TOKEN", "sentry.example.com", {
            updated_by_name: "Kim",
          }),
        ]),
        locale,
      );
      await screen.findByRole("table", { name: title });
      expect(screen.getByRole("button", { name: add })).toBeDefined();
      expect(document.querySelector("main")?.textContent).not.toMatch(
        /[가-힣]/,
      );
    });
  }
});

describe("[보안] the requests that used the workspace's secrets", () => {
  const LOG = `${PAGE}?tab=requests`;
  const seen = requestLine();
  const cut = requestLine({
    connection_name: null,
    agent_name: null,
    requester_name: null,
    key_level: "agent",
    method: "POST",
    path: "/hook",
    end_reason: "echo_cut",
    recheck_of: crypto.randomUUID(),
  });
  const total = {
    connection_id: seen.connection_id,
    connection_name: "SENTRY_TOKEN",
    host: "sentry.example.com",
    port: 443,
    requests: 12,
    failed: 3,
    unknown_end: 1,
    last_used_on: "2026-12-11",
  };
  const log = (request: Request) => {
    const query = new URL(request.url).searchParams;
    return json(200, {
      items: [seen, cut],
      next_cursor: null,
      ...(query.has("requester_id") ? {} : { unseen: [total] }),
      requesters: [{ requester_id: "user-1", requester_name: "정서윤" }],
    });
  };

  test("a line says who, whose value, where to and how it ended, and nothing after the path's ?", async () => {
    renderAt(LOG, { ...routes([]), [`GET ${WORKSPACE_LOG}`]: log });
    const table = await screen.findByRole("table", { name: "요청 기록" });
    // The same head as the list's, so the tabs stay under the finger.
    expect(
      screen.queryByRole("button", { name: "비밀 값 추가" }) === null,
    ).toBe(false);
    const [first, second] = within(table).getAllByRole("row").slice(1);
    const cells = (row: HTMLElement | undefined) =>
      within(row as HTMLElement)
        .getAllByRole("cell")
        .slice(1)
        .map((cell) => cell.textContent);
    expect(cells(first)).toEqual([
      "결제 담당",
      "SENTRY_TOKEN워크스페이스",
      "GET sentry.example.com/api/0/issues/",
      "200",
      "정서윤",
      "세션 열기",
    ]);
    expect(cells(second)).toEqual([
      "삭제한 에이전트",
      "삭제한 비밀 값에이전트",
      "POST sentry.example.com/hook다시 확인한 같은 요청",
      "200 · 응답에 값이 있어 끊음",
      "알 수 없음",
      "세션 열기",
    ]);
    expect(
      within(first as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe(`/sessions/${seen.session_id}`);
    expect(table.textContent).not.toContain("?");
    expect(table.textContent).not.toContain("limit");
  });

  test("sessions the reader may not view are a total by address, gone once a person is picked", async () => {
    const { api } = renderAt(LOG, {
      ...routes([]),
      [`GET ${WORKSPACE_LOG}`]: log,
    });
    const totals = await screen.findByRole("table", {
      name: "비공개 세션의 요청",
    });
    expect(
      within(totals)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole("cell")
            .slice(1)
            .map((cell) => cell.textContent),
        ),
    ).toEqual([["sentry.example.com", "12월 11일", "3", "1", "12"]]);
    const user = await setupUser();
    const pick = (label: string, value: string) =>
      user.selectOptions(screen.getByLabelText(label), value);
    await pick("저장 위치 필터", "workspace");
    await pick("비밀 값 필터", seen.connection_id as string);
    await screen.findByRole("table", { name: "비공개 세션의 요청" });
    await pick("요청한 사람 필터", "user-1");
    await waitFor(() =>
      expect(
        screen.queryByRole("table", { name: "비공개 세션의 요청" }),
      ).toBeNull(),
    );
    const query = `connection_id=${seen.connection_id}&key_level=workspace&requester_id=user-1`;
    const asked = api.calls.filter(({ path }) => path === WORKSPACE_LOG);
    expect(
      Object.fromEntries(new URLSearchParams(asked.at(-1)?.search)),
    ).toEqual(Object.fromEntries(new URLSearchParams(query)));
    // The file is of what the screen shows.
    const file = new URL(
      screen
        .getByRole("link", { name: "CSV 내려받기" })
        .getAttribute("href") as string,
      "https://werft.example",
    );
    expect(file.pathname).toBe(`${WORKSPACE_LOG}/file`);
    expect(Object.fromEntries(file.searchParams)).toEqual({
      ...Object.fromEntries(new URLSearchParams(query)),
      language: "ko",
    });
  });

  test("with no line to view there is no file, and an agent's own secret can still be picked", async () => {
    renderAt(LOG, {
      ...routes([shared("REPORT_API_KEY", "report.example.com")]),
      [`GET ${WORKSPACE_LOG}`]: () =>
        json(200, {
          items: [],
          next_cursor: null,
          unseen: [
            {
              ...total,
              connection_id: AGENT_ID,
              connection_name: "DEPLOY_HOOK_KEY",
            },
          ],
          requesters: [],
        }),
    });
    await screen.findByText("볼 수 있는 요청 기록이 없습니다.");
    expect(screen.queryByRole("link", { name: "CSV 내려받기" })).toBeNull();
    await waitFor(() =>
      expect(
        within(screen.getByLabelText("비밀 값 필터"))
          .getAllByRole("option")
          .map((option) => option.textContent)
          .sort(),
      ).toEqual(["DEPLOY_HOOK_KEY", "REPORT_API_KEY", "모든 비밀 값"]),
    );
  });
});
