import { useQuery } from "@tanstack/react-query";
import { isApiError } from "@werft-ai/client";
import type { MemoryPlace } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  APP_NAV_BESIDE,
  Button,
  cn,
  EmptyState,
  Heading,
  Skeleton,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import {
  ArrowLeft,
  EyeOff,
  Folder as FolderIcon,
  Lock,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useOpened } from "../../components/window-steps.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { useMemoryActions, useUnsaved } from "./memory-actions.tsx";
import { MemoryDocument } from "./memory-document.tsx";
import {
  apartBy,
  type Folder,
  filesIn,
  filesInNone,
  isNew,
  type MemoryFile,
  memoryFilesQuery,
  memorySearchQuery,
  nameOf,
  unplacedQuery,
  useAskedFile,
} from "./memory-files-data.ts";
import {
  folderText,
  isAtRest,
  placeKey,
  readIn,
} from "./memory-folder-words.ts";
import { withFound } from "./memory-found.tsx";
import { useMemoryAccess } from "./memory-settings.tsx";
import { shownPath } from "./memory-text.ts";
import { MemoryTree, type Page, samePlace } from "./memory-tree.tsx";

/** How long typing rests before the server looks for it. */
const TYPED_MS = 300;

/** The folders and files the tab shows: a person's own stand beside their chat. */
const shownFolders = (folders: readonly Folder[]) =>
  folders.filter((folder) => folder.kind !== "person");

function useMemoryList(agentId: string, enabled: boolean) {
  const { client } = useWerft();
  const list = useQuery(memoryFilesQuery(client, agentId, enabled));
  const none = useQuery(unplacedQuery(client, agentId, enabled));
  return {
    list,
    none,
    folders: shownFolders(list.data?.folders ?? []),
    unplaced: filesInNone(none.data?.files ?? []),
  };
}

/** How much the agent remembers, on the line that sets how it does. */
export function MemoryCount({
  agentId,
  enabled,
}: {
  readonly agentId: string;
  readonly enabled: boolean;
}) {
  const { t } = useI18n();
  const access = useMemoryAccess(agentId, enabled);
  const { list, folders, unplaced } = useMemoryList(agentId, enabled);
  const files = [...unplaced, ...filesIn(folders)];
  if (list.data === undefined || files.length === 0) return null;
  const fresh = files.filter((file) => isNew(file)).length;
  const found = withFound(files);
  return (
    <Text
      variant="sub"
      className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1"
    >
      {access === "off" ? (
        <span className="flex items-center gap-2">
          <EyeOff
            aria-hidden="true"
            className="size-4 shrink-0"
            strokeWidth={1.5}
          />
          {t("agent.memory.files.off")}
        </span>
      ) : (
        <>
          <span className="font-medium text-foreground">
            {t("agent.memory.files.total", { count: files.length })}
          </span>
          {access === "read_only" ? (
            <span>{t("agent.memory.files.readOnly")}</span>
          ) : fresh > 0 ? (
            <span className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-primary"
              />
              {t("agent.memory.files.fresh", { count: fresh })}
            </span>
          ) : null}
        </>
      )}
      {found > 0 ? (
        <span className="flex items-center gap-1">
          <TriangleAlert
            aria-hidden="true"
            className="size-4 shrink-0 text-(color:--werft-tone-caution-fg)"
            strokeWidth={1.5}
          />
          {t("agent.memory.found.files", { count: found })}
        </span>
      ) : null}
    </Text>
  );
}

