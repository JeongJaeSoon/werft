import type { MemoryAccess, MemoryPlace } from "@werft-ai/contracts";
import {
  Button,
  Checkbox,
  cn,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  Text,
} from "@werft-ai/ui";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleMinus,
  EyeOff,
  FileText,
  FolderOpen,
  Folder as FolderShut,
  ListTree,
  Lock,
  type LucideIcon,
  X,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import {
  apartBy,
  type Folder,
  filesIn,
  isNew,
  type MemoryFile,
  nameOf,
} from "./memory-files-data.ts";
import {
  type FolderTitle,
  folderSub,
  folderText,
  folderTitle,
  isChannelFolder,
  placeKey,
  readIn,
  writtenIn,
} from "./memory-folder-words.ts";
import { FoundMark, withFound } from "./memory-found.tsx";
import { MemoryPlacePicker } from "./memory-place.tsx";
import { shownPath } from "./memory-text.ts";

/** What stands beside the list when it is not a file. */
export type Page = "contents" | "unwritten";

/** Over this many channel folders the others wait behind one line. */
const CHANNELS = 6;

const newestFirst = (a: MemoryFile, b: MemoryFile) =>
  (b.writtenAt ?? "").localeCompare(a.writtenAt ?? "");

/** A folder with the files that are looked for in it. */
type Branch = {
  /** Null for the files no folder was chosen for. */
  readonly folder: Folder | null;
  readonly all: readonly MemoryFile[];
  readonly shown: readonly MemoryFile[];
  /** Not read in the place that is looked at. */
  readonly unread: boolean;
};

const UNPLACED = "unplaced";
const keyOf = ({ folder, unread }: Branch) =>
  `${unread ? "unread" : ""}/${folder?.id ?? UNPLACED}`;

export type MemoryTreeProps = {
  readonly folders: readonly Folder[];
  readonly unplaced: readonly MemoryFile[];
  readonly teamId: string | null;
  readonly access: MemoryAccess | undefined;
  readonly places: readonly MemoryPlace[];
  readonly place: MemoryPlace | null;
  readonly onPlace: (place: MemoryPlace | null) => void;
  readonly q: string;
  readonly onQ: (q: string) => void;
  /** The files found; null while nothing is looked for or it is not known. */
  readonly found: ReadonlySet<string> | null;
  readonly finding: boolean;
  readonly fresh: boolean;
  readonly onFresh: (fresh: boolean) => void;
  readonly open: string | Page | null;
  readonly onOpen: (open: string | Page) => void;
  /** What a file's button is found by: this, then its id. */
  readonly rowId: string;
  /** Null while no files are being picked. */
  readonly picked: ReadonlySet<string> | null;
  readonly onPick: (picked: ReadonlySet<string> | null) => void;
  readonly onMove: (files: readonly MemoryFile[]) => void;
  readonly onDelete: (files: readonly MemoryFile[]) => void;
  readonly className?: string | undefined;
};

