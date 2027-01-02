import { useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  ListSettingsModelPricesResponse,
  ModelPrice,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  EmptyState,
  FilterBar,
  KeyValueList,
  NativeSelect,
  NativeSelectOption,
  SearchInput,
  SettingsSection,
  Sheet,
  SheetContent,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { useMemo, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import {
  ListPagination,
  useClientPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { ModelId } from "../components/model-id.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { providerOf, seriesOf } from "./model-price-names.ts";
import { sectionTarget } from "./section-target.ts";

const RATE_COLUMNS = [
  ["input", "settings.prices.input"],
  ["output", "settings.prices.output"],
  ["cache_read", "settings.prices.cacheRead"],
  ["cache_write", "settings.prices.cacheWrite"],
  ["cache_write_long", "settings.prices.cacheWriteLong"],
] as const satisfies readonly (readonly [keyof ModelPrice, MessageKey])[];
// A phone lists these two under the model; pressing the row shows the rest.
const PHONE_RATES = RATE_COLUMNS.slice(0, 2);

type Rates = Pick<ModelPrice, (typeof RATE_COLUMNS)[number][0]>;

const USD = new Intl.NumberFormat("en-US", { maximumFractionDigits: 10 });
const COUNT = new Intl.NumberFormat("en-US");

const dollars = (usd: number | null) =>
  usd === null ? "—" : `$${USD.format(usd)}`;
/** Where nothing around it says what the price is for. */
const perMtok = (usd: number | null) =>
  usd === null ? "—" : `${dollars(usd)}/M`;

const keyOf = ({ operator_connection: connection, model }: ModelPrice) =>
  `${connection ?? ""}:${model}`;

/** Under the connections' key, so saving an operator's rates reads it again. */
function modelPricesQuery(client: ApiClient) {
  return {
    queryKey: scopedKey(
      client,
      "installation-settings",
      "connection",
      "model-prices",
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/installation/settings/model-prices"),
      ) as Promise<ListSettingsModelPricesResponse>,
  };
}

/** The price tables the platform charges by, one model name a row. */
export function ModelPrices() {
  const { t } = useI18n();
  const { client } = useWerft();
  const prices = useQuery(modelPricesQuery(client));
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState("");
  const [series, setSeries] = useState("");
  const [from, goTo] = useListFrom();
  const toFirstPage = () => {
    if (from > 1) goTo(1, { replace: true });
  };
  const opened = useOpened("price");
  const setPicked = (price: ModelPrice) => opened.show(keyOf(price));
  const picked = opened.open
    ? prices.data?.items.find((price) => keyOf(price) === opened.id)
    : undefined;

  const rows = useMemo(
    () =>
      (prices.data?.items ?? []).map((price) => ({
        price,
        provider: providerOf(price.model) ?? t("settings.prices.other"),
        series: seriesOf(price.model) ?? t("settings.prices.other"),
      })),
    [prices.data, t],
  );
  const choices = (of: (row: (typeof rows)[number]) => string) =>
    [...new Set(rows.map(of))].sort();
  const query = search.trim().toLowerCase();
  const found = rows.filter(
    (row) =>
      (provider === "" || row.provider === provider) &&
      (series === "" || row.series === series) &&
      row.price.model.toLowerCase().includes(query),
  );
  const page = useClientPage({
    items: prices.data ? found : undefined,
    from,
    goTo,
  });

  const filter = (
    label: MessageKey,
    value: string,
    set: (value: string) => void,
    options: readonly string[],
  ) => (
    <NativeSelect
      aria-label={t(label)}
      value={value}
      onChange={(event) => {
        set(event.target.value);
        toFirstPage();
      }}
    >
      <NativeSelectOption value="">
        {t("settings.prices.all", { name: t(label) })}
      </NativeSelectOption>
      {options.map((option) => (
        <NativeSelectOption key={option} value={option}>
          {option}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );

  return (
    <SettingsSection
      {...sectionTarget("prices")}
      title={t("settings.prices.title")}
      description={t("settings.prices.description")}
    >
      {prices.isPending ? (
        <Skeleton lines={3} label={t("status.loading.title")} />
      ) : prices.isError ? (
        <LoadFailure
          error={prices.error}
          onRetry={() => void prices.refetch()}
        />
      ) : (
        <>
          <FilterBar>
            <SearchInput
              type="search"
              aria-label={t("settings.prices.search")}
              placeholder={t("settings.prices.search")}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                toFirstPage();
              }}
            />
            {filter(
              "settings.prices.provider",
              provider,
              setProvider,
              choices((row) => row.provider),
            )}
            {filter(
              "settings.prices.series",
              series,
              setSeries,
              choices((row) => row.series),
            )}
          </FilterBar>
          {page.items.length === 0 ? (
            <EmptyState framed title={t("settings.prices.empty")} />
          ) : (
            <>
              <TableContainer label={t("settings.prices.title")} framed>
                <Table aria-label={t("settings.prices.title")} stackOnPhone>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col" ratio={5}>
                        {t("settings.prices.model")}
                      </TableHead>
                      {RATE_COLUMNS.map(([part, label]) => (
                        <TableHead
                          key={part}
                          scope="col"
                          ratio={1}
                          variant="numeric"
                        >
                          {t(label)}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.items.map(({ price }) => (
                      <TableRow
                        key={keyOf(price)}
                        className="cursor-pointer"
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest("button"))
                            return;
                          setPicked(price);
                        }}
                      >
                        <TableCell
                          className="whitespace-normal"
                          summary={
                            <TableFacts
                              facts={[
                                ...PHONE_RATES.map(
                                  ([part, label]) =>
                                    `${t(label)} ${dollars(price[part])}`,
                                ),
                                price.operator_connection === null
                                  ? null
                                  : t("settings.prices.operator"),
                              ]}
                            />
                          }
                        >
                          <button
                            type="button"
                            className="flex min-w-0 cursor-pointer flex-wrap items-center gap-x-2 text-left"
                            aria-label={t("settings.prices.open", {
                              model: price.model,
                            })}
                            onClick={() => setPicked(price)}
                          >
                            <ModelId model={price.model} />
                            {price.operator_connection === null ? null : (
                              <Badge className="as-rows:hidden">
                                {t("settings.prices.operator")}
                              </Badge>
                            )}
                          </button>
                        </TableCell>
                        {RATE_COLUMNS.map(([part]) => (
                          <TableCell key={part} variant="numeric">
                            {dollars(price[part])}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <ListPagination list={page} />
            </>
          )}
        </>
      )}
      <Sheet open={picked !== undefined} onOpenChange={opened.setOpen}>
        {picked === undefined ? null : (
          <SheetContent
            side="right"
            phone="page"
            title={picked.model}
            closeLabel={t("settings.prices.close")}
          >
            <PriceDetail
              price={picked}
              webSearchUsd={prices.data?.web_search_usd ?? 0}
              t={t}
            />
          </SheetContent>
        )}
      </Sheet>
    </SettingsSection>
  );
}

function rateItems(rates: Rates, t: Translate) {
  return RATE_COLUMNS.map(([part, label]) => ({
    label: t(label),
    value: perMtok(rates[part]),
  }));
}

/** What a call can cost beyond the row's standard rates. */
function PriceDetail({
  price,
  webSearchUsd,
  t,
}: {
  readonly price: ModelPrice;
  readonly webSearchUsd: number;
  readonly t: Translate;
}) {
  return (
    <div className="flex flex-col gap-4 pt-2">
      {price.operator_connection === null ? null : (
        <Text>
          {t("settings.prices.operatorOf", { id: price.operator_connection })}
        </Text>
      )}
      <KeyValueList items={rateItems(price, t)} />
      {price.long_context.map((tier) => (
        <div key={tier.above_tokens} className="flex flex-col gap-1">
          <Text>
            {t(
              tier.inclusive
                ? "settings.prices.fromTokens"
                : "settings.prices.aboveTokens",
              { tokens: COUNT.format(tier.above_tokens) },
            )}
          </Text>
          <KeyValueList items={rateItems(tier, t)} />
        </div>
      ))}
      {price.max_prompt_tokens === null ? null : (
        <Text>
          {t("settings.prices.noRateAbove", {
            tokens: COUNT.format(price.max_prompt_tokens),
          })}
        </Text>
      )}
      {Object.entries(price.speeds).map(([speed, multiple]) => (
        <Text key={speed}>
          {t("settings.prices.speed", { speed, multiple })}
        </Text>
      ))}
      {price.us_multiplier === null ? null : (
        <Text>
          {t("settings.prices.us", { multiple: price.us_multiplier })}
        </Text>
      )}
      <Text>
        {t("settings.prices.webSearch", {
          price: `$${USD.format(webSearchUsd)}`,
        })}
      </Text>
    </div>
  );
}
