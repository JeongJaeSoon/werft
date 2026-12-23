import { describe, expect, test } from "bun:test";
import {
  INSTALLATION_CONFIG,
  type InstallationConfig,
  type InstallationConfigKey,
} from "@werft-ai/contracts";
import { formatTimestamp } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "../i18n/execution-limits.ts";
import { apiError, coAdminMe, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  ARCHIVE_DAYS,
  ARCHIVE_DRY_RUN_ENV,
  archiveDaysOf,
  CLEANUP_DAYS,
  CONTENT_MODE_ENV,
  CONTENT_MODE_VALUES,
  cleanupDaysOf,
  ENFORCE_ENV,
  ENFORCE_VALUES,
  limitValueOf,
  REDIRECTS_ENV,
  redirectHostsOf,
} from "./execution-limits.tsx";
import {
  NUMBER_LIMITS,
  type NumberLimit,
  SWITCH_SETTINGS,
} from "./execution-limits-data.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/limits";
const API = "/v1/installation-config";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";
const LABEL = "응답 대기 시간 (초)";
const INVALID = "1부터 604,800까지의 정수(초)를 적으세요.";

const IDLE_DEFAULT = INSTALLATION_CONFIG.worker_idle_sec.default;

const entry = <T,>(value: T, saved = false, blocked = false) => ({
  value,
  default: value,
  saved,
  blocked,
});

const DEFAULTS: InstallationConfig = {
  pending_request_ttl_sec: entry(1800),
  storage_limit_bytes: entry(1_073_741_824),
  session_cost_limit_usd: entry(25),
  session_token_limit: entry(0),
  workspace_enforce: entry("warn" as const),
  max_turn_seconds: entry(3600),
  provider_max_retries: entry(2),
  worker_idle_sec: entry(IDLE_DEFAULT),
  session_archive_after_days: entry(180),
  session_archive_dry_run: entry(true),
  session_cleanup_after_days: entry(0),
  workspace_stopped_ttl_sec: entry(86_400),
  workspace_paused_ttl_sec: entry(86_400),
  workspace_detached_ttl_sec: entry(86_400),
  workspace_gc_min_age_sec: entry(3600),
  checkpoint_gc_dry_run: entry(false),
  reconciler_dry_run: entry(false),
  slack_close_links: entry(true),
  workspace_reuse: entry(true),
  checkpoint_workspace_limit_bytes: entry(10_737_418_240),
  pending_request_park_after_sec: entry(300),
  parked_request_ttl_sec: entry(604_800),
  slack_events_global_per_minute: entry(1000),
  slack_events_agent_per_minute: entry(600),
  slack_events_bot_per_minute: entry(120),
  turn_stall_after_sec: entry(1800),
  queue_owner_share_percent: entry(25),
  queue_slot_hold_sec: entry(90),
  warm_seats: entry(0),
  queue_long_turn_sec: entry(240),
  queue_long_session_sec: entry(1200),
  turn_yield_enabled: entry(true),
  turn_yield_after_sec: entry(1800),
  conversation_cells: entry(16),
  task_proposal_open_sec: entry(86_400),
  task_proposals_closed_per_pass: entry(50),
  packages_redirect_hosts: entry([] as string[]),
  event_replay_batch_bytes: entry(1_048_576),
  trace_content_mode: entry("full" as const),
  trace_content_bytes: entry(32_768),
  trace_ingest_request_bytes: entry(4_194_304),
  trace_ingest_bytes_per_minute: entry(33_554_432),
  trace_bytes_per_trace: entry(20_971_520),
  slack_input_hold_sec: entry(3600),
  slack_task_reply_wait_sec: entry(30),
  packages_min_release_age_days: entry(7),
  budget_time_zone: entry("UTC"),
  slack_channel_kind_check_utc_minute: entry(240),
  slack_channel_kind_check_interval_hours: entry(24),
  session_archive: { available: true, reason: null },
};

const config = (
  value: number,
  saved: boolean,
  blocked = false,
): InstallationConfig => ({
  ...DEFAULTS,
  pending_request_ttl_sec: { value, default: 1800, saved, blocked },
});

const routes = (
  current: () => InstallationConfig,
  role: "admin" = "admin",
) => ({
  "GET /v1/auth/me": () => json(200, me(undefined, role)),
  [`GET ${API}`]: () => json(200, current()),
});

// Each limit is a row of the one form, named by its title.
const sectionOf = (title: string) =>
  screen.findByRole("group", { name: title });
const section = () => sectionOf("사람 응답");
const field = (area: HTMLElement, label = LABEL) =>
  within(area).getByRole("spinbutton", { name: label }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "저장" });

test("설치된 프로그램 목록은 세션 규칙에서 연다", async () => {
  renderAt(
    PAGE,
    routes(() => config(1800, false)),
  );
  const area = await screen.findByRole("region", { name: "설치된 프로그램" });
  expect(
    within(area).getByRole("link", { name: "목록 보기" }).getAttribute("href"),
  ).toBe("/settings/workspace/runtime/packages");
});

describe("설정 › 세션 규칙의 응답 대기 시간", () => {
  test("저장한 값이 없으면 기본값을 보여 주고 그렇다고 적는다", async () => {
    renderAt(
      PAGE,
      routes(() => config(1800, false)),
    );
    const area = await section();
    await waitFor(() => expect(field(area).value).toBe("1800"));
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(1,800초)을 씁니다.",
    );
    expect(
      within(area).queryByRole("button", { name: "기본값으로" }) === null,
    ).toBe(true);
    expect(within(area).queryByRole("status") === null).toBe(true);
  });

  test("쓸 수 있는 값이 없으면 그렇다고 알리고, 보이는 기본값 그대로도 저장할 수 있다", async () => {
    let current = config(1800, false, true);
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = config(1800, true);
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await section();
    await waitFor(() => expect(field(area).value).toBe("1800"));
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("PENDING_REQUEST_TTL_SEC");
    expect(status).toContain(
      "값을 저장할 때까지 세션의 권한 요청과 질문을 받지 않습니다.",
    );
    const described = (field(area).getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain("값을 저장할 때까지");
    expect(area.textContent).not.toContain("기본값(1,800초)을 씁니다.");
    await user.click(saveButton());
    await screen.findByText("응답 대기 시간을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      pending_request_ttl_sec: 1800,
    });
    await waitFor(() =>
      expect(within(area).queryByRole("status") === null).toBe(true),
    );
  });

  test("바꾼 값을 저장하면 그 키만 보내고, 기본값으로 되돌리기가 생긴다", async () => {
    let current = config(1800, false);
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = config(3600, true);
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await section();
    await waitFor(() => expect(field(area).value).toBe("1800"));
    await user.clear(field(area));
    await user.type(field(area), "3600");
    await user.click(saveButton());
    await screen.findByText("응답 대기 시간을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      pending_request_ttl_sec: 3600,
    });
    expect(field(area).value).toBe("3600");
    expect(area.textContent).toContain("기본값은 1,800초입니다.");
    within(area).getByRole("button", { name: "기본값으로" });
  });

  test("범위 밖이나 정수가 아닌 값은 보내지 않고 칸에 이유를 둔다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => config(1800, false)),
    );
    const user = await setupUser();
    const area = await section();
    await waitFor(() => expect(field(area).value).toBe("1800"));
    await user.clear(field(area));
    await user.type(field(area), "0");
    await user.click(saveButton());
    await waitFor(() => expect(area.textContent).toContain(INVALID));
    expect(document.activeElement === field(area)).toBe(true);
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
  });

  test("서버가 거절하면 칸에 이유를 두고 칸으로 돌아간다", async () => {
    renderAt(PAGE, {
      ...routes(() => config(1800, false)),
      [`PATCH ${API}`]: () => apiError(400, "BAD_REQUEST", "no", false),
    });
    const user = await setupUser();
    const area = await section();
    await waitFor(() => expect(field(area).value).toBe("1800"));
    await user.clear(field(area));
    await user.type(field(area), "60");
    await user.click(saveButton());
    await waitFor(() => expect(area.textContent).toContain(INVALID));
    expect(document.activeElement === field(area)).toBe(true);
  });
});

describe("설정 › 세션 규칙의 세션 한도", () => {
  test("비용 한도는 소수 금액을 그 키만 보내 저장하고, 0은 보내지 않는다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          session_cost_limit_usd: { ...entry(12.5, true), default: 25 },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await sectionOf("세션 비용");
    const cost = () => field(area, "세션 비용 한도 (USD)");
    await waitFor(() => expect(cost().value).toBe("25"));
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(25 USD)을 씁니다.",
    );
    await user.clear(cost());
    await user.type(cost(), "0");
    await user.click(saveButton());
    await waitFor(() =>
      expect(area.textContent).toContain(
        "0보다 크고 1,000,000 이하인 금액(USD)을 적으세요.",
      ),
    );
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    await user.clear(cost());
    await user.type(cost(), "12.5");
    await user.click(saveButton());
    await screen.findByText("세션 비용 한도를 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_cost_limit_usd: 12.5,
    });
    expect(area.textContent).toContain("기본값은 25 USD입니다.");
  });

  test("토큰 한도의 기본값 0은 한도 없음으로 읽힌다", async () => {
    renderAt(
      PAGE,
      routes(() => DEFAULTS),
    );
    const area = await sectionOf("세션 토큰");
    await waitFor(() => expect(field(area, "세션 토큰 한도").value).toBe("0"));
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(한도 없음(0))을 씁니다.",
    );
  });

  test("옛 API가 지운 키를 보내도 그 칸은 없고, 다른 한도는 저장한다", async () => {
    // An API from before the key was removed still answers with it.
    const older = {
      ...DEFAULTS,
      unknown_price_session_token_limit: entry(5_000_000),
    };
    const { api } = renderAt(
      PAGE,
      {
        ...routes(() => older as typeof DEFAULTS),
        [`PATCH ${API}`]: () =>
          json(200, {
            ...older,
            session_token_limit: entry(1000, true),
            receipt_id: RECEIPT,
          }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    const area = await sectionOf("세션 토큰");
    expect(screen.queryByText("단가 미상 토큰") === null).toBe(true);
    const tokens = field(area, "세션 토큰 한도");
    await user.clear(tokens);
    await user.type(tokens, "1000");
    await user.click(saveButton());
    await screen.findByText("세션 토큰 한도를 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_token_limit: 1000,
    });
  });

  test("입력 보관은 세는 것, 곧 입력 메시지만 말한다", async () => {
    renderAt(
      PAGE,
      routes(() => DEFAULTS),
    );
    const area = await sectionOf("입력 보관");
    expect(area.textContent).toContain(
      "이 설치 전체에 보관하는 입력 메시지의 합입니다.",
    );
    // The charge is octet_length(message) per turn; nothing else is counted.
    expect(area.textContent).not.toContain("첨부");
  });

  test("막힌 키만 그 변수 이름과 멈추는 일을 알리고, 다른 칸은 그대로 둔다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...DEFAULTS,
        storage_limit_bytes: entry(1_073_741_824, false, true),
      })),
    );
    const area = await sectionOf("입력 보관");
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("STORAGE_LIMIT_BYTES");
    expect(status).toContain(
      "값을 저장할 때까지 새 세션과 메시지를 받지 않습니다.",
    );
    // The blocked key is the one thing to save.
    expect(saveButton().getAttribute("aria-disabled")).toBe(null);
    screen.getByText("저장하지 않은 한도 1개");
    const turn = await sectionOf("턴 시간");
    expect(within(turn).queryByRole("status") === null).toBe(true);
  });

  test("막힌 키가 없고 바꾼 값도 없으면 저장할 것이 없다고 적는다", async () => {
    renderAt(
      PAGE,
      routes(() => DEFAULTS),
    );
    await sectionOf("턴 시간");
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    screen.getByText("저장하지 않은 변경이 없습니다.");
  });
});