/** Every folder and file, or those read in one place, looked for or new. */
export function MemoryTree({
  folders,
  unplaced,
  teamId,
  access,
  places,
  place,
  onPlace,
  q,
  onQ,
  found,
  finding,
  fresh,
  onFresh,
  open,
  onOpen,
  rowId,
  picked,
  onPick,
  onMove,
  onDelete,
  className,
}: MemoryTreeProps) {
  const { t } = useI18n();
  const [folds, setFolds] = useState<Readonly<Record<string, boolean>>>({});
  const [every, setEvery] = useState(false);
  const narrowed = q.trim() !== "" || fresh;
  const files = [...unplaced, ...filesIn(folders)];
  const wanted = (file: MemoryFile) =>
    (!fresh || isNew(file)) && (found === null || found.has(file.document_id));
  const branches = [null, ...folders].flatMap((folder): Branch[] => {
    const all =
      folder === null ? unplaced : filesIn([folder]).sort(newestFirst);
    const shown = all.filter(wanted);
    if (shown.length === 0 && (narrowed || folder === null)) return [];
    return [
      {
        folder,
        all,
        shown,
        unread:
          place !== null && (folder === null || !readIn(folder, place, teamId)),
      },
    ];
  });
  const channels = folders.filter(isChannelFolder).length;
  const foldKey = (branch: Branch) => (narrowed ? "?" : "") + keyOf(branch);
  const isOpen = (branch: Branch) =>
    folds[foldKey(branch)] ??
    (narrowed ||
      branch.all.some((file) => file.document_id === open) ||
      (branch.folder !== null &&
        !branch.unread &&
        (place !== null ||
          channels <= CHANNELS ||
          !isChannelFolder(branch.folder))));
  const latest = (branch: Branch) => branch.all[0]?.writtenAt ?? "";
  /** Of many channels, those written last and the one that is open. */
  const few = (group: readonly Branch[]) => {
    const of = group.filter(
      ({ folder }) => folder !== null && isChannelFolder(folder),
    );
    if (narrowed || of.length <= CHANNELS) return { rows: group, hidden: 0 };
    const holds = (branch: Branch) =>
      Number(branch.all.some((file) => file.document_id === open));
    const kept = new Set(
      every
        ? of
        : [...of]
            .sort(
              (a, b) =>
                holds(b) - holds(a) || latest(b).localeCompare(latest(a)),
            )
            .slice(0, CHANNELS),
    );
    return {
      rows: group.filter((one) => !of.includes(one) || kept.has(one)),
      hidden: of.length - CHANNELS,
    };
  };
  const reads = few(branches.filter((branch) => !branch.unread));
  const others = few(branches.filter((branch) => branch.unread));
  const inSight = new Set(
    [...reads.rows, ...others.rows]
      .filter(isOpen)
      .flatMap((branch) => branch.shown.map((file) => file.document_id)),
  );
  const chosen = files.filter((file) => picked?.has(file.document_id));
  const branch = (one: Branch) => (
    <TreeFolder
      key={keyOf(one)}
      branch={one}
      title={
        one.folder === null
          ? { name: t("agent.memory.files.unplaced"), rest: "" }
          : folderTitle(t, one.folder, folders)
      }
      sub={
        one.folder === null
          ? t("agent.memory.files.unplacedSub")
          : folderSub(t, one.folder, teamId)
      }
      writes={
        one.folder !== null &&
        place !== null &&
        access === "read_write" &&
        writtenIn(one.folder, place, teamId)
      }
      narrowed={narrowed}
      unfolded={isOpen(one)}
      onUnfold={(unfolded) =>
        setFolds((now) => ({ ...now, [foldKey(one)]: unfolded }))
      }
      open={open}
      onOpen={onOpen}
      rowId={rowId}
      picked={picked}
      onPick={onPick}
      pickLabel={t("agent.memory.files.pickFolder", {
        folder:
          one.folder === null
            ? t("agent.memory.files.unplaced")
            : folderText(t, one.folder, folders),
      })}
    />
  );
  const more = (hidden: number) =>
    hidden === 0 ? null : (
      <li>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-1"
          aria-expanded={every}
          onClick={() => setEvery(!every)}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "transition-transform motion-reduce:transition-none",
              every && "rotate-180",
            )}
          />
          {every
            ? t("agent.memory.files.fewerChannels")
            : t("agent.memory.files.moreChannels", { count: hidden })}
        </Button>
      </li>
    );
  // The one folder nobody but its person sees: that it is there is all that
  // is said of it here.
  const own =
    narrowed || folders.some(({ kind }) => kind === "person") ? null : (
      <li className="flex min-h-11 items-center gap-2 py-1 pr-1 pl-7 text-muted-foreground">
        <Lock
          aria-hidden="true"
          className="size-4 shrink-0"
          strokeWidth={1.5}
        />
        <span className="flex min-w-0 flex-col">
          <Text as="span" weight="medium" className="flex flex-wrap gap-x-1">
            {t("agent.memory.files.own")}
            {place?.writes === "person" && access === "read_write" ? (
              <Writes />
            ) : null}
          </Text>
          <Text as="span" variant="meta">
            {t("agent.memory.files.ownSub")}
          </Text>
        </span>
      </li>
    );
  const ownIsRead = place === null || place.reads.includes("person");
  return (
    <nav
      aria-label={t("agent.memory.files.list")}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <MemoryPlacePicker
        places={places}
        place={place}
        off={access === "off"}
        onPick={(next) => {
          setFolds({});
          setEvery(false);
          onPlace(next);
        }}
      />
      <SearchInput
        type="search"
        aria-label={t("agent.memory.files.find")}
        placeholder={t("agent.memory.files.find")}
        autoComplete="off"
        wrapperClassName="max-w-none flex-none"
        value={q}
        onChange={(event) => onQ(event.target.value)}
      />
      {picked === null ? (
        <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            aria-label={t("agent.memory.files.shown")}
            value={fresh ? "fresh" : "all"}
            onValueChange={(value) => onFresh(value === "fresh")}
          >
            <SegmentedControlItem value="all">
              {t("agent.memory.files.shownAll", { count: files.length })}
            </SegmentedControlItem>
            <SegmentedControlItem value="fresh">
              {t("agent.memory.files.shownNew", {
                count: files.filter((file) => isNew(file)).length,
              })}
            </SegmentedControlItem>
          </SegmentedControl>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="px-0"
            onClick={() => onPick(new Set())}
          >
            {t("agent.memory.files.pickMany")}
          </Button>
        </div>
      ) : (
        <PickedBar
          chosen={chosen}
          hidden={
            chosen.filter((file) => !inSight.has(file.document_id)).length
          }
          onMove={() => onMove(chosen)}
          onDelete={() => onDelete(chosen)}
          onEnd={() => onPick(null)}
        />
      )}
      <div className="flex min-w-0 flex-col gap-1" aria-busy={finding}>
        {narrowed ? null : (
          <PageRow
            Icon={ListTree}
            current={open === "contents"}
            id={`${rowId}-contents`}
            onOpen={() => onOpen("contents")}
          >
            {t("agent.memory.files.contents")}
          </PageRow>
        )}
        {place !== null && (reads.rows.length > 0 || !narrowed) ? (
          <GroupTitle Icon={BookOpen}>
            {t("agent.memory.files.reads")}
          </GroupTitle>
        ) : null}
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {reads.rows.map(branch)}
          {more(reads.hidden)}
          {ownIsRead ? own : null}
        </ul>
        {others.rows.length > 0 || (!ownIsRead && own !== null) ? (
          <>
            <GroupTitle Icon={EyeOff} apart>
              {t("agent.memory.files.notRead")}
            </GroupTitle>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {others.rows.map(branch)}
              {more(others.hidden)}
              {ownIsRead ? null : own}
            </ul>
          </>
        ) : null}
        {narrowed && branches.length === 0 ? (
          <Text variant="sub" className="px-1 py-3" role="status">
            {finding ? (
              t("agent.memory.files.finding")
            ) : (
              <>
                {t("agent.memory.files.noMatch")}{" "}
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0"
                  onClick={() => {
                    onQ("");
                    onFresh(false);
                  }}
                >
                  {t("agent.memory.files.seeAll")}
                </Button>
              </>
            )}
          </Text>
        ) : null}
        {narrowed ? null : (
          <div className="mt-3 border-t pt-3">
            <PageRow
              Icon={CircleMinus}
              current={open === "unwritten"}
              id={`${rowId}-unwritten`}
              onOpen={() => onOpen("unwritten")}
            >
              {t("agent.memory.title")}
            </PageRow>
          </div>
        )}
      </div>
    </nav>
  );
}

