import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  type InstallationConfig,
  type InstallationConfigKey,
  installationConfigRemovedEnvOf,
  type UnusedSessions,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { formatTimestamp } from "@werft-ai/ui";
import {
  reasonOf,
  refusalNote,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "../i18n/execution-limits.ts";
import {
  apiError,
  auditExport,
  coAdminMe,
  json,
  me,
  memberMe,
  SCOPE,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  draftOf,
  inUnits,
  LIMITS,
  type LimitName,
  limitOf,
  type NumberRule,
  SECTION_ROWS,
  savedValue,
  unitsOf,
} from "./execution-limits-data.ts";

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();
const { installationConfigQuery } = await import("./audit-export-status.tsx");

const PAGE = "/settings/workspace/limits";
const API = "/v1/installation-config";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";
const NAMES = Object.keys(LIMITS) as LimitName[];

/** In the contract, but with no row here. */
const NOT_ON_PAGE: InstallationConfigKey[] = [
  // Saved through the API alone.
  "pending_request_park_after_sec",
  "parked_request_ttl_sec",
  "slack_events_global_per_minute",
  "slack_events_agent_per_minute",
  "slack_events_bot_per_minute",
  "task_proposal_open_sec",
  "task_proposals_closed_per_pass",
];

const DEFAULTS = {
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => {
      const value = INSTALLATION_CONFIG[key].default;
      return [key, { value, default: value, saved: false, blocked: false }];
    }),
  ),
  session_archive: { available: true, reason: null },
  audit_export: auditExport("off"),
} as unknown as InstallationConfig;

type Entry = { value?: unknown; saved?: boolean; blocked?: boolean };

/** The defaults with these entries over them. */
const config = (
  over: Partial<Record<InstallationConfigKey, Entry>> = {},
): InstallationConfig => ({
  ...DEFAULTS,
  ...Object.fromEntries(
    Object.entries(over).map(([key, entry]) => [
      key,
      { ...DEFAULTS[key as InstallationConfigKey], ...entry },
    ]),
  ),
});

type Opening = [
  start?: InstallationConfig,
  answers?: Parameters<typeof renderAt>[1],
  ...rest: [("ko" | "en" | "ja")?, "warn"?],
];
const open = (...opening: Opening) => openAt(PAGE, ...opening);

/** A server that keeps what is saved, over `start`. */
function openAt(
  page: string,
  ...[start = DEFAULTS, answers = {}, ...rest]: Opening
) {
  let current = start;
  const app = renderAt(
    page,
    {
      "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
      [`GET ${API}`]: () => json(200, current),
      [`PATCH ${API}`]: async (request) => {
        const { expected_packages_redirect_hosts: read, ...changes } =
          (await request.json()) as Record<string, unknown>;
        if (
          "packages_redirect_hosts" in changes &&
          JSON.stringify(read) !==
            JSON.stringify(current.packages_redirect_hosts.value)
        )
          return apiError(409, "REVISION_CONFLICT", "changed", false, {
            reason_code: "settings_changed",
          });
        const saved = Object.entries(changes).map(([key, value]) => [
          key,
          {
            ...current[key as InstallationConfigKey],
            value,
            saved: true,
            blocked: false,
          },
        ]);
        current = { ...current, ...Object.fromEntries(saved) };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
      ...answers,
    },
    ...rest,
  );
  return {
    ...app,
    /** Someone else saves this meanwhile. */
    savedElsewhere: (hosts: string[]) => {
      current = {
        ...current,
        packages_redirect_hosts: {
          ...current.packages_redirect_hosts,
          value: hosts,
          saved: true,
        },
      };
    },
    patches: () =>
      app.api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
  };
}

type User = Awaited<ReturnType<typeof setupUser>>;

const title = (name: LimitName) => executionLimitsKo[`limits.${name}.title`];
const changeButton = (name: LimitName) =>
  screen.findByRole("button", { name: `${title(name)} 변경` });
const rowOf = async (name: LimitName) =>
  (await screen.findByText(title(name))).closest("li") as HTMLElement;
async function openDialog(user: User, name: LimitName) {
  await user.click(await changeButton(name));
  return screen.findByRole("dialog", { name: title(name) });
}
const input = (dialog: HTMLElement, name: LimitName) =>
  within(dialog).getByLabelText(title(name)) as HTMLInputElement;
async function type(user: User, box: HTMLInputElement, text: string) {
  await user.clear(box);
  if (text !== "") await user.type(box, text);
}
const save = (user: User, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "저장" }));
const closed = () =>
  waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));
/** What a field's description ids read out. */
const described = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

