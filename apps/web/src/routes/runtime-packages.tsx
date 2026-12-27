import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { ImagePackageList } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Code,
  EmptyState,
  Field,
  FieldLabel,
  formatTimestamp,
  IconTile,
  NativeSelect,
  NativeSelectOption,
  Page,
  Pagination,
  RowLines,
  RowList,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
  type TileIcon,
} from "@werft-ai/ui";
import {
  Braces,
  ChevronDown,
  Code as CodeIcon,
  FileCode,
  FileText,
  FileType,
  GitBranch,
  GitPullRequest,
  Hammer,
  Image,
  Presentation,
  Sheet as SheetIcon,
  Terminal,
} from "lucide-react";
import { useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { runtimePackagesKo } from "../i18n/runtime-packages.ts";
import {
  findTools,
  TASKS,
  type Task,
  TOOL_KINDS,
  type Tool,
  type ToolKind,
  taskTools,
  toolsOf,
} from "./runtime-packages-data.ts";

const PAGE_SIZE = 20;

/** Which of the found tools are on screen; another search starts over. */
interface View {
  readonly kind: ToolKind | "all";
  readonly page: number;
}
const FIRST_VIEW: View = { kind: "all", page: 1 };

const ICONS: Record<Task["id"], TileIcon> = {
  pdf: FileText,
  word: FileType,
  excel: SheetIcon,
  powerpoint: Presentation,
  pictures: Image,
  python: CodeIcon,
  git: GitBranch,
  github: GitPullRequest,
  javascript: Braces,
  go: FileCode,
  build: Hammer,
  shell: Terminal,
};

const GROUPS = {
  documents: "runtimePackages.documents",
  development: "runtimePackages.development",
} as const;

const KINDS = {
  python: "runtimePackages.kind.python",
  system: "runtimePackages.kind.system",
  command: "runtimePackages.kind.command",
} as const;

const USED_FOR = {
  python: "runtimePackages.usedFor.python",
  system: "runtimePackages.usedFor.system",
  command: "runtimePackages.usedFor.command",
} as const;

/** What the tool is for: its own line, or its kind's when none is written. */
function purposeText(t: Translate, { name, kinds }: Tool): string {
  const key = `runtimePackages.use.${name.toLowerCase()}`;
  return t(
    Object.hasOwn(runtimePackagesKo, key)
      ? (key as MessageKey)
      : USED_FOR[kinds[0] as ToolKind],
  );
}

const kindText = (t: Translate, { kinds }: Tool) =>
  kinds.map((kind) => t(KINDS[kind])).join(" · ");

/**
 * What a session can run, opened from Session rules. Every member reads it at
 * its address.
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
  const [all, setAll] = useState(false);
  const [view, setView] = useState(FIRST_VIEW);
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
  // An older image is chosen in the full list and only looked at there.
  const item =
    (all ? items.find((one) => one.digest === chosen) : undefined) ?? latest;
  const at = (one: typeof item) => formatTimestamp(one.reported_at, locale);
  const tools = toolsOf(item.packages);
  const term = search.trim();

  return (
    <>
      <div className="flex flex-col gap-[var(--werft-space-block)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SearchInput
            type="search"
            wrapperClassName="max-w-none basis-full sm:max-w-sm sm:basis-80"
            aria-label={t("runtimePackages.search")}
            placeholder={t("runtimePackages.search")}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setView(FIRST_VIEW);
            }}
          />
          <Button
            type="button"
            variant="outline"
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
              setView(FIRST_VIEW);
            }}
          >
            {t("runtimePackages.all")}
            <ChevronDown
              aria-hidden="true"
              className={
                all
                  ? "rotate-180 transition-transform motion-reduce:transition-none"
                  : "transition-transform motion-reduce:transition-none"
              }
            />
          </Button>
        </div>
        {all ? (
          <div className="flex flex-col gap-2">
            <Field className="w-auto">
              <FieldLabel htmlFor={imageId}>
                {t("runtimePackages.image")}
              </FieldLabel>
              <NativeSelect
                id={imageId}
                value={item.digest}
                onChange={(event) => {
                  setChosen(event.target.value);
                  setView(FIRST_VIEW);
                }}
              >
                {items.map((one) => (
                  <NativeSelectOption key={one.digest} value={one.digest}>
                    {t(
                      one === latest
                        ? "runtimePackages.imageLatest"
                        : "runtimePackages.imageOption",
                      // The digest's first characters name an image: it has
                      // no other name.
                      { digest: one.digest.slice(0, 12), at: at(one) },
                    )}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Text variant="meta" className="wrap-anywhere">
              {t("runtimePackages.reportedAt", { at: at(item) })}
              {" · "}
              {t("runtimePackages.digest", { digest: item.digest })}
            </Text>
          </div>
        ) : null}
      </div>
      {term !== "" || all ? (
        <PackageTable
          view={view}
          onView={setView}
          title={t(
            term === "" ? "runtimePackages.whole" : "runtimePackages.found",
          )}
          tools={term === "" ? tools : findTools(tools, term)}
          term={term}
        />
      ) : null}
      {all ? null : <Tasks tools={tools} />}
      <SettingsSection
        title={t("runtimePackages.missing")}
        description={t("runtimePackages.missingHint")}
      >
        <TextLink
          underline="always"
          href={`${docsSiteUrl(locale)}run-server/self-hosting/build-images/`}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {t("runtimePackages.build")}
        </TextLink>
      </SettingsSection>
    </>
  );
}

function Tasks({ tools }: { readonly tools: readonly Tool[] }) {
  const { t } = useI18n();
  return (
    <div className="grid items-start gap-[var(--werft-space-section)] lg:grid-cols-2">
      {(["documents", "development"] as const).map((group) => {
        const shown = TASKS.filter((task) => task.group === group)
          .map((task) => ({ task, has: taskTools(tools, task) }))
          // Not in this image: nothing a session can do.
          .filter(({ has }) => has.length > 0);
        return shown.length === 0 ? null : (
          <SettingsSection key={group} title={t(GROUPS[group])}>
            <RowList variant="joined" aria-label={t(GROUPS[group])}>
              {shown.map(({ task, has }) => (
                <li key={task.id}>
                  <details className="group">
                    <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                      <IconTile icon={ICONS[task.id]} size="two-line" />
                      <RowLines>
                        <Text as="span" weight="medium">
                          {t(`runtimePackages.task.${task.id}`)}
                        </Text>
                        <Text as="span" variant="sub">
                          {t(`runtimePackages.task.${task.id}.does`)}
                        </Text>
                      </RowLines>
                      <ChevronDown
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
                      />
                    </summary>
                    <ul className="m-0 flex list-none flex-col gap-3 border-t px-4 py-3">
                      {has.map((tool) => (
                        <li
                          key={tool.name}
                          className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
                        >
                          <span className="flex min-w-0 flex-col gap-1">
                            <Code className="wrap-anywhere">{tool.name}</Code>
                            <Text as="span" variant="sub">
                              {purposeText(t, tool)}
                              {" · "}
                              {kindText(t, tool)}
                            </Text>
                          </span>
                          <Text as="span" variant="meta" numeric>
                            {tool.version ?? t("runtimePackages.noVersion")}
                          </Text>
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </RowList>
          </SettingsSection>
        );
      })}
    </div>
  );
}

function PackageTable({
  title,
  tools,
  term,
  view: { kind, page },
  onView,
}: {
  readonly title: string;
  readonly tools: readonly Tool[];
  readonly term: string;
  readonly view: View;
  readonly onView: (view: View) => void;
}) {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale);
  const of = (one: ToolKind) =>
    tools.filter((tool) => tool.kinds.includes(one));
  const found = kind === "all" ? tools : of(kind);
  const start = (page - 1) * PAGE_SIZE;
  const shown = found.slice(start, start + PAGE_SIZE);

  if (tools.length === 0)
    return <Text role="status">{t("runtimePackages.noMatch", { term })}</Text>;
  return (
    <SettingsSection
      title={title}
      badge={
        <Text as="span" variant="sub" role="status">
          {t("runtimePackages.count", { count: number.format(found.length) })}
        </Text>
      }
    >
      <SegmentedControl
        aria-label={t("runtimePackages.kind")}
        value={kind}
        onValueChange={(next) =>
          onView({ kind: next as View["kind"], page: 1 })
        }
      >
        <SegmentedControlItem value="all" count={tools.length}>
          {t("runtimePackages.kind.all")}
        </SegmentedControlItem>
        {TOOL_KINDS.map((one) => (
          <SegmentedControlItem
            key={one}
            value={one}
            count={of(one).length}
            disabled={of(one).length === 0}
          >
            {t(KINDS[one])}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <TableContainer label={title} framed>
        <Table aria-label={title} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={2}>
                {t("runtimePackages.name")}
              </TableHead>
              <TableHead scope="col" ratio={3}>
                {t("runtimePackages.usedFor")}
              </TableHead>
              <TableHead scope="col" ratio={2}>
                {t("runtimePackages.kind")}
              </TableHead>
              <TableHead scope="col" ratio={2}>
                {t("runtimePackages.version")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((tool) => (
              <TableRow key={tool.name} className={PHONE_ROW}>
                <TableCell className={PHONE_LINE}>
                  <Code className="wrap-anywhere">{tool.name}</Code>
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={`${PHONE_LINE} whitespace-normal`}
                >
                  {purposeText(t, tool)}
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={PHONE_LINE}
                  data-label={t("runtimePackages.kind")}
                >
                  {kindText(t, tool)}
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={`${PHONE_LINE} wrap-anywhere`}
                  data-label={t("runtimePackages.version")}
                >
                  {tool.version ?? t("runtimePackages.noVersion")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {found.length > PAGE_SIZE ? (
        <Pagination
          page={page}
          pageCount={Math.ceil(found.length / PAGE_SIZE)}
          onPageChange={(next) => onView({ kind, page: next })}
          range={t("runtimePackages.range", {
            total: number.format(found.length),
            from: number.format(start + 1),
            to: number.format(start + shown.length),
          })}
          messages={{
            label: t("runtimePackages.pages"),
            previous: t("runtimePackages.previous"),
            next: t("runtimePackages.next"),
            page: (n) => t("runtimePackages.page", { page: n }),
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
