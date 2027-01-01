import { describe, expect, test } from "bun:test";
import {
  type ConnectMonitoringResponse,
  connectEngineMonitoringRequestSchema,
  connectMonitoringRequestSchema,
  LANGFUSE_REGION_HOSTS,
  MONITORING_DESTINATION_VALUES,
  MONITORING_DESTINATIONS,
  MONITORING_FAILURE_VALUES,
  type MonitoringConnection,
  type MonitoringFailure,
  type MonitoringResponse,
  type MonitoringSignal,
  type MonitoringTarget,
  monitoringResponseSchema,
} from "@werft-ai/contracts";
import { formatTimestamp } from "@werft-ai/ui";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import {
  monitoringEn,
  monitoringJa,
  monitoringKo,
} from "../i18n/monitoring.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { DESTINATIONS } from "./monitoring-data.ts";

const { renderAt, screen, waitFor, within } = await appHarness();
const user = await setupUser();

type Within = ReturnType<typeof within>;
const PAGE = "/settings/workspace/monitoring";
const API = "/v1/monitoring";
const SENT = "2026-12-26T05:02:30.000Z";
const EARLIER = "2026-12-26T03:00:00.000Z";
const ko = monitoringKo;

const GRAFANA: MonitoringTarget = {
  destination: "grafana_cloud",
  endpoint: "https://otlp.example.com/otlp",
  instance_id: "1048213",
};
const COLLECTOR: MonitoringTarget = {
  destination: "custom",
  endpoint: "http://collector.example.internal:4318",
};
const KEY = ko["monitoring.credential.api_token"];
const HEADER = ko["monitoring.credential.auth_header"];
const typedKey = () => `made-up-${crypto.randomUUID()}`;

type Failures = Partial<Record<MonitoringSignal, MonitoringFailure>>;

function connectionOf(
  target: MonitoringTarget = GRAFANA,
  failures: Failures = {},
  over: Partial<MonitoringConnection> = {},
): MonitoringConnection {
  const { signals } = MONITORING_DESTINATIONS[target.destination];
  const failed = Object.keys(failures).length;
  return {
    target,
    has_credential: true,
    state:
      failed === 0
        ? "connected"
        : failed === signals.length
          ? "failing"
          : "partly_failing",
    last_sent_at: SENT,
    signals: signals.map((signal) => {
      const failure = failures[signal];
      return {
        signal,
        last_sent_at: failure ? EARLIER : SENT,
        failure: failure ? { ...failure, at: SENT } : null,
      };
    }),
    from_environment: false,
    include_content: false,
    updated_at: EARLIER,
    revision: 3,
    ...over,
  };
}

const ENGINE = "claude_agent_sdk";
const ENGINE_API = `${API}/engines/${ENGINE}`;

/** The page's read of an installation that runs Claude Code. */
const shown = (
  connection: MonitoringConnection | null,
  engine: MonitoringConnection | null = null,
): MonitoringResponse => ({
  connection,
  engines: [
    {
      engine: ENGINE,
      name: "Claude Code",
      beta_signals: ["traces"],
      connection: engine,
    },
  ],
});