export function MemoryFiles({
  agentId,
  teamId,
  enabled,
  unwritten,
}: {
  readonly agentId: string;
  /** The team that manages the agent now. */
  readonly teamId: string | null;
  readonly enabled: boolean;
  /** What was not written, which stands alone while there are no files. */
  readonly unwritten: ReactNode;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const access = useMemoryAccess(agentId, enabled);
  const { list, none, folders, unplaced } = useMemoryList(agentId, enabled);
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const asked = useAskedFile();
  const [openId, setOpenId] = useState<string | Page | null>(asked);
  /** On a phone: what is open stands in the list's place. */
  const [reading, setReading] = useState(asked !== null);
  const [placeAt, setPlaceAt] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [typed, setTyped] = useState("");
  const [fresh, setFresh] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const rowId = useId();
  const { onUnsaved, leave, window: dropWindow } = useUnsaved();
  const actions = useMemoryActions({
    agentId,
    teamId,
    folders,
    onDone: () => setPicked(null),
  });
  useEffect(() => {
    const later = setTimeout(() => setTyped(q.trim()), TYPED_MS);
    return () => clearTimeout(later);
  }, [q]);
  const search = useQuery(memorySearchQuery(client, agentId, typed));
  // The window an address opens over what was not written stands on that page.
  const { open: heldOpen } = useOpened("held");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `leave` is new at every render, and only the window opening asks.
  useEffect(() => {
    if (!heldOpen || openId === "unwritten") return;
    leave(() => {
      setOpenId("unwritten");
      setReading(true);
    });
  }, [heldOpen]);

  if (list.data === undefined || none.isPending) {
    // An api from before the files were listed answers 404 for the path.
    const absent = isApiError(list.error) && list.error.status === 404;
    return (
      <>
        {absent ? null : list.error ? (
          <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
        ) : (
          <Skeleton lines={5} label={t("agent.memory.files.loading")} />
        )}
        {list.error ? unwritten : null}
      </>
    );
  }

  const files = [...unplaced, ...filesIn(folders)];
  const failed =
    none.error && !(isApiError(none.error) && none.error.status === 404) ? (
      <LoadFailure error={none.error} onRetry={() => void none.refetch()} />
    ) : null;
  const { places } = list.data;
  const place = access === "off" ? null : samePlace(places, placeAt);
  const newest = (among: readonly MemoryFile[]) =>
    among.reduce<MemoryFile | null>(
      (last, file) =>
        file.writtenAt !== null && file.writtenAt > (last?.writtenAt ?? "")
          ? file
          : last,
      null,
    );
  const page = openId === "contents" || openId === "unwritten" ? openId : null;
  const file =
    page !== null
      ? null
      : (files.find((one) => one.document_id === openId) ??
        newest(
          files.filter(
            ({ folder }) =>
              folder !== null &&
              (place === null || readIn(folder, place, teamId)),
          ),
        ));
  const words = q.trim().toLowerCase();
  const found =
    words === ""
      ? null
      : new Set<string>([
          ...filesIn(search.data?.folders ?? []).map((one) => one.document_id),
          ...unplaced
            .filter((one) =>
              [one.name, one.description, one.path].some((text) =>
                text?.toLowerCase().includes(words),
              ),
            )
            .map((one) => one.document_id),
        ]);
  const back = () =>
    leave(() => {
      const from = file?.document_id ?? page ?? "";
      setReading(false);
      requestAnimationFrame(() =>
        document.getElementById(`${rowId}-${from}`)?.focus(),
      );
    });
  // Of a file that an address names and that is gone, the list is left.
  const gone =
    asked !== null && openId === asked && file?.document_id !== asked;
  const inPlace = reading && !gone;
  const shown = !phone || inPlace;
  const beside = (children: ReactNode, title: string) => (
    <PageBeside title={title} onBack={back}>
      {children}
    </PageBeside>
  );
  // One frame for both, so that the notice of what emptied it, or filled it
  // again, is not drawn anew and does not lose the keyboard.
  const empty = (
    <>
      {failed ? null : (
        <EmptyState
          framed
          size="sm"
          title={t("agent.memory.files.none")}
          description={t("agent.memory.files.noneHint")}
        />
      )}
      {unwritten}
    </>
  );
  const all = () => (
    <>
      {words !== "" && search.error ? (
        <LoadFailure
          error={search.error}
          onRetry={() => void search.refetch()}
        />
      ) : null}
      <div className="grid min-w-0 items-start gap-x-(--werft-column-gap) gap-y-6 md:grid-cols-[var(--werft-layout-toc-width)_minmax(0,1fr)] xl:grid-cols-[var(--werft-layout-toc-width)_minmax(0,--spacing(166))_minmax(var(--werft-layout-toc-width),1fr)]">
        <MemoryTree
          folders={folders}
          unplaced={unplaced}
          teamId={teamId}
          access={access}
          places={places}
          place={place}
          onPlace={(next) => setPlaceAt(next === null ? null : placeKey(next))}
          q={q}
          onQ={setQ}
          found={found}
          finding={
            words !== "" &&
            (typed !== q.trim() || search.isPending || search.isPlaceholderData)
          }
          fresh={fresh}
          onFresh={setFresh}
          open={
            phone && !inPlace ? openId : (page ?? file?.document_id ?? null)
          }
          onOpen={(next) => {
            if (shown && next === (page ?? file?.document_id)) return;
            leave(() => {
              actions.hush();
              setOpenId(next);
              setReading(true);
            });
          }}
          rowId={rowId}
          picked={picked}
          onPick={(next) => {
            actions.hush();
            setPicked(next);
          }}
          onMove={(of) => actions.ask("move", of)}
          onDelete={(of) => actions.ask("delete", of)}
          className={cn("md:max-xl:row-span-2", inPlace && "max-md:hidden")}
        />
        {!shown ? null : page === "unwritten" ? (
          beside(unwritten, t("agent.memory.title"))
        ) : file === null || page === "contents" ? (
          beside(
            <Contents
              folders={folders}
              place={place}
              teamId={teamId}
              onOpen={(id) => {
                setOpenId(id);
                setReading(true);
              }}
            />,
            t("agent.memory.files.contents"),
          )
        ) : (
          <MemoryDocument
            key={file.document_id}
            agentId={agentId}
            file={file}
            folders={folders}
            teamId={teamId}
            place={place}
            onSeeAll={() => setPlaceAt(null)}
            onBack={back}
            onMove={() => actions.ask("move", [file])}
            onDelete={() => actions.ask("delete", [file])}
            onUnsaved={(next) => {
              // Shown as the newest it would give way to a newer one, and in a
              // window made as narrow as a phone's to the list.
              if (next) {
                setOpenId(file.document_id);
                setReading(true);
              }
              onUnsaved(next);
            }}
            onDone={actions.say}
          />
        )}
      </div>
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {actions.notice}
      {failed}
      {files.length === 0 ? empty : all()}
      {actions.windows}
      {dropWindow}
    </div>
  );
}

/** What is not a file, over the file's two columns. */
function PageBeside({
  title,
  onBack,
  children,
}: {
  readonly title: string;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    if (phone) top.current?.focus();
  }, [phone]);
  return (
    <section
      ref={top}
      tabIndex={-1}
      aria-label={title}
      className="flex min-w-0 flex-col gap-3 outline-none xl:col-span-2"
    >
      <Button
        type="button"
        variant="link"
        className="w-fit px-0 md:hidden"
        onClick={onBack}
      >
        <ArrowLeft aria-hidden="true" />
        {t("agent.memory.files.back")}
      </Button>
      {children}
    </section>
  );
}

