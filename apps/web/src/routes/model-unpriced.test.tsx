import { describe, expect, test } from "bun:test";
import type {
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import { reasonOf, setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, RECEIPT_ID } from "../test-support/fake-api.ts";
import { workAgent } from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();
const { unpricedModels } = await import("./model-unpriced.tsx");

const PAGE = "/settings/workspace/model-connections";
const CONNECTIONS = "/v1/installation/settings/connections";
const TITLE = "단가 없는 모델";

const entry = (model: string, priced?: boolean): SettingsModelBilling => ({
  model,
  billing: "none",
  basis: "private_unlisted",
  changed_by: null,
  changed_at: null,
  ...(priced === undefined ? {} : { priced }),
});

const connection = (
  model_billing: SettingsModelBilling[],
  over: Partial<SettingsConnection> = {},
): SettingsConnection => ({
  id: "lite-internal",
  origin: "console",
  state: "active",
  kind: "litellm",
  endpoint: "http://llm.internal:4000",
  billing: "none",
  auth_kind: "bearer",
  credential: { source: "stored", last4: "abcd" },
  models: ["qwen3-coder"],
  created_at: "2026-12-12T00:00:00.000Z",
  disabled_at: null,
  model_billing,
  ...over,
});

const using = (name: string, model: string) =>
  workAgent(name, {
    summary: { settings_model: model, connection_id: "lite-internal" },
  });

type Posted = {
  readonly expected_model_billing: Pick<
    SettingsModelBilling,
    "billing" | "rates"
  >;
};

function open(
  read: () => SettingsConnection,
  answer: (body: Posted) => Response = () =>
    json(200, { id: "lite-internal", receipt_id: RECEIPT_ID }),
) {
  return renderAt(PAGE, {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${CONNECTIONS}`]: () =>
      json(200, {
        items: [read()],
        credential_hosts: null,
        endpoint_defaults: {},
      }),
    "GET /v1/agents": () =>
      json(200, {
        items: [
          using("사내 도우미", "qwen3-coder"),
          using("다른 일", "priced"),
          ...["가", "나", "다"].map((name) => using(name, "three-agents")),
        ],
        next_cursor: null,
      }),
    [`POST ${CONNECTIONS}/lite-internal/model-billing`]: async (
      request: Request,
    ) => answer((await request.json()) as Posted),
  });
}

describe("단가 없는 모델", () => {
  test("단가가 없는 모델과 그것을 쓰는 에이전트를 보이고, 적은 단가는 청구 여부를 그대로 둔 채 보낸다", async () => {
    let priced = false;
    const { api } = open(() =>
      connection([entry("qwen3-coder", priced), entry("priced", true)]),
    );
    const posts = () => api.calls.filter((call) => call.method === "POST");
    const table = await screen.findByRole("table", { name: TITLE });
    await waitFor(() => expect(table.textContent).toContain("사내 도우미"));
    expect(table.textContent).not.toContain("다른 일");
    const user = await setupUser();
    await user.click(
      within(table).getByRole("button", { name: /qwen3-coder/ }),
    );
    const dialog = await screen.findByRole("dialog", { name: "qwen3-coder" });
    const save = within(dialog).getByRole("button", { name: "저장" });
    await user.click(save);
    expect(posts()).toEqual([]);

    const [input, output] = within(dialog).getAllByRole("textbox");
    await user.type(input as HTMLElement, "0.5");
    await user.type(output as HTMLElement, "2");
    priced = true;
    await user.click(save);
    await waitFor(() =>
      expect(posts().map((call) => call.body)).toMatchObject([
        {
          model: "qwen3-coder",
          billing: "none",
          rates: { input: "0.5", output: "2" },
        },
      ]),
    );
    // Priced now, so the section goes.
    await waitFor(() =>
      expect(screen.queryByRole("table", { name: TITLE }) === null).toBe(true),
    );
  });

  test("다른 모델을 부르는 이름은 그 모델로 한 번만 보이고, 그 이름을 쓰는 에이전트와 함께 그 모델의 단가를 받는다", async () => {
    const { api } = open(() =>
      connection([
        { ...entry("qwen3-coder", false), called_model: "qwen3-base" },
        entry("qwen3-base", false),
      ]),
    );
    const table = await screen.findByRole("table", { name: TITLE });
    await waitFor(() => expect(table.textContent).toContain("사내 도우미"));
    expect(within(table).getAllByRole("button")).toHaveLength(1);
    const user = await setupUser();
    await user.click(within(table).getByRole("button", { name: /qwen3-base/ }));
    const dialog = await screen.findByRole("dialog", { name: "qwen3-base" });
    const [input, output] = within(dialog).getAllByRole("textbox");
    await user.type(input as HTMLElement, "0.5");
    await user.type(output as HTMLElement, "2");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "POST")
          .map((call) => call.body),
      ).toMatchObject([{ model: "qwen3-base" }]),
    );
  });

  test("[보안] 창을 연 뒤 다른 곳에서 넣은 단가 위에는 저장하지 않고 알리고, 불러오면 지금 값을 보인 채 넣던 글로 저장한다", async () => {
    const theirs = {
      ...entry("qwen3-coder", false),
      rates: { input: "9", output: "2" } as SettingsModelBilling["rates"],
    };
    let held = entry("qwen3-coder", false);
    const { api, services } = open(
      () => connection([held]),
      ({ expected_model_billing: { rates } }) =>
        rates?.input === held.rates?.input
          ? json(200, { id: "lite-internal", receipt_id: RECEIPT_ID })
          : apiError(409, "REVISION_CONFLICT", "changed", false, {
              reason_code: "settings_changed",
            }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /qwen3-coder/ }),
    );
    const dialog = await screen.findByRole("dialog", { name: "qwen3-coder" });
    const [input, output] = within(dialog).getAllByRole("textbox");
    await user.type(input as HTMLElement, "0.5");
    await user.type(output as HTMLElement, "3");
    held = theirs;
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
    await within(dialog).findByText(/^지금 저장된 값: .*9/);
    expect(input).toHaveProperty("value", "0.5");
    await user.click(save);
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "POST")
          .map((call) => (call.body as Posted).expected_model_billing),
      ).toEqual<unknown>([
        { billing: "none" },
        { billing: "none", rates: { input: "9", output: "2" } },
      ]),
    );
  });

  test("에이전트는 둘까지 이름으로 적고 나머지는 센다", async () => {
    open(() =>
      connection([entry("qwen3-coder", false), entry("three-agents", false)]),
    );
    const table = await screen.findByRole("table", { name: TITLE });
    const cells = () =>
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.children[2]?.textContent);
    await waitFor(() =>
      expect(cells()).toEqual(["사내 도우미", "가, 나 외 1개"]),
    );
  });

  test("틀린 칸은 저마다 까닭을 말하고, 취소하면 보내지 않고 닫힌다", async () => {
    const { api } = open(() => connection([entry("qwen3-coder", false)]));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /qwen3-coder/ }),
    );
    const dialog = await screen.findByRole("dialog", { name: "qwen3-coder" });
    const [input, output, cacheRead] = within(dialog).getAllByRole("textbox");
    const invalid = (field: HTMLElement | undefined) =>
      field?.getAttribute("aria-invalid") ?? null;
    expect(invalid(input)).toBeNull();
    await user.type(input as HTMLElement, "-1");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect([input, output, cacheRead].map(invalid)).toEqual([
      "true",
      "true",
      null,
    ]);
    expect(
      [...dialog.querySelectorAll("[data-slot=field-error]")].map(
        (error) => error.textContent,
      ),
    ).toEqual([
      "0부터 10000까지, 소수 6자리까지의 숫자로 넣으세요.",
      "이 칸은 꼭 넣어야 합니다.",
    ]);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
  });

  test("단가가 있거나 연결이 꺼져 있거나 옛 서버가 말하지 않은 모델은 싣지 않는다", () => {
    expect(
      unpricedModels([
        connection([entry("a", true), entry("b")]),
        connection([entry("c", false)], { state: "disabled" }),
      ]),
    ).toEqual([]);
  });
});
