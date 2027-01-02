import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import {
  INSTALLATION_CONFIG,
  type InstallationConfig,
  type InstallationConfigKey,
  type UnusedSessions,
} from "@werft-ai/contracts";
import { withQueryScope } from "@werft-ai/core";
import { formatTimestamp } from "@werft-ai/ui";
import {
  reasonOf,
  refusalNote,
  refusedFrom,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "../i18n/execution-limits.ts";
import {
  settingRowsEn,
  settingRowsJa,
  settingRowsKo,
} from "../i18n/setting-rows.ts";
import {
  apiError,
  auditExport,
  coAdminMe,
  installationConfig,
  json,
  me,
  memberMe,
  SCOPE,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import type { LimitId } from "./execution-limits-data.ts";

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();
const { installationConfigQuery } = await import("./audit-export-status.tsx");
const { draftOf, inUnits, savedValue, unitsOf } = await import(
  "./execution-limits-data.ts"
);
const { PLACED_SETTINGS, SETTING_PLACES, isLimit } = await import(
  "../menu/setting-places.ts"
);
const { VALUES } = await import("@werft-ai/react");

const PAGE = "/settings/workspace/limits";
const NETWORK = "/settings/workspace/network-access";
const API = "/v1/installation-config";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";

const DEFAULTS = installationConfig();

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
/** The same with [고급] open at a setting inside it. */
const openTo = (id: LimitId, ...opening: Opening) =>
  openAt(`${PAGE}#${id}`, ...opening);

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
        const {
          expected_packages_redirect_hosts: hosts,
          expected_session_archiving: archiving,
          ...changes
        } = (await request.json()) as Record<string, unknown>;
        if (
          Object.entries({
            packages_redirect_hosts: hosts,
            session_archiving: archiving,
          }).some(
            ([key, read]) =>
              key in changes &&
              JSON.stringify(read) !==
                JSON.stringify(current[key as InstallationConfigKey].value),
          )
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
    savedElsewhere: (over: Partial<Record<InstallationConfigKey, unknown>>) => {
      current = {
        ...current,
        ...Object.fromEntries(
          Object.entries(over).map(([key, value]) => [
            key,
            { ...current[key as InstallationConfigKey], value, saved: true },
          ]),
        ),
      };
    },
    patches: () =>
      app.api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
  };
}

type User = Awaited<ReturnType<typeof setupUser>>;

const title = (id: LimitId) => settingRowsKo[`setting.${id}.name`];
const changeButton = (id: LimitId) =>
  screen.findByRole("button", { name: `${title(id)} 변경` });
/** A row by its address, which the search and the docs link to. */
const rowOf = (id: LimitId) =>
  waitFor(() => {
    const row = document.getElementById(id);
    if (!row) throw new Error(`no row: ${id}`);
    return row;
  });
async function openDialog(user: User, id: LimitId) {
  await user.click(await changeButton(id));
  return screen.findByRole("dialog", { name: title(id) });
}
/** What a row says in its window, opened by its [자세히]. */
async function detailsOf(user: User, id: LimitId) {
  await user.click(
    within(await rowOf(id)).getByRole("button", {
      name: `자세히: ${title(id)}`,
    }),
  );
  return screen.findByRole("dialog", { name: title(id) });
}
const input = (dialog: HTMLElement, id: LimitId) =>
  within(dialog).getByLabelText(title(id)) as HTMLInputElement;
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
  const LIMITS = SETTING_PLACES.limits.flatMap(
    ({ sections, advanced = [] }) => [...sections, ...advanced],
  );

  test("the sections and their rows are the placement's, each row with its own control", async () => {
    openTo("turn_stall_after_sec");
    await changeButton("turn_stall_after_sec");
    for (const { id, rows } of LIMITS) {
      const section = document.getElementById(id) as HTMLElement;
      const limits = rows.filter(
        (row) => isLimit(row) || row === "output_retention_days",
      );
      const hidden = true;
      const controls = [
        ...within(section).queryAllByRole("button", { name: / 변경$/, hidden }),
        ...within(section).queryAllByRole("switch", { hidden }),
      ].map((control) => control.closest("li")?.id);
      expect([id, controls.sort()]).toEqual([id, [...limits].sort()]);
      expect(
        [...section.querySelectorAll("li[id]")].map((row) => row.id),
      ).toEqual([...limits]);
    }
    // No row saves with another: there is no save button on the page.
    expect(screen.queryByRole("button", { name: "저장" }) === null).toBe(true);
  });

  test("the menu turns from one part to another, which shows its own rows alone", async () => {
    const { history } = open();
    await changeButton("pending_request_ttl_sec");
    const nav = within(screen.getByRole("navigation", { name: "주요 메뉴" }));
    const user = await setupUser();
    for (const [part, hash, id] of [
      ["보관과 삭제", "keep", "session_cleanup_after_days"],
      ["고급", "advanced", "warm_seats"],
      ["시간과 비용", "cost", "pending_request_ttl_sec"],
    ] as const) {
      await user.click(nav.getByRole("link", { name: part }));
      await screen.findByRole("heading", { level: 1, name: part });
      await changeButton(id);
      expect(history.location.hash).toBe(`#${hash}`);
      expect(
        nav.getByRole("link", { name: part }).getAttribute("aria-current"),
      ).toBe("page");
    }
    expect(
      screen.queryByRole("button", { name: `${title("warm_seats")} 변경` }) ===
        null,
    ).toBe(true);
  });

  test("a value that cannot be used is named with a way to its row, in another part too", async () => {
    open(config({ warm_seats: { blocked: true } }));
    await (await setupUser()).click(
      await screen.findByRole("link", { name: title("warm_seats") }),
    );
    await changeButton("warm_seats");
  });

  test("a turn has no time to set, in any language", () => {
    for (const messages of [
      { ...executionLimitsKo, ...settingRowsKo },
      { ...executionLimitsEn, ...settingRowsEn },
      { ...executionLimitsJa, ...settingRowsJa },
    ]) {
      expect(
        Object.entries(messages).filter(([, text]) =>
          /턴 시간|turn time|ターンの時間|한 턴 최대/i.test(text),
        ),
      ).toEqual([]);
    }
  });

  test("the installation's lowest isolation level is read out with nothing to change it", async () => {
    openAt(`${PAGE}#isolation`, {
      ...DEFAULTS,
      lowest_isolation_level: "standard",
    });
    await screen.findByRole("heading", { level: 2, name: "격리 수준" });
    const section = document.getElementById("isolation") as HTMLElement;
    within(section).getByText("최소 격리 수준");
    within(section).getByText("표준");
    expect(within(section).queryAllByRole("button").length).toBe(0);
    expect(within(section).queryAllByRole("combobox").length).toBe(0);
  });

  test("times and sizes read in the unit a person says them in", async () => {
    openTo("warm_seats", config({ queue_owner_share_percent: { value: 25 } }));
    for (const [id, text] of [
      ["pending_request_ttl_sec", "30분"],
      ["worker_idle_sec", "2분"],
      ["session_token_limit", "제한 없음"],
      ["session_cost_limit_usd", "$25.00"],
      ["queue_owner_share_percent", "25%"],
      ["warm_seats", "0개"],
      ["workspace_stopped_ttl_sec", "1일"],
      ["checkpoint_workspace_limit_bytes", "10 GB"],
      ["storage_limit_bytes", "1 GB"],
      ["session_cleanup_after_days", "삭제하지 않음"],
      ["session_archiving", "180일 · 건수만 확인"],
      ["workspace_enforce", "기록만 남김"],
    ] as const)
      expect([id, within(await rowOf(id)).queryByText(text) !== null]).toEqual([
        id,
        true,
      ]);
  });

  test("an API older than a key gets no row for it, and the rest still save", async () => {
    const {
      session_archiving: _archiving,
      session_cleanup_after_days: _cleanup,
      turn_yield_enabled: _yield,
      ...older
    } = DEFAULTS;
    const { patches } = openTo(
      "provider_max_retries",
      older as InstallationConfig,
      {},
      "ko",
      "warn",
    );
    const user = await setupUser();
    const dialog = await openDialog(user, "provider_max_retries");
    for (const id of [
      "session_archiving",
      "session_cleanup_after_days",
      "turn_yield_enabled",
    ] as const)
      expect(screen.queryByText(title(id)) === null).toBe(true);
    await type(user, input(dialog, "provider_max_retries"), "3");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ provider_max_retries: 3 }]);
  });

  test("links to what is running, to the cleaned up sessions and to the programs, for whom may read them", async () => {
    const self = me(undefined, "owner");
    openTo("warm_seats", DEFAULTS, {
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
    await changeButton("warm_seats");
    const main = within(screen.getByRole("main"));
    for (const [name, href] of [
      ["실행 현황", "/operations"],
      ["숨긴 대화", "/sessions/hidden"],
      ["목록 보기", "/settings/workspace/runtime/packages"],
    ] as const)
      expect(
        main.getByRole("link", { name, hidden: true }).getAttribute("href"),
      ).toBe(href);
  });

  test("without those rights the two links are not there, and the use is never asked for", async () => {
    const self = me(undefined, "owner");
    const { api } = openTo("warm_seats", DEFAULTS, {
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
    await changeButton("warm_seats");
    const main = within(screen.getByRole("main"));
    for (const name of ["실행 현황", "숨긴 대화"])
      expect(main.queryByRole("link", { name, hidden: true }) === null).toBe(
        true,
      );
    expect(api.calls.some((call) => call.path === "/v1/limits")).toBe(false);
  });

  test("a member gets no page and nothing is read for one", async () => {
    const { api } = open(DEFAULTS, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { name: "세션 규칙" });
    expect(document.getElementById("cost") === null).toBe(true);
    expect(api.calls.some((call) => call.path === API)).toBe(false);
  });
});

test("a row has one short line, and the rest is in its window", async () => {
  openTo("turn_stall_after_sec");
  const row = await rowOf("turn_stall_after_sec");
  within(row).getByText(settingRowsKo["setting.turn_stall_after_sec.row"]);
  const more = "긴 빌드를 돌리면 더 길게 잡습니다.";
  expect(row.textContent).not.toContain(more);
  const dialog = await openDialog(await setupUser(), "turn_stall_after_sec");
  expect(dialog.textContent).toContain(more);
});

describe("changing one value", () => {
  test("changing one limit sends only that field", async () => {
    const { patches } = open();
    const user = await setupUser();
    const id = "pending_request_ttl_sec";
    const dialog = await openDialog(user, id);
    const box = input(dialog, id);
    expect(box.value).toBe("30");
    expect(described(box)).toContain("저장한 값이 없어 기본값(30분)을 씁니다.");
    await type(user, box, "2");
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: `${title(id)}의 단위` }),
      "hour",
    );
    await save(user, dialog);
    await screen.findByText("'답변 대기 시간' 값을 저장했습니다.");
    await closed();
    expect(patches()).toEqual([{ pending_request_ttl_sec: 7200 }]);
    within(await rowOf(id)).getByText("2시간");
    expect(document.activeElement === (await changeButton(id))).toBe(true);
  });

  test("a keyboard alone changes a value and saves it, and the focus is back on its row", async () => {
    const { patches } = open();
    const user = await setupUser();
    const id = "pending_request_ttl_sec";
    await rowOf(id);
    const tabTo = async (wanted: () => Element | null) => {
      for (let presses = 0; presses < 200; presses++) {
        if (wanted() !== null && document.activeElement === wanted()) return;
        await user.tab();
      }
      throw new Error("no Tab reached it");
    };
    const opener = await changeButton(id);
    await tabTo(() => opener);
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    await tabTo(() => input(dialog, id));
    await user.keyboard("{Control>}a{/Control}45{Enter}");
    await closed();
    expect(patches()).toEqual([{ pending_request_ttl_sec: 2700 }]);
    within(await rowOf(id)).getByText("45분");
    await waitFor(async () =>
      expect(document.activeElement === (await changeButton(id))).toBe(true),
    );
  });

  test("the value as it is closes without a request; the default goes back in with one press", async () => {
    const id = "pending_request_ttl_sec";
    const { patches } = open(config({ [id]: { value: 7200, saved: true } }));
    const user = await setupUser();
    const same = await openDialog(user, id);
    expect(described(input(same, id))).toContain("기본값은 30분입니다.");
    await save(user, same);
    await closed();
    await openDialog(user, id);
    await user.keyboard("{Escape}");
    await closed();
    expect(patches()).toEqual([]);

    const dialog = await openDialog(user, id);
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
    [
      "pending_request_ttl_sec",
      "0",
      "1초부터 7일까지 적으세요. 1초 단위까지 적을 수 있습니다.",
    ],
    [
      "session_cost_limit_usd",
      "0",
      "$0.00보다 크고 $1,000,000.00보다 크지 않은 값을 적으세요.",
    ],
    [
      "session_cleanup_after_days",
      "29",
      "0(삭제하지 않음) 또는 30일부터 3,650일까지 적으세요. 1일 단위까지 적을 수 있습니다.",
    ],
    [
      "session_archiving",
      "0",
      "30일부터 3,650일까지 적으세요. 1일 단위까지 적을 수 있습니다.",
    ],
  ] as const)(
    "%s refuses %s in its field and sends nothing",
    async (id, text, reason) => {
      const { patches } = openTo(id, DEFAULTS, {
        "GET /v1/auth/me": () => json(200, me()),
      });
      const user = await setupUser();
      const dialog = await openDialog(user, id);
      const box = (
        id === "session_archiving"
          ? within(dialog).getByLabelText("쉰 기간")
          : input(dialog, id)
      ) as HTMLInputElement;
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
    const id = "provider_max_retries";
    openTo(id, DEFAULTS, { [`PATCH ${API}`]: () => answer() });
    const user = await setupUser();
    const dialog = await openDialog(user, id);
    const box = input(dialog, id);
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

  test("a choice sends the value it names", async () => {
    const { patches } = openTo("workspace_enforce");
    const user = await setupUser();
    const dialog = await openDialog(user, "workspace_enforce");
    await user.selectOptions(input(dialog, "workspace_enforce"), "일을 멈춤");
    await save(user, dialog);
    await closed();
    within(await rowOf("workspace_enforce")).getByText("일을 멈춤");
    expect(patches()).toEqual([{ workspace_enforce: "fail" }]);
  });
});

describe("the budget month's time zone, on the general page", () => {
  const GENERAL = "/settings/workspace";
  const ID = "budget_time_zone";
  const memory = {
    [`GET /v1/workspaces/${me().workspace?.id}/memory-ceiling`]: () =>
      json(200, { access_ceiling: "read_write" }),
  };

  test("a change sends only its key, and its row then says from when", async () => {
    const { patches } = openAt(GENERAL, DEFAULTS, memory);
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    await user.selectOptions(input(dialog, ID), "Asia/Seoul");
    await save(user, dialog);
    await closed();
    within(await rowOf(ID)).getByText("Asia/Seoul");
    expect(patches()).toEqual([{ [ID]: "Asia/Seoul" }]);
  });

  test("a pending change says until when the month is cut the old way", async () => {
    const applies = "2027-01-01T00:00:00.000Z";
    openAt(
      GENERAL,
      {
        ...config({ [ID]: { value: "Asia/Seoul", saved: true } }),
        budget_time_zone_change: { previous: "UTC", applies_from: applies },
      },
      memory,
    );
    const said = `${formatTimestamp(applies, "ko")}부터 Asia/Seoul 시간대로 달을 나눕니다. 그 전까지는 UTC 기준입니다.`;
    await waitFor(async () =>
      expect((await rowOf(ID)).textContent).toContain(said),
    );
  });

  test("a zone the server does not know is refused in the field", async () => {
    openAt(GENERAL, DEFAULTS, {
      ...memory,
      [`PATCH ${API}`]: () => apiError(400, "BAD_REQUEST", "unknown zone"),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    const zones = input(dialog, ID);
    await user.selectOptions(zones, "Asia/Tokyo");
    await save(user, dialog);
    await waitFor(() =>
      expect(described(zones)).toContain(
        "이 서버가 아는 IANA 시간대 이름을 골라 주세요.",
      ),
    );
  });
});

describe("how many conversations the response servers answer at once", () => {
  const turns = async (over: Partial<InstallationConfig>) => {
    openAt(
      "/settings/workspace/conversation-runtimes",
      { ...DEFAULTS, ...over },
      {
        "GET /v1/conversation-runtime-tokens": () => json(200, { tokens: [] }),
      },
    );
    const row = (await screen.findByText("동시 대화 수")).closest(
      "li",
    ) as HTMLElement;
    expect(within(row).queryByRole("button") === null).toBe(true);
    return row.textContent;
  };

  test("the number, over how many servers, and when they said so", async () => {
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
});

describe("moving records", () => {
  const ID = "session_archiving";
  const pick = (user: User, dialog: HTMLElement, name: string) =>
    user.click(within(dialog).getByRole("radio", { name }));

  // Counting never turns into moving, whatever was saved before.
  test.each([
    [{ mode: "off" }, "옮기지 않음"],
    [{ mode: "count", after_days: 90 }, "90일 · 건수만 확인"],
    [{ mode: "move", after_days: 90 }, "90일 · 실제로 옮기기"],
  ] as const)(
    "%j reads as itself, and saving each of the three sends just that",
    async (value, text) => {
      const { patches } = openTo(ID, config({ [ID]: { value, saved: true } }));
      const user = await setupUser();
      within(await rowOf(ID)).getByText(text);
      const days = value.mode === "off" ? 180 : value.after_days;
      let read: unknown = value;
      const sent: unknown[] = [];
      for (const [name, next] of [
        ["건수만 확인", { mode: "count", after_days: days }],
        ["옮기지 않음", { mode: "off" }],
        ["실제로 옮기기", { mode: "move", after_days: 180 }],
      ] as const) {
        const dialog = await openDialog(user, ID);
        await pick(user, dialog, name);
        await save(user, dialog);
        await closed();
        if (JSON.stringify(next) !== JSON.stringify(value) || sent.length > 0)
          sent.push({ [ID]: next, expected_session_archiving: read });
        read = next;
      }
      expect(patches()).toEqual(sent);
    },
  );

  test("days changed in a window opened before someone else chose to only count are refused, and that choice is shown and stays", async () => {
    const count = { mode: "count", after_days: 90 };
    const { patches, savedElsewhere } = openTo(
      ID,
      config({
        [ID]: { value: { mode: "move", after_days: 90 }, saved: true },
      }),
    );
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    savedElsewhere({ [ID]: count });
    const days = within(dialog).getByLabelText("쉰 기간") as HTMLInputElement;
    await type(user, days, "365");
    await save(user, dialog);
    await user.click(
      await within(dialog).findByRole("button", { name: "최신 상태 불러오기" }),
    );
    await within(dialog).findByText("지금 저장된 값: 90일 · 건수만 확인");
    within(await rowOf(ID)).getByText("90일 · 건수만 확인");
    await pick(user, dialog, "건수만 확인");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([
      {
        [ID]: { mode: "move", after_days: 365 },
        expected_session_archiving: { mode: "move", after_days: 90 },
      },
      {
        [ID]: { mode: "count", after_days: 365 },
        expected_session_archiving: count,
      },
    ]);
  });

  test("the days stand only under what uses them, and moving says it deletes from the database before it is saved", async () => {
    openTo(ID);
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    expect(dialog.textContent).toContain(
      "파일 저장소로 옮기고 데이터베이스에서 지웁니다.",
    );
    await type(
      user,
      within(dialog).getByLabelText("쉰 기간") as HTMLInputElement,
      "30",
    );
    await pick(user, dialog, "옮기지 않음");
    expect(within(dialog).queryByLabelText("쉰 기간") === null).toBe(true);
    await pick(user, dialog, "실제로 옮기기");
    expect(
      (within(dialog).getByLabelText("쉰 기간") as HTMLInputElement).value,
    ).toBe("30");
  });

  test("an installation that cannot move them says why, and still saves", async () => {
    openTo(ID, {
      ...DEFAULTS,
      session_archive: { available: false, reason: "object_store_disabled" },
    });
    within(await rowOf(ID)).getByText("경고");
    const details = await detailsOf(await setupUser(), ID);
    within(details).getByText(/CHECKPOINT_OBJECT_STORE=disabled/);
    await (await setupUser()).keyboard("{Escape}");
    await closed();
    expect((await changeButton(ID)).hasAttribute("disabled")).toBe(false);
  });
});

describe("a switch", () => {
  const ID = "turn_yield_enabled";
  const toggle = () => screen.findByRole("switch", { name: title(ID) });

  test("saves at once, only its own key", async () => {
    const { patches } = openTo(ID);
    const user = await setupUser();
    const control = await toggle();
    expect(control.getAttribute("aria-checked")).toBe("true");
    await user.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
    expect(patches()).toEqual([{ turn_yield_enabled: false }]);
  });

  test("a failed save leaves it where it was and says why beside it", async () => {
    openTo(ID, DEFAULTS, {
      [`PATCH ${API}`]: () => apiError(503, "SERVICE_UNAVAILABLE", "down"),
    });
    const user = await setupUser();
    await user.click(await toggle());
    await refusalNote();
    expect(refusedFrom() === (await toggle())).toBe(true);
    expect((await toggle()).getAttribute("aria-checked")).toBe("true");
  });

  test("shows what the server answers, with what another owner saved meanwhile", async () => {
    openTo(ID, DEFAULTS, {
      [`PATCH ${API}`]: () =>
        json(200, {
          ...config({
            turn_yield_enabled: { value: false, saved: true },
            provider_max_retries: { value: 7, saved: true },
          }),
          receipt_id: RECEIPT,
        }),
    });
    const user = await setupUser();
    await user.click(await toggle());
    await within(await rowOf("provider_max_retries")).findByText("7번");
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
  });
});

describe("a setting with no usable value", () => {
  test("is named above the sections and on its row, with the variable and what stays off, and saves as shown", async () => {
    const id = "pending_request_ttl_sec";
    const { patches } = open(config({ [id]: { blocked: true } }));
    const user = await setupUser();
    const notice = await screen.findByText(
      /^저장된 값을 쓸 수 없는 항목이 있습니다/,
    );
    expect(notice.textContent).toBe(
      "저장된 값을 쓸 수 없는 항목이 있습니다: 답변 대기 시간. 그 줄에서 값을 새로 저장하세요.",
    );
    // The row may be in another part of the page.
    expect(
      within(notice)
        .getByRole("link", { name: "답변 대기 시간" })
        .getAttribute("href"),
    ).toBe(`/settings/workspace/limits#${id}`);
    within(await rowOf(id)).getByText("쓸 수 없는 값");
    const details = await detailsOf(user, id);
    const status = within(details).getByRole("status");
    expect(status.textContent).toContain("PENDING_REQUEST_TTL_SEC");
    expect(status.textContent).toContain(
      "세션의 권한 요청과 질문을 받지 않습니다.",
    );
    await user.keyboard("{Escape}");
    await closed();
    const dialog = await openDialog(user, id);
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ pending_request_ttl_sec: 1800 }]);
    expect(within(await rowOf(id)).queryByText("쓸 수 없는 값") === null).toBe(
      true,
    );
    expect(screen.queryByText(/저장된 값을 쓸 수 없는/) === null).toBe(true);
  });

  test("names no variable for a key none carried, and a switch is chosen in a dialog", async () => {
    const id = "turn_yield_enabled";
    const { patches } = openTo(id, config({ [id]: { blocked: true } }));
    const user = await setupUser();
    expect(within(await rowOf(id)).queryByRole("switch") === null).toBe(true);
    const details = await detailsOf(user, id);
    expect(within(details).getByRole("status").textContent).not.toContain(
      "환경 변수",
    );
    await user.keyboard("{Escape}");
    await closed();
    const dialog = await openDialog(user, id);
    await user.selectOptions(input(dialog, id), "끔");
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ turn_yield_enabled: false }]);
    await screen.findByRole("switch", { name: title(id) });
  });
});

