import { describe, expect, test } from "bun:test";
import type {
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import { reasonOf, setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/model-connections";
const CONNECTIONS = "/v1/installation/settings/connections";
const BILLING = `${CONNECTIONS}/lite-internal/model-billing`;
const AT = "2026-12-12T00:00:00.000Z";
const ADMIN_ID = "019a0000-0000-7000-8000-0000000000a1";
const RECEIPT_ID = "019a0000-0000-7000-8000-0000000000f1";

const charge = (
  model: string,
  billing: SettingsModelBilling["billing"],
  basis: SettingsModelBilling["basis"],
): SettingsModelBilling => ({
  model,
  billing,
  basis,
  changed_by: basis === "admin" ? ADMIN_ID : null,
  changed_at: basis === "admin" ? AT : null,
});

const internal = (
  model_billing: SettingsModelBilling[] | undefined,
): SettingsConnection => ({
  id: "lite-internal",
  origin: "console",
  state: "active",
  kind: "litellm",
  endpoint: "http://llm.internal:4000",
  billing: "per_token",
  auth_kind: "bearer",
  credential: { source: "stored", last4: "abcd" },
  models: ["claude-sonnet-5", "qwen3-coder"],
  created_at: AT,
  disabled_at: null,
  ...(model_billing === undefined ? {} : { model_billing }),
});

const BEFORE = [
  charge("claude-sonnet-5", "per_token", "table"),
  charge("qwen3-coder", "none", "private_unlisted"),
];
const AFTER = [
  charge("claude-sonnet-5", "none", "admin"),
  charge("qwen3-coder", "none", "private_unlisted"),
];

const listed = (item: SettingsConnection) =>
  json(200, {
    items: [item],
    credential_hosts: null,
    endpoint_defaults: {},
  });

const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

/** What each write changes, without the charge it says it was made on. */
const changesOf = (
  calls: readonly { readonly method: string; readonly body: unknown }[],
) =>
  writes(calls).map((call) => {
    const { expected_model_billing: _seen, ...change } = call.body as {
      expected_model_billing: unknown;
    };
    return change;
  });

async function openCharges() {
  const user = await setupUser();
  await screen.findByRole("table", { name: "연결" });
  await user.click(screen.getByRole("button", { name: "lite-internal 관리" }));
  const sheet = await screen.findByRole("complementary", {
    name: "lite-internal",
  });
  const costs = within(within(sheet).getByRole("table", { name: "모델" }))
    .getAllByRole("cell")
    // Without the line a phone reads instead of the second column.
    .map((cell) => {
      const line = cell.querySelector('[data-slot="table-summary"]');
      return cell.textContent?.slice(
        0,
        -(line?.textContent?.length ?? 0) || undefined,
      );
    });
  await user.click(within(sheet).getByRole("button", { name: "모델별 비용" }));
  const dialog = await screen.findByRole("dialog", { name: "모델별 비용" });
  /** The sheet's models, each followed by how it is counted. */
  return { user, costs, dialog };
}

const select = (dialog: HTMLElement, model: string) =>
  within(dialog).getByLabelText<HTMLSelectElement>(model);

const optionsOf = (field: HTMLSelectElement) =>
  [...field.options].map((option) => option.value);

describe("모델별 비용", () => {
  test("단가 표에 없는 모델은 칸이 잠기고 토큰당 선택이 없다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([...BEFORE, charge("deepseek-v9", "none", "unpriced")]),
          models: ["claude-sonnet-5", "qwen3-coder", "deepseek-v9"],
        }),
    });
    const { dialog } = await openCharges();
    const unlisted = select(dialog, "qwen3-coder");
    expect(unlisted.disabled).toBe(true);
    expect(optionsOf(unlisted)).toEqual(["none"]);
    const field = unlisted.closest('[data-slot="field"]');
    expect(field?.textContent).toContain(
      "단가 미확인 · 오너 입력값을 넣기 전에는 0원으로 세고 1천만 토큰에서 멈춥니다.",
    );
    // A public address refuses the call instead, under the same label.
    expect(
      select(dialog, "deepseek-v9").closest('[data-slot="field"]')?.textContent,
    ).toContain("단가 미확인 · 오너 입력값을 넣기 전에는 호출하지 않습니다.");

    const priced = select(dialog, "claude-sonnet-5");
    expect(priced.disabled).toBe(false);
    expect(optionsOf(priced)).toEqual(["per_token", "none"]);
    expect(priced.value).toBe("per_token");
    expect(
      priced
        .closest('[data-slot="field"]')
        ?.textContent?.includes("단가 미확인"),
    ).toBe(false);
    // When a change reaches a call is on the dialog itself.
    expect(dialog.textContent).toContain(
      "바꾼 값은 그 모델의 다음 호출부터 적용됩니다.",
    );
  });

  test("단가표가 아는 모델을 0원으로 고르면 저장 전에 경고하고, 저장 뒤 오너가 0원으로 바꿈이 보인다", async () => {
    let saved = false;
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(saved ? AFTER : BEFORE)),
      [`POST ${BILLING}`]: () => {
        saved = true;
        return json(200, {
          id: "lite-internal",
          receipt_id: RECEIPT_ID,
          warning: "paid_model_zeroed",
          zeroed_models: ["claude-sonnet-5"],
        });
      },
    });
    const { user, costs, dialog } = await openCharges();
    expect(costs).toEqual([
      "claude-sonnet-5",
      "정가",
      "qwen3-coder",
      "단가 미확인 · 오너 입력",
    ]);
    expect(within(dialog).queryByRole("status")).toBeNull();

    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    const warning = within(dialog).getByRole("status");
    expect(warning.textContent).toBe(
      "단가표가 아는 모델을 0원으로 바꿉니다: claude-sonnet-5. 이 모델의 호출은 청구된 비용과 세션 비용 한도에 들어가지 않고, 사용량의 '살펴볼 것'에서 따로 셉니다. 에이전트의 월 예산에서는 정가로 환산해 뺍니다.",
    );
    expect(writes(api.calls)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText(
      "lite-internal의 모델별 비용을 저장했습니다. 단가표가 아는 모델 claude-sonnet-5의 호출은 이제 0원으로 셉니다.",
    );
    expect(writes(api.calls).map((call) => [call.path, call.body])).toEqual([
      [
        BILLING,
        {
          model: "claude-sonnet-5",
          billing: "none",
          expected_model_billing: { billing: "per_token" },
        },
      ],
    ]);
    // Nothing on the connection is billed any more.
    await waitFor(() =>
      expect(
        rowText(screen.getByRole("table", { name: "연결", hidden: true })),
      ).toContain("청구 없음"),
    );
    screen.getByText(/^환산한 비용은 청구되지 않는 연결/);

    const { costs: after, dialog: reopened } = await openCharges();
    expect(after.slice(0, 2)).toEqual(["claude-sonnet-5", "정가 대신 $0"]);
    const field = select(reopened, "claude-sonnet-5").closest(
      '[data-slot="field"]',
    );
    expect(field?.textContent).toContain("오너가 0원으로 바꿈");
    expect(select(reopened, "claude-sonnet-5").value).toBe("none");
    // The unlisted model costs nothing by the rules, not by an owner.
    expect(
      select(reopened, "qwen3-coder")
        .closest('[data-slot="field"]')
        ?.textContent?.includes("오너가 0원으로 바꿈"),
    ).toBe(false);
  });

  test("다른 모델을 부르는 이름에는 부르는 모델을 보이고, 비용은 그 모델의 칸 하나에서 정하며, 쓰이지 않는 비용을 알린다", async () => {
    const OPUS = "claude-opus-5-5";
    const named = (
      model: string,
      unused?: SettingsModelBilling["unused"],
    ): SettingsModelBilling => ({
      ...charge(model, "per_token", "table"),
      called_model: OPUS,
      ...(unused === undefined ? {} : { unused }),
    });
    const entries = [
      named("opus", { billing: "none" }),
      named(`${OPUS}[1m]`),
      charge("qwen3-coder", "none", "private_unlisted"),
    ];
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal(entries),
          models: entries.map(({ model }) => model),
        }),
      [`POST ${BILLING}`]: () =>
        json(200, { id: "lite-internal", receipt_id: RECEIPT_ID }),
    });
    const { user, costs, dialog } = await openCharges();
    const unused = `opus 이름으로 정해 둔 비용은 쓰이지 않습니다. 비용은 ${OPUS} 이름으로 정합니다.`;
    // What the calls are charged, not what is kept under the name.
    expect(costs).toEqual([
      `opus지금 부르는 모델: ${OPUS}${unused}`,
      "정가",
      `${OPUS}[1m]지금 부르는 모델: ${OPUS}`,
      "정가",
      "qwen3-coder",
      "단가 미확인 · 오너 입력",
    ]);

    expect(within(dialog).getAllByRole("combobox")).toHaveLength(2);
    const field = select(dialog, OPUS);
    expect(field.value).toBe("per_token");
    const said = field.closest('[data-slot="field"]')?.textContent;
    expect(said).toContain(`이 모델을 부르는 다른 이름: opus${unused}`);
    expect(said).toContain(`이 모델을 부르는 다른 이름: ${OPUS}[1m]`);
    await user.selectOptions(field, "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await waitFor(() =>
      expect(changesOf(api.calls)).toEqual([{ model: OPUS, billing: "none" }]),
    );
  });

  test("옛 정의의 billing: none은 오너가 0원으로 바꾼 값으로 보인다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed(
          internal([
            charge("claude-sonnet-5", "none", "admin_carried"),
            charge("qwen3-coder", "none", "admin_carried"),
          ]),
        ),
    });
    const { costs, dialog } = await openCharges();
    expect(costs.filter((text) => text === "정가 대신 $0")).toHaveLength(2);
    expect(
      select(dialog, "claude-sonnet-5").closest('[data-slot="field"]')
        ?.textContent,
    ).toContain("오너가 0원으로 바꿈");
  });

  test("관리자가 토큰당으로 둔 모델은 관리자가 바꾼 값으로 표시하지 않는다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed(
          internal([
            charge("claude-sonnet-5", "per_token", "admin"),
            charge("qwen3-coder", "none", "private_unlisted"),
          ]),
        ),
    });
    const { costs, dialog } = await openCharges();
    expect(costs).not.toContain("정가 대신 $0");
    expect(dialog.textContent?.includes("오너가 0원으로 바꿈")).toBe(false);
  });

  test("서버가 거절하면 대화상자에 까닭을 보이고 닫지 않는다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
      [`POST ${BILLING}`]: () =>
        apiError(400, "BAD_REQUEST", "none needs a private network", false, {
          reason_code: "invalid_entry",
        }),
    });
    const { user, dialog } = await openCharges();
    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    expect(
      await screen.findByText(
        "입력이 올바르지 않습니다: none needs a private network",
      ),
    ).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
  });

  test("키 서비스를 쓸 수 없어 저장하지 못하면 대화상자에 그 까닭을 보인다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
      [`POST ${BILLING}`]: () => keyServiceError(),
    });
    const { user, dialog } = await openCharges();
    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    expect(await screen.findByText(KEY_SERVICE_SAID)).toBeTruthy();
  });

  test("둘째 모델 저장이 거절되면 설정을 다시 읽어 첫째는 저장된 값으로 보이고 둘째만 바뀐 것으로 남는다", async () => {
    const held: Record<string, SettingsModelBilling> = {
      "claude-sonnet-5": charge("claude-sonnet-5", "per_token", "table"),
      "claude-opus-5": charge("claude-opus-5", "per_token", "table"),
    };
    let opusTries = 0;
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal(Object.values(held)),
          models: Object.keys(held),
        }),
      [`POST ${BILLING}`]: async (request: Request) => {
        const body = (await request.json()) as { model: string };
        if (body.model === "claude-opus-5" && opusTries++ === 0) {
          return apiError(409, "CONFLICT", "changed meanwhile", false);
        }
        held[body.model] = charge(body.model, "none", "admin");
        return json(200, {
          id: "lite-internal",
          receipt_id: RECEIPT_ID,
          warning: "paid_model_zeroed",
          zeroed_models: [body.model],
        });
      },
    });
    const { user, dialog } = await openCharges();
    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    await user.selectOptions(select(dialog, "claude-opus-5"), "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));

    await waitFor(() =>
      expect(
        select(dialog, "claude-sonnet-5").closest('[data-slot="field"]')
          ?.textContent,
      ).toContain("오너가 0원으로 바꿈"),
    );
    expect(dialog.isConnected).toBe(true);
    expect(
      select(dialog, "claude-opus-5")
        .closest('[data-slot="field"]')
        ?.textContent?.includes("오너가 0원으로 바꿈"),
    ).toBe(false);
    expect(select(dialog, "claude-opus-5").value).toBe("none");
    expect(within(dialog).getByRole("status").textContent).toStartWith(
      "단가표가 아는 모델을 0원으로 바꿉니다: claude-opus-5.",
    );

    // Saving again sends only what is still unsaved.
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText(
      "lite-internal의 모델별 비용을 저장했습니다. 단가표가 아는 모델 claude-opus-5의 호출은 이제 0원으로 셉니다.",
    );
    expect(changesOf(api.calls)).toEqual([
      { model: "claude-sonnet-5", billing: "none" },
      { model: "claude-opus-5", billing: "none" },
      { model: "claude-opus-5", billing: "none" },
    ]);
  });

  test("[보안] 대화상자를 연 뒤 다른 곳에서 바꾼 단가 위에는 저장하지 않고 알리고, 불러오면 지금 값을 보인 채 넣던 글로 저장한다", async () => {
    const rates = (input: string) =>
      ({ input, output: "2" }) as SettingsModelBilling["rates"];
    const priced = (input: string): SettingsModelBilling => ({
      ...charge("qwen3-coder", "per_token", "admin"),
      rates: rates(input),
    });
    let held = priced("0.5");
    const { api, services } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal([held])),
      [`POST ${BILLING}`]: async (request: Request) => {
        const body = (await request.json()) as {
          expected_model_billing: { rates: { input: string } };
        };
        return body.expected_model_billing.rates.input === held.rates?.input
          ? json(200, { id: "lite-internal", receipt_id: RECEIPT_ID })
          : apiError(409, "REVISION_CONFLICT", "changed", false, {
              reason_code: "settings_changed",
            });
      },
    });
    const { user, dialog } = await openCharges();
    const output = rateField(ratesGroup(dialog, "qwen3-coder"), "출력");
    await user.clear(output);
    await user.type(output, "7");
    held = priced("9");
    // The list behind the dialog is read again; the dialog stays on its own.
    await act(() => services.queryClient.refetchQueries());
    const save = within(dialog).getByRole("button", { name: "비용 저장" });
    await user.click(save);
    await within(dialog).findByText("다른 곳에서 지금 설정을 먼저 바꿨습니다", {
      selector: '[role="alert"] *',
    });
    expect(reasonOf(save)).toBe("다른 곳에서 지금 설정을 먼저 바꿨습니다");

    await user.click(
      within(dialog).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    await within(dialog).findByText(/^지금 저장된 값: .*9/);
    expect(output).toHaveProperty("value", "7");
    await user.click(save);
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(
      writes(api.calls).map(
        (call) =>
          (call.body as { expected_model_billing: unknown })
            .expected_model_billing,
      ),
    ).toEqual([
      { billing: "per_token", rates: { input: "0.5", output: "2" } },
      { billing: "per_token", rates: { input: "9", output: "2" } },
    ]);
    expect(changesOf(api.calls).at(-1)).toEqual({
      model: "qwen3-coder",
      billing: "per_token",
      rates: { input: "9", output: "7" },
    });
  });

  test("두 모델을 함께 0원으로 바꾸면 저장 알림이 두 모델을 모두 적는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([
            charge("claude-sonnet-5", "per_token", "table"),
            charge("claude-opus-5", "per_token", "litellm"),
          ]),
          models: ["claude-sonnet-5", "claude-opus-5"],
        }),
      // Each answer names only the model its own request zeroed.
      [`POST ${BILLING}`]: async (request: Request) => {
        const body = (await request.json()) as { model: string };
        return json(200, {
          id: "lite-internal",
          receipt_id: RECEIPT_ID,
          warning: "paid_model_zeroed",
          zeroed_models: [body.model],
        });
      },
    });
    const { user, dialog } = await openCharges();
    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    await user.selectOptions(select(dialog, "claude-opus-5"), "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText(
      "lite-internal의 모델별 비용을 저장했습니다. 단가표가 아는 모델 claude-sonnet-5, claude-opus-5의 호출은 이제 0원으로 셉니다.",
    );
    expect(writes(api.calls)).toHaveLength(2);
  });

  test("이 콘솔이 모르는 근거(basis)가 와도 대화상자가 뜨고 중립 문구를 보인다", async () => {
    // Production only warns on a value the contract lacks.
    renderAt(
      PAGE,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${CONNECTIONS}`]: () =>
          listed(
            internal([
              charge(
                "claude-sonnet-5",
                "per_token",
                "future_basis" as SettingsModelBilling["basis"],
              ),
              charge("qwen3-coder", "none", "private_unlisted"),
            ]),
          ),
      },
      "ko",
      "warn",
    );
    const { dialog } = await openCharges();
    const field = select(dialog, "claude-sonnet-5").closest(
      '[data-slot="field"]',
    );
    expect(field?.textContent).toContain(
      "이 콘솔이 모르는 근거로 정한 값입니다.",
    );
    expect(field?.textContent?.includes("future_basis")).toBe(false);
    expect(
      screen.queryByText("처리하지 못했습니다 — 잠시 뒤 다시 시도하세요."),
    ).toBeNull();
  });

  test("이 콘솔이 모르는 연결 billing이 와도 목록이 뜨고 중립 문구를 보인다", async () => {
    renderAt(
      PAGE,
      {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${CONNECTIONS}`]: () =>
          listed({
            ...internal(undefined),
            billing: "future_billing" as SettingsConnection["billing"],
          }),
      },
      "ko",
      "warn",
    );
    const table = await screen.findByRole("table", { name: "연결" });
    expect(rowText(table)).toContain("이 콘솔이 모르는 비용 집계 방식");
    expect(rowText(table).includes("future_billing")).toBe(false);
    expect(
      screen.queryByText("처리하지 못했습니다 — 잠시 뒤 다시 시도하세요."),
    ).toBeNull();
  });

  test("모델별 과금을 모르는 옛 API에서는 모델 이름만 보이고 비용을 바꾸는 단추가 없다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(undefined)),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "lite-internal 관리" }),
    );
    const sheet = await screen.findByRole("complementary", {
      name: "lite-internal",
    });
    expect(
      within(within(sheet).getByRole("table", { name: "모델" }))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["claude-sonnet-5", "qwen3-coder"]);
    expect(
      within(sheet).queryByRole("button", { name: "모델별 비용" }) === null,
    ).toBe(true);
  });

  test("member에게는 화면도 바꾸기도 없고, 요청을 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(AFTER)),
    });
    await screen.findByText("이 화면을 볼 권한이 없습니다");
    expect(screen.queryByText("모델별 비용")).toBeNull();
    expect(screen.queryByRole("table", { name: "연결" }) === null).toBe(true);
    expect(api.calls.some((call) => call.path.startsWith(CONNECTIONS))).toBe(
      false,
    );
  });
});