describe("설정 › 세션 규칙의 작업자 한도", () => {
  test("턴 시간과 재시도는 각각 그 키만 보내 저장하고, 재시도 0도 받는다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: async (request) => {
        const body = (await request.json()) as Partial<Record<string, number>>;
        current = {
          ...current,
          ...(body.max_turn_seconds === undefined
            ? {}
            : {
                max_turn_seconds: {
                  ...entry(body.max_turn_seconds, true),
                  default: 3600,
                },
              }),
          ...(body.provider_max_retries === undefined
            ? {}
            : {
                provider_max_retries: {
                  ...entry(body.provider_max_retries, true),
                  default: 2,
                },
              }),
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const turn = await sectionOf("턴 시간");
    const turnField = () => field(turn, "턴 시간 상한 (초)");
    await waitFor(() => expect(turnField().value).toBe("3600"));
    expect(turn.textContent).toContain(
      "턴을 돌고 있는 작업자는 그 턴을 받을 때의 값으로 마친 뒤 내립니다.",
    );
    await user.clear(turnField());
    await user.type(turnField(), "604801");
    await user.click(saveButton());
    await waitFor(() =>
      expect(turn.textContent).toContain(
        "1부터 604,800까지의 정수(초)를 적으세요.",
      ),
    );
    await user.clear(turnField());
    await user.type(turnField(), "1200");
    await user.click(saveButton());
    await screen.findByText("턴 시간 상한을 저장했습니다.");

    const retries = await sectionOf("모델 요청 재시도");
    const retriesField = () => field(retries, "재시도 횟수");
    await user.clear(retriesField());
    await user.type(retriesField(), "11");
    await user.click(saveButton());
    await waitFor(() =>
      expect(retries.textContent).toContain("0부터 10까지의 정수를 적으세요."),
    );
    await user.clear(retriesField());
    await user.type(retriesField(), "0");
    await user.click(saveButton());
    await screen.findByText("재시도 횟수를 저장했습니다.");
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ max_turn_seconds: 1200 }, { provider_max_retries: 0 }]);
  });

  test("막힌 턴 시간은 옮겨 오지 못한 변수 이름과 새 작업자를 띄우지 않는다는 것을 알린다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...DEFAULTS,
        max_turn_seconds: entry(3600, false, true),
      })),
    );
    const area = await sectionOf("턴 시간");
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("MAX_TURN_SECONDS");
    expect(status).toContain("값을 저장할 때까지 새 작업자를 띄우지 않습니다.");
    const retries = await sectionOf("모델 요청 재시도");
    expect(within(retries).queryByRole("status") === null).toBe(true);
  });

  test("쉬는 작업자 대기 시간은 다음에 뜨는 작업자부터라고 알리고, 60부터 7200까지만 그 키만 보내 저장한다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: async (request) => {
        const body = (await request.json()) as { worker_idle_sec?: number };
        if (body.worker_idle_sec !== undefined) {
          current = {
            ...current,
            worker_idle_sec: {
              ...entry(body.worker_idle_sec, true),
              default: IDLE_DEFAULT,
            },
          };
        }
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const idle = await sectionOf("쉬는 작업자");
    const idleField = () => field(idle, "쉬는 작업자 대기 시간 (초)");
    await waitFor(() => expect(idleField().value).toBe(String(IDLE_DEFAULT)));
    expect(idle.textContent).toContain(
      "저장하면 다음에 뜨는 작업자부터 적용됩니다.",
    );
    for (const refused of ["59", "7201"]) {
      await user.clear(idleField());
      await user.type(idleField(), refused);
      await user.click(saveButton());
      await waitFor(() =>
        expect(idle.textContent).toContain(
          "60부터 7,200까지의 정수(초)를 적으세요.",
        ),
      );
    }
    await user.clear(idleField());
    await user.type(idleField(), "600");
    await user.click(saveButton());
    await screen.findByText("쉬는 작업자 대기 시간을 저장했습니다.");
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ worker_idle_sec: 600 }]);
  });

  test("막힌 쉬는 작업자 대기 시간은 옮겨 오지 못한 변수 이름을 알린다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...DEFAULTS,
        worker_idle_sec: entry(IDLE_DEFAULT, false, true),
      })),
    );
    const area = await sectionOf("쉬는 작업자");
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("WORKER_IDLE_TIMEOUT_SEC");
    expect(status).toContain("값을 저장할 때까지 새 작업자를 띄우지 않습니다.");
  });
});

describe("설정 › 세션 규칙의 작업 공간 용량", () => {
  test("고른 동작을 그 키만 보내 저장한다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          workspace_enforce: {
            ...entry("fail" as const, true),
            default: "warn",
          },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await sectionOf("작업 공간 용량");
    const select = within(area).getByRole("combobox", {
      name: "용량을 넘으면",
    }) as HTMLSelectElement;
    expect(select.value).toBe("warn");
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(기록만 남김)을 씁니다.",
    );
    await user.selectOptions(select, "fail");
    await user.click(saveButton());
    await screen.findByText("작업 공간 용량 설정을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      workspace_enforce: "fail",
    });
    expect(select.value).toBe("fail");
    within(area).getByRole("button", { name: "기본값으로" });
  });
});

describe("설정 › 세션 규칙의 예산의 달 시간대", () => {
  test("고른 시간대를 그 키만 보내 저장하고, 다음 달 1일부터라는 것과 그때까지의 기준을 보인다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          budget_time_zone: { ...entry("Asia/Seoul", true), default: "UTC" },
          budget_time_zone_change: {
            previous: "UTC",
            applies_from: "2027-01-01T00:00:00.000Z",
          },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await sectionOf("예산의 달 시간대");
    const select = within(area).getByRole("combobox", {
      name: "예산의 달을 나누는 시간대",
    }) as HTMLSelectElement;
    expect(select.value).toBe("UTC");
    expect(area.textContent).toContain(
      "바꾸면 다음 달 1일부터 적용됩니다. 이번 달은 지금 경계 그대로 셉니다.",
    );
    expect(area.textContent).not.toContain("그 전까지는");
    await user.selectOptions(select, "Asia/Seoul");
    await user.click(saveButton());
    await screen.findByText("예산의 달 시간대를 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      budget_time_zone: "Asia/Seoul",
    });
    expect(select.value).toBe("Asia/Seoul");
    expect(area.textContent).toContain(
      `Asia/Seoul은 ${formatTimestamp("2027-01-01T00:00:00.000Z", "ko")}부터 달을 나눕니다. 그 전까지는 UTC 기준입니다.`,
    );
  });

  test("서버가 시간대를 거절하면 그 칸에 까닭을 적고 아무것도 바뀌지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () =>
        apiError(400, "BAD_REQUEST", "unknown", false, {
          reason_code: "unknown_time_zone",
          issues: [{ path: "budget_time_zone", message: "unknown" }],
        }),
    });
    const user = await setupUser();
    const area = await sectionOf("예산의 달 시간대");
    const select = within(area).getByRole("combobox", {
      name: "예산의 달을 나누는 시간대",
    }) as HTMLSelectElement;
    await user.selectOptions(select, "Asia/Seoul");
    await user.click(saveButton());
    expect(
      await within(area).findByText(
        "이 서버가 아는 IANA 시간대 이름을 골라 주세요.",
      ),
    ).toBeDefined();
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });
});