function GroupTitle({
  Icon,
  apart = false,
  children,
}: {
  readonly Icon: LucideIcon;
  readonly apart?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Text
      variant="meta"
      className={cn(
        "flex items-center gap-2 px-1",
        apart && "border-t pt-4",
        "mt-3",
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
      {children}
    </Text>
  );
}

const ROW_BUTTON =
  "flex min-h-8.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-2 py-1 text-left text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-lg:min-h-11";

function PageRow({
  Icon,
  current,
  id,
  onOpen,
  children,
}: {
  readonly Icon: LucideIcon;
  readonly current: boolean;
  readonly id: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex rounded-control",
        current ? "bg-sidebar-selected" : "hover:bg-hover",
      )}
    >
      <button
        id={id}
        type="button"
        aria-current={current || undefined}
        onClick={onOpen}
        className={cn(
          ROW_BUTTON,
          current
            ? "font-medium text-sidebar-selected-text"
            : "text-foreground",
        )}
      >
        <Icon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.5}
        />
        {children}
      </button>
    </div>
  );
}

function Writes() {
  const { t } = useI18n();
  return (
    <span className="rounded-sm bg-sidebar-selected px-2 font-medium text-caption text-sidebar-selected-text">
      {t("agent.memory.files.writes")}
    </span>
  );
}

function New({ title }: { readonly title: string }) {
  return (
    <span className="inline-flex shrink-0" title={title}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
      <span className="sr-only">{title}</span>
    </span>
  );
}