describe("deleting unused sessions", () => {
  const ID = "session_cleanup_after_days";
  const open = (...opening: Opening) => openTo(ID, ...opening);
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
  const running = config({ [ID]: { value: 60, saved: true } });

  test("[보안] an owner who is not the primary owner finds it locked, with who may change it", async () => {
    open(DEFAULTS, { "GET /v1/auth/me": () => json(200, coAdminMe()) });
    const button = (await changeButton(ID)) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(described(button)).toContain("프라이머리 오너만 바꿀 수 있습니다");
    const other = within(await rowOf("pending_request_ttl_sec")).getByRole(
      "button",
      { name: /변경$/, hidden: true },
    );
    expect((other as HTMLButtonElement).disabled).toBe(false);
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
      const dialog = await openDialog(user, ID);
      await type(user, input(dialog, ID), "30");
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
      const dialog = await openDialog(user, ID);
      await type(user, input(dialog, ID), "30");
      await save(user, dialog);
      await screen.findByText(words);
    },
  );

  test("a longer period asks nothing, and says which sessions it keeps", async () => {
    const { patches } = open(running, {
      ...primary(false),
      ...counted({ booked: 3 }),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    const box = input(dialog, ID);
    await type(user, box, "90");
    expect(described(box)).toContain(
      "새 기간으로는 삭제할 때가 아닌 것의 예정이 한 시간 안에 풀립니다.",
    );
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ session_cleanup_after_days: 90 }]);
  });

  test("turning it off says how many are kept after all", async () => {
    const { patches } = open(running, {
      ...primary(true),
      ...counted({ booked: 3 }),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    const box = input(dialog, ID);
    await type(user, box, "0");
    await within(dialog).findByText(
      "저장하면 삭제 예정인 세션 3개의 예정이 한 시간 안에 풀립니다. 이미 삭제가 시작된 세션은 되살릴 수 없습니다.",
    );
    expect(described(box)).toContain("삭제 예정인 세션 3개의");
    within(dialog).getByRole("link", { name: "삭제 예정인 세션 보기" });
    await save(user, dialog);
    await closed();
    expect(patches()).toEqual([{ session_cleanup_after_days: 0 }]);
  });

  test("without a count it is said all the same, and with none nothing is", async () => {
    const warning =
      "저장하면 삭제 예정인 세션의 예정이 한 시간 안에 풀립니다. 이미 삭제가 시작된 세션은 되살릴 수 없습니다.";
    open(running, {
      ...primary(false),
      [`GET ${UNUSED}`]: () => apiError(503, "INTERNAL", "down"),
    });
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    await type(user, input(dialog, ID), "0");
    await within(dialog).findByText(warning);
    expect(within(dialog).queryByRole("link") === null).toBe(true);
    cleanup();

    const { api } = open(running, { ...primary(true), ...counted({}) });
    const other = await openDialog(user, ID);
    await type(user, input(other, ID), "0");
    await waitFor(() => expect(asked(api)).toHaveLength(1));
    await waitFor(() =>
      expect(within(other).queryByRole("status") === null).toBe(true),
    );
  });
});

describe("the extra addresses for package files", () => {
  const ID = "packages_redirect_hosts";
  const open = (
    start?: InstallationConfig,
    answers?: Opening[1],
    ...rest: [("ko" | "en" | "ja")?, "warn"?]
  ) =>
    openAt(
      NETWORK,
      start,
      {
        "GET /v1/workspace/egress-destinations": () => json(200, { items: [] }),
        "GET /v1/workspace/egress-ca": () =>
          json(200, { items: [], waiting: false }),
        "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
        ...answers,
      },
      ...rest,
    );
  const withHosts = (value: string[]) =>
    config({ [ID]: { value, saved: true } });

  test("lines become a list, and clearing them an empty one", async () => {
    const { patches } = open();
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    await type(
      user,
      input(dialog, ID),
      "cdn.example.com:443{enter}files.example.com:8443",
    );
    await save(user, dialog);
    await closed();
    within(await rowOf(ID)).getByText("주소 2개");
    const again = await openDialog(user, ID);
    await type(user, input(again, ID), "");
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

  test("one without a port is refused in its field", async () => {
    const { patches } = open();
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    const box = input(dialog, ID);
    await type(user, box, "cdn.example.com");
    await save(user, dialog);
    expect(described(box)).toContain(
      "한 줄에 하나씩 호스트:포트(예: cdn.example.com:443)를 256개까지 적으세요.",
    );
    expect(patches()).toEqual([]);
  });

  test("[보안] a list saved elsewhere since the dialog opened is not put away: the reader is told, sees it, and saves what they typed over it", async () => {
    const { patches, savedElsewhere, services } = open();
    const user = await setupUser();
    const dialog = await openDialog(user, ID);
    const box = input(dialog, ID);
    await type(user, box, "cdn.example.com:443");
    savedElsewhere({ [ID]: ["theirs.example.com:443"] });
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
    const dialog = await openDialog(user, ID);
    const box = input(dialog, ID);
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
    within(await rowOf(ID)).getByText("경고");
    const details = await detailsOf(await setupUser(), ID);
    expect(within(details).getByRole("status").textContent).toContain(text);
  });

  test("warns of nothing when the server names none", async () => {
    open({
      ...withHosts(["cdn.example.com:443"]),
      packages_redirect_overlaps: ["cdn.example.com:443"],
      allowed_address_refusals: [],
    });
    expect(within(await rowOf(ID)).queryByText("경고") === null).toBe(true);
  });
});

describe("the audit log's copy", () => {
  const ID = "audit_export_enabled";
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
  const toggle = () => screen.findByRole("switch", { name: title(ID) });
  const standing = (
    ...status: Parameters<typeof auditExport>
  ): InstallationConfig => ({
    ...config({ [ID]: { value: true, saved: true } }),
    audit_export: auditExport(...status),
  });

  test("off by default, says nothing of how it stands, and turning it on sends only its key", async () => {
    const { patches } = open();
    const control = await toggle();
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect((await rowOf(ID)).textContent).not.toContain("사본을 만들고");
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
    expect((await detailsOf(await setupUser(), ID)).textContent).toContain(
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
    const text = (await detailsOf(await setupUser(), ID)).textContent;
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
      within(await rowOf(ID)).getByText("경고");
      const details = await detailsOf(await setupUser(), ID);
      const notice = within(details).getByRole("status");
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
    expect((await detailsOf(await setupUser(), ID)).textContent).toContain(
      "첫 사본을 만들 차례를 기다립니다",
    );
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
    await rowOf("audit_retention_days" as LimitId);
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === API)).toBe(true),
    );
    expect(document.getElementById(ID) === null).toBe(true);
  });
});

describe("what a field takes is what the server takes", () => {
  const LIMIT_IDS = PLACED_SETTINGS.map(({ id }) => id).filter(isLimit);
  const takes = (id: LimitId, value: unknown) =>
    INSTALLATION_CONFIG[id].schema.safeParse(value).success;

  test.each(LIMIT_IDS)("%s", (id) => {
    const rule = VALUES[id];
    const fallback = INSTALLATION_CONFIG[id].default;
    // The default survives the window it opens in.
    expect<unknown>(savedValue(rule, draftOf(rule, fallback))).toEqual(
      fallback,
    );
    const days = (after_days: number) => ({ mode: "move", after_days });
    const number = rule.kind === "group" ? rule.fields.after_days : rule;
    if (number.kind === "number") {
      const unit = unitsOf(number)[0]?.[0];
      for (const probe of [
        0,
        number.min,
        number.min + 0.5,
        number.min + 1,
        number.max,
        number.max + 1,
      ])
        expect([
          probe,
          savedValue(rule, {
            text: `${probe}`,
            mode: "move",
            ...(unit && { unit }),
          }) !== null,
        ]).toEqual([
          probe,
          takes(id, rule.kind === "group" ? days(probe) : probe),
        ]);
    }
    if (rule.kind === "choice")
      for (const option of rule.values) {
        expect<unknown>(savedValue(rule, { text: option })).toBe(option);
        expect(takes(id, option)).toBe(true);
      }
    if (rule.kind === "lines")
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
      ])
        expect([
          probe,
          savedValue(rule, { text: probe.join("\n") }) !== null,
        ]).toEqual([probe, takes(id, probe)]);
  });

  test("hosts are kept apart by lines or commas", () => {
    expect(
      savedValue(VALUES.packages_redirect_hosts, {
        text: " a.example:443,, b.example:1 ",
      }),
    ).toEqual(["a.example:443", "b.example:1"]);
  });

  test("English says days whole, and one of them as one", async () => {
    openTo(
      "session_archiving",
      config({
        session_archiving: { value: { mode: "count", after_days: 90 } },
      }),
      {},
      "en",
    );
    within(await rowOf("session_archiving")).getByText(/^90 days · /);
    within(await rowOf("workspace_stopped_ttl_sec")).getByText("1 day");
  });

  test("a unit changes how a value reads, never the value", () => {
    const seconds = VALUES.workspace_stopped_ttl_sec;
    const bytes = VALUES.storage_limit_bytes;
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
      expect(savedValue(rule, draftOf(rule, value))).toBe(value);
    }
    // A fraction of a unit is taken when it is whole in the stored one.
    expect(savedValue(seconds, { text: "1.1", unit: "hour" })).toBe(3960);
    expect(savedValue(seconds, { text: "1.01", unit: "min" })).toBe(null);
    expect(savedValue(bytes, { text: "1.5", unit: "gb" })).toBe(
      1.5 * 1024 ** 3,
    );
    for (const text of ["", "-1", "1e3", "0x10", "1,000"])
      expect(savedValue(seconds, { text, unit: "sec" })).toBe(null);
  });
});