describe("the page", () => {
  test("session rules group into the mockup's sections with a change button per row", async () => {
    open();
    const nav = await screen.findByRole("navigation", {
      name: "목차",
    });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "기다리는 시간과 일하는 시간",
      "비용",
      "먼저 내주는 기준",
      "작업 공간과 저장본",
      "세션 정리",
      "설치된 프로그램",
      "고급",
    ]);
    const groups = {
      ...SECTION_ROWS,
      keep: [...SECTION_ROWS.keep, ...SECTION_ROWS.history],
      advanced: [...SECTION_ROWS.server, ...SECTION_ROWS.trace],
    };
    for (const id of [
      "time",
      "cost",
      "share",
      "keep",
      "clean",
      "programs",
      "advanced",
    ] as const) {
      const section = document.getElementById(id) as HTMLElement;
      const buttons = within(section)
        .queryAllByRole("button")
        .map((button) => button.getAttribute("aria-label"));
      const switches = within(section)
        .queryAllByRole("switch")
        .map((control) => control.getAttribute("id"));
      const flips = groups[id].filter(
        (name) => limitOf(name).rule.kind === "switch",
      );
      expect(buttons).toEqual(
        groups[id]
          .filter((name) => limitOf(name).rule.kind !== "switch")
          .map((name) => `${title(name)} 변경`),
      );
      expect(switches.length).toBe(flips.length);
      for (const name of flips)
        within(section).getByRole("switch", { name: title(name) });
    }
    // No row saves with another: there is no save button on the page.
    expect(screen.queryByRole("button", { name: "저장" }) === null).toBe(true);
  });

  test("every limit key appears on the page", async () => {
    open();
    await changeButton("wait");
    expect(
      [...NAMES.map((name) => limitOf(name).key), ...NOT_ON_PAGE].sort(),
    ).toEqual([...INSTALLATION_CONFIG_KEYS].sort());
    // The audit log's copy is a row of the audit log's own page.
    expect(
      [...Object.values(SECTION_ROWS).flat(), "auditExport"].sort(),
    ).toEqual([...NAMES].sort());
    for (const name of NAMES) {
      expect(screen.queryAllByText(title(name)).length).toBe(
        name === "auditExport" ? 0 : 1,
      );
    }
  });

  test("a turn has no time to set, in any language", () => {
    for (const messages of [
      executionLimitsKo,
      executionLimitsEn,
      executionLimitsJa,
    ]) {
      expect(
        Object.entries(messages).filter(([, text]) =>
          /턴 시간|turn time|ターンの時間|한 턴 최대/i.test(text),
        ),
      ).toEqual([]);
    }
  });

  test("the installation's lowest isolation level is read out with nothing to change it", async () => {
    open({ ...DEFAULTS, lowest_isolation_level: "standard" });
    const nav = await screen.findByRole("navigation", {
      name: "목차",
    });
    within(nav).getByRole("link", { name: "격리 수준" });
    const section = document.getElementById("isolation") as HTMLElement;
    within(section).getByText("최소 격리 수준");
    within(section).getByText("표준");
    expect(within(section).queryAllByRole("button")).toEqual([]);
    expect(within(section).queryAllByRole("combobox")).toEqual([]);
  });

  test("times and sizes read in the unit a person says them in", async () => {
    open(config({ queue_owner_share_percent: { value: 25 } }));
    for (const [name, text] of [
      ["wait", "30분"],
      ["idle", "2분"],
      ["tokens", "제한 없음"],
      ["cost", "$25.00"],
      ["share", "25%"],
      ["warmSeats", "0개"],
      ["hold", "2분"],
      ["stopped", "1일"],
      ["checkpoint", "10 GB"],
      ["storage", "1 GB"],
      ["cleanup", "삭제하지 않음"],
      ["channelKind", "UTC 04:00"],
      ["redirects", "없음"],
      ["archiveMode", "세어 보기만 함"],
    ] as const) {
      const row = await rowOf(name);
      expect([name, within(row).queryByText(text) !== null]).toEqual([
        name,
        true,
      ]);
    }
  });

  test("an API older than a key gets no row for it, and the rest still save", async () => {
    const {
      packages_redirect_hosts: _hosts,
      session_cleanup_after_days: _cleanup,
      turn_yield_enabled: _yield,
      slack_channel_kind_check_utc_minute: _minute,
      ...older
    } = DEFAULTS;
    const { patches } = open(older as InstallationConfig, {}, "ko", "warn");
    const user = await setupUser();
    const dialog = await openDialog(user, "retries");
    for (const name of [
      "redirects",
      "cleanup",
      "yield",
      "channelKind",
    ] as const) {
      expect(screen.queryByText(title(name)) === null).toBe(true);
    }
    await type(user, input(dialog, "retries"), "3");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ provider_max_retries: 3 }]);
  });

  test("links to what is running, to the cleaned up sessions and to the programs, for whom may read them", async () => {
    const self = me(undefined, "owner");
    open(DEFAULTS, {
      "GET /v1/auth/me": () =>
        json(200, {
          ...self,
          permissions: [
            ...new Set([
              ...self.permissions,
              "usage.installation_read" as const,
              "session.workspace_list" as const,
            ]),
          ],
        }),
    });
    await changeButton("wait");
    for (const [name, href] of [
      ["지금 도는 것", "/operations"],
      ["숨긴 대화", "/sessions/hidden"],
      ["목록 보기", "/settings/workspace/runtime/packages"],
    ] as const) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        href,
      );
    }
  });

  test("without those rights the two links are not there, and the use is never asked for", async () => {
    const self = me(undefined, "owner");
    const { api } = open(DEFAULTS, {
      "GET /v1/auth/me": () =>
        json(200, {
          ...self,
          permissions: self.permissions.filter(
            (permission) =>
              permission !== "usage.installation_read" &&
              permission !== "session.workspace_list",
          ),
        }),
    });
    await changeButton("wait");
    for (const name of ["지금 도는 것", "숨긴 대화"]) {
      expect(screen.queryByRole("link", { name }) === null).toBe(true);
    }
    expect(api.calls.some((call) => call.path === "/v1/limits")).toBe(false);
  });

  test("a member gets no page and nothing is read for one", async () => {
    const { api } = open(DEFAULTS, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { name: "세션 규칙" });
    expect(document.getElementById("time") === null).toBe(true);
    expect(api.calls.some((call) => call.path === API)).toBe(false);
  });
});