/** What the agent is told of its files before it answers. */
function Contents({
  folders,
  place,
  teamId,
  onOpen,
}: {
  readonly folders: readonly Folder[];
  readonly place: MemoryPlace | null;
  readonly teamId: string | null;
  readonly onOpen: (id: string) => void;
}) {
  const { t } = useI18n();
  const told = folders.filter(
    (folder) =>
      folder.files.length > 0 &&
      (place === null
        ? !isAtRest(folder, teamId)
        : readIn(folder, place, teamId)),
  );
  return (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <Heading level={2} size="title">
          {t("agent.memory.files.contents")}
        </Heading>
        <Text variant="sub">
          {t("agent.memory.files.contentsLead")}
          {place === null ? ` ${t("agent.memory.files.contentsPlace")}` : null}
        </Text>
      </div>
      {told.map((folder) => (
        <section key={folder.id} className="mt-4 flex min-w-0 flex-col gap-1">
          <h3 className="m-0 flex min-w-0 items-center gap-2 font-medium text-control leading-5">
            {folder.kind === "channel" ? (
              <Lock
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.5}
              />
            ) : (
              <FolderIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
                strokeWidth={1.5}
              />
            )}
            <span className="min-w-0 wrap-anywhere">
              {folderText(t, folder, folders)}
            </span>
          </h3>
          <ul className="m-0 flex list-none flex-col divide-y p-0">
            {folder.files.map((file) => (
              <li
                key={file.document_id}
                className="grid min-w-0 gap-x-6 gap-y-1 py-2 lg:grid-cols-[--spacing(55)_minmax(0,1fr)]"
              >
                <Button
                  type="button"
                  variant="link"
                  className="h-auto w-fit max-w-full justify-start whitespace-normal px-0 text-left font-normal wrap-anywhere"
                  onClick={() => onOpen(file.document_id)}
                >
                  {nameOf(file)}
                </Button>
                <Text variant="sub" className="wrap-anywhere empty:hidden">
                  {[
                    ...new Set([
                      file.description && shownPath(file.description),
                      apartBy(file, folder.files),
                    ]),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