describe("설정 › 세션 규칙의 새 작업 공간 보호와 세 스위치", () => {
  const SWITCHES = [
    {
      key: "checkpoint_gc_dry_run",
      title: "체크포인트 정리 시험 실행",
      label: "체크포인트 정리를 세기만 함",
      env: "CHECKPOINT_GC_DRY_RUN",
      saved: "체크포인트 정리 시험 실행 설정을 저장했습니다.",
      refused: "체크포인트 정리가 아무것도 지우지 않고 실패로 끝납니다.",
      shown: "꺼짐",
    },
    {
      key: "reconciler_dry_run",
      title: "상태 맞추기 시험 실행",
      label: "상태 맞추기를 기록만 함",
      env: "RECONCILER_DRY_RUN",
      saved: "상태 맞추기 시험 실행 설정을 저장했습니다.",
      refused: "상태 맞추기가 주기마다 그 회차를 건너뜁니다.",
      shown: "꺼짐",
    },
    {
      key: "slack_close_links",
      title: "끝난 세션의 Slack 스레드 연결",
      label: "끝난 세션의 스레드 연결 닫기",
      env: "SLACK_ROLE_CLOSE_LINKS",
      saved: "Slack 스레드 연결 설정을 저장했습니다.",
      refused: "스레드 연결을 닫지 않습니다.",
      shown: "켜짐",
    },
    {
      key: "workspace_reuse",
      title: "남은 작업 디스크 그대로 쓰기",
      label: "남은 작업 디스크 그대로 쓰기",
      // Born in the console: nothing to carry in, so it is never blocked.
      env: undefined,
      saved: "작업 디스크 설정을 저장했습니다.",
      refused: "작업 디스크를 그대로 쓰지 않습니다.",
      shown: "켜짐",
    },
  ] as const;

  for (const each of SWITCHES) {
    test(`${each.title}: 기본값을 보이고, 바꾸면 그 키만 반대 값으로 보낸다`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes(() => DEFAULTS),
        [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
      });
      const user = await setupUser();
      const area = await sectionOf(each.title);
      const toggle = within(area).getByRole("switch", { name: each.label });
      const on = DEFAULTS[each.key].value;
      expect(toggle.getAttribute("aria-checked")).toBe(`${on}`);
      expect(area.textContent).toContain(
        `저장한 값이 없어 기본값(${each.shown})을 씁니다.`,
      );
      await user.click(toggle);
      await user.click(saveButton());
      await screen.findByText(each.saved);
      expect(
        api.calls
          .filter((call) => call.method === "PATCH")
          .map((call) => call.body),
      ).toEqual([{ [each.key]: !on }]);
    });

    // A key born in the console has no variable to be blocked by.
    if (each.env === undefined) continue;

    test(`${each.title}: 막히면 옮겨 오지 못한 변수 이름과 멈추는 일을 알리고, 보이는 값 그대로 저장할 수 있다`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes(() => ({
          ...DEFAULTS,
          [each.key]: entry(DEFAULTS[each.key].value, false, true),
        })),
        [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
      });
      const user = await setupUser();
      const area = await sectionOf(each.title);
      const status = within(area).getByRole("status").textContent ?? "";
      expect(status).toContain(each.env);
      expect(status).toContain(each.refused);
      await user.click(saveButton());
      await screen.findByText(each.saved);
      expect(
        api.calls
          .filter((call) => call.method === "PATCH")
          .map((call) => call.body),
      ).toEqual([{ [each.key]: DEFAULTS[each.key].value }]);
    });
  }

  test("남은 작업 디스크 줄은 작업 공간 줄들의 맨 앞에 선다", async () => {
    renderAt(
      PAGE,
      routes(() => DEFAULTS),
    );
    const reuse = await sectionOf("남은 작업 디스크 그대로 쓰기");
    const stopped = await sectionOf("멈춘 세션의 작업 공간");
    const groups = screen.getAllByRole("group");
    expect(groups.indexOf(stopped) - groups.indexOf(reuse)).toBe(1);
  });

  test("꺼 둔 남은 작업 디스크 스위치는 꺼짐으로 보이고, 켜면 켬을 보낸다", async () => {
    const off = { ...DEFAULTS, workspace_reuse: entry(false, true) };
    const { api } = renderAt(PAGE, {
      ...routes(() => off),
      [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await sectionOf("남은 작업 디스크 그대로 쓰기");
    const toggle = within(area).getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    await user.click(saveButton());
    await screen.findByText("작업 디스크 설정을 저장했습니다.");
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ workspace_reuse: true }]);
  });

  test("새 작업 공간 보호는 0을 받고, 범위 밖은 보내지 않으며, 그 키만 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await sectionOf("새 작업 공간 보호");
    const age = () => field(area, "회수 전 최소 나이 (초)");
    await waitFor(() => expect(age().value).toBe("3600"));
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(3,600초)을 씁니다.",
    );
    for (const refused of ["315360001", "1.5"]) {
      await user.clear(age());
      await user.type(age(), refused);
      await user.click(saveButton());
      await waitFor(() =>
        expect(area.textContent).toContain(
          "0부터 315,360,000까지의 정수(초)를 적으세요.",
        ),
      );
    }
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
    await user.clear(age());
    await user.type(age(), "0");
    await user.click(saveButton());
    await screen.findByText("새 작업 공간 보호 시간을 저장했습니다.");
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ workspace_gc_min_age_sec: 0 }]);
  });

  test("막힌 새 작업 공간 보호는 옮겨 오지 못한 변수 이름과 회수하지 않는다는 것을 알린다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...DEFAULTS,
        workspace_gc_min_age_sec: entry(3600, false, true),
      })),
    );
    const area = await sectionOf("새 작업 공간 보호");
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("EXECUTION_WORKSPACE_GC_MIN_AGE_SEC");
    expect(status).toContain("목록에서 찾은 작업 공간을 회수하지 않습니다.");
  });

  test("옛 API가 네 키 없이 답하면 네 칸은 없고, 다른 한도는 저장한다", async () => {
    const {
      workspace_gc_min_age_sec: _age,
      checkpoint_gc_dry_run: _checkpoint,
      reconciler_dry_run: _reconciler,
      slack_close_links: _links,
      workspace_reuse: _reuse,
      ...older
    } = DEFAULTS;
    const { api } = renderAt(
      PAGE,
      {
        ...routes(() => older as typeof DEFAULTS),
        [`PATCH ${API}`]: () =>
          json(200, {
            ...older,
            session_token_limit: entry(1000, true),
            receipt_id: RECEIPT,
          }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    const area = await sectionOf("세션 토큰");
    for (const name of [
      "새 작업 공간 보호",
      ...SWITCHES.map((each) => each.title),
    ]) {
      expect(screen.queryByRole("group", { name }) === null).toBe(true);
    }
    screen.getByText("저장하지 않은 변경이 없습니다.");
    const tokens = field(area, "세션 토큰 한도");
    await user.clear(tokens);
    await user.type(tokens, "1000");
    await user.click(saveButton());
    await screen.findByText("세션 토큰 한도를 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_token_limit: 1000,
    });
  });
});

describe("설정 › 세션 규칙의 이벤트 다시 보내기와 트레이스", () => {
  const SIZES = [
    {
      key: "event_replay_batch_bytes",
      title: "이벤트 다시 보내기 묶음",
      label: "묶음 하나의 크기 (바이트)",
      env: "SSE_REPLAY_MAX_BYTES",
      shown: "1,048,576바이트",
      max: "16777216",
      invalid: "1부터 16,777,216까지의 정수(바이트)를 적으세요.",
      refused:
        "새로 여는 이벤트 스트림을 받지 않고, 잠시 뒤 다시 열라고 답합니다.",
      saved: "이벤트 다시 보내기 묶음 크기를 저장했습니다.",
    },
    {
      key: "trace_content_bytes",
      title: "트레이스 내용 하나의 크기",
      label: "내용 하나의 크기 (바이트)",
      env: "TRACE_CONTENT_MAX_BYTES",
      shown: "32,768바이트",
      max: "1048576",
      invalid: "1부터 1,048,576까지의 정수(바이트)를 적으세요.",
      refused: "트레이스에 내용을 싣지 않습니다. 트레이스는 계속 보냅니다.",
      saved: "트레이스 내용 하나의 크기를 저장했습니다.",
    },
    {
      key: "trace_ingest_request_bytes",
      title: "트레이스 요청 하나의 크기",
      label: "요청 하나의 크기 (바이트)",
      env: "TRACE_INGEST_MAX_REQUEST_BYTES",
      shown: "4,194,304바이트",
      max: "67108864",
      invalid: "1부터 67,108,864까지의 정수(바이트)를 적으세요.",
      refused: "트레이스를 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
      saved: "트레이스 요청 하나의 크기를 저장했습니다.",
    },
    {
      key: "trace_ingest_bytes_per_minute",
      title: "작업자 하나의 1분 트레이스",
      label: "1분에 받는 크기 (바이트)",
      env: "TRACE_INGEST_MAX_BYTES_PER_MIN",
      shown: "33,554,432바이트",
      max: "1073741824",
      invalid: "1부터 1,073,741,824까지의 정수(바이트)를 적으세요.",
      refused: "트레이스를 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
      saved: "작업자 하나의 1분 트레이스 크기를 저장했습니다.",
    },
    {
      key: "trace_bytes_per_trace",
      title: "트레이스 하나의 크기",
      label: "트레이스 하나의 크기 (바이트)",
      env: "TRACE_MAX_BYTES_PER_TRACE",
      shown: "20,971,520바이트",
      max: "1073741824",
      invalid: "1부터 1,073,741,824까지의 정수(바이트)를 적으세요.",
      refused: "트레이스를 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
      saved: "트레이스 하나의 크기를 저장했습니다.",
    },
  ] as const;
  const MODE_TITLE = "트레이스 내용";
  const MODE_LABEL = "트레이스에 싣는 것";

  for (const each of SIZES) {
    test(`${each.title}: 기본값을 보이고, 위 끝 하나 위와 0은 보내지 않으며, 위 끝은 그 키만 보낸다`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes(() => DEFAULTS),
        [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
      });
      const user = await setupUser();
      const area = await sectionOf(each.title);
      const size = () => field(area, each.label);
      expect(area.textContent).toContain(
        `저장한 값이 없어 기본값(${each.shown})을 씁니다.`,
      );
      for (const refused of [`${BigInt(each.max) + 1n}`, "0"]) {
        await user.clear(size());
        await user.type(size(), refused);
        await user.click(saveButton());
        await waitFor(() => expect(area.textContent).toContain(each.invalid));
      }
      expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
      await user.clear(size());
      await user.type(size(), each.max);
      await user.click(saveButton());
      await screen.findByText(each.saved);
      expect(
        api.calls
          .filter((call) => call.method === "PATCH")
          .map((call) => call.body),
      ).toEqual([{ [each.key]: Number(each.max) }]);
    });

    test(`${each.title}: 막히면 옮겨 오지 못한 변수 이름과 막힌 동안의 일을 알린다`, async () => {
      renderAt(
        PAGE,
        routes(() => ({
          ...DEFAULTS,
          [each.key]: entry(DEFAULTS[each.key].value, false, true),
        })),
      );
      const area = await sectionOf(each.title);
      const status = within(area).getByRole("status").textContent ?? "";
      expect(status).toContain(each.env);
      expect(status).toContain(each.refused);
    });
  }

  test("트레이스 내용은 기본값 내용까지를 내용 크기 바로 위에 보이고, 메타데이터만을 고르면 그 키만 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await sectionOf(MODE_TITLE);
    const select = within(area).getByRole("combobox", {
      name: MODE_LABEL,
    }) as HTMLSelectElement;
    expect(select.value).toBe("full");
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(내용까지)을 씁니다.",
    );
    expect(area.nextElementSibling).toBe(
      await sectionOf("트레이스 내용 하나의 크기"),
    );
    await user.selectOptions(select, "metadata");
    await user.click(saveButton());
    await screen.findByText("트레이스 내용 설정을 저장했습니다.");
    expect(
      api.calls.filter((call) => call.method === "PATCH").map((c) => c.body),
    ).toEqual([{ trace_content_mode: "metadata" }]);
  });

  test("막힌 트레이스 내용은 TRACE_CONTENT_MODE와 내용을 싣지 않는다는 것을 알리고, 보이는 값 그대로 저장할 수 있다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => ({
        ...DEFAULTS,
        trace_content_mode: entry("full" as const, false, true),
      })),
      [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await sectionOf(MODE_TITLE);
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("TRACE_CONTENT_MODE");
    expect(status).toContain(
      "트레이스에 내용을 싣지 않습니다. 트레이스는 계속 보냅니다.",
    );
    await user.click(saveButton());
    await screen.findByText("트레이스 내용 설정을 저장했습니다.");
    expect(
      api.calls.filter((call) => call.method === "PATCH").map((c) => c.body),
    ).toEqual([{ trace_content_mode: "full" }]);
  });

  test("옛 API가 여섯 키 없이 답하면 여섯 칸은 없고, 다른 한도는 저장한다", async () => {
    const {
      event_replay_batch_bytes: _replay,
      trace_content_mode: _mode,
      trace_content_bytes: _content,
      trace_ingest_request_bytes: _request,
      trace_ingest_bytes_per_minute: _minute,
      trace_bytes_per_trace: _trace,
      ...older
    } = DEFAULTS;
    const { api } = renderAt(
      PAGE,
      {
        ...routes(() => older as typeof DEFAULTS),
        [`PATCH ${API}`]: () =>
          json(200, {
            ...older,
            session_token_limit: entry(1000, true),
            receipt_id: RECEIPT,
          }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    const area = await sectionOf("세션 토큰");
    for (const name of [MODE_TITLE, ...SIZES.map((each) => each.title)]) {
      expect(screen.queryByRole("group", { name }) === null).toBe(true);
    }
    screen.getByText("저장하지 않은 변경이 없습니다.");
    const tokens = field(area, "세션 토큰 한도");
    await user.clear(tokens);
    await user.type(tokens, "1000");
    await user.click(saveButton());
    await screen.findByText("세션 토큰 한도를 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_token_limit: 1000,
    });
  });

  test("여섯 칸의 문구는 세 언어 모두 받는 크기로 말하고, 상한이나 제한이라 하지 않는다", () => {
    const names = [
      "replayBytes",
      "contentMode",
      "contentBytes",
      "ingestRequestBytes",
      "ingestMinuteBytes",
      "traceBytes",
    ];
    const texts = [executionLimitsKo, executionLimitsEn, executionLimitsJa]
      .flatMap((messages) => Object.entries(messages))
      .filter(([key]) =>
        names.some((name) => key.startsWith(`limits.${name}.`)),
      )
      .map(([, text]) => text);
    expect(texts.length).toBe(3 * (5 * 10 + 9));
    expect(
      texts.filter((text) => /상한|제한|上限|制限|\blimit/i.test(text)),
    ).toEqual([]);
  });
});