describe("how long output files are kept", () => {
  const TITLE = "결과물 보존 기간";
  const LOST = "기간이 지나 삭제된 파일은 되살릴 수 없습니다.";
  const NEW =
    "바꾸면 새로 모이는 결과물부터 적용됩니다. 이미 모인 결과물에는 적용되지 않습니다.";
  const SAVE = `/v1/workspaces/${me().workspace?.id}/output-retention`;
  const button = () =>
    screen.findByRole("button", {
      name: `${TITLE} 변경`,
    }) as Promise<HTMLButtonElement>;

  /** A server that keeps the period, as the primary owner sees it. */
  function kept(start: number | null | undefined) {
    let days = start;
    const sent: unknown[] = [];
    openTo("session_cleanup_after_days", DEFAULTS, {
      "GET /v1/auth/me": () => {
        const self = me();
        if (!self.workspace) throw new Error("no workspace");
        return json(200, {
          ...self,
          workspace: {
            ...self.workspace,
            settings: {
              ...self.workspace.settings,
              output_retention_days: days,
            },
          },
        });
      },
      [`POST ${SAVE}`]: async (request) => {
        const body = (await request.json()) as {
          output_retention_days: number | null;
        };
        sent.push(body);
        days = body.output_retention_days;
        return json(200, { ...body, receipt_id: RECEIPT });
      },
    });
    return sent;
  }
  const openPeriods = async (user: User) => {
    await user.click(await button());
    const dialog = await screen.findByRole("dialog", { name: TITLE });
    return {
      dialog,
      choice: within(dialog).getByLabelText(TITLE) as HTMLSelectElement,
    };
  };

  test("the primary owner reads what a period does before saving it", async () => {
    const sent = kept(null);
    const user = await setupUser();
    expect(
      (await button()).closest("li")?.previousElementSibling?.id ?? null,
    ).toBe("session_cleanup_after_days");
    const { dialog, choice } = await openPeriods(user);
    expect([...choice.options].map(({ text }) => text)).toEqual([
      "삭제하지 않음",
      "7일",
      "30일",
      "90일",
    ]);
    await user.selectOptions(choice, "30");
    expect(described(choice)).toContain(LOST);
    expect(described(choice)).toContain(NEW);
    expect(sent).toEqual([]);
    await save(user, dialog);
    await closed();
    expect(sent).toEqual([{ output_retention_days: 30 }]);
    await waitFor(() =>
      expect(
        document.getElementById("output_retention_days")?.textContent,
      ).toContain("30일"),
    );
  });

  test("the row and its window say it is for this workspace, beside a page that is for them all", async () => {
    kept(null);
    const user = await setupUser();
    const row = (await button()).closest("li");
    expect(row?.textContent).toContain("이 워크스페이스에만 적용됩니다.");
    const { dialog } = await openPeriods(user);
    expect(described(dialog)).toContain("이 워크스페이스에만 적용됩니다.");
    for (const [page, rows] of [
      [executionLimitsKo, settingRowsKo],
      [executionLimitsEn, settingRowsEn],
      [executionLimitsJa, settingRowsJa],
    ] as const) {
      expect(page["limits.description"]).toMatch(
        /따로 적힌 설정이 아니면|unless a setting says otherwise|個別に記載のある設定を除き/,
      );
      expect(rows["setting.output_retention_days.hint"]).toMatch(
        /^(이 워크스페이스에만|Applies to this workspace only\.|このワークスペースにのみ)/,
      );
    }
  });

  test("going back to keeping them says every scheduled deletion is canceled", async () => {
    const sent = kept(7);
    const user = await setupUser();
    const { dialog, choice } = await openPeriods(user);
    expect(described(choice)).not.toContain("취소");
    await user.selectOptions(choice, "never");
    expect(described(choice)).toContain(
      "이미 정해진 삭제 예정도 모두 취소됩니다.",
    );
    await save(user, dialog);
    await closed();
    expect(sent).toEqual([{ output_retention_days: null }]);
  });

  test("the focus is back on the row once its window closes, saved or not", async () => {
    kept(null);
    const user = await setupUser();
    await openPeriods(user);
    await user.keyboard("{Escape}");
    await closed();
    await waitFor(async () =>
      expect(document.activeElement === (await button())).toBe(true),
    );
    const { dialog, choice } = await openPeriods(user);
    await user.selectOptions(choice, "30");
    await save(user, dialog);
    await closed();
    await waitFor(async () =>
      expect(document.activeElement === (await button())).toBe(true),
    );
  });

  test("[보안] another owner finds it locked, with who may change it", async () => {
    openTo("session_cleanup_after_days", DEFAULTS, {
      "GET /v1/auth/me": () => json(200, coAdminMe()),
    });
    const change = await button();
    expect(change.disabled).toBe(true);
    expect(described(change)).toContain("프라이머리 오너만 바꿀 수 있습니다");
  });

  test("an API older than the setting gets no row for it", async () => {
    kept(undefined);
    await changeButton("session_cleanup_after_days");
    expect(document.getElementById("output_retention_days") === null).toBe(
      true,
    );
  });
});

test("the wait for new package versions names what it applies to and what it does not, in any language", () => {
  for (const words of [settingRowsKo, settingRowsEn, settingRowsJa]) {
    for (const held of [
      "npm",
      "PyPI",
      "RubyGems",
      "Go",
      "crates.io",
      "Maven Central",
    ]) {
      expect(words["setting.packages_min_release_age_days.hint"]).toContain(
        held,
      );
      expect(
        words["setting.packages_min_release_age_days.detail"],
      ).not.toContain(held);
    }
    expect(words["setting.packages_min_release_age_days.detail"]).toContain(
      "GitHub",
    );
  }
});

test("the Korean words are the glossary's, with no internal name or English term", () => {
  const english =
    /\b(control[- ]host|workers?|schedulers?|checkpoints?|object stores?|objects?|restore[sd]?|volumes?)\b/i;
  expect(
    Object.entries({ ...executionLimitsKo, ...settingRowsKo })
      .filter(([, text]) => english.test(text))
      .map(([key]) => key),
  ).toEqual([]);
});
