import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { ImagePackageList } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  EmptyState,
  Field,
  FieldLabel,
  formatTimestamp,
  Heading,
  NativeSelect,
  NativeSelectOption,
  Page,
  SearchInput,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

type Item = ImagePackageList["items"][number];
type Row = { readonly name: string; readonly version?: string };

/** The digest's first characters name an image: it has no other name. */
const shortDigest = (digest: string) => digest.slice(0, 12);

const byName = (a: Row, b: Row) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

const versioned = (table: Readonly<Record<string, string>>): Row[] =>
  Object.entries(table)
    .map(([name, version]) => ({ name, version }))
    .sort(byName);

/**
 * Settings > Connections & tools > Packages: what the installation's worker images can
 * run. Every member reads it at its address; the sidebar shows it to admins.
 */
export function RuntimePackagesScreen() {
  const { t } = useI18n();
  return (
    <Page
      title={t("runtimePackages.title")}
      description={t("runtimePackages.description")}
    >
      <RuntimePackages />
    </Page>
  );
}

function RuntimePackages() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const listed = useQuery({
    queryKey: scopedKey(client, "image-packages"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/image-packages"),
      ) as Promise<ImagePackageList>,
  });
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");
  const imageId = useId();

  if (listed.isPending) return <StatusScreen kind="loading" />;
  if (listed.error) {
    return (
      <LoadFailure error={listed.error} onRetry={() => void listed.refetch()} />
    );
  }
  const items = listed.data.items;
  const latest = items[0];
  if (latest === undefined) {
    return (
      <EmptyState
        title={t("runtimePackages.empty")}
        description={t("runtimePackages.emptyHint")}
      />
    );
  }
  const item = items.find((one) => one.digest === chosen) ?? latest;
  const at = (one: Item) => formatTimestamp(one.reported_at, locale);
  const query = search.trim().toLowerCase();
  const matches = (row: Row) => row.name.toLowerCase().includes(query);

  return (
    <div className="flex flex-col gap-[var(--werft-space-block)]">
      <div className="flex flex-wrap items-end gap-4">
        <Field className="w-auto">
          <FieldLabel htmlFor={imageId}>
            {t("runtimePackages.image")}
          </FieldLabel>
          <NativeSelect
            id={imageId}
            value={item.digest}
            onChange={(event) => setChosen(event.target.value)}
          >
            {items.map((one) => (
              <NativeSelectOption key={one.digest} value={one.digest}>
                {t(
                  one === latest
                    ? "runtimePackages.imageLatest"
                    : "runtimePackages.imageOption",
                  { digest: shortDigest(one.digest), at: at(one) },
                )}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <SearchInput
          type="search"
          aria-label={t("runtimePackages.search")}
          placeholder={t("runtimePackages.search")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Text variant="meta">
          {t("runtimePackages.reportedAt", { at: at(item) })}
        </Text>
        <Text variant="meta" className="break-all">
          {t("runtimePackages.digest", { digest: item.digest })}
        </Text>
      </div>
      <PackageTable
        title="runtimePackages.python"
        rows={versioned(item.packages.python)}
        matches={matches}
      />
      <PackageTable
        title="runtimePackages.system"
        rows={versioned(item.packages.system)}
        matches={matches}
      />
      <PackageTable
        title="runtimePackages.commands"
        rows={[...item.packages.commands]
          .map((name) => ({ name }))
          .sort(byName)}
        matches={matches}
      />
    </div>
  );
}

function PackageTable({
  title,
  rows,
  matches,
}: {
  readonly title: MessageKey;
  readonly rows: readonly Row[];
  readonly matches: (row: Row) => boolean;
}) {
  const { t, locale } = useI18n();
  const headingId = useId();
  const shown = rows.filter(matches);
  const withVersion = rows.some((row) => row.version !== undefined);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <Heading id={headingId}>
        {t(title)}{" "}
        <span className="text-subtle-foreground">
          {t("runtimePackages.count", {
            count: new Intl.NumberFormat(locale).format(rows.length),
          })}
        </span>
      </Heading>
      {shown.length === 0 ? (
        <Text variant="meta">
          {t(
            rows.length === 0
              ? "runtimePackages.none"
              : "runtimePackages.noMatch",
          )}
        </Text>
      ) : (
        <TableContainer
          label={t(title)}
          // The settings layout zeroes the row inset; a framed table needs it.
          className="[--werft-row-padding-x:var(--werft-space-4)]"
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("runtimePackages.name")}</TableHead>
                {withVersion ? (
                  <TableHead scope="col">
                    {t("runtimePackages.version")}
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((row, index) => (
                // A commands list may name one command twice.
                <TableRow key={`${row.name}:${index}`}>
                  <TableCell className="font-mono">{row.name}</TableCell>
                  {withVersion ? (
                    <TableCell className="font-mono">{row.version}</TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}