describe("설정 › 세션 규칙의 Slack 기다림과 패키지 보류", () => {
  const WAITS = [
    {
      key: "slack_input_hold_sec",
      title: "웹 입력의 Slack 글 기다림",
      label: "글을 기다리는 시간 (초)",
      env: "SLACK_ROLE_INPUT_HOLD_SEC",
      shown: "3,600초",
      below: "0",
      max: "86400",
      invalid: "1부터 86,400까지의 정수(초)를 적으세요.",
      refused:
        "기다리는 Slack 글을 닫지 않고 그대로 둡니다. 다른 Slack 글은 계속 보냅니다.",
      saved: "웹 입력의 Slack 글 기다림 시간을 저장했습니다.",
    },
    {
      key: "slack_task_reply_wait_sec",
      title: "작업 중 답글의 판단 기다림",
      label: "판단을 기다리는 시간 (초)",
      env: "SLACK_ROLE_TASK_REPLY_WAIT_SEC",
      shown: "30초",
      below: "-1",
      max: "3600",
      invalid: "0부터 3,600까지의 정수(초)를 적으세요.",
      refused:
        "열린 작업의 스레드에 단 답글을 미루고, 설정을 읽을 수 있을 때 처리합니다. 다른 Slack 이벤트는 계속 처리합니다.",
      saved: "작업 중 답글의 판단 기다림 시간을 저장했습니다.",
    },
    {
      key: "packages_min_release_age_days",
      title: "새 패키지 버전 보류",
      label: "보류하는 일수 (일)",
      env: "PACKAGES_MIN_RELEASE_AGE_DAYS",
      shown: "7일",
      below: "-1",
      max: "3650",
      invalid: "0부터 3,650까지의 정수(일)를 적으세요.",
      refused:
        "공개 레지스트리의 패키지 받기를 거절합니다. 저장소 받기는 계속합니다.",
      saved: "새 패키지 버전 보류 일수를 저장했습니다.",
    },
  ] as const;

  for (const each of WAITS) {
    test(`${each.title}: 기본값을 보이고, 위 끝 하나 위와 아래 끝 하나 아래는 보내지 않으며, 위 끝은 그 키만 보낸다`, async () => {
      const { api } = renderAt(PAGE, {
        ...routes(() => DEFAULTS),
        [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
      });
      const user = await setupUser();
      const area = await sectionOf(each.title);
      const wait = () => field(area, each.label);
      expect(area.textContent).toContain(
        `저장한 값이 없어 기본값(${each.shown})을 씁니다.`,
      );
      for (const refused of [`${Number(each.max) + 1}`, each.below]) {
        await user.clear(wait());
        await user.type(wait(), refused);
        await user.click(saveButton());
        await waitFor(() => expect(area.textContent).toContain(each.invalid));
      }
      expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
      await user.clear(wait());
      await user.type(wait(), each.max);
      await user.click(saveButton());
      await screen.findByText(each.saved);
      expect(
        api.calls
          .filter((call) => call.method === "PATCH")
          .map((call) => call.body),
      ).toEqual([{ [each.key]: Number(each.max) }]);
    });

    test(`${each.title}: 막히면 옮겨 오지 못한 변수 이름과 막힌 동안의 일을 알린다`, async () => {
      renderAt(
        PAGE,
        routes(() => ({
          ...DEFAULTS,
          [each.key]: entry(DEFAULTS[each.key].value, false, true),
        })),
      );
      const area = await sectionOf(each.title);
      const status = within(area).getByRole("status").textContent ?? "";
      expect(status).toContain(each.env);
      expect(status).toContain(each.refused);
    });
  }

  test("옛 API가 세 키 없이 답하면 세 칸은 없다", async () => {
    const {
      slack_input_hold_sec: _hold,
      slack_task_reply_wait_sec: _wait,
      packages_min_release_age_days: _age,
      ...older
    } = DEFAULTS;
    renderAt(
      PAGE,
      routes(() => older as typeof DEFAULTS),
      "ko",
      "warn",
    );
    await sectionOf("세션 토큰");
    for (const each of WAITS) {
      expect(screen.queryByRole("group", { name: each.title }) === null).toBe(
        true,
      );
    }
  });
});

describe("설정 › 세션 규칙의 데운 자리", () => {
  test("기본값 0을 보이고, 자리 지키는 시간 바로 위에 있으며, 첫 저장 전에 없어지는 파일과 Kubernetes에서만 쓴다는 것을 알린다", async () => {
    renderAt(
      PAGE,
      routes(() => DEFAULTS),
    );
    const area = await sectionOf("데운 자리");
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(0개)을 씁니다.",
    );
    expect(area.textContent).toContain(
      "첫 저장 전에 갑자기 멈추면 그때까지의 파일이 없어집니다. Kubernetes 설치에서만 씁니다.",
    );
    const hold = await sectionOf("자리 지키는 시간");
    expect(area.nextElementSibling === hold).toBe(true);
  });

  test("범위 밖은 보내지 않고, 100은 그 키만 보내 저장한다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await sectionOf("데운 자리");
    const seats = () => field(area, "데운 자리 수");
    for (const [typed, sent] of [
      ["101", []],
      ["100", [{ warm_seats: 100 }]],
    ] as const) {
      await user.clear(seats());
      await user.type(seats(), typed);
      await user.click(saveButton());
      await screen.findByText(
        sent.length === 0
          ? "0부터 100까지의 정수를 적으세요."
          : "데운 자리 수를 저장했습니다.",
      );
      expect(
        api.calls
          .filter((call) => call.method === "PATCH")
          .map((call) => call.body),
      ).toEqual([...sent]);
    }
  });

  test("옛 API가 이 키 없이 답하면 칸은 없다", async () => {
    const { warm_seats: _seats, ...older } = DEFAULTS;
    renderAt(
      PAGE,
      routes(() => older as typeof DEFAULTS),
      "ko",
      "warn",
    );
    await sectionOf("자리 지키는 시간");
    expect(screen.queryByRole("group", { name: "데운 자리" }) === null).toBe(
      true,
    );
  });
});

describe("설정 › 세션 규칙의 턴 양보", () => {
  const yieldSection = () => sectionOf("턴 양보");
  const toggle = (area: HTMLElement) =>
    within(area).getByRole("switch", { name: "오래 돈 턴에 양보 요청" });

  test("기본값은 켜짐이고, 스위치는 긴 턴 시간 바로 아래에 있으며 양보 기준 시간과 긴 세션 시간 칸은 없다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          turn_yield_enabled: { ...entry(false, true), default: true },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await yieldSection();
    const longTurn = await sectionOf("긴 턴 시간");
    expect(area.textContent).toContain("긴 턴 시간보다 오래 돈 턴");
    expect(toggle(area).getAttribute("aria-checked")).toBe("true");
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(켜짐)을 씁니다.",
    );
    const groups = screen.getAllByRole("group");
    expect(groups.indexOf(area)).toBe(groups.indexOf(longTurn) + 1);
    for (const name of ["양보 기준 시간", "긴 세션 시간"]) {
      expect(screen.queryByRole("group", { name }) === null).toBe(true);
    }
    await user.click(toggle(area));
    await user.click(saveButton());
    await screen.findByText("턴 양보 설정을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      turn_yield_enabled: false,
    });
    expect(toggle(area).getAttribute("aria-checked")).toBe("false");
    expect(area.textContent).toContain("기본값은 켜짐입니다.");
    screen.getByText("저장하지 않은 변경이 없습니다.");
  });

  test("서버가 스위치만 거절하면 그 스위치에만 이유를 두고 포커스를 옮긴다", async () => {
    const LONG_TURN = "긴 턴 시간 (초)";
    renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () =>
        apiError(400, "BAD_REQUEST", "Request body is invalid", false, {
          issues: [{ path: "turn_yield_enabled", message: "no" }],
        }),
    });
    const user = await setupUser();
    const area = await yieldSection();
    const longTurn = await sectionOf("긴 턴 시간");
    await user.click(toggle(area));
    await user.clear(field(longTurn, LONG_TURN));
    await user.type(field(longTurn, LONG_TURN), "400");
    await user.click(saveButton());
    await waitFor(() =>
      expect(toggle(area).getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement === toggle(area)).toBe(true);
    expect(field(longTurn, LONG_TURN).getAttribute("aria-invalid")).toBe(null);
    const error = (toggle(area).getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id))
      .find((element) => element?.getAttribute("role") === "alert");
    expect((error?.textContent ?? "").length).toBeGreaterThan(0);
    expect(toggle(area).getAttribute("aria-checked")).toBe("false");
    expect(field(longTurn, LONG_TURN).value).toBe("400");
  });

  test("옛 API가 두 키 없이 답하면 두 칸은 없고, 다른 한도는 저장한다", async () => {
    // An API from before the two keys answers without them.
    const {
      turn_yield_enabled: _enabled,
      turn_yield_after_sec: _after,
      ...older
    } = DEFAULTS;
    const { api } = renderAt(
      PAGE,
      {
        ...routes(() => older as typeof DEFAULTS),
        [`PATCH ${API}`]: () =>
          json(200, {
            ...older,
            session_token_limit: entry(1000, true),
            receipt_id: RECEIPT,
          }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    const area = await sectionOf("세션 토큰");
    for (const name of ["턴 양보", "양보 기준 시간"]) {
      expect(screen.queryByRole("group", { name }) === null).toBe(true);
    }
    screen.getByText("저장하지 않은 변경이 없습니다.");
    const tokens = field(area, "세션 토큰 한도");
    await user.clear(tokens);
    await user.type(tokens, "1000");
    await user.click(saveButton());
    await screen.findByText("세션 토큰 한도를 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_token_limit: 1000,
    });
  });
});