const rated = (
  model: string,
  rates: NonNullable<SettingsModelBilling["rates"]>,
): SettingsModelBilling => ({
  ...charge(model, "per_token", "admin"),
  rates,
});

const usd = (value: string) =>
  value as NonNullable<SettingsModelBilling["rates"]>["input"];

const ratesGroup = (dialog: HTMLElement, model: string) =>
  within(dialog).queryByRole("group", {
    name: `${model} 단가 (백만 토큰당 USD)`,
  });

const rateField = (group: HTMLElement | null, label: string) => {
  if (group === null) throw new Error("no rates group");
  return within(group).getByLabelText<HTMLInputElement>(label);
};

const RATE_LABELS = ["입력", "출력", "캐시 읽기", "캐시 쓰기", "긴 캐시 쓰기"];

const EXACT_NAME =
  "단가는 이 이름 그대로에만 붙습니다. 답이 가격표에 있는 모델 이름으로 오면 둘 중 비싼 쪽으로 셉니다.";
const CACHE_FILL =
  "캐시 칸을 비우면 입력 단가에서 채웁니다: 캐시 읽기는 입력과 같게, 캐시 쓰기는 입력의 1.25배, 긴 캐시 쓰기는 입력의 2.5배입니다. 캐시 쓰기를 입력보다, 긴 캐시 쓰기를 캐시 쓰기나 캐시 읽기보다 낮게 넣어도 그 값까지 올려 셉니다.";