describe("a row's own line", () => {
  test("a name that does not explain itself has one line, and the rest is in its dialog", async () => {
    open();
    const row = await rowOf("stall");
    within(row).getByText(executionLimitsKo["limits.stall.row"]);
    expect(row.textContent).not.toContain(
      executionLimitsKo["limits.stall.hint"],
    );
    const dialog = await openDialog(await setupUser(), "stall");
    within(dialog).getByText(
      new RegExp(executionLimitsKo["limits.stall.hint"].slice(0, 20)),
    );
  });

  test("a name that does explain itself has no line", async () => {
    open();
    const row = await rowOf("retries");
    expect(row.textContent).not.toContain(
      executionLimitsKo["limits.retries.hint"],
    );
  });
});

describe("changing one value", () => {
  test("changing one limit sends only that field", async () => {
    const { patches } = open();
    const user = await setupUser();
    const dialog = await openDialog(user, "wait");
    const box = input(dialog, "wait");
    expect(box.value).toBe("30");
    expect(described(box)).toContain("저장한 값이 없어 기본값(30분)을 씁니다.");
    await type(user, box, "2");
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: `${title("wait")}의 단위` }),
      "hour",
    );
    await save(user, dialog);
    await screen.findByText("'사람의 답을 기다리는 시간' 값을 저장했습니다.");
    await closed();
    expect(patches()).toEqual([{ pending_request_ttl_sec: 7200 }]);
    within(await rowOf("wait")).getByText("2시간");
    expect(document.activeElement === (await changeButton("wait"))).toBe(true);
  });

  test("the value as it is closes without a request; the default goes back in with one press", async () => {
    const { patches } = open(
      config({ pending_request_ttl_sec: { value: 7200, saved: true } }),
    );
    const user = await setupUser();
    const same = await openDialog(user, "wait");
    expect(described(input(same, "wait"))).toContain("기본값은 30분입니다.");
    await save(user, same);
    await closed();
    await openDialog(user, "wait");
    await user.keyboard("{Escape}");
    await closed();
    expect(patches()).toEqual([]);

    const dialog = await openDialog(user, "wait");
    await user.click(
      within(dialog).getByRole("button", { name: "기본값으로" }),
    );
    expect(
      within(dialog).queryByRole("button", { name: "기본값으로" }) === null,
    ).toBe(true);
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ pending_request_ttl_sec: 1800 }]);
  });

  test.each([
    ["wait", "0", "1초부터 7일까지 적으세요. 1초 단위까지 적을 수 있습니다."],
    ["cost", "0", "$0.00보다 크고 $1,000,000.00보다 크지 않은 값을 적으세요."],
    [
      "cleanup",
      "29",
      "0(삭제하지 않음) 또는 30일부터 3,650일까지 적으세요. 1일 단위까지 적을 수 있습니다.",
    ],
    ["channelKind", "24:00", "00:00부터 23:59까지 HH:MM으로 적으세요."],
    [
      "redirects",
      "cdn.example.com",
      "한 줄에 하나씩 호스트:포트(예: cdn.example.com:443)를 256개까지 적으세요.",
    ],
  ] as const)(
    "%s refuses %s in its field and sends nothing",
    async (name, text, reason) => {
      const { patches } = open(DEFAULTS, {
        "GET /v1/auth/me": () => json(200, me()),
      });
      const user = await setupUser();
      const dialog = await openDialog(user, name);
      const box = input(dialog, name);
      await type(user, box, text);
      await save(user, dialog);
      expect(described(box)).toContain(reason);
      expect(box.getAttribute("aria-invalid")).toBe("true");
      expect(document.activeElement?.textContent).toBe("저장");
      expect(patches()).toEqual([]);
      // Typing again takes the reason away.
      await user.type(box, "1");
      expect(described(box)).not.toContain(reason);
    },
  );

  test("a refusal of the value goes to the field; any other keeps the dialog and says why", async () => {
    let answer = () => apiError(400, "BAD_REQUEST", "out of range");
    open(DEFAULTS, { [`PATCH ${API}`]: () => answer() });
    const user = await setupUser();
    const dialog = await openDialog(user, "retries");
    const box = input(dialog, "retries");
    await type(user, box, "5");
    await save(user, dialog);
    await waitFor(() => expect(described(box)).toContain("0번부터 10번까지"));
    expect((await refusalNote()).textContent).toContain("0번부터 10번까지");

    answer = () => apiError(503, "SERVICE_UNAVAILABLE", "down");
    await save(user, dialog);
    await waitFor(() =>
      expect(described(box)).not.toContain("0번부터 10번까지"),
    );
    expect((await refusalNote()).textContent).not.toContain("0번부터 10번까지");
    expect(box.value).toBe("5");
  });

  test("a choice sends the value it names, a boolean one as a boolean", async () => {
    const { patches } = open();
    const user = await setupUser();
    for (const [name, option] of [
      ["enforce", "일을 멈춤"],
      ["archiveMode", "실제로 옮김"],
    ] as const) {
      const dialog = await openDialog(user, name);
      await user.selectOptions(input(dialog, name), option);
      await save(user, dialog);
      await closed();
      within(await rowOf(name)).getByText(option);
    }
    expect(patches()).toEqual([
      { workspace_enforce: "fail" },
      { session_archive_dry_run: false },
    ]);
  });
});