describe("설정 › 세션 규칙의 세션 기록 보관", () => {
  const archiveSection = () => sectionOf("세션 기록 보관");
  const days = (area: HTMLElement) =>
    within(area).getByRole("spinbutton", {
      name: "보관까지 쉰 기간 (일)",
    }) as HTMLInputElement;
  const mode = (area: HTMLElement) =>
    within(area).getByRole("combobox", {
      name: "보관 작업이 할 일",
    }) as HTMLSelectElement;

  test("기본값은 180일 세기만이고, 바꾼 키만 한 번에 보낸다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          session_archive_dry_run: { ...entry(false, true), default: true },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await archiveSection();
    expect(days(area).value).toBe("180");
    expect(mode(area).value).toBe("count");
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(180일)을 씁니다.",
    );
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(세기만 함)을 씁니다.",
    );
    expect(within(area).queryByRole("status") === null).toBe(true);
    await user.selectOptions(mode(area), "move");
    await user.click(saveButton());
    await screen.findByText("세션 기록 보관 설정을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_archive_dry_run: false,
    });
    expect(mode(area).value).toBe("move");
    within(area).getByRole("button", { name: "기본값으로" });
  });

  test("0은 보관하지 않음으로 저장하고, 29일은 보내지 않는다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          session_archive_after_days: { ...entry(0, true), default: 180 },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await archiveSection();
    await user.clear(days(area));
    await user.type(days(area), "29");
    await user.click(saveButton());
    expect(area.textContent).toContain(
      "0(보관하지 않음) 또는 30부터 3,650까지의 정수(일)를 적으세요.",
    );
    expect(document.activeElement === days(area)).toBe(true);
    expect(api.calls.some((call) => call.method === "PATCH")).toBe(false);
    await user.clear(days(area));
    await user.type(days(area), "0");
    await user.click(saveButton());
    await screen.findByText("세션 기록 보관 설정을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_archive_after_days: 0,
    });
    expect(days(area).value).toBe("0");
    screen.getByText("저장하지 않은 변경이 없습니다.");
  });

  test("서버가 보관 작업만 거절하면 그 선택에만 이유를 두고 포커스를 옮긴다", async () => {
    renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () =>
        apiError(400, "BAD_REQUEST", "Request body is invalid", false, {
          issues: [{ path: "session_archive_dry_run", message: "no" }],
        }),
    });
    const user = await setupUser();
    const area = await archiveSection();
    await user.clear(days(area));
    await user.type(days(area), "90");
    await user.selectOptions(mode(area), "move");
    await user.click(saveButton());
    await waitFor(() =>
      expect(mode(area).getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement === mode(area)).toBe(true);
    expect(days(area).getAttribute("aria-invalid")).toBe(null);
    expect(area.textContent).not.toContain(
      "0(보관하지 않음) 또는 30부터 3,650까지의 정수(일)를 적으세요.",
    );
    const error = (mode(area).getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id))
      .find((element) => element?.getAttribute("role") === "alert");
    expect((error?.textContent ?? "").length).toBeGreaterThan(0);
    expect(days(area).value).toBe("90");
    expect(mode(area).value).toBe("move");
  });

  test("보관할 수 없는 설치는 이유를 알리고, 저장한 뒤에도 그 안내가 남는다", async () => {
    const unavailable: InstallationConfig = {
      ...DEFAULTS,
      session_archive: { available: false, reason: "object_store_disabled" },
    };
    let current = unavailable;
    renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...unavailable,
          session_archive_after_days: { ...entry(90, true), default: 180 },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await archiveSection();
    const notice = "CHECKPOINT_OBJECT_STORE=disabled";
    expect(within(area).getByRole("status").textContent).toContain(notice);
    const described = (days(area).getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain(notice);
    await user.clear(days(area));
    await user.type(days(area), "90");
    await user.click(saveButton());
    await screen.findByText("세션 기록 보관 설정을 저장했습니다.");
    expect(days(area).value).toBe("90");
    expect(within(area).getByRole("status").textContent).toContain(notice);
  });

  test("막힌 키는 그 변수 이름과 보관 작업이 실패로 끝난다는 것을 알리고, 보이는 값 그대로 저장할 수 있다", async () => {
    let current: InstallationConfig = {
      ...DEFAULTS,
      session_archive_after_days: entry(180, false, true),
    };
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          session_archive_after_days: entry(180, true),
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await archiveSection();
    const status = within(area).getByRole("status").textContent ?? "";
    expect(status).toContain("SESSION_ARCHIVE_AFTER_DAYS");
    expect(status).toContain(
      "값을 저장할 때까지 보관 작업이 아무것도 옮기지 않고 실패로 끝납니다.",
    );
    await user.click(saveButton());
    await screen.findByText("세션 기록 보관 설정을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      session_archive_after_days: 180,
    });
  });
});

describe("설정 › 세션 규칙의 대화 턴", () => {
  const REPORTED_AT = "2026-12-08T03:00:00.000Z";
  const turnsOf = (
    turns: number | null | undefined,
    reportedAt: string | null = turns == null ? null : REPORTED_AT,
  ): InstallationConfig => ({
    ...DEFAULTS,
    ...(turns === undefined
      ? {}
      : {
          conversation_turns_at_once: turns,
          conversation_turns_reported_at: reportedAt,
        }),
  });
  const UNKNOWN = "대화 런타임이 대화 턴을 몇 개 함께 돌리는지 아직 모릅니다.";

  test("대화 칸 줄은 없고, 읽기 전용 줄 '대화 턴'에 런타임이 함께 돌리는 턴 수와 알린 시각을 적는다", async () => {
    renderAt(
      PAGE,
      routes(() => turnsOf(30)),
    );
    const area = await sectionOf("대화 턴");
    await waitFor(() =>
      expect(area.textContent).toContain(
        "대화 런타임은 메모리에 맞춰 대화 턴을 30개 함께 돌립니다.",
      ),
    );
    expect(area.textContent).toContain(
      "런타임이 2026. 12. 08. 12:00에 턴을 받으러 오며 마지막으로 알린 값입니다.",
    );
    expect(within(area).queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByRole("group", { name: "대화 칸" })).toBeNull();
    expect(
      screen.queryByRole("spinbutton", { name: "대화 칸 (개)" }),
    ).toBeNull();
  });

  test("런타임이 둘 이상이면 몇 개가 모두 몇 턴을 돌리는지 적는다", async () => {
    renderAt(
      PAGE,
      routes(() => ({ ...turnsOf(16), conversation_runtimes: 2 })),
    );
    const area = await sectionOf("대화 턴");
    await waitFor(() =>
      expect(area.textContent).toContain(
        "대화 런타임 2개가 저마다 메모리에 맞춰 대화 턴을 모두 16개 함께 돌립니다.",
      ),
    );
  });

  const unknownShown = async (turns: null | undefined) => {
    renderAt(
      PAGE,
      routes(() => turnsOf(turns)),
    );
    const area = await sectionOf("대화 턴");
    await waitFor(() => expect(area.textContent).toContain(UNKNOWN));
    expect(area.textContent).not.toContain("개 함께 돌립니다");
  };

  test("런타임이 한 번도 알리지 않았으면 모른다고 적고, 8로 꾸미지 않는다", async () => {
    await unknownShown(null);
  });

  test("옛 API가 수를 보내지 않아도 모른다고 적는다", async () => {
    await unknownShown(undefined);
  });

  const COPY = [
    ["ko", executionLimitsKo, "대화 턴", /최대|상한|한도/],
    [
      "en",
      executionLimitsEn,
      "Conversation turns",
      /\b(cap|limit|max|maximum|up to|at most)\b/i,
    ],
    ["ja", executionLimitsJa, "会話のターン", /上限|最大/],
  ] as const;

  for (const [locale, copy, title, capWords] of COPY) {
    test(`${locale} 화면 문구에 대화 턴 줄이 있고, 대화 칸 문구는 없으며, 상한을 뜻하는 말이 없다`, () => {
      expect(copy["limits.conversationTurns.title"]).toBe(title);
      const names = Object.keys(copy).filter((key) =>
        key.startsWith("limits.conversationTurns."),
      );
      expect(names).toHaveLength(6);
      for (const key of names) {
        const text = copy[key as keyof typeof copy].replace(/\{[a-z]+\}/g, "");
        expect(text).not.toMatch(capWords);
      }
      expect(
        Object.keys(copy).filter(
          (key) =>
            key.startsWith("limits.conversationCells.") ||
            key.startsWith("limits.conversationSlots."),
        ),
      ).toEqual([]);
    });
  }
});