const BLOCK =
  "이 모델을 막으려면 연결의 모델 목록에서 빼세요. 돌고 있는 turn은 끝까지 가고, 그 뒤로 이 모델의 새 turn과 대화 호출은 나가지 않습니다.";
const INVALID = "0부터 10000까지, 소수 6자리까지의 숫자로 넣으세요.";
const REQUIRED = "이 칸은 꼭 넣어야 합니다.";

const saved = () => json(200, { id: "lite-internal", receipt_id: RECEIPT_ID });

/** The error the field is described by, as a reader hears it. */
const describedError = (field: HTMLElement) =>
  (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id))
    .find((part) => part?.dataset.slot === "field-error")?.textContent ?? null;

describe("운영자 단가", () => {
  test("저장된 단가가 칸에 그대로 보이고, 비운 캐시 칸은 비어 있으며, 안내 세 줄이 묶음의 설명이다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([
            rated("qwen3-coder", {
              input: usd("0.5"),
              output: usd("2"),
              cache_read: usd("0.05"),
            }),
          ]),
          models: ["qwen3-coder"],
        }),
    });
    const { dialog } = await openCharges();
    const group = ratesGroup(dialog, "qwen3-coder");
    expect(RATE_LABELS.map((label) => rateField(group, label).value)).toEqual([
      "0.5",
      "2",
      "0.05",
      "",
      "",
    ]);
    expect(select(dialog, "qwen3-coder").value).toBe("per_token");
    const hint = document.getElementById(
      group?.getAttribute("aria-describedby") ?? "",
    );
    expect(
      [...(hint?.querySelectorAll("p") ?? [])].map((line) => line.textContent),
    ).toEqual([EXACT_NAME, CACHE_FILL, BLOCK]);
  });

  test("단가 칸은 서버가 단가를 받는 모델에만 있다: 미상 둘, LiteLLM, 단가가 있는 항목", async () => {
    const models = [
      charge("claude-sonnet-5", "per_token", "table"),
      charge("gpt-oss-120b", "per_token", "litellm"),
      charge("qwen3-coder", "none", "private_unlisted"),
      charge("gemma4", "per_token", "unpriced"),
      charge("claude-opus-5", "none", "admin"),
      charge("claude-haiku-5", "none", "admin_carried"),
      rated("glm-5", { input: usd("1"), output: usd("4") }),
    ];
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal(models),
          models: models.map((entry) => entry.model),
        }),
    });
    const { dialog } = await openCharges();
    expect(
      models.map((entry) => [
        entry.model,
        ratesGroup(dialog, entry.model) !== null,
      ]),
    ).toEqual([
      ["claude-sonnet-5", false],
      ["gpt-oss-120b", true],
      ["qwen3-coder", true],
      ["gemma4", true],
      ["claude-opus-5", false],
      ["claude-haiku-5", false],
      ["glm-5", true],
    ]);
  });

  test("단가 표에 없는 모델에 단가를 넣으면 잠김이 풀려 토큰당이 되고, 넣은 글자 그대로 보내며 비운 캐시 칸은 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    expect(select(dialog, "qwen3-coder").disabled).toBe(true);
    const group = ratesGroup(dialog, "qwen3-coder");
    await user.type(rateField(group, "입력"), "0.50");
    await user.type(rateField(group, "출력"), "2");
    const unlocked = select(dialog, "qwen3-coder");
    expect(unlocked.disabled).toBe(false);
    expect(optionsOf(unlocked)).toEqual(["per_token", "none"]);
    expect(unlocked.value).toBe("per_token");

    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "qwen3-coder",
        billing: "per_token",
        rates: { input: "0.50", output: "2" },
      },
    ]);
  });

  test("다섯 칸을 다 넣으면 다섯을 다 보내고, 경계 값 0·10000·소수 6자리는 받는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const group = ratesGroup(dialog, "qwen3-coder");
    const typed = ["0", "10000", "0.123456", "1.25", "2"];
    for (const [index, label] of RATE_LABELS.entries()) {
      await user.type(rateField(group, label), typed[index] ?? "");
    }
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "qwen3-coder",
        billing: "per_token",
        rates: {
          input: "0",
          output: "10000",
          cache_read: "0.123456",
          cache_write: "1.25",
          cache_write_long: "2",
        },
      },
    ]);
  });

  test("저장된 단가에서 한 칸만 바꾸면 나머지 저장된 값과 함께 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([rated("glm-5", { input: usd("1"), output: usd("4") })]),
          models: ["glm-5"],
        }),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const output = rateField(ratesGroup(dialog, "glm-5"), "출력");
    await user.clear(output);
    await user.type(output, "5");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "glm-5",
        billing: "per_token",
        rates: { input: "1", output: "5" },
      },
    ]);
  });

  test("LiteLLM이 값을 주는 모델에도 단가를 넣어 보낼 수 있다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([charge("gpt-oss-120b", "per_token", "litellm")]),
          models: ["gpt-oss-120b"],
        }),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const group = ratesGroup(dialog, "gpt-oss-120b");
    await user.type(rateField(group, "입력"), "0.15");
    await user.type(rateField(group, "출력"), "0.6");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "gpt-oss-120b",
        billing: "per_token",
        rates: { input: "0.15", output: "0.6" },
      },
    ]);
  });

  for (const [typed, why] of [
    ["-1", "음수"],
    ["10001", "10000을 넘는 값"],
    ["10000.000001", "10000을 소수로 넘는 값"],
    ["0.1234567", "소수 7자리"],
    ["01", "앞에 붙은 0"],
    ["abc", "숫자가 아닌 글"],
  ] as const) {
    test(`${why}(${typed})는 칸 아래에 까닭을 보이고, 그 칸이 오류 문구로 설명되며, 요청을 보내지 않는다`, async () => {
      const { api } = renderAt(PAGE, {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
        [`POST ${BILLING}`]: saved,
      });
      const { user, dialog } = await openCharges();
      const group = ratesGroup(dialog, "qwen3-coder");
      await user.type(rateField(group, "입력"), "1");
      await user.type(rateField(group, "출력"), typed);
      await user.click(
        within(dialog).getByRole("button", { name: "비용 저장" }),
      );
      const output = rateField(group, "출력");
      expect(output.getAttribute("aria-invalid")).toBe("true");
      expect(describedError(output)).toBe(INVALID);
      expect(rateField(group, "입력").getAttribute("aria-invalid")).toBeNull();
      expect(writes(api.calls)).toEqual([]);
      expect(dialog.isConnected).toBe(true);

      // Typing again clears that field's error.
      await user.type(output, "x");
      expect(describedError(output)).toBeNull();
    });
  }

  test("입력이나 출력을 비우면 그 칸에 꼭 넣으라는 문구를 보이고 요청을 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([rated("glm-5", { input: usd("1"), output: usd("4") })]),
          models: ["glm-5"],
        }),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const group = ratesGroup(dialog, "glm-5");
    await user.clear(rateField(group, "입력"));
    await user.type(rateField(group, "캐시 읽기"), "0.1");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    expect(describedError(rateField(group, "입력"))).toBe(REQUIRED);
    expect(rateField(group, "입력").getAttribute("aria-invalid")).toBe("true");
    expect(describedError(rateField(group, "출력"))).toBeNull();
    expect(writes(api.calls)).toEqual([]);
  });

  test("두 모델 가운데 하나의 칸에 오류가 있으면 맞게 바꾼 다른 모델도 보내지 않고 대화창이 열린 채다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    const group = ratesGroup(dialog, "qwen3-coder");
    await user.type(rateField(group, "입력"), "1");
    await user.type(rateField(group, "출력"), "10001");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    expect(describedError(rateField(group, "출력"))).toBe(INVALID);
    expect(writes(api.calls)).toEqual([]);
    expect(dialog.isConnected).toBe(true);
    expect(select(dialog, "claude-sonnet-5").value).toBe("none");
  });

  test("청구되지 않는 모델에 저장된 단가를 고쳐도 0원 그대로 보내 청구로 바뀌지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([
            {
              ...charge("qwen3-coder", "none", "admin"),
              rates: { input: usd("0.5"), output: usd("2") },
              priced: true,
            },
          ]),
          models: ["qwen3-coder"],
        }),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const output = rateField(ratesGroup(dialog, "qwen3-coder"), "출력");
    await user.clear(output);
    await user.type(output, "3");
    expect(select(dialog, "qwen3-coder").value).toBe("none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "qwen3-coder",
        billing: "none",
        rates: { input: "0.5", output: "3" },
      },
    ]);
  });

  test("단가를 넣은 뒤 0원을 고르면 월 예산에서 셀 단가를 함께 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([charge("gpt-oss-120b", "per_token", "litellm")]),
          models: ["gpt-oss-120b"],
        }),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const group = ratesGroup(dialog, "gpt-oss-120b");
    await user.type(rateField(group, "입력"), "0.15");
    await user.type(rateField(group, "출력"), "0.6");
    await user.selectOptions(select(dialog, "gpt-oss-120b"), "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "gpt-oss-120b",
        billing: "none",
        rates: { input: "0.15", output: "0.6" },
      },
    ]);
  });

  test("저장된 단가를 모두 비우면 0원으로는 단가 없이 보내고, 토큰당으로는 꼭 넣으라고 막는다", async () => {
    for (const billing of ["none", "per_token"] as const) {
      const { api } = renderAt(PAGE, {
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${CONNECTIONS}`]: () =>
          listed({
            ...internal([
              rated("qwen3-coder", { input: usd("0.5"), output: usd("2") }),
            ]),
            models: ["qwen3-coder"],
          }),
        [`POST ${BILLING}`]: saved,
      });
      const { user, dialog } = await openCharges();
      const group = ratesGroup(dialog, "qwen3-coder");
      const input = rateField(group, "입력");
      await user.clear(input);
      await user.clear(rateField(group, "출력"));
      await user.selectOptions(select(dialog, "qwen3-coder"), billing);
      await user.click(
        within(dialog).getByRole("button", { name: "비용 저장" }),
      );
      const sent = () => changesOf(api.calls);
      if (billing === "none") {
        await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
        expect(sent()).toEqual([{ model: "qwen3-coder", billing }]);
      } else {
        expect(describedError(input)).toBe(REQUIRED);
        expect(sent()).toEqual([]);
      }
      cleanup();
    }
  });

  test("앞뒤 공백을 붙여 넣은 단가는 공백을 떼고 보낸다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const group = ratesGroup(dialog, "qwen3-coder");
    await user.type(rateField(group, "입력"), " 0.5 ");
    await user.type(rateField(group, "출력"), "2");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText("lite-internal의 모델별 비용을 저장했습니다.");
    expect(changesOf(api.calls)).toEqual([
      {
        model: "qwen3-coder",
        billing: "per_token",
        rates: { input: "0.5", output: "2" },
      },
    ]);
  });

  test("저장된 단가 0.5에 공백만 더하면 바뀐 것으로 세지 않아 저장 단추가 꺼진 채이고 요청을 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () =>
        listed({
          ...internal([
            rated("glm-5", { input: usd("0.5"), output: usd("2") }),
          ]),
          models: ["glm-5"],
        }),
      [`POST ${BILLING}`]: saved,
    });
    const { user, dialog } = await openCharges();
    const input = rateField(ratesGroup(dialog, "glm-5"), "입력");
    await user.type(input, " ");
    expect(input.value).toBe("0.5 ");
    const submit = within(dialog).getByRole("button", { name: "비용 저장" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await user.click(submit);
    expect(writes(api.calls)).toEqual([]);
    expect(dialog.isConnected).toBe(true);
  });

  test("단가 표에 없는 모델에 단가를 넣어도 '단가 미확인' 배지는 남는다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
    });
    const { user, dialog } = await openCharges();
    const group = ratesGroup(dialog, "qwen3-coder");
    await user.type(rateField(group, "입력"), "1");
    await user.type(rateField(group, "출력"), "2");
    const field = select(dialog, "qwen3-coder");
    expect(field.disabled).toBe(false);
    expect(field.closest('[data-slot="field"]')?.textContent).toContain(
      "단가 미확인 · 오너 입력",
    );
  });

  test("member에게는 단가 칸도 저장 단추도 없고, 단가를 담은 설정을 읽지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${CONNECTIONS}`]: () =>
        listed(
          internal([
            rated("qwen3-coder", { input: usd("1"), output: usd("4") }),
          ]),
        ),
    });
    await screen.findByText("이 화면을 볼 권한이 없습니다");
    expect(screen.queryByRole("button", { name: "비용 저장" })).toBeNull();
    expect(screen.queryByLabelText("입력")).toBeNull();
    expect(
      screen.queryByRole("group", {
        name: "qwen3-coder 단가 (백만 토큰당 USD)",
      }),
    ).toBeNull();
    expect(api.calls.some((call) => call.path.startsWith(CONNECTIONS))).toBe(
      false,
    );
  });
});

// Hidden too: an open dialog hides the page behind it from the role tree.
const rowText = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row", { hidden: true })
    .find((row) => row.textContent?.startsWith("lite-internal"))?.textContent ??
  "";