function server(connection: MonitoringConnection | null, more: Routes = {}) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${API}`]: () => json(200, { connection, engines: [] }),
    ...more,
  };
}
const answers = (answer: ConnectMonitoringResponse) => ({
  [`PUT ${API}`]: () => json(200, answer),
});
const refused: MonitoringFailure = {
  reason: "credential_refused",
  status: 401,
};

const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) =>
  user.click(await screen.findByRole("button", { name }));
/** Chooses what stands in a connection's ⋯ menu. */
const pick = async (name: string, where: typeof screen | Within = screen) => {
  await user.click(
    await where.findByRole("button", { name: /(메뉴|menu|メニュー)$/ }),
  );
  await user.click(await screen.findByRole("menuitem", { name }));
};
const type = async (label: string, text: string) => {
  const input = screen.getByLabelText(label);
  await user.clear(input);
  if (text) await user.type(input, text);
};
const choose = (name: string) =>
  user.click(screen.getByRole("radio", { name }));
const puts = (api: { calls: { method: string; body: unknown }[] }) =>
  api.calls.filter(({ method }) => method === "PUT").map(({ body }) => body);
const said = async (text: string) =>
  waitFor(() =>
    expect(
      document.querySelector('[data-slot="toast"]')?.textContent,
    ).toContain(text),
  );

test("the form's table is the contract's", () => {
  expect(Object.keys(DESTINATIONS)).toEqual([...MONITORING_DESTINATION_VALUES]);
  for (const name of MONITORING_DESTINATION_VALUES) {
    const { signals, fields, credential } = MONITORING_DESTINATIONS[name];
    expect<unknown>(DESTINATIONS[name]).toEqual({
      signals,
      fields,
      credential,
    });
  }
  for (const [region, host] of Object.entries(LANGFUSE_REGION_HOSTS))
    for (const words of [monitoringKo, monitoringEn, monitoringJa])
      expect(
        words[`monitoring.region.${region}` as keyof typeof words],
      ).toContain(`(${host})`);
});

describe("the card", () => {
  test("nothing connected", async () => {
    renderAt(PAGE, server(null));
    expect(await screen.findByText("연결 안 됨")).toBeDefined();
    expect(screen.getByText("전송 대상 없음")).toBeDefined();
    expect(button("연결")).toBeDefined();
    expect(screen.queryByRole("button", { name: "테스트 전송" })).toBeNull();
  });

  test("connected: where, what, and when it last went", async () => {
    renderAt(PAGE, server(connectionOf()));
    expect(await screen.findByText("연결됨")).toBeDefined();
    expect(screen.getByText("Grafana Cloud · 1048213")).toBeDefined();
    expect(
      screen.getByText(
        `로그, 메트릭, 트레이스 · 마지막 전송 ${formatTimestamp(SENT, "ko")}`,
      ),
    ).toBeDefined();
  });

  test("partly failing: the one that fails, why, and when it last went", async () => {
    renderAt(PAGE, server(connectionOf(GRAFANA, { traces: refused })));
    expect(await screen.findByText("일부 전송 실패")).toBeDefined();
    const line = screen.getByText(
      `인증 실패(401) · ${KEY} 값과 트레이스 권한을 확인하세요`,
    );
    expect(
      screen.getByText(
        `로그, 메트릭, 트레이스 · 마지막 전송 ${formatTimestamp(SENT, "ko")}`,
      ),
    ).toBeDefined();
    expect(line.closest("li")?.textContent).toContain(
      `마지막 전송 ${formatTimestamp(EARLIER, "ko")}`,
    );
    expect(screen.queryAllByRole("listitem", { name: /로그/ })).toEqual([]);
  });

  test("failing for one reason says it once; for several, each", async () => {
    const down: MonitoringFailure = { reason: "unreachable", status: null };
    const first = renderAt(
      PAGE,
      server(
        connectionOf(GRAFANA, { logs: down, metrics: down, traces: down }),
      ),
    );
    expect(await screen.findByText("전송 실패")).toBeDefined();
    expect(screen.getAllByText(/^연결할 수 없음/)).toHaveLength(1);
    expect(screen.getAllByText(/마지막 전송/)).toHaveLength(1);
    first.container.remove();

    renderAt(
      PAGE,
      server(
        connectionOf(GRAFANA, { logs: down, metrics: down, traces: refused }),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByText(/^연결할 수 없음/)).toHaveLength(2),
    );
    expect(screen.getAllByText(/^인증 실패\(401\)/)).toHaveLength(1);
    expect(screen.getAllByText(/^마지막 전송/)).toHaveLength(3);
  });

  test("where logs may be chosen, a link says what they contain", async () => {
    renderAt(PAGE, server(connectionOf(COLLECTOR)));
    await press("변경");
    const link = await screen.findByRole("link", {
      name: /^로그에 담기는 내용/,
    });
    expect(link.getAttribute("href")).toBe(
      "https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/data-locations/#sent-logs",
    );
  });

  test("a connection moved from the environment says so", async () => {
    renderAt(
      PAGE,
      server(connectionOf(COLLECTOR, {}, { from_environment: true })),
    );
    await press(/^자세히/);
    expect(await screen.findByText(ko["monitoring.carried"])).toBeDefined();
  });

  test("a test says how it went and moves the state", async () => {
    const failing = connectionOf(GRAFANA, { metrics: refused });
    const { api } = renderAt(
      PAGE,
      server(connectionOf(), {
        [`POST ${API}/test`]: () =>
          json(200, {
            results: failing.signals.map(({ signal }) => ({
              signal,
              failure: signal === "metrics" ? refused : null,
            })),
            connection: failing,
          }),
      }),
    );
    await pick("테스트 전송");
    // Where the button's result goes, not over the page's foot.
    await within(screen.getByRole("main")).findByText(
      "메트릭 테스트 전송에 실패했습니다.",
    );
    expect(screen.getByText("일부 전송 실패")).toBeDefined();
    expect(api.calls.some(({ path }) => path === `${API}/test`)).toBe(true);
  });

  test("disconnecting asks first and names what is lost", async () => {
    const { api } = renderAt(
      PAGE,
      server(connectionOf(), {
        [`DELETE ${API}`]: () => json(200, shown(null)),
      }),
    );
    const deleted = () =>
      api.calls.filter(({ method }) => method === "DELETE").length;
    await pick("연결 해제");
    const dialog = within(
      await screen.findByRole("dialog", {
        name: "Werft 서버 연결을 해제할까요?",
      }),
    );
    expect(
      dialog.getByText(/저장한 .*삭제합니다.*Grafana Cloud에 남습니다/),
    ).toBeDefined();
    await user.click(dialog.getByRole("button", { name: "취소" }));
    expect(deleted()).toBe(0);

    await pick("연결 해제");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "연결 해제",
      }),
    );
    await said("연결을 해제했습니다.");
    expect(deleted()).toBe(1);
    expect(screen.getByText("연결 안 됨")).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(button("연결")));
  });
});

describe("the form", () => {
  const open = async (
    connection: MonitoringConnection | null,
    more: Routes = {},
  ) => {
    const app = renderAt(PAGE, server(connection, more));
    await press(connection ? "변경" : "연결");
    return app;
  };

  test("connects with what was typed and shows the new card", async () => {
    const { api } = await open(
      null,
      answers({ outcome: "connected", connection: connectionOf() }),
    );
    const key = typedKey();
    await type("OTLP 엔드포인트", "https://otlp.example.com/otlp");
    await type("인스턴스 ID", "1048213");
    await type(KEY, key);
    await user.click(screen.getByRole("checkbox", { name: "메트릭" }));
    await press("테스트 후 연결");
    await said("연결했습니다.");
    expect(puts(api)).toEqual([
      { target: GRAFANA, signals: ["logs", "traces"], credential: key },
    ]);
    expect(connectMonitoringRequestSchema.safeParse(puts(api)[0]).success).toBe(
      true,
    );
    expect(screen.getByText("연결됨")).toBeDefined();
    expect(document.body.innerHTML.includes(key)).toBe(false);
  });

  test("marks each field that is empty, says the first beside the button, and sends nothing", async () => {
    const { api } = await open(null);
    for (const name of ["로그", "메트릭", "트레이스"])
      await user.click(screen.getByRole("checkbox", { name }));
    await press("테스트 후 연결");
    expect((await refusalNote()).textContent).toBe(
      "OTLP 엔드포인트를 입력하세요.",
    );
    for (const text of [
      "인스턴스 ID를 입력하세요.",
      "전송 항목을 하나 이상 고르세요.",
    ])
      expect(screen.getByText(text)).toBeDefined();
    const endpoint = screen.getByLabelText("OTLP 엔드포인트");
    expect(endpoint.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement?.textContent).toBe("테스트 후 연결");
    expect(puts(api)).toEqual([]);
  });

  test("only a custom endpoint may be http://", async () => {
    const { api } = await open(
      null,
      answers({ outcome: "connected", connection: connectionOf(COLLECTOR) }),
    );
    await type("OTLP 엔드포인트", COLLECTOR.endpoint);
    await type("인스턴스 ID", "1");
    await type(KEY, typedKey());
    await press("테스트 후 연결");
    expect((await refusalNote()).textContent).toBe(
      ko["monitoring.endpoint.invalid"],
    );
    expect(puts(api)).toEqual([]);

    await choose("직접 입력");
    await type("OTLP 엔드포인트", COLLECTOR.endpoint);
    expect(screen.getByText("사설망 주소면 비워도 됩니다.")).toBeDefined();
    await press("테스트 후 연결");
    await said("연결했습니다.");
    expect(puts(api)).toEqual([
      { target: COLLECTOR, signals: ["logs", "metrics", "traces"] },
    ]);
  });

  test("a refused address is said beside the button, its field marked", async () => {
    await open(
      null,
      answers({
        outcome: "refused",
        field: "endpoint",
        reason: "https_required",
      }),
    );
    await choose("직접 입력");
    await type("OTLP 엔드포인트", "http://otlp.example.com");
    await press("테스트 후 연결");
    expect((await refusalNote()).textContent).toBe(
      ko["monitoring.failure.https_required"],
    );
    const endpoint = screen.getByLabelText("OTLP 엔드포인트");
    expect(endpoint.getAttribute("aria-invalid")).toBe("true");
  });

  test("Langfuse asks for its region first and takes traces alone", async () => {
    const { api } = await open(
      null,
      answers({ outcome: "connected", connection: connectionOf() }),
    );
    await choose("Langfuse");
    const region = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "리전",
    });
    const project = screen.getByLabelText("프로젝트 ID");
    expect(
      region.compareDocumentPosition(project) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeGreaterThan(0);
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    await user.selectOptions(region, "eu");
    await user.type(project, "project-1");
    const key = typedKey();
    await type(ko["monitoring.credential.secret_key"], key);
    await press("테스트 후 연결");
    await said("연결했습니다.");
    expect(puts(api)).toEqual([
      {
        target: {
          destination: "langfuse",
          region: "eu",
          project_id: "project-1",
        },
        signals: ["traces"],
        credential: key,
      },
    ]);
  });

  test("an empty key keeps the stored one until the address changes", async () => {
    const { api } = await open(
      connectionOf(),
      answers({ outcome: "connected", connection: connectionOf() }),
    );
    expect(screen.getByLabelText(KEY).getAttribute("placeholder")).toBe(
      "바꿀 때만 입력",
    );
    await type("OTLP 엔드포인트", "https://elsewhere.example.com/otlp");
    await press("테스트 후 저장");
    expect((await refusalNote()).textContent).toMatch(
      /^엔드포인트를 바꾸면 .*도 다시 입력하세요\.$/,
    );
    expect(puts(api)).toEqual([]);

    await type("OTLP 엔드포인트", "https://otlp.example.com/otlp/");
    await type("인스턴스 ID", "2");
    await press("테스트 후 저장");
    await said("저장했습니다.");
    const [body] = puts(api) as { credential?: string }[];
    expect(body && "credential" in body).toBe(false);
  });

  test("another destination never goes with the stored key", async () => {
    const { api } = await open(connectionOf());
    await choose("Datadog");
    await press("테스트 후 저장");
    await waitFor(() =>
      expect(
        screen
          .getByLabelText(ko["monitoring.credential.api_key"])
          .getAttribute("aria-invalid"),
      ).toBe("true"),
    );
    expect(puts(api)).toEqual([]);
  });

  test("a custom address that changes says the stored header is left out", async () => {
    await open(connectionOf(COLLECTOR));
    expect(screen.queryByText(ko["monitoring.credential.dropped"])).toBeNull();
    await type("OTLP 엔드포인트", "http://other.example.internal:4318");
    expect(screen.getByText(ko["monitoring.credential.dropped"])).toBeDefined();
    expect(screen.getByLabelText(HEADER).getAttribute("placeholder")).toBe(
      null,
    );
  });

  test("a try that partly fails keeps what was typed; unchecking the failed one goes through", async () => {
    let tries = 0;
    const { api } = await open(null, {
      [`PUT ${API}`]: () =>
        json(
          200,
          ++tries === 1
            ? {
                outcome: "failed",
                results: [
                  { signal: "logs", failure: null },
                  { signal: "metrics", failure: null },
                  { signal: "traces", failure: refused },
                ],
              }
            : { outcome: "connected", connection: connectionOf() },
        ),
    });
    const key = typedKey();
    await type("OTLP 엔드포인트", GRAFANA.endpoint);
    await type("인스턴스 ID", "1048213");
    await type(KEY, key);
    await press("테스트 후 연결");
    expect(await screen.findByText("실패")).toBeDefined();
    expect(screen.getAllByText("성공")).toHaveLength(2);
    expect(screen.getByText(/트레이스 권한을 확인하세요$/)).toBeDefined();
    expect(
      screen.getByText(
        "연결되지 않았습니다. 실패한 항목을 고치거나 체크를 빼고 다시 시도하세요.",
      ),
    ).toBeDefined();
    expect((screen.getByLabelText(KEY) as HTMLInputElement).value).toBe(key);

    await user.click(screen.getByRole("checkbox", { name: "트레이스" }));
    await press("테스트 후 연결");
    await said("연결했습니다.");
    expect(puts(api)).toEqual([
      expect.objectContaining({ signals: ["logs", "metrics", "traces"] }),
      expect.objectContaining({ signals: ["logs", "metrics"] }),
    ]);
  });

  test("a change that fails says the current settings go on", async () => {
    await open(
      connectionOf(),
      answers({
        outcome: "failed",
        results: [
          { signal: "logs", failure: refused },
          { signal: "metrics", failure: refused },
          { signal: "traces", failure: refused },
        ],
      }),
    );
    expect(screen.getByText(ko["monitoring.keepsSending"])).toBeDefined();
    await press("테스트 후 저장");
    expect((await refusalNote()).textContent).toMatch(
      /^저장되지 않았습니다\. 지금 설정으로 계속 전송됩니다\./,
    );
  });

  test("a connection changed elsewhere is not replaced: what was typed stays, over what is there now", async () => {
    let connection = connectionOf();
    const { api } = await open(connection, {
      [`GET ${API}`]: () => json(200, { connection, engines: [] }),
      [`PUT ${API}`]: async (request) =>
        ((await request.json()) as { expected_revision?: number })
          .expected_revision === connection.revision
          ? json(200, { outcome: "connected", connection })
          : apiError(409, "REVISION_CONFLICT", "changed", false, {
              reason_code: "monitoring_connection_changed",
            }),
    });
    await type("인스턴스 ID", "2");
    connection = connectionOf(
      GRAFANA,
      {},
      { revision: 4, signals: connection.signals.slice(0, 1) },
    );
    await press("테스트 후 저장");
    const conflict = await screen.findByRole("alert");
    expect(conflict.textContent).toContain(
      "다른 곳에서 지금 설정을 먼저 바꿨습니다",
    );
    await user.click(
      within(conflict).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/먼저 바꿨습니다/) === null).toBe(true),
    );
    await press("테스트 후 저장");
    await said("저장했습니다.");
    expect(puts(api)).toMatchObject([
      { signals: ["logs", "metrics", "traces"], expected_revision: 3 },
      {
        target: { ...GRAFANA, instance_id: "2" },
        signals: ["logs"],
        expected_revision: 4,
      },
    ]);
  });

  test("a server that cannot answer leaves the form as it is", async () => {
    await open(connectionOf(), {
      [`PUT ${API}`]: () => apiError(503, "BACKEND_UNAVAILABLE", "down", true),
    });
    await press("테스트 후 저장");
    expect(await screen.findByText(/서버가 응답하지 않습니다/)).toBeDefined();
    expect(button("테스트 후 저장")).toBeDefined();
  });

  test("cancelling sends nothing and gives the keyboard back", async () => {
    const { api } = await open(connectionOf());
    await press("취소");
    await waitFor(() => expect(document.activeElement).toBe(button("변경")));
    expect(puts(api)).toEqual([]);
  });
});

describe("the engine's card", () => {
  const LANGFUSE: MonitoringTarget = {
    destination: "langfuse",
    region: "jp",
    project_id: "agents",
  };
  const card = async () => {
    const heading = await screen.findByRole("heading", { name: "Claude Code" });
    return within(heading.closest("section") as HTMLElement);
  };
  const withEngine = (engine: MonitoringConnection | null, more: Routes = {}) =>
    renderAt(PAGE, {
      ...server(null),
      [`GET ${API}`]: () => json(200, shown(connectionOf(), engine)),
      ...more,
    });
  const press = async (name: string) =>
    user.click(await (await card()).findByRole("button", { name }));

  test("connects on its own, says where the words go once they are included, and leaves the server's card as it is", async () => {
    const saved = connectionOf(LANGFUSE, {}, { include_content: true });
    const { api } = withEngine(null, {
      [`PUT ${ENGINE_API}`]: () =>
        json(200, { outcome: "connected", connection: saved }),
    });
    await press("연결");
    const note = /전송됩니다. 오너 /;
    expect(screen.queryAllByText(note)).toEqual([]);
    await user.click(screen.getByRole("switch", { name: "대화와 코드 포함" }));
    for (const [destination, where] of [
      ["Grafana Cloud", "Grafana Cloud로"],
      ["Datadog", "Datadog으로"],
      ["직접 입력", "입력한 주소로"],
      ["Langfuse", "Langfuse로"],
    ] as const) {
      await choose(destination);
      expect(screen.getByText(note).textContent).toBe(
        `대화와 코드가 ${where} 전송됩니다. 오너 모두가 볼 수 있고, 그런 것만 읽은 세션과 대화의 글만 나갑니다. DM, 나만 보기, 비공개 채널, 골라 공유한 세션은 숫자만 나갑니다. 등록한 비밀 값과 비밀로 보이는 값은 가립니다.`,
      );
    }
    expect((await card()).getByText("트레이스 (베타)")).toBeDefined();
    const key = typedKey();
    await type("프로젝트 ID", "agents");
    await type(ko["monitoring.credential.secret_key"], key);
    await press("테스트 후 연결");
    await said("연결했습니다.");
    const body = {
      target: LANGFUSE,
      signals: ["traces"],
      include_content: true,
      credential: key,
    };
    expect(puts(api)).toEqual([body]);
    expect(connectEngineMonitoringRequestSchema.safeParse(body).success).toBe(
      true,
    );
    // Said beside the state, where a phone shows it before a press.
    expect((await card()).getByText(/\(대화와 코드 포함\)/)).toBeDefined();
    expect((await card()).getByText(/^트레이스 \(베타\) · /)).toBeDefined();
    expect(screen.getByText("Grafana Cloud · 1048213")).toBeDefined();
    expect(screen.getByText(/^로그, 메트릭, 트레이스 · /)).toBeDefined();
  });

  test("a change starts from what is saved; words left out are said nowhere", async () => {
    const { api } = withEngine(
      connectionOf(GRAFANA, {}, { include_content: true }),
      {
        [`PUT ${ENGINE_API}`]: () =>
          json(200, { outcome: "connected", connection: connectionOf() }),
      },
    );
    await press("변경");
    const include = screen.getByRole("switch", { name: "대화와 코드 포함" });
    expect(include.getAttribute("aria-checked")).toBe("true");
    await user.click(include);
    await press("테스트 후 저장");
    await said("저장했습니다.");
    expect(puts(api)).toMatchObject([{ include_content: false }]);
    expect(
      (await card()).getByText(/^로그, 메트릭, 트레이스 \(베타\) · /),
    ).toBeDefined();
    expect((await card()).queryByText(/대화와 코드 포함/)).toBeNull();
  });

  test("tests and disconnects its own connection alone", async () => {
    const own = connectionOf(LANGFUSE);
    const failing = connectionOf(LANGFUSE, { traces: refused });
    const { api } = withEngine(own, {
      [`POST ${ENGINE_API}/test`]: () =>
        json(200, {
          results: [{ signal: "traces", failure: refused }],
          connection: failing,
        }),
      [`DELETE ${ENGINE_API}`]: () => json(200, shown(connectionOf())),
    });
    await pick("테스트 전송", await card());
    await (await card()).findByText("테스트 전송에 실패했습니다.");
    expect((await card()).getByText("전송 실패")).toBeDefined();
    expect(screen.getAllByText("연결됨")).toHaveLength(1);
    await pick("연결 해제", await card());
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "Claude Code 연결을 해제할까요?",
        }),
      ).getByRole("button", { name: "연결 해제" }),
    );
    await said("연결을 해제했습니다.");
    expect((await card()).getByText("연결 안 됨")).toBeDefined();
    expect(screen.getAllByText("연결됨")).toHaveLength(1);
    expect(
      api.calls
        .filter(({ method }) => method !== "GET")
        .map(({ method, path }) => `${method} ${path}`),
    ).toEqual([`POST ${ENGINE_API}/test`, `DELETE ${ENGINE_API}`]);
  });

  test("the server's form has no switch for the words", async () => {
    renderAt(PAGE, server(null));
    await user.click(await screen.findByRole("button", { name: "연결" }));
    expect(screen.queryAllByRole("switch")).toEqual([]);
  });
});

test("a member is told it is not theirs and nothing is read", async () => {
  const { api } = renderAt(PAGE, {
    "GET /v1/auth/me": () => json(200, memberMe()),
  });
  await screen.findByRole("heading", { level: 1 });
  expect(screen.queryByRole("button", { name: "연결" })).toBeNull();
  expect(api.calls.some(({ path }) => path === API)).toBe(false);
});

test("a read that fails can be tried again", async () => {
  let reads = 0;
  renderAt(PAGE, {
    ...server(null),
    [`GET ${API}`]: () =>
      ++reads === 1
        ? apiError(503, "BACKEND_UNAVAILABLE", "down", true)
        : json(200, { connection: null, engines: [] }),
  });
  await press("다시 시도");
  expect(await screen.findByText("연결 안 됨")).toBeDefined();
});

describe("every reason is a whole sentence in each language", () => {
  for (const [locale, words] of [
    ["ko", monitoringKo],
    ["en", monitoringEn],
    ["ja", monitoringJa],
  ] as const) {
    test(locale, async () => {
      let connection = connectionOf();
      renderAt(
        PAGE,
        {
          ...server(null),
          [`GET ${API}`]: () => json(200, shown(connection)),
          [`POST ${API}/test`]: () =>
            json(200, {
              results: connection.signals.map(({ signal, failure }) => ({
                signal,
                failure: failure && {
                  reason: failure.reason,
                  status: failure.status,
                },
              })),
              connection,
            }),
        },
        locale,
      );
      await screen.findByText(words["monitoring.state.connected"]);
      for (const reason of MONITORING_FAILURE_VALUES) {
        const failure = { reason, status: 400 };
        connection = connectionOf(GRAFANA, {
          logs: failure,
          metrics: failure,
          traces: failure,
        });
        expect(
          monitoringResponseSchema.safeParse(shown(connection)).success,
        ).toBe(true);
        const start = words[`monitoring.failure.${reason}`]
          .split(/[({]/)[0]
          ?.trim();
        // The key is asked for by its own name at a named destination.
        if (reason === "credential_required") continue;
        await pick(words["monitoring.test"]);
        await waitFor(() => {
          // The last: the result of the test itself stands above the reasons.
          const shown = [
            ...document.querySelectorAll("main .text-destructive"),
          ].at(-1);
          expect(shown?.textContent).toStartWith(start ?? "");
          expect(shown?.textContent).not.toMatch(/[{}]|undefined|null/);
        });
      }
    });
  }
});
