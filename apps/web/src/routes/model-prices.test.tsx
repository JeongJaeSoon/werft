import { describe, expect, test } from "bun:test";
import type { ModelPrice } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { providerOf, seriesOf } from "./model-price-names.ts";

const { renderAt, screen, within } = await appHarness();

const PAGE = "/settings/workspace/model-connections";

const price = (model: string, over: Partial<ModelPrice> = {}): ModelPrice => ({
  model,
  input: 2,
  output: 10,
  cache_read: 0.2,
  cache_write: 2.5,
  cache_write_long: 4,
  operator_connection: null,
  long_context: [],
  speeds: {},
  us_multiplier: null,
  max_prompt_tokens: null,
  ...over,
});

const LONG = price("anthropic.claude-haiku-5-5", {
  long_context: [
    {
      above_tokens: 100_000,
      inclusive: false,
      input: 0.55,
      output: 2.75,
      cache_read: 0.055,
      cache_write: 0.6875,
      cache_write_long: 1.1,
    },
  ],
  speeds: { fast: 2 },
  us_multiplier: 1.1,
});

const ITEMS = [
  price("hanbit/internal-small", {
    input: 0,
    output: 0,
    cache_read: null,
    cache_write: null,
    cache_write_long: null,
    operator_connection: "relay",
  }),
  price("claude-opus-5-5"),
  LONG,
  price("gpt-6-sol"),
  ...Array.from({ length: 25 }, (_, n) => price(`zz/filler-${n}`)),
];

const open = async (items: readonly ModelPrice[] = ITEMS) => {
  renderAt(PAGE, {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/installation/settings/connections": () =>
      json(200, { items: [], credential_hosts: null, endpoint_defaults: {} }),
    "GET /v1/installation/settings/model-prices": () =>
      json(200, { items, web_search_usd: 0.01 }),
  });
  const user = await setupUser();
  const table = await screen.findByRole("table", { name: "모델 단가" });
  return { user, table };
};

const models = () =>
  within(screen.getByRole("table", { name: "모델 단가" }))
    .getAllByRole("button")
    .map((button) =>
      button.getAttribute("aria-label")?.replace(" 요금 상세 열기", ""),
    );

describe("model price names", () => {
  test("a model name takes its provider from the prefix or the name rules, else other", () => {
    expect(
      [
        "hanbit/internal-small",
        "gemini/gemini-3-flash",
        "claude-opus-5-5",
        "us.anthropic.claude-haiku-5-5",
        "anthropic.claude-haiku-5-5",
        "gemini-2.5-flash",
        "gpt-6-sol",
        "o3-mini",
        "apac.amazon.nova-pro",
        "jamba-1.5",
      ].map(providerOf),
    ).toEqual([
      "hanbit",
      "google",
      "anthropic",
      "anthropic",
      "anthropic",
      "google",
      "openai",
      "openai",
      "amazon",
      undefined,
    ]);
    expect(
      [
        "us.anthropic.claude-haiku-5-5",
        "openai/gpt-5.4-mini",
        "gpt-4o",
        "gemini-2.5-flash",
      ].map(seriesOf),
    ).toEqual(["claude-haiku", "gpt-5", undefined, undefined]);
  });
});

describe("model prices table", () => {
  test("a click on a rate opens that model's detail", async () => {
    const { user, table } = await open();
    const [, , opus] = within(table).getAllByRole("row");
    const [, rate] = within(opus as HTMLElement).getAllByRole("cell");
    await user.click(rate as HTMLElement);
    expect(
      await screen.findByRole("complementary", { name: "claude-opus-5-5" }),
    ).toBeDefined();
  });

  test("rows show the provider's mark and the table's rates, as many as the window holds", async () => {
    const { user, table } = await open();
    const [, , opus] = within(table).getAllByRole("row");
    expect(
      within(opus as HTMLElement)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual([
      "Aclaude-opus-5-5",
      "$2/M",
      "$10/M",
      "$0.2/M",
      "$2.5/M",
      "$4/M",
    ]);
    // A phone draws each rate's column name before it.
    expect(
      within(opus as HTMLElement)
        .getAllByRole("cell")
        .slice(1)
        .map((cell) => cell.dataset.label),
    ).toEqual(["입력", "출력", "캐시 읽기", "단기 쓰기", "장기 쓰기"]);
    // It keeps two of them under the model; pressing the row shows the rest.
    expect(
      within(opus as HTMLElement)
        .getAllByRole("cell")
        .slice(1)
        .filter((cell) => cell.dataset.keep !== undefined)
        .map((cell) => cell.dataset.label),
    ).toEqual(["입력", "출력"]);
    expect(
      within(opus as HTMLElement)
        .getByRole("img")
        .getAttribute("aria-label"),
    ).toBe("anthropic");
    expect(screen.getByText("29개 가운데 1–10")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "다음" }));
    await user.click(screen.getByRole("button", { name: "다음" }));
    expect(screen.getByText("29개 가운데 21–29")).toBeDefined();
  });

  test("an operator rate of zero shows $0/M with the operator tag", async () => {
    const { table } = await open();
    const [, own, opus] = within(table).getAllByRole("row");
    expect(own?.textContent).toContain(
      "hanbit/internal-small어드민이 적은 단가",
    );
    expect(own?.textContent).toContain("$0/M$0/M—");
    expect(opus?.textContent).not.toContain("어드민이 적은 단가");
  });

  test("prices are filtered by provider and series", async () => {
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "다음" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "제공 회사" }),
      "anthropic",
    );
    expect(models()).toEqual(["claude-opus-5-5", "anthropic.claude-haiku-5-5"]);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "시리즈" }),
      "claude-haiku",
    );
    expect(models()).toEqual(["anthropic.claude-haiku-5-5"]);
    // A changed filter starts again at the first page.
    for (const name of ["시리즈", "제공 회사"])
      await user.selectOptions(screen.getByRole("combobox", { name }), "");
    expect(screen.getByText("29개 가운데 1–10")).toBeDefined();
  });

  test("prices are searched by model name", async () => {
    const { user } = await open();
    const search = screen.getByRole("searchbox", { name: "모델 검색" });
    await user.click(screen.getByRole("button", { name: "다음" }));
    await user.type(search, "a");
    await user.clear(search);
    expect(screen.getByText("29개 가운데 1–10")).toBeDefined();
    await user.type(search, " OPUS ");
    expect(models()).toEqual(["claude-opus-5-5"]);
    await user.clear(search);
    await user.type(search, "nothing-here");
    expect(screen.getByText("조건에 맞는 모델이 없습니다.")).toBeDefined();
  });

  test("pressing a price row shows long-context, fast and region rates", async () => {
    const { user } = await open();
    await user.click(
      screen.getByRole("button", {
        name: "anthropic.claude-haiku-5-5 요금 상세 열기",
      }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "anthropic.claude-haiku-5-5",
    });
    expect(panel.textContent).toContain(
      "입력이 100,000 토큰을 넘을 때입력$0.55/M출력$2.75/M",
    );
    expect(panel.textContent).toContain("fast 모드: 모든 단가의 2배");
    expect(panel.textContent).toContain("US 지역 추론: 모든 단가의 1.1배");
    expect(panel.textContent).toContain("웹 검색 1회: $0.01");
  });

  test("a failed read says so in place of the table", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/installation/settings/connections": () =>
        json(200, { items: [], credential_hosts: null, endpoint_defaults: {} }),
      "GET /v1/installation/settings/model-prices": () =>
        apiError(503, "SERVICE_UNAVAILABLE", "down"),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    expect(screen.queryByRole("table", { name: "모델 단가" })).toBeNull();
  });
});