describe("a switch", () => {
  const toggle = () =>
    screen.findByRole("switch", { name: title("closeLinks") });

  test("saves at once, only its own key", async () => {
    const { patches } = open();
    const user = await setupUser();
    const control = await toggle();
    expect(control.getAttribute("aria-checked")).toBe("true");
    await user.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
    expect(patches()).toEqual([{ slack_close_links: false }]);
  });

  test("a failed save leaves it where it was and says why beside it", async () => {
    open(DEFAULTS, {
      [`PATCH ${API}`]: () => apiError(503, "SERVICE_UNAVAILABLE", "down"),
    });
    const user = await setupUser();
    await user.click(await toggle());
    await screen.findByRole("alert");
    expect((await toggle()).getAttribute("aria-checked")).toBe("true");
  });

  test("shows what the server answers, with what another owner saved meanwhile", async () => {
    open(DEFAULTS, {
      [`PATCH ${API}`]: () =>
        json(200, {
          ...config({
            slack_close_links: { value: false, saved: true },
            provider_max_retries: { value: 7, saved: true },
          }),
          receipt_id: RECEIPT,
        }),
    });
    const user = await setupUser();
    await user.click(await toggle());
    await within(await rowOf("retries")).findByText("7번");
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
  });
});

describe("a setting with no usable value", () => {
  test("is named above the sections and on its row, with the variable and what stays off, and saves as shown", async () => {
    const { patches } = open(
      config({ pending_request_ttl_sec: { blocked: true } }),
    );
    const user = await setupUser();
    await screen.findByText(
      "저장된 값을 쓸 수 없는 항목이 있습니다: 사람의 답을 기다리는 시간. 그 줄에서 값을 새로 저장하세요.",
    );
    const status = within(await rowOf("wait")).getByRole("status");
    expect(status.textContent).toContain("PENDING_REQUEST_TTL_SEC");
    expect(status.textContent).toContain(
      "세션의 권한 요청과 질문을 받지 않습니다.",
    );
    const dialog = await openDialog(user, "wait");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ pending_request_ttl_sec: 1800 }]);
    expect(within(await rowOf("wait")).queryByRole("status") === null).toBe(
      true,
    );
    expect(screen.queryByText(/저장된 값을 쓸 수 없는/) === null).toBe(true);
  });

  test("names no variable for a key none carried, and a switch is chosen in a dialog", async () => {
    const { patches } = open(config({ turn_yield_enabled: { blocked: true } }));
    const user = await setupUser();
    const row = await rowOf("yield");
    expect(within(row).getByRole("status").textContent).not.toContain(
      "환경 변수",
    );
    expect(within(row).queryByRole("switch") === null).toBe(true);
    const dialog = await openDialog(user, "yield");
    await user.selectOptions(input(dialog, "yield"), "꺼짐");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ turn_yield_enabled: false }]);
    await screen.findByRole("switch", { name: title("yield") });
  });
});