function TreeFolder({
  branch: { folder, all, shown, unread },
  title,
  sub,
  writes,
  narrowed,
  unfolded,
  onUnfold,
  open,
  onOpen,
  rowId,
  picked,
  onPick,
  pickLabel,
}: {
  readonly branch: Branch;
  readonly title: FolderTitle;
  readonly sub: string;
  /** What is learned in the place looked at goes here. */
  readonly writes: boolean;
  readonly narrowed: boolean;
  readonly unfolded: boolean;
  readonly onUnfold: (unfolded: boolean) => void;
  readonly open: string | null;
  readonly onOpen: (id: string) => void;
  readonly rowId: string;
  readonly picked: ReadonlySet<string> | null;
  readonly onPick: (picked: ReadonlySet<string>) => void;
  readonly pickLabel: string;
}) {
  const { t } = useI18n();
  const panelId = useId();
  const ids = shown.map((file) => file.document_id as string);
  const some = ids.filter((id) => picked?.has(id)).length;
  const fresh = all.filter((file) => isNew(file)).length;
  const picking = picked !== null && ids.length > 0;
  const Icon =
    folder === null
      ? EyeOff
      : folder.kind === "channel" || folder.kind === "person"
        ? Lock
        : unfolded
          ? FolderOpen
          : FolderShut;
  return (
    <li className="flex min-w-0 flex-col">
      <div className="flex min-w-0 items-start gap-2">
        {picking ? (
          <span className="flex h-7 shrink-0 items-center">
            <Checkbox
              aria-label={pickLabel}
              checked={
                some === ids.length ? true : some > 0 ? "indeterminate" : false
              }
              onCheckedChange={(checked) => {
                const next = new Set(picked);
                for (const id of ids) {
                  if (checked === true) next.add(id);
                  else next.delete(id);
                }
                onPick(next);
              }}
            />
          </span>
        ) : null}
        <button
          type="button"
          aria-expanded={unfolded}
          aria-controls={panelId}
          onClick={() => onUnfold(!unfolded)}
          title={sub}
          className="flex min-h-8.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 py-1 text-left text-foreground hover:bg-hover max-lg:min-h-11 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              unfolded && "rotate-90",
            )}
            strokeWidth={1.5}
          />
          {picking ? null : (
            <Icon
              aria-hidden="true"
              className={cn(
                "size-4 shrink-0",
                folder === null || unread
                  ? "text-muted-foreground"
                  : "text-link",
              )}
              strokeWidth={1.5}
            />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              className={cn(
                "flex min-w-0 flex-wrap items-center gap-x-1 text-control leading-5",
                unread ? "text-muted-foreground" : "font-medium",
              )}
            >
              {/* A long channel gives way, never which of its two it is. */}
              <span className="flex min-w-0 max-w-full whitespace-pre">
                <span className="min-w-0 truncate">{title.name}</span>
                {title.rest === "" ? null : (
                  <span className="shrink-0">{title.rest}</span>
                )}
              </span>
              {writes ? <Writes /> : null}
            </span>
            {/* Who sees it stands beside the file that is open. */}
            {folder === null || folder.in_use === false ? (
              <Text as="span" variant="meta">
                {sub}
              </Text>
            ) : (
              <span className="sr-only">{sub}</span>
            )}
          </span>
          <Text
            as="span"
            variant="meta"
            className="flex shrink-0 items-center gap-2 tabular-nums"
          >
            {withFound(shown) > 0 && !unfolded ? (
              <FoundMark
                title={t("agent.memory.found.files", {
                  count: withFound(shown),
                })}
              />
            ) : null}
            {narrowed && shown.length !== all.length
              ? `${shown.length} / ${all.length}`
              : all.length}
            {fresh > 0 && !narrowed && !unfolded ? (
              <New
                title={t("agent.memory.files.folderNew", { count: fresh })}
              />
            ) : null}
          </Text>
        </button>
      </div>
      <div id={panelId} hidden={!unfolded} className="min-w-0">
        {folder === null ? (
          <Text variant="meta" className="py-1 pl-6">
            {t("agent.memory.files.unplacedWhy")}{" "}
            {picked === null ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0 text-caption"
                onClick={() => onPick(new Set(ids))}
              >
                {t("agent.memory.files.unplacedPickAll")}
              </Button>
            ) : null}
          </Text>
        ) : shown.length === 0 ? (
          <Text variant="meta" className="py-1.5 pl-7">
            {t("agent.memory.files.folderEmpty")}
          </Text>
        ) : null}
        <ul className="m-0 flex list-none flex-col p-0">
          {shown.map((file) => (
            <FileRow
              key={file.document_id}
              file={file}
              apart={apartBy(file, all)}
              current={file.document_id === open}
              onOpen={onOpen}
              rowId={rowId}
              picked={picked}
              onPick={onPick}
            />
          ))}
        </ul>
      </div>
    </li>
  );
}