describe("설정 › 세션 규칙의 한 번 저장", () => {
  const COST = "세션 비용 한도 (USD)";
  const COST_INVALID = "0보다 크고 1,000,000 이하인 금액(USD)을 적으세요.";

  test("저장 버튼은 하나이고, 한 번 누르면 바꾼 칸만 한 요청에 모두 보낸다", async () => {
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = {
          ...DEFAULTS,
          pending_request_ttl_sec: { ...entry(3600, true), default: 1800 },
          session_cost_limit_usd: { ...entry(12.5, true), default: 25 },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const wait = await section();
    const cost = await sectionOf("세션 비용");
    await waitFor(() => expect(field(wait).value).toBe("1800"));
    expect(screen.getAllByRole("button", { name: "저장" })).toHaveLength(1);
    await user.clear(field(wait));
    await user.type(field(wait), "3600");
    await user.clear(field(cost, COST));
    await user.type(field(cost, COST), "12.5");
    screen.getByText("저장하지 않은 한도 2개");
    await user.click(saveButton());
    await screen.findByText("한도 2개를 저장했습니다.");
    const patches = api.calls.filter((call) => call.method === "PATCH");
    expect(patches.map((call) => call.body)).toEqual([
      { pending_request_ttl_sec: 3600, session_cost_limit_usd: 12.5 },
    ]);
    expect(field(wait).value).toBe("3600");
    expect(field(cost, COST).value).toBe("12.5");
    screen.getByText("저장하지 않은 변경이 없습니다.");
  });

  test("한 칸이라도 틀리면 아무것도 보내지 않고, 그 칸에만 이유를 두고 다른 칸의 값은 남긴다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () => json(200, { ...DEFAULTS, receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const wait = await section();
    const cost = await sectionOf("세션 비용");
    await waitFor(() => expect(field(wait).value).toBe("1800"));
    await user.clear(field(cost, COST));
    await user.type(field(cost, COST), "12.5");
    await user.clear(field(wait));
    await user.type(field(wait), "0");
    await user.click(saveButton());
    await waitFor(() => expect(wait.textContent).toContain(INVALID));
    expect(field(wait).getAttribute("aria-invalid")).toBe("true");
    expect(cost.textContent).not.toContain(COST_INVALID);
    expect(field(cost, COST).getAttribute("aria-invalid")).toBe(null);
    expect(document.activeElement === field(wait)).toBe(true);
    expect(field(cost, COST).value).toBe("12.5");
    expect(api.calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  test("서버가 한 칸을 거절하면 그 칸에 이유를 두고, 아무것도 저장되지 않았다고 알리고, 모든 입력을 남긴다", async () => {
    let refuse = true;
    let current = DEFAULTS;
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        if (refuse) {
          return apiError(
            400,
            "BAD_REQUEST",
            "Request body is invalid",
            false,
            {
              issues: [{ path: "session_cost_limit_usd", message: "too big" }],
            },
          );
        }
        current = {
          ...DEFAULTS,
          pending_request_ttl_sec: { ...entry(60, true), default: 1800 },
          session_cost_limit_usd: { ...entry(30, true), default: 25 },
        };
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const wait = await section();
    const cost = await sectionOf("세션 비용");
    await waitFor(() => expect(field(wait).value).toBe("1800"));
    await user.clear(field(wait));
    await user.type(field(wait), "60");
    await user.clear(field(cost, COST));
    await user.type(field(cost, COST), "40");
    await user.click(saveButton());
    await waitFor(() => expect(cost.textContent).toContain(COST_INVALID));
    screen.getByText(
      "저장하지 못했습니다. 표시한 칸을 고친 뒤 다시 저장하세요. 다른 칸의 값도 아직 저장되지 않았습니다.",
    );
    expect(wait.textContent).not.toContain(INVALID);
    expect(document.activeElement === field(cost, COST)).toBe(true);
    expect(field(wait).value).toBe("60");
    expect(field(cost, COST).value).toBe("40");
    screen.getByText("저장하지 않은 한도 2개");

    refuse = false;
    await user.clear(field(cost, COST));
    await user.type(field(cost, COST), "30");
    expect(cost.textContent).not.toContain(COST_INVALID);
    await user.click(saveButton());
    await screen.findByText("한도 2개를 저장했습니다.");
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([
      { pending_request_ttl_sec: 60, session_cost_limit_usd: 40 },
      { pending_request_ttl_sec: 60, session_cost_limit_usd: 30 },
    ]);
  });

  test("권한 같은 다른 이유로 거절되면 그 이유를 알리고 입력을 남긴다", async () => {
    renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      [`PATCH ${API}`]: () => apiError(403, "FORBIDDEN", "no", false),
    });
    const user = await setupUser();
    const wait = await section();
    await waitFor(() => expect(field(wait).value).toBe("1800"));
    await user.clear(field(wait));
    await user.type(field(wait), "60");
    await user.click(saveButton());
    await waitFor(() =>
      expect(screen.getAllByRole("alert").length).toBeGreaterThan(0),
    );
    expect(within(wait).queryByRole("alert") === null).toBe(true);
    expect(field(wait).value).toBe("60");
  });
});

describe("설정 › 세션 규칙의 안 쓰는 세션 정리", () => {
  const CLEANUPS = "GET /v1/admin/session-cleanups";
  const withCleanup = (
    value: number,
    saved = value !== 0,
  ): InstallationConfig => ({
    ...DEFAULTS,
    session_cleanup_after_days: { ...entry(value, saved), default: 0 },
  });
  const newer = (answers: Parameters<typeof renderAt>[1]) =>
    renderAt(PAGE, answers);
  const cleanupSection = () => sectionOf("안 쓰는 세션 정리");
  const days = (area: HTMLElement) =>
    within(area).getByRole("spinbutton", {
      name: "지우기까지 쓰지 않은 기간 (일)",
    }) as HTMLInputElement;
  const patches = (api: { calls: { method: string; body: unknown }[] }) =>
    api.calls.filter((call) => call.method === "PATCH").map((c) => c.body);
  const counted = (deleted: number) => ({
    [CLEANUPS]: () =>
      json(200, {
        counts: { notified: 0, deleted, purging: 0, purged: 0, deferred: 0 },
        items: [],
        next_cursor: null,
      }),
  });
  /** An admin who also lists the cleanup's sessions, as the server's role gives. */
  const lister = () => {
    const self = me();
    return {
      ...self,
      permissions: [...self.permissions, "session.admin_list" as const],
    };
  };

  test("프라이머리 오너가 아닌 admin에게는 기간 칸이 잠기고 까닭이 보인다", async () => {
    renderAt(PAGE, {
      ...routes(() => withCleanup(30)),
      "GET /v1/auth/me": () => json(200, coAdminMe()),
    });
    const area = await cleanupSection();
    expect(days(area).disabled).toBe(true);
    // Read with the field, not only shown beside it.
    const [first] = (days(area).getAttribute("aria-describedby") ?? "").split(
      " ",
    );
    expect(document.getElementById(first ?? "")?.textContent).toBe(
      "프라이머리 오너만 바꿀 수 있습니다",
    );
    expect(within(area).queryByRole("button")).toBeNull();
    // The other limits stay an admin's.
    expect(field(await section()).disabled).toBe(false);
  });

  test("옛 API가 키 없이 답하면 칸이 없고, 다른 한도는 저장한다", async () => {
    const { session_cleanup_after_days: _, ...older } = DEFAULTS;
    // The client only warns on a missing key, as in production, where a
    // strict check would fail the whole read.
    const { api } = renderAt(
      PAGE,
      {
        ...routes(() => older as InstallationConfig),
        [`PATCH ${API}`]: () => json(200, { ...older, receipt_id: RECEIPT }),
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    const wait = await section();
    expect(screen.queryByRole("group", { name: "안 쓰는 세션 정리" })).toBe(
      null,
    );
    await user.clear(field(wait));
    await user.type(field(wait), "60");
    await user.click(saveButton());
    await screen.findByText("응답 대기 시간을 저장했습니다.");
    expect(patches(api)).toEqual([{ pending_request_ttl_sec: 60 }]);
  });

  test("키가 있으면 기본값 꺼짐을 보이고, 지우는 것과 남기는 것을 적는다", async () => {
    newer(routes(() => withCleanup(0)));
    const area = await cleanupSection();
    expect(days(area).value).toBe("0");
    // Nothing to reset while it holds the default.
    expect(within(area).queryByRole("button")).toBeNull();
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(정리하지 않음(0))을 씁니다.",
    );
    expect(area.textContent).toContain("작업 공간의 파일도 지워집니다.");
    expect(area.textContent).toContain(
      "사용량·비용 기록과 PR 목록은 남습니다.",
    );
  });

  test("29일과 3,651일은 보내지 않고 칸에 이유를 둔다", async () => {
    const { api } = newer(routes(() => withCleanup(0)));
    const user = await setupUser();
    const area = await cleanupSection();
    for (const typed of ["29", "3651", "-1"]) {
      await user.clear(days(area));
      await user.type(days(area), typed);
      await user.click(saveButton());
      expect(area.textContent).toContain(
        "0(정리하지 않음) 또는 30부터 3,650까지의 정수(일)를 적으세요.",
      );
      expect(document.activeElement === days(area)).toBe(true);
    }
    expect(patches(api)).toEqual([]);
    expect(screen.queryByRole("dialog")).toBe(null);
  });

  test("꺼진 것을 켜면 확인 글을 한 번 보이고, 켜기를 눌러야 30일을 보낸다", async () => {
    let current = withCleanup(0);
    const { api } = newer({
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = withCleanup(30);
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await cleanupSection();
    await user.clear(days(area));
    await user.type(days(area), "30");
    await user.click(saveButton());
    let dialog = await screen.findByRole("dialog", {
      name: "안 쓰는 세션 정리를 켤까요?",
    });
    expect(dialog.textContent).toContain(
      "30일 동안 쓰지 않은 세션을 지웁니다.",
    );
    expect(dialog.textContent).toContain("작업 공간의 파일도 지워집니다.");
    expect(dialog.textContent).toContain(
      "지운 세션은 7일 동안 워크스페이스 관리자가 되살릴 수 있습니다.",
    );
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(patches(api)).toEqual([]);
    await user.click(saveButton());
    dialog = await screen.findByRole("dialog", {
      name: "안 쓰는 세션 정리를 켤까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "켜기" }));
    await screen.findByText("안 쓰는 세션 정리 설정을 저장했습니다.");
    expect(patches(api)).toEqual([{ session_cleanup_after_days: 30 }]);
    expect(days(area).value).toBe("30");
  });

  test("켜진 기간만 바꾸면 확인 글 없이 저장한다", async () => {
    let current = withCleanup(30);
    const { api } = newer({
      ...routes(() => current),
      [`PATCH ${API}`]: () => {
        current = withCleanup(90);
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await cleanupSection();
    await user.clear(days(area));
    await user.type(days(area), "90");
    await user.click(saveButton());
    await screen.findByText("안 쓰는 세션 정리 설정을 저장했습니다.");
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(patches(api)).toEqual([{ session_cleanup_after_days: 90 }]);
  });

  test("끄려고 0을 적으면 지운 세션이 정해진 날에 완전히 지워진다고 수와 함께 알리고, 확인 없이 0을 보낸다", async () => {
    let current = withCleanup(30);
    const { api } = newer({
      ...routes(() => current),
      "GET /v1/auth/me": () => json(200, lister()),
      ...counted(3),
      [`PATCH ${API}`]: () => {
        current = withCleanup(0, true);
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const user = await setupUser();
    const area = await cleanupSection();
    expect(within(area).queryByRole("status")).toBe(null);
    await user.clear(days(area));
    await user.type(days(area), "0");
    const notice = await within(area).findByText(
      "지운 세션 3개는 되살리지 않으면 정해진 날에 완전히 지워집니다.",
    );
    expect(days(area).getAttribute("aria-describedby")).toContain(notice.id);
    within(area).getByRole("link", { name: "지운 세션 보기" });
    await user.click(saveButton());
    await screen.findByText("안 쓰는 세션 정리 설정을 저장했습니다.");
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(patches(api)).toEqual([{ session_cleanup_after_days: 0 }]);
  });

  test("지운 세션 수를 볼 수 없으면 수 없이 알리고 목록 링크를 두지 않는다", async () => {
    const { api } = newer(routes(() => withCleanup(30)));
    const user = await setupUser();
    const area = await cleanupSection();
    await user.clear(days(area));
    await user.type(days(area), "0");
    await within(area).findByText(
      "이미 지운 세션은 되살리지 않으면 정해진 날에 완전히 지워집니다.",
    );
    expect(within(area).queryByRole("link", { name: "지운 세션 보기" })).toBe(
      null,
    );
    expect(
      api.calls.some((call) => call.path === "/v1/admin/session-cleanups"),
    ).toBe(false);
  });

  test("지운 세션이 없으면 끌 때 알리지 않는다", async () => {
    const { api } = newer({
      ...routes(() => withCleanup(30)),
      "GET /v1/auth/me": () => json(200, lister()),
      ...counted(0),
    });
    const user = await setupUser();
    const area = await cleanupSection();
    await user.clear(days(area));
    await user.type(days(area), "0");
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === "/v1/admin/session-cleanups"),
      ).toBe(true),
    );
    expect(within(area).queryByRole("status")).toBe(null);
  });
});

describe("설정 › 세션 규칙의 패키지 다운로드 주소", () => {
  const LABEL_HOSTS = "패키지 다운로드 주소 (한 줄에 호스트:포트 하나)";
  const withHosts = (
    value: string[],
    saved = value.length > 0,
    blocked = false,
  ): InstallationConfig => ({
    ...DEFAULTS,
    packages_redirect_hosts: { ...entry(value, saved, blocked), default: [] },
  });
  const hostsSection = () => sectionOf("패키지 다운로드 주소");
  const hosts = (area: HTMLElement) =>
    within(area).getByRole("textbox", { name: LABEL_HOSTS });
  const patches = (api: { calls: { method: string; body: unknown }[] }) =>
    api.calls.filter((call) => call.method === "PATCH").map((c) => c.body);

  test("저장한 값이 없으면 빈 칸과 기본값 없음을 보이고, 적은 줄을 목록으로 그 키만 보낸다", async () => {
    const saved = ["cdn.example.com:443", "[fd00::1]:8443"];
    const { api } = renderAt(PAGE, {
      ...routes(() => withHosts([])),
      [`PATCH ${API}`]: () =>
        json(200, { ...withHosts(saved), receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await hostsSection();
    expect(hosts(area)).toHaveProperty("value", "");
    expect(area.textContent).toContain(
      "저장한 값이 없어 기본값(없음)을 씁니다.",
    );
    // `[[` types one `[`: user-event reads a lone one as a key name.
    await user.type(
      hosts(area),
      " cdn.example.com:443{Enter}{Enter}[[fd00::1]:8443 ",
    );
    await user.click(saveButton());
    await screen.findByText("패키지 다운로드 주소를 저장했습니다.");
    expect(patches(api)).toEqual([{ packages_redirect_hosts: saved }]);
    expect(hosts(area)).toHaveProperty("value", saved.join("\n"));
  });

  test("같은 목록이면 보내지 않고, 줄을 지우면 빈 목록을 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => withHosts(["cdn.example.com:443"])),
      [`PATCH ${API}`]: () =>
        json(200, { ...withHosts([], true), receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await hostsSection();
    await user.type(hosts(area), "{Enter}");
    expect(screen.getByText("저장하지 않은 변경이 없습니다.")).toBeTruthy();
    await user.clear(hosts(area));
    await user.click(saveButton());
    await screen.findByText("패키지 다운로드 주소를 저장했습니다.");
    expect(patches(api)).toEqual([{ packages_redirect_hosts: [] }]);
  });

  test("포트가 없거나 범위 밖인 줄은 보내지 않고 칸에 이유를 둔다", async () => {
    const { api } = renderAt(
      PAGE,
      routes(() => withHosts([])),
    );
    const user = await setupUser();
    const area = await hostsSection();
    for (const typed of ["cdn.example.com", "cdn.example.com:0", "a b:443x"]) {
      await user.clear(hosts(area));
      await user.type(hosts(area), typed);
      await user.click(saveButton());
      expect(area.textContent).toContain(
        "한 줄에 하나씩 호스트:포트(예: cdn.example.com:443)를 256개까지 적으세요.",
      );
      expect(document.activeElement === hosts(area)).toBe(true);
    }
    expect(patches(api)).toEqual([]);
  });

  test("막힌 키는 옮겨 오지 못한 변수 이름을 알리고, 보이는 빈 목록 그대로 저장할 수 있다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes(() => withHosts([], false, true)),
      [`PATCH ${API}`]: () =>
        json(200, { ...withHosts([], true), receipt_id: RECEIPT }),
    });
    const user = await setupUser();
    const area = await hostsSection();
    expect(area.textContent).toContain("EGRESS_PACKAGES_REDIRECT_ALLOWLIST");
    expect(area.textContent).toContain(
      "패키지 저장소가 넘겨주는 주소와 LFS 파일을 어디에서도 받아 오지 않습니다.",
    );
    await user.click(saveButton());
    await screen.findByText("패키지 다운로드 주소를 저장했습니다.");
    expect(patches(api)).toEqual([{ packages_redirect_hosts: [] }]);
  });

  test("워크스페이스 허용 주소와 겹쳐 거절되면 이 칸에만 겹친 주소를 두고 칸으로 돌아간다", async () => {
    const LONG_TURN = "긴 턴 시간 (초)";
    renderAt(PAGE, {
      ...routes(() => withHosts([])),
      [`PATCH ${API}`]: () =>
        apiError(400, "BAD_REQUEST", "overlap", false, {
          reason_code: "allowed_address_overlap",
          issues: [{ path: "packages_redirect_hosts", message: "overlap" }],
          hosts: ["cdn.example.com:443", "[fd00::1]:8443"],
        }),
    });
    const user = await setupUser();
    const area = await hostsSection();
    const longTurn = await sectionOf("긴 턴 시간");
    await user.clear(field(longTurn, LONG_TURN));
    await user.type(field(longTurn, LONG_TURN), "400");
    await user.type(hosts(area), "cdn.example.com:443");
    await user.click(saveButton());
    await waitFor(() =>
      expect(area.textContent).toContain(
        "워크스페이스의 허용 주소에도 있는 주소입니다: cdn.example.com:443, [fd00::1]:8443. 그 워크스페이스의 허용 주소에서 지우거나 이 목록에서 빼세요.",
      ),
    );
    expect(area.textContent).not.toContain("256개까지 적으세요");
    expect(longTurn.textContent).not.toContain("워크스페이스의 허용 주소");
    expect(document.activeElement === hosts(area)).toBe(true);
  });

  test("이미 겹쳐 저장된 주소가 있으면 칸에 경고 한 줄을 두고 칸의 설명으로 잇는다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...withHosts(["cdn.example.com:443", "free.example.com:443"]),
        packages_redirect_overlaps: ["cdn.example.com:443"],
      })),
    );
    const area = await hostsSection();
    const warning =
      "워크스페이스의 허용 주소에도 있는 주소가 저장되어 있습니다: cdn.example.com:443. 에이전트가 이 주소에 바로 닿습니다. 두 목록 중 한쪽에서 지우세요.";
    expect(within(area).getByRole("status").textContent).toBe(warning);
    const described = (hosts(area).getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain(warning);
  });

  test("[보안] 콘솔이 지금은 받지 않을 허용 주소가 저장되어 있으면 까닭과 함께 경고 한 줄을 두고, 겹침 줄은 그 안에 든다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...withHosts(["cdn.example.com:443"]),
        packages_redirect_overlaps: ["cdn.example.com:443"],
        allowed_address_refusals: [
          { host: "cdn.example.com:443", reason: "packages_redirect_host" },
          { host: "github.com:443", reason: "credential_route_host" },
          { host: "db.corp:5432", reason: "resolves_to_private" },
        ],
      })),
    );
    const area = await hostsSection();
    const warning =
      "지금은 허용 주소로 받지 않는 주소가 워크스페이스의 허용 주소에 저장되어 있습니다: cdn.example.com:443 (패키지 다운로드 주소), github.com:443 (자격 증명이 실려 가는 주소), db.corp:5432 (사설 주소로 풀리는 이름, IP 주소로 다시 더하세요). 예전 목록에서 옮겨졌거나 그렇게 되기 전에 더한 주소라 그대로 남아 있습니다. 그 워크스페이스의 허용 주소에서 지우세요. 패키지 다운로드 주소는 이 목록에서 빼도 됩니다.";
    expect(within(area).getByRole("status").textContent).toBe(warning);
    expect(area.textContent).not.toContain("두 목록 중 한쪽에서 지우세요");
    const described = (hosts(area).getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain(warning);
  });

  test("콘솔이 받지 않을 저장 주소가 없다고 답하면 경고가 없다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...withHosts(["cdn.example.com:443"]),
        packages_redirect_overlaps: [],
        allowed_address_refusals: [],
      })),
    );
    const area = await hostsSection();
    expect(within(area).queryByRole("status")).toBe(null);
  });

  test("[보안] 계약에 없는 까닭이 와도 화면은 서 있고 경고 줄에 주소와 까닭 글자가 그대로 보인다", async () => {
    renderAt(
      PAGE,
      routes(
        () =>
          ({
            ...withHosts(["cdn.example.com:443"]),
            allowed_address_refusals: [
              { host: "c.example.com:443", reason: "trace_collector_host" },
              { host: "d.example.com:443", reason: "toString" },
            ],
          }) as unknown as InstallationConfig,
      ),
      "ko",
      "warn",
    );
    const area = await hostsSection();
    const warning = within(area).getByRole("status").textContent ?? "";
    expect(warning).toContain("c.example.com:443 (trace_collector_host)");
    expect(warning).toContain("d.example.com:443 (toString)");
  });

  test("겹친 주소가 없으면 경고가 없다", async () => {
    renderAt(
      PAGE,
      routes(() => ({
        ...withHosts(["cdn.example.com:443"]),
        packages_redirect_overlaps: [],
      })),
    );
    const area = await hostsSection();
    expect(area.textContent).not.toContain("워크스페이스의 허용 주소");
    expect(within(area).queryByRole("status")).toBe(null);
  });

  test("옛 API가 겹친 주소 필드 없이 답해도 칸은 그대로다", async () => {
    renderAt(
      PAGE,
      routes(() => withHosts(["cdn.example.com:443"])),
    );
    const area = await hostsSection();
    expect(hosts(area)).toHaveProperty("value", "cdn.example.com:443");
    expect(area.textContent).not.toContain("워크스페이스의 허용 주소");
  });

  test("옛 API가 키 없이 답하면 칸이 없다", async () => {
    const { packages_redirect_hosts: _, ...older } = DEFAULTS;
    renderAt(
      PAGE,
      routes(() => older as InstallationConfig),
      "ko",
      "warn",
    );
    await section();
    expect(screen.queryByRole("group", { name: "패키지 다운로드 주소" })).toBe(
      null,
    );
  });
});