describe("the budget month's time zone", () => {
  test("a pending change says until when the month is cut the old way", async () => {
    const applies = "2027-01-01T00:00:00.000Z";
    open({
      ...config({ budget_time_zone: { value: "Asia/Seoul", saved: true } }),
      budget_time_zone_change: { previous: "UTC", applies_from: applies },
    });
    expect((await rowOf("budgetTimeZone")).textContent).toContain(
      `${formatTimestamp(applies, "ko")}부터 Asia/Seoul 시간대로 달을 나눕니다. 그 전까지는 UTC 기준입니다.`,
    );
  });

  test("a zone the server does not know is refused in the field", async () => {
    open(DEFAULTS, {
      [`PATCH ${API}`]: () => apiError(400, "BAD_REQUEST", "unknown zone"),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, "budgetTimeZone");
    const zones = input(dialog, "budgetTimeZone");
    await user.selectOptions(zones, "Asia/Tokyo");
    await save(user, dialog);
    await waitFor(() =>
      expect(described(zones)).toContain(
        "이 서버가 아는 IANA 시간대 이름을 골라 주세요.",
      ),
    );
  });
});

describe("deleting unused sessions", () => {
  const UNUSED = "/v1/workspace/unused-sessions";
  const primary = (lists: boolean) => ({
    "GET /v1/auth/me": () => {
      const self = me();
      const kept = self.permissions.filter(
        (permission) => permission !== "session.workspace_list",
      );
      return json(200, {
        ...self,
        permissions: lists
          ? [...kept, "session.workspace_list" as const]
          : kept,
      });
    },
  });
  const counted = (fields: Partial<UnusedSessions>) => ({
    [`GET ${UNUSED}`]: () =>
      json(200, { due: 0, more: false, booked: 0, ...fields }),
  });
  const asked = ({ calls }: ReturnType<typeof open>["api"]) =>
    calls.filter(({ path }) => path.startsWith(UNUSED)).map(({ path }) => path);
  const running = config({
    session_cleanup_after_days: { value: 60, saved: true },
  });

  test("[보안] an owner who is not the primary owner finds it locked, with who may change it", async () => {
    open(DEFAULTS, { "GET /v1/auth/me": () => json(200, coAdminMe()) });
    const button = (await changeButton("cleanup")) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(described(button)).toContain("프라이머리 오너만 바꿀 수 있습니다");
    expect(((await changeButton("wait")) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  test.each([
    [DEFAULTS, "안 쓰는 세션 삭제를 켤까요?", "켜기"],
    [running, "안 쓰는 세션을 더 일찍 삭제할까요?", "저장"],
  ] as const)(
    "turning it on or shortening it says how many go right away, and only a yes sends the period (%#)",
    async (now, name, yes) => {
      const { patches, api } = open(now, {
        ...primary(false),
        ...counted({ due: 12 }),
      });
      const user = await setupUser();
      const dialog = await openDialog(user, "cleanup");
      await type(user, input(dialog, "cleanup"), "30");
      await save(user, dialog);
      const window = await screen.findByRole("dialog", { name });
      await within(window).findByText(
        "지금 세션 12개가 30일 넘게 쓰이지 않았습니다. 저장하면 하루 안에 삭제 예정이 됩니다.",
      );
      expect(window.textContent).toContain(
        "30일 동안 쓰지 않은 세션은 삭제 예정이 되고",
      );
      expect(asked(api)).toEqual([UNUSED]);
      expect(patches()).toEqual([]);
      await user.click(within(window).getByRole("button", { name: yes }));
      await waitFor(() =>
        expect(patches()).toEqual([{ session_cleanup_after_days: 30 }]),
      );
      await closed();
    },
  );

  test.each([
    [counted({ due: 1000, more: true }), /^지금 세션 1,000개 이상이 30일/],
    [counted({}), "곧바로 삭제 예정이 될 세션은 없습니다."],
    [
      { [`GET ${UNUSED}`]: () => apiError(503, "INTERNAL", "down") },
      "곧바로 삭제 예정이 될 세션의 수를 세지 못했습니다.",
    ],
  ] as const)(
    "the window says there are more, none, or that they could not be counted (%#)",
    async (routes, words) => {
      open(DEFAULTS, { ...primary(false), ...routes });
      const user = await setupUser();
      const dialog = await openDialog(user, "cleanup");
      await type(user, input(dialog, "cleanup"), "30");
      await save(user, dialog);
      await screen.findByText(words);
    },
  );

  test("a longer period asks nothing", async () => {
    const { patches } = open(running, primary(false));
    const user = await setupUser();
    const dialog = await openDialog(user, "cleanup");
    await type(user, input(dialog, "cleanup"), "90");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ session_cleanup_after_days: 90 }]);
  });

  test("turning it off says how many are still deleted on their day", async () => {
    const { patches } = open(running, {
      ...primary(true),
      ...counted({ booked: 3 }),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, "cleanup");
    const box = input(dialog, "cleanup");
    await type(user, box, "0");
    await within(dialog).findByText(
      "이미 삭제 예정인 세션 3개는 취소하지 않으면 정해진 날에 삭제됩니다.",
    );
    expect(described(box)).toContain("삭제 예정인 세션 3개는");
    within(dialog).getByRole("link", { name: "삭제 예정인 세션 보기" });
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ session_cleanup_after_days: 0 }]);
  });

  test("without a count it is said all the same, and with none nothing is", async () => {
    const warning =
      "이미 삭제 예정인 세션은 취소하지 않으면 정해진 날에 삭제됩니다.";
    open(running, {
      ...primary(false),
      [`GET ${UNUSED}`]: () => apiError(503, "INTERNAL", "down"),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, "cleanup");
    await type(user, input(dialog, "cleanup"), "0");
    await within(dialog).findByText(warning);
    expect(within(dialog).queryByRole("link") === null).toBe(true);
    cleanup();

    const { api } = open(running, { ...primary(true), ...counted({}) });
    const other = await openDialog(user, "cleanup");
    await type(user, input(other, "cleanup"), "0");
    await waitFor(() => expect(asked(api)).toHaveLength(1));
    await waitFor(() =>
      expect(within(other).queryByRole("status") === null).toBe(true),
    );
  });
});

describe("the other addresses for package files", () => {
  const withHosts = (value: string[]) =>
    config({ packages_redirect_hosts: { value, saved: true } });

  test("lines become a list, and clearing them an empty one", async () => {
    const { patches } = open();
    const user = await setupUser();
    const dialog = await openDialog(user, "redirects");
    await type(
      user,
      input(dialog, "redirects"),
      "cdn.example.com:443{enter}files.example.com:8443",
    );
    await save(user, dialog);
    await closed();
    within(await rowOf("redirects")).getByText("주소 2개");
    const again = await openDialog(user, "redirects");
    await type(user, input(again, "redirects"), "");
    await save(user, again);
    await closed();
    expect(patches()).toEqual([
      {
        packages_redirect_hosts: [
          "cdn.example.com:443",
          "files.example.com:8443",
        ],
        expected_packages_redirect_hosts: [],
      },
      {
        packages_redirect_hosts: [],
        expected_packages_redirect_hosts: [
          "cdn.example.com:443",
          "files.example.com:8443",
        ],
      },
    ]);
  });

  test("[보안] a list saved elsewhere since the dialog opened is not put away: the reader is told, sees it, and saves what they typed over it", async () => {
    const { patches, savedElsewhere, services } = open();
    const user = await setupUser();
    const dialog = await openDialog(user, "redirects");
    const box = input(dialog, "redirects");
    await type(user, box, "cdn.example.com:443");
    savedElsewhere(["theirs.example.com:443"]);
    await act(() => services.queryClient.refetchQueries());
    await save(user, dialog);
    await within(dialog).findByText("다른 곳에서 지금 설정을 먼저 바꿨습니다", {
      selector: '[role="alert"] *',
    });
    expect(reasonOf(within(dialog).getByRole("button", { name: "저장" }))).toBe(
      "다른 곳에서 지금 설정을 먼저 바꿨습니다",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await within(dialog).findByText(/^지금 저장된 값: .*theirs\.example\.com/);
    expect(box.value).toBe("cdn.example.com:443");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual(
      [[], ["theirs.example.com:443"]].map((read) => ({
        packages_redirect_hosts: ["cdn.example.com:443"],
        expected_packages_redirect_hosts: read,
      })),
    );
  });

  test("[보안] one a workspace also allows is refused in the field with its name", async () => {
    open(DEFAULTS, {
      [`PATCH ${API}`]: () =>
        apiError(400, "BAD_REQUEST", "overlap", false, {
          reason_code: "allowed_address_overlap",
          issues: [{ path: "packages_redirect_hosts", message: "overlap" }],
          hosts: ["cdn.example.com:443", "[fd00::1]:8443"],
        }),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, "redirects");
    const box = input(dialog, "redirects");
    await type(user, box, "cdn.example.com:443");
    await save(user, dialog);
    await waitFor(() =>
      expect(described(box)).toContain(
        "워크스페이스의 허용 주소에도 있는 주소입니다: cdn.example.com:443, [fd00::1]:8443.",
      ),
    );
  });

  test.each([
    [
      "overlaps alone, from an older API",
      { packages_redirect_overlaps: ["cdn.example.com:443"] },
      "워크스페이스의 허용 주소에도 있는 주소가 저장되어 있습니다: cdn.example.com:443.",
    ],
    [
      "each refusal with its reason, one the web does not know as it came",
      {
        packages_redirect_overlaps: ["cdn.example.com:443"],
        allowed_address_refusals: [
          { host: "cdn.example.com:443", reason: "packages_redirect_host" },
          { host: "github.com:443", reason: "credential_route_host" },
          { host: "d.example.com:443", reason: "toString" },
        ],
      },
      "cdn.example.com:443 (패키지 파일을 받아 올 주소), github.com:443 (자격 증명이 실려 가는 주소), d.example.com:443 (toString)",
    ],
  ])("[보안] warns of %s", async (_, more, text) => {
    open(
      {
        ...withHosts(["cdn.example.com:443"]),
        ...more,
      } as unknown as InstallationConfig,
      {},
      "ko",
      "warn",
    );
    expect(
      within(await rowOf("redirects")).getByRole("status").textContent,
    ).toContain(text);
  });

  test("warns of nothing when the server names none", async () => {
    open({
      ...withHosts(["cdn.example.com:443"]),
      packages_redirect_overlaps: ["cdn.example.com:443"],
      allowed_address_refusals: [],
    });
    expect(
      within(await rowOf("redirects")).queryByRole("status") === null,
    ).toBe(true);
  });
});

describe("rows that only tell", () => {
  const turns = async (over: Partial<InstallationConfig>) => {
    open({ ...DEFAULTS, ...over }, {}, "ko", "warn");
    const row = (await screen.findByText("동시에 답하는 대화 수")).closest(
      "li",
    ) as HTMLElement;
    expect(within(row).queryByRole("button") === null).toBe(true);
    return row.textContent;
  };

  test("the response servers' conversations at once, with when they said so", async () => {
    const at = "2026-12-20T03:00:00.000Z";
    const text = await turns({
      conversation_turns_at_once: 24,
      conversation_runtimes: 3,
      conversation_turns_reported_at: at,
    });
    expect(text).toContain("24개");
    expect(text).toContain("응답 서버 3개가");
    expect(text).toContain(
      `${formatTimestamp(at, "ko")}에 마지막으로 알린 값입니다.`,
    );
  });

  test("a server that never said is not known, and no number is made up", async () => {
    const text = await turns({
      conversation_turns_at_once: null,
      conversation_runtimes: 0,
      conversation_turns_reported_at: null,
    });
    expect(text).toContain("아직 모릅니다.");
    expect(text).not.toMatch(/\d/);
  });

  test("an installation that cannot move history says why, by the rows that would", async () => {
    open({
      ...DEFAULTS,
      session_archive: { available: false, reason: "object_store_disabled" },
    });
    await screen.findByText(/CHECKPOINT_OBJECT_STORE=disabled/);
    expect((await changeButton("archive")).hasAttribute("disabled")).toBe(
      false,
    );
  });
});

describe("the audit log's copy", () => {
  const nothing = () =>
    json(200, { items: [], next_cursor: null, retention_start: null });
  const open = (
    start?: InstallationConfig,
    answers?: Opening[1],
    ...rest: [("ko" | "en" | "ja")?, "warn"?]
  ) =>
    openAt(
      "/audit-log",
      start,
      {
        "GET /v1/audit/events": nothing,
        "GET /v1/audit/actors": nothing,
        "GET /v1/agents": nothing,
        ...answers,
      },
      ...rest,
    );
  const toggle = () =>
    screen.findByRole("switch", { name: title("auditExport") });
  const standing = (
    ...status: Parameters<typeof auditExport>
  ): InstallationConfig => ({
    ...config({ audit_export_enabled: { value: true, saved: true } }),
    audit_export: auditExport(...status),
  });
  const row = async () => (await rowOf("auditExport")).textContent;

  test("off by default, says nothing of how it stands, and turning it on sends only its key", async () => {
    const { patches } = open();
    const control = await toggle();
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(await row()).not.toContain("사본을 만들고");
    await (await setupUser()).click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("true"),
    );
    expect(patches()).toEqual([{ audit_export_enabled: true }]);
  });

  test("without file storage it cannot be turned on, and the row says why", async () => {
    open({
      ...DEFAULTS,
      audit_export: auditExport("unavailable", {
        reason: "object_store_disabled",
      }),
    });
    expect(await toggle()).toHaveProperty("disabled", true);
    expect(await row()).toContain(
      "파일 저장소가 꺼져 있어(CHECKPOINT_OBJECT_STORE=disabled) 켤 수 없습니다.",
    );
  });

  test("running, it says exactly how many records wait, that earlier ones are still read, the last copy, and a storage that locks nothing", async () => {
    open(
      standing("running", {
        waiting_rows: 12345,
        oldest_waiting_at: "2026-12-25T01:00:00.000Z",
        reading_earlier_rows: true,
        last_uploaded_at: "2026-12-25T02:00:00.000Z",
        object_lock: false,
      }),
    );
    await toggle();
    const text = await row();
    for (const part of [
      "사본을 만들고 있습니다.",
      "12,345건",
      formatTimestamp("2026-12-25T01:00:00.000Z", "ko"),
      "더 늘 수 있습니다",
      formatTimestamp("2026-12-25T02:00:00.000Z", "ko"),
      "잠그지 않습니다",
    ])
      expect(text).toContain(part);
  });

  test.each([
    ["object_store_failed", "저장한 것을 확인하지 못했습니다"],
    ["key_missing", "내보내기 키가 없습니다"],
    ["key_differs", "데이터베이스의 것과 다릅니다"],
    ["object_store_disabled", "파일 저장소 설정이 꺼져 있습니다"],
    ["rows_failed", "데이터베이스에서 기록을 읽지 못했거나"],
  ] as const)(
    "stopped by %s, it says since when and why",
    async (reason, why) => {
      open(
        standing("stopped", {
          reason,
          stopped_since: "2026-12-25T01:00:00.000Z",
          waiting_rows: 3,
          oldest_waiting_at: "2026-12-25T01:00:00.000Z",
        }),
      );
      await toggle();
      const notice = within(await rowOf("auditExport")).getByRole("status");
      expect(notice.textContent).toContain(
        `${formatTimestamp("2026-12-25T01:00:00.000Z", "ko")}부터`,
      );
      expect(notice.textContent).toContain(why);
      expect(notice.textContent).toContain("3건");
    },
  );

  test("with no word from the reconciler it says to look there", async () => {
    open(standing("waiting"));
    await toggle();
    expect(await row()).toContain("첫 사본을 만들 차례를 기다립니다");
  });

  // A read writes an audit row, so an open page would keep the copy busy.
  test("the settings are read again by themselves only until the first copy is reported", () => {
    const { refetchInterval } = installationConfigQuery(
      withQueryScope({} as ApiClient, SCOPE),
    );
    if (typeof refetchInterval !== "function") throw new Error("no function");
    const every = (data?: InstallationConfig) =>
      refetchInterval({ state: { data } } as Parameters<
        typeof refetchInterval
      >[0]);
    const checked_at = "2026-12-25T01:00:00.000Z";
    expect(every(standing("waiting", { checked_at: null }))).toBe(15_000);
    for (const data of [
      undefined,
      DEFAULTS,
      standing("waiting", { checked_at }),
      standing("running", { checked_at }),
      standing("stopped", { checked_at, reason: "key_missing" }),
    ])
      expect(every(data)).toBe(false);
  });

  test("an API older than it shows no row for it", async () => {
    const { audit_export: _, audit_export_enabled: __, ...older } = DEFAULTS;
    const { api } = open(older as InstallationConfig, {}, "ko", "warn");
    await screen.findByText("기록 보관");
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === API)).toBe(true),
    );
    expect(screen.queryByText("감사 기록 사본")).toBeNull();
  });
});

