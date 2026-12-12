import { describe, expect, test } from "bun:test";
import type {
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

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
  model_families: null,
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

async function openCharges() {
  const user = await setupUser();
  const table = await screen.findByRole("table", { name: "모델 연결" });
  await user.click(
    within(table).getByRole("button", { name: "lite-internal 메뉴" }),
  );
  const menu = await screen.findByRole("menu", { name: "lite-internal 메뉴" });
  await user.click(
    within(menu).getByRole("menuitem", {
      name: "lite-internal의 모델별 비용",
    }),
  );
  const dialog = await screen.findByRole("dialog", { name: "모델별 비용" });
  return { user, table, dialog };
}

const select = (dialog: HTMLElement, model: string) =>
  within(dialog).getByLabelText<HTMLSelectElement>(model);

const optionsOf = (field: HTMLSelectElement) =>
  [...field.options].map((option) => option.value);

describe("모델별 비용", () => {
  test("단가 표에 없는 모델은 칸이 잠기고 토큰당 선택이 없다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(BEFORE)),
    });
    const { dialog } = await openCharges();
    const unlisted = select(dialog, "qwen3-coder");
    expect(unlisted.disabled).toBe(true);
    expect(optionsOf(unlisted)).toEqual(["none"]);
    const field = unlisted.closest('[data-slot="field"]');
    expect(field?.textContent).toContain("단가 표에 없는 모델");
    expect(field?.textContent).toContain("사설망 연결이라 0원으로 셉니다.");

    const priced = select(dialog, "claude-sonnet-5");
    expect(priced.disabled).toBe(false);
    expect(optionsOf(priced)).toEqual(["per_token", "none"]);
    expect(priced.value).toBe("per_token");
    expect(
      priced
        .closest('[data-slot="field"]')
        ?.textContent?.includes("단가 표에 없는 모델"),
    ).toBe(false);
    // When a change reaches a call is on the dialog itself.
    expect(dialog.textContent).toContain(
      "바꾼 값은 그 모델의 다음 호출부터 적용됩니다.",
    );
  });

  test("단가표가 아는 모델을 0원으로 고르면 저장 전에 경고하고, 저장 뒤 관리자가 0원으로 바꿈이 보인다", async () => {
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
    const { user, table, dialog } = await openCharges();
    expect(rowText(table)).not.toContain("관리자가 0원으로 바꿈");
    expect(within(dialog).queryByRole("status")).toBeNull();

    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    const warning = within(dialog).getByRole("status");
    expect(warning.textContent).toBe(
      "단가표가 아는 모델을 0원으로 바꿉니다: claude-sonnet-5. 이 모델의 호출은 비용과 비용 한도에 들어가지 않고, 사용량에 '관리자가 0원으로 바꿈'으로 따로 셉니다.",
    );
    expect(writes(api.calls)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));
    await screen.findByText(
      "lite-internal의 모델별 비용을 저장했습니다. 단가표가 아는 모델 claude-sonnet-5의 호출은 이제 0원으로 셉니다.",
    );
    expect(writes(api.calls).map((call) => [call.path, call.body])).toEqual([
      [BILLING, { model: "claude-sonnet-5", billing: "none" }],
    ]);
    await waitFor(() =>
      expect(rowText(table)).toContain("litellm · 관리자가 0원으로 바꿈 1개"),
    );

    const reopened = (await openCharges()).dialog;
    const field = select(reopened, "claude-sonnet-5").closest(
      '[data-slot="field"]',
    );
    expect(field?.textContent).toContain("관리자가 0원으로 바꿈");
    expect(select(reopened, "claude-sonnet-5").value).toBe("none");
    // The unlisted model costs nothing by the rules, not by an admin.
    expect(
      select(reopened, "qwen3-coder")
        .closest('[data-slot="field"]')
        ?.textContent?.includes("관리자가 0원으로 바꿈"),
    ).toBe(false);
  });

  test("옛 정의의 billing: none은 관리자가 0원으로 바꾼 값으로 보인다", async () => {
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
    const { table, dialog } = await openCharges();
    expect(rowText(table)).toContain("litellm · 관리자가 0원으로 바꿈 2개");
    expect(
      select(dialog, "claude-sonnet-5").closest('[data-slot="field"]')
        ?.textContent,
    ).toContain("관리자가 0원으로 바꿈");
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
    const { table, dialog } = await openCharges();
    expect(rowText(table)).not.toContain("관리자가 0원으로 바꿈");
    expect(dialog.textContent?.includes("관리자가 0원으로 바꿈")).toBe(false);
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
      await within(dialog).findByText(
        "입력이 올바르지 않습니다: none needs a private network",
      ),
    ).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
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
    const { user, table, dialog } = await openCharges();
    await user.selectOptions(select(dialog, "claude-sonnet-5"), "none");
    await user.selectOptions(select(dialog, "claude-opus-5"), "none");
    await user.click(within(dialog).getByRole("button", { name: "비용 저장" }));

    await waitFor(() =>
      expect(rowText(table)).toContain("litellm · 관리자가 0원으로 바꿈 1개"),
    );
    expect(dialog.isConnected).toBe(true);
    expect(
      select(dialog, "claude-sonnet-5").closest('[data-slot="field"]')
        ?.textContent,
    ).toContain("관리자가 0원으로 바꿈");
    expect(
      select(dialog, "claude-opus-5")
        .closest('[data-slot="field"]')
        ?.textContent?.includes("관리자가 0원으로 바꿈"),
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
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      { model: "claude-sonnet-5", billing: "none" },
      { model: "claude-opus-5", billing: "none" },
      { model: "claude-opus-5", billing: "none" },
    ]);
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
    const table = await screen.findByRole("table", { name: "모델 연결" });
    expect(rowText(table)).toContain(
      "litellm · 이 콘솔이 모르는 비용 집계 방식",
    );
    expect(rowText(table).includes("future_billing")).toBe(false);
    expect(
      screen.queryByText("처리하지 못했습니다 — 잠시 뒤 다시 시도하세요."),
    ).toBeNull();
  });

  test("모델별 과금을 모르는 옛 API에서는 메뉴가 없고 연결의 비용 집계를 그대로 보인다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(undefined)),
    });
    const user = await setupUser();
    const table = await screen.findByRole("table", { name: "모델 연결" });
    expect(rowText(table)).toContain("litellm · ");
    await user.click(
      within(table).getByRole("button", { name: "lite-internal 메뉴" }),
    );
    const menu = await screen.findByRole("menu", {
      name: "lite-internal 메뉴",
    });
    expect(
      within(menu).queryByRole("menuitem", {
        name: "lite-internal의 모델별 비용",
      }),
    ).toBeNull();
  });

  test("member에게는 화면도 바꾸기도 없고, 요청을 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${CONNECTIONS}`]: () => listed(internal(AFTER)),
    });
    await screen.findByText("이 화면을 볼 권한이 없습니다");
    expect(screen.queryByText("모델별 비용")).toBeNull();
    expect(screen.queryByRole("table", { name: "모델 연결" })).toBeNull();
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