describe("redirectHostsOf", () => {
  test("takes host:port entries by line or comma, and nothing looser", () => {
    expect(redirectHostsOf(" a.example:443,\n[::1]:1\n\n")).toEqual([
      "a.example:443",
      "[::1]:1",
    ]);
    for (const text of [
      "a.example",
      "a.example:0",
      "a.example:65536",
      "-a:1",
    ]) {
      expect([text, redirectHostsOf(text)]).toEqual([text, null]);
    }
    const many = Array.from({ length: 257 }, (_, i) => `h${i}.example:443`);
    expect(redirectHostsOf(many.slice(0, 256).join("\n"))).toHaveLength(256);
    expect(redirectHostsOf(many.join("\n"))).toBe(null);
  });
});

describe("cleanupDaysOf", () => {
  test("takes 0 and whole days from 30 to 3650 only", () => {
    expect(
      ["0", "30", "3650", "29", "3651", "30.5", "-1", "", "1e2"].map(
        cleanupDaysOf,
      ),
    ).toEqual([0, 30, 3650, null, null, null, null, null, null]);
  });
});

describe("설정 › 세션 규칙의 문구", () => {
  test("한국어 문구는 내부 이름이나 영어 용어 대신 우리말과 용어집의 말을 쓴다", () => {
    const english =
      /\b(control[- ]host|workers?|schedulers?|checkpoints?|object stores?|objects?|restore[sd]?|volumes?)\b/i;
    const found = Object.entries(executionLimitsKo)
      .filter(([, text]) => english.test(text))
      .map(([key]) => key);
    expect(found).toEqual([]);
  });

  test("영어 부제는 두 문장으로, 무엇인지와 전에는 어디서 정했는지를 말한다", () => {
    expect(executionLimitsEn["limits.description"]).toBe(
      "These settings apply to every workspace of this installation. They used to be set with server environment variables.",
    );
  });
});