describe("the page's data", () => {
  test("each variable name and range equals the contract's", () => {
    for (const name of NAMES) {
      const { key, env, rule } = limitOf(name);
      // A row an earlier migrate blocked still names its variable.
      expect([name, env]).toEqual([name, installationConfigRemovedEnvOf(key)]);
      const { schema, default: fallback } = INSTALLATION_CONFIG[key];
      const takes = (value: unknown) => schema.safeParse(value).success;
      // The default survives the dialog it opens in.
      expect([name, savedValue(rule, draftOf(rule, fallback))]).toEqual([
        name,
        fallback,
      ]);
      if (rule.kind === "number") {
        const [unit] = unitsOf(rule)[0] as [never, number];
        for (const probe of [
          0,
          rule.min - 1,
          rule.min,
          rule.min + 0.5,
          rule.min + 1,
          rule.max,
          rule.max + 1,
        ]) {
          if (probe < 0) continue;
          expect([
            name,
            probe,
            savedValue(rule, { text: `${probe}`, unit }) !== null,
          ]).toEqual([name, probe, takes(probe)]);
        }
      } else if (rule.kind === "choice") {
        expect(rule.values.map(takes)).toEqual(rule.values.map(() => true));
        if ("options" in schema)
          expect<unknown>(schema.options).toEqual(rule.values);
      } else if (rule.kind === "switch") {
        expect([true, false].map(takes)).toEqual([true, true]);
      } else if (rule.kind === "utcTime") {
        for (const [text, minute] of [
          ["00:00", 0],
          ["10:30", 630],
          ["23:59", 1439],
        ] as const) {
          expect(savedValue(rule, { text })).toBe(minute);
          expect(takes(minute)).toBe(true);
          expect(draftOf(rule, minute).text).toBe(text);
        }
        for (const text of ["24:00", "4:00", "10:60", ""]) {
          expect(savedValue(rule, { text })).toBe(null);
        }
      } else if (rule.kind === "hosts") {
        for (const probe of [
          ["a.example:443", "[fd00::1]:8443", "10.0.0.5:1"],
          ["a.example"],
          ["a.example:0"],
          ["a.example:65535"],
          ["a.example:65536"],
          ["-a.example:443"],
          ["a.example.:443"],
          Array.from({ length: 256 }, (_, i) => `h${i}.example:443`),
          Array.from({ length: 257 }, (_, i) => `h${i}.example:443`),
        ]) {
          expect([
            probe,
            savedValue(rule, { text: probe.join("\n") }) !== null,
          ]).toEqual([probe, takes(probe)]);
        }
        expect(
          savedValue(rule, { text: " a.example:443,, b.example:1 " }),
        ).toEqual(["a.example:443", "b.example:1"]);
      }
    }
  });

  test("a unit changes how a value reads, never the value", () => {
    const seconds = LIMITS.stopped.rule as NumberRule;
    const bytes = LIMITS.storage.rule as NumberRule;
    for (const [rule, value, count, unit] of [
      [seconds, 0, 0, "sec"],
      [seconds, 59, 59, "sec"],
      [seconds, 90, 90, "sec"],
      [seconds, 3600, 1, "hour"],
      [seconds, 5400, 90, "min"],
      [seconds, 172_800, 2, "day"],
      [bytes, 1023, 1023, "byte"],
      [bytes, 1024 ** 3, 1, "gb"],
      [bytes, 1536 * 1024 ** 2, 1536, "mb"],
    ] as const) {
      expect(inUnits(rule, value)).toEqual({ count, unit });
      expect(savedValue(rule, draftOf(rule, value))).toBe(
        value === 0 && rule === bytes ? null : value,
      );
    }
    // A fraction of a unit is taken when it is whole in the stored one.
    expect(savedValue(seconds, { text: "1.1", unit: "hour" })).toBe(3960);
    expect(savedValue(seconds, { text: "1.01", unit: "min" })).toBe(null);
    expect(savedValue(bytes, { text: "1.5", unit: "gb" })).toBe(
      1.5 * 1024 ** 3,
    );
    for (const text of ["", "-1", "1e3", "0x10", "1,000"]) {
      expect(savedValue(seconds, { text, unit: "sec" })).toBe(null);
    }
  });
});

test("the wait for new package versions names what it applies to and what it does not, in any language", () => {
  for (const words of [
    executionLimitsKo,
    executionLimitsEn,
    executionLimitsJa,
  ]) {
    for (const held of [
      "npm",
      "PyPI",
      "RubyGems",
      "Go",
      "crates.io",
      "Maven Central",
    ]) {
      expect(words["limits.packageAge.hint"]).toContain(held);
      expect(words["limits.packageAge.detail"]).not.toContain(held);
    }
    expect(words["limits.packageAge.detail"]).toContain("GitHub");
  }
});

test("the Korean words are the glossary's, with no internal name or English term", () => {
  const english =
    /\b(control[- ]host|workers?|schedulers?|checkpoints?|object stores?|objects?|restore[sd]?|volumes?)\b/i;
  expect(
    Object.entries(executionLimitsKo)
      .filter(([, text]) => english.test(text))
      .map(([key]) => key),
  ).toEqual([]);
});