function FileRow({
  file,
  apart,
  current,
  onOpen,
  rowId,
  picked,
  onPick,
}: {
  readonly file: MemoryFile;
  /** What tells it from another file of its name in the folder. */
  readonly apart: string | null;
  readonly current: boolean;
  readonly onOpen: (id: string) => void;
  readonly rowId: string;
  readonly picked: ReadonlySet<string> | null;
  readonly onPick: (picked: ReadonlySet<string>) => void;
}) {
  const { t } = useI18n();
  const id = file.document_id;
  const name = nameOf(file);
  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-control pl-5 max-md:min-h-(--werft-phone-row-two) max-md:rounded-none max-md:border-b max-md:pl-0",
        current ? "bg-sidebar-selected" : "hover:bg-hover",
      )}
    >
      {picked === null ? null : (
        <Checkbox
          aria-label={t("agent.memory.files.pickOne", {
            name: apart === null ? name : `${name}, ${apart}`,
          })}
          checked={picked.has(id)}
          onCheckedChange={(checked) => {
            const next = new Set(picked);
            if (checked === true) next.add(id);
            else next.delete(id);
            onPick(next);
          }}
        />
      )}
      <button
        id={`${rowId}-${id}`}
        type="button"
        aria-current={current || undefined}
        onClick={() => onOpen(id)}
        className={cn(
          ROW_BUTTON,
          "max-md:self-stretch",
          picked === null ? "pl-1" : "pl-2",
          current
            ? "font-medium text-sidebar-selected-text"
            : "text-foreground",
        )}
      >
        {picked === null ? (
          <FileText
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.5}
          />
        ) : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="min-w-0 truncate" title={name}>
            {name}
          </span>
          {apart === null ? null : (
            <Text as="span" variant="meta">
              {apart}
            </Text>
          )}
          {apart === null && file.description ? (
            <Text as="span" variant="sub" truncate className="md:hidden">
              {shownPath(file.description)}
            </Text>
          ) : null}
        </span>
        {file.secret_lines.length > 0 ? (
          <FoundMark title={t("agent.memory.found.file")} />
        ) : null}
        {isNew(file) ? <New title={t("agent.memory.files.isNew")} /> : null}
      </button>
    </li>
  );
}

/** What can be done with the files picked; moving, only when one can be. */
function PickedBar({
  chosen,
  hidden,
  onMove,
  onDelete,
  onEnd,
}: {
  readonly chosen: readonly MemoryFile[];
  /** Picked, but folded away or not what is looked for. */
  readonly hidden: number;
  readonly onMove: () => void;
  readonly onDelete: () => void;
  readonly onEnd: () => void;
}) {
  const { t } = useI18n();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot sit in the flex row
    <div
      role="group"
      aria-label={t("agent.memory.files.picked")}
      className="sticky top-0 z-10 flex min-h-10 min-w-0 flex-wrap items-center gap-2 bg-background"
    >
      <span aria-live="polite" className="mr-auto flex min-w-0 flex-col">
        <Text as="span" weight="medium">
          {chosen.length === 0
            ? t("agent.memory.files.pickHint")
            : t("agent.memory.files.pickedCount", { count: chosen.length })}
        </Text>
        {hidden > 0 ? (
          <Text as="span" variant="meta">
            {t("agent.memory.files.pickedHidden", { count: hidden })}
          </Text>
        ) : null}
      </span>
      {chosen.some((file) => file.movable) ? (
        <Button type="button" variant="outline" size="sm" onClick={onMove}>
          {t("agent.memory.files.move")}
        </Button>
      ) : null}
      {chosen.length > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={onDelete}>
          {t("agent.memory.files.delete")}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("agent.memory.files.pickEnd")}
        onClick={onEnd}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

/** The place picked before, in a list that was read again. */
export const samePlace = (places: readonly MemoryPlace[], key: string | null) =>
  places.find((place) => placeKey(place) === key) ?? null;