// The DOM test has no layout engine, so a 360px overflow cannot be measured
// here. What it can pin is the two things that decide it: the row's words are
// the ones that match the scheduler's boundary, and nothing in the row opts
// out of wrapping.
describe("설정 › 세션 규칙의 먼저 내주는 기준 줄", () => {
  const checkRow = async (
    locale: "ko" | "en" | "ja",
    copy: Record<keyof typeof executionLimitsKo, string>,
    boundary: readonly string[],
  ) => {
    renderAt(
      PAGE,
      routes(() => config(1800, false)),
      locale,
    );
    const area = await sectionOf(copy["limits.share.title"]);
    const text = area.textContent ?? "";
    expect(text).toContain(copy["limits.share.hint"]);
    expect(text).toContain(copy["limits.share.detail"]);
    for (const phrase of boundary) expect(text).toContain(phrase);
    expect(text).not.toMatch(/이상|or more|以上/);
    for (const el of [area, ...area.querySelectorAll("*")]) {
      expect(el.getAttribute("class") ?? "").not.toMatch(
        /whitespace-nowrap|truncate|overflow-hidden/,
      );
    }
  };

  test("ko row says more than and fewer than the threshold and lets its text wrap", () =>
    checkRow("ko", executionLimitsKo, ["기준보다 많이", "기준보다 적게"]));

  test("en row says more than and fewer than the threshold and lets its text wrap", () =>
    checkRow("en", executionLimitsEn, [
      "more than the threshold",
      "fewer than the threshold",
    ]));

  test("ja row says more than and fewer than the threshold and lets its text wrap", () =>
    checkRow("ja", executionLimitsJa, ["基準より多く", "基準より少なく"]));
});

describe("archiveDaysOf", () => {
  test("takes 0 and whole days in the archive's range only", () => {
    expect(archiveDaysOf("0")).toBe(0);
    expect(archiveDaysOf(" 30 ")).toBe(30);
    expect(archiveDaysOf("3650")).toBe(3650);
    for (const refused of ["", "29", "3651", "45.5", "-30", "3e1", "abc"]) {
      expect(archiveDaysOf(refused)).toBe(null);
    }
  });
});

describe("limitValueOf", () => {
  const wait = NUMBER_LIMITS.find(
    (limit) => limit.key === "pending_request_ttl_sec",
  ) as NumberLimit;

  test("takes plain decimals in the server's range only", () => {
    expect(limitValueOf(wait, " 90 ")).toBe(90);
    expect(limitValueOf(wait, "604800")).toBe(604_800);
    for (const refused of ["", "0", "604801", "1.5", "-1", "1e3", "30m"]) {
      expect(limitValueOf(wait, refused)).toBe(null);
    }
  });

  test("each range and variable name equals the contract's", async () => {
    const {
      INSTALLATION_CONFIG_KEYS,
      installationConfigEnvOf,
      installationConfigRemovedEnvOf,
    } = await import("@werft-ai/contracts");
    // A row blocked by a carry still names its variable, carried or no more.
    const nameOf = (key: InstallationConfigKey) =>
      installationConfigEnvOf(key) ?? installationConfigRemovedEnvOf(key);
    expect(
      [
        ...NUMBER_LIMITS.map((limit) => limit.key),
        ...SWITCH_SETTINGS.map((setting) => setting.key),
        "workspace_enforce",
        "session_archive_after_days",
        "session_archive_dry_run",
        "session_cleanup_after_days",
        "turn_yield_enabled",
        "packages_redirect_hosts",
        "trace_content_mode",
        "budget_time_zone",
        "slack_channel_kind_check_utc_minute",
        "slack_channel_kind_check_interval_hours",
        // Taken and read by nothing: off this screen, dropped two releases on.
        "queue_long_session_sec",
        "turn_yield_after_sec",
        // Taken and read by nothing: off this screen, out of the contract next.
        "conversation_cells",
        // Not on this screen yet: saved through the API.
        "pending_request_park_after_sec",
        "parked_request_ttl_sec",
        "slack_events_global_per_minute",
        "slack_events_agent_per_minute",
        "slack_events_bot_per_minute",
        "task_proposal_open_sec",
        "task_proposals_closed_per_pass",
      ].sort(),
    ).toEqual([...INSTALLATION_CONFIG_KEYS].sort());
    // The screen has no row for a removed key, and the contract no longer
    // names it, so a save from this screen cannot carry one.
    for (const removed of ["queue_long_share_percent", "timed_park_enabled"]) {
      expect(INSTALLATION_CONFIG_KEYS as readonly string[]).not.toContain(
        removed,
      );
    }
    const archive = INSTALLATION_CONFIG.session_archive_after_days;
    expect<string | undefined>(ARCHIVE_DAYS.env).toBe(
      nameOf("session_archive_after_days"),
    );
    expect<string | undefined>(ARCHIVE_DRY_RUN_ENV).toBe(
      nameOf("session_archive_dry_run"),
    );
    for (const probe of [
      0,
      1,
      ARCHIVE_DAYS.min - 1,
      ARCHIVE_DAYS.min,
      ARCHIVE_DAYS.max,
      ARCHIVE_DAYS.max + 1,
    ]) {
      expect([probe, archiveDaysOf(`${probe}`) !== null]).toEqual([
        probe,
        archive.schema.safeParse(probe).success,
      ]);
    }
    const cleanup = INSTALLATION_CONFIG.session_cleanup_after_days;
    expect(installationConfigEnvOf("session_cleanup_after_days")).toBe(
      undefined,
    );
    for (const probe of [
      0,
      1,
      CLEANUP_DAYS.min - 1,
      CLEANUP_DAYS.min,
      CLEANUP_DAYS.max,
      CLEANUP_DAYS.max + 1,
    ]) {
      expect([probe, cleanupDaysOf(`${probe}`) !== null]).toEqual([
        probe,
        cleanup.schema.safeParse(probe).success,
      ]);
    }
    const redirects = INSTALLATION_CONFIG.packages_redirect_hosts;
    // Carried no more, but a row refused before still names it.
    expect(REDIRECTS_ENV).toBe(redirects.removedEnv);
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
      expect([probe, redirectHostsOf(probe.join("\n")) !== null]).toEqual([
        probe,
        redirects.schema.safeParse(probe).success,
      ]);
    }
    for (const limit of NUMBER_LIMITS) {
      const rule = INSTALLATION_CONFIG[limit.key];
      expect<string | undefined>(limit.env).toBe(nameOf(limit.key));
      const probes = [
        limit.min - 1,
        limit.min,
        limit.min + 0.5,
        limit.min + 1,
        limit.max - 0.5,
        limit.max,
        limit.max + 1,
      ];
      for (const probe of probes) {
        const text = probe.toFixed(probe % 1 === 0 ? 0 : 1);
        if (text.startsWith("-")) continue;
        expect([limit.key, text, limitValueOf(limit, text) !== null]).toEqual([
          limit.key,
          text,
          rule.schema.safeParse(Number(text)).success,
        ]);
      }
    }
    for (const setting of SWITCH_SETTINGS) {
      expect<string | undefined>(setting.env).toBe(nameOf(setting.key));
      const rule = INSTALLATION_CONFIG[setting.key].schema;
      expect([true, false].map((on) => rule.safeParse(on).success)).toEqual([
        true,
        true,
      ]);
    }
    const enforce = INSTALLATION_CONFIG.workspace_enforce;
    expect<string | undefined>(ENFORCE_ENV).toBe(nameOf("workspace_enforce"));
    for (const value of ENFORCE_VALUES) {
      expect(enforce.schema.safeParse(value).success).toBe(true);
    }
    expect(enforce.schema.options).toEqual([...ENFORCE_VALUES]);
    const contentMode = INSTALLATION_CONFIG.trace_content_mode;
    expect(CONTENT_MODE_ENV).toBe(contentMode.env);
    expect(contentMode.schema.options).toEqual([...CONTENT_MODE_VALUES]);
  });
});

describe("설정 › 세션 규칙의 지금 쓰는 값", () => {
  const LIMITS = {
    scope: "installation",
    refreshed_at: "2026-10-24T12:40:00.000Z",
    limits: {
      execution_slot_limit: 8,
      storage_limit_bytes: 10737418240,
      max_turn_seconds: 3600,
      session_cost_limit_usd: "25.00",
      session_token_limit: null,
      provider_max_retries: 3,
    },
    usage: {
      execution_slots_used: 3,
      sessions_in_line: 5,
      sessions_waiting_after_slot_return: 1,
      queued_input_count: 4,
      storage: {
        used_bytes: 0,
        accounted_content: ["input_messages"],
        updated_at: null,
      },
      outputs: { used_bytes: 0, updated_at: null, complete: true },
      archived_events: { used_bytes: 0, updated_at: null },
    },
  };
  const now = () => screen.findByRole("region", { name: "지금 쓰는 값" });

  test("한도 폼 위에 실행 중/한도와 슬롯을 기다리는 세션 수를 보인다", async () => {
    renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      "GET /v1/limits": () => json(200, LIMITS),
    });
    const area = await now();
    const meter = await within(area).findByRole("meter");
    expect(meter.getAttribute("aria-valuenow")).toBe("3");
    expect(meter.getAttribute("aria-valuemax")).toBe("8");
    expect(area.textContent).toContain("3 / 8 사용");
    expect(area.textContent).toContain(
      "슬롯을 기다리는 세션 5 · 그중 슬롯을 넘겨주고 다시 기다리는 세션 1",
    );
    expect(await section()).toBeTruthy();
  });

  test("설치 전체 사용량을 읽을 권한이 없으면 보이지 않고 /v1/limits를 부르지 않는다", async () => {
    const who = me(undefined, "admin");
    const { api } = renderAt(PAGE, {
      ...routes(() => DEFAULTS),
      "GET /v1/auth/me": () =>
        json(200, {
          ...who,
          permissions: who.permissions.filter(
            (action) => action !== "usage.installation_read",
          ),
        }),
      "GET /v1/limits": () => json(200, LIMITS),
    });
    expect(await section()).toBeTruthy();
    expect(screen.queryByRole("region", { name: "지금 쓰는 값" })).toBeNull();
    expect(api.calls.some((call) => call.path === "/v1/limits")).toBe(false);
  });

  test("지금 값을 읽지 못해도 그 자리에만 다시 시도가 나오고, 한도는 저장된다", async () => {
    let current = config(1800, false);
    const { api } = renderAt(PAGE, {
      ...routes(() => current),
      "GET /v1/limits": () => apiError(500, "internal", "boom"),
      [`PATCH ${API}`]: () => {
        current = config(3600, true);
        return json(200, { ...current, receipt_id: RECEIPT });
      },
    });
    const area = await now();
    await within(area).findByRole("button", { name: "다시 시도" });
    expect(within(area).queryByRole("meter")).toBeNull();
    const user = await setupUser();
    const form = await section();
    await waitFor(() => expect(field(form).value).toBe("1800"));
    await user.clear(field(form));
    await user.type(field(form), "3600");
    await user.click(saveButton());
    await screen.findByText("응답 대기 시간을 저장했습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      pending_request_ttl_sec: 3600,
    });
  });
});
