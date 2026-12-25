import { useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  ListSettingsModelPricesResponse,
  ModelPrice,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Avatar,
  Badge,
  Code,
  EmptyState,
  KeyValueList,
  NativeSelect,
  NativeSelectOption,
  Pagination,
  SearchInput,
  SettingsSection,
  Sheet,
  SheetContent,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { useMemo, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";
import { providerOf, seriesOf } from "./model-price-names.ts";

const PAGE_SIZE = 25;

// A phone lists these two under the model; pressing the row shows the rest.
const PHONE_RATES: readonly string[] = ["input", "output"];
const RATE = `${PHONE_LINE} max-md:text-left max-md:group-data-[stack]/table:basis-auto`;
const RATE_COLUMNS = [
  ["input", "settings.prices.input"],
  ["output", "settings.prices.output"],
  ["cache_read", "settings.prices.cacheRead"],
  ["cache_write", "settings.prices.cacheWrite"],
  ["cache_write_long", "settings.prices.cacheWriteLong"],
] as const satisfies readonly (readonly [keyof ModelPrice, MessageKey])[];

type Rates = Pick<ModelPrice, (typeof RATE_COLUMNS)[number][0]>;

const USD = new Intl.NumberFormat("en-US", { maximumFractionDigits: 10 });
const COUNT = new Intl.NumberFormat("en-US");

const perMtok = (usd: number | null) =>
  usd === null ? "—" : `$${USD.format(usd)}/M`;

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
    retry: false,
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
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<ModelPrice | null>(null);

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
  const pageCount = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const start = (Math.min(page, pageCount) - 1) * PAGE_SIZE;
  const shown = found.slice(start, start + PAGE_SIZE);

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
        setPage(1);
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
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              wrapperClassName="max-w-none basis-full sm:basis-40"
              type="search"
              aria-label={t("settings.prices.search")}
              placeholder={t("settings.prices.search")}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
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
          </div>
          {shown.length === 0 ? (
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
                    {shown.map(({ price, provider }) => (
                      <TableRow
                        key={`${price.operator_connection ?? ""}:${price.model}`}
                        className={`${PHONE_ROW} cursor-pointer`}
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest("button"))
                            return;
                          setPicked(price);
                        }}
                      >
                        <TableCell
                          className={`${PHONE_LINE} whitespace-normal`}
                        >
                          <button
                            type="button"
                            className="flex min-w-0 cursor-pointer items-center gap-2 text-left"
                            aria-label={t("settings.prices.open", {
                              model: price.model,
                            })}
                            onClick={() => setPicked(price)}
                          >
                            <Avatar
                              initials={provider.charAt(0).toUpperCase()}
                              label={provider}
                            />
                            <Code className="min-w-0 [overflow-wrap:anywhere]">
                              {price.model}
                            </Code>
                            {price.operator_connection === null ? null : (
                              <Badge>{t("settings.prices.operator")}</Badge>
                            )}
                          </button>
                        </TableCell>
                        {RATE_COLUMNS.map(([part, label]) => (
                          <TableCell
                            key={part}
                            keepOnPhone={PHONE_RATES.includes(part)}
                            variant="numeric"
                            className={RATE}
                            data-label={t(label)}
                          >
                            {perMtok(price[part])}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <Pagination
                page={Math.min(page, pageCount)}
                pageCount={pageCount}
                onPageChange={setPage}
                range={t("settings.prices.range", {
                  total: COUNT.format(found.length),
                  from: COUNT.format(start + 1),
                  to: COUNT.format(start + shown.length),
                })}
                messages={{
                  label: t("settings.prices.pages"),
                  previous: t("settings.prices.previous"),
                  next: t("settings.prices.next"),
                  page: (n) => t("settings.prices.page", { page: n }),
                }}
              />
            </>
          )}
        </>
      )}
      <Sheet
        open={picked !== null}
        onOpenChange={(open) => {
          if (!open) setPicked(null);
        }}
      >
        {picked === null ? null : (
          <SheetContent
            side="right"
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
