import { useMutation, useQuery } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  DeleteMemoryFileLinesResponse,
  MemoryPlace,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Markdown, markdownPieces } from "@werft-ai/react/components";
import {
  Alert,
  APP_NAV_BESIDE,
  Button,
  Checkbox,
  CodeBlock,
  cn,
  Heading,
  RefusalNote,
  RowMenu,
  RowMenuItem,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  Text,
  Textarea,
  useMediaQuery,
} from "@werft-ai/ui";
import {
  ArrowLeft,
  EyeOff,
  Folder as FolderIcon,
  FolderInput,
  ListMinus,
  Lock,
  Pencil,
  Trash2,
  Users,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonCode, reasonRefusal } from "../../components/refusal.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { MemoryAside, MemoryChanges } from "./memory-aside.tsx";
import { MemoryChangeWindow, type OpenedChange } from "./memory-change.tsx";
import {
  type Folder,
  type MemoryFile,
  type MemoryText,
  type MemoryTextOf,
  memoryTextQuery,
  nameOf,
  useReadAgain,
} from "./memory-files-data.ts";
import {
  folderLine,
  folderText,
  isAtRest,
  placeName,
  readIn,
} from "./memory-folder-words.ts";
import { FoundLines, goToLine, LineMark } from "./memory-found.tsx";
import {
  headLines,
  lineRuns,
  shownBody,
  shownPath,
  withoutFrontMatter,
} from "./memory-text.ts";

const REFUSED: Readonly<Record<string, MessageKey>> = {
  secret: "agent.memory.files.refused.secret",
  size: "agent.memory.files.refused.size",
  folder_size: "agent.memory.files.refused.folder_size",
  check_failed: "agent.memory.files.refused.check_failed",
  no_such_line: "agent.memory.files.refused.no_such_line",
  head: "agent.memory.files.badHead",
  deletion_record_not_written: "agent.memory.held.eraseNotRecorded",
  deletion_record_unconfirmed: "agent.memory.held.eraseUnconfirmed",
};

/** The lines a refused save names, as `2, 5–30`; empty when it names none. */
function secretLines({ details }: ApiError): string {
  const { lines = [] } = (details ?? {}) as { lines?: readonly number[] };
  return lineRuns(lines);
}

/** A file's text: drawn, or as it stands with its front matter. */
export function MemoryBody({
  agentId,
  file,
  source = false,
  onLine,
}: {
  readonly agentId: string;
  readonly file: MemoryTextOf;
  readonly source?: boolean;
  /** Edits the line of the whole text that was pointed at. */
  readonly onLine?: (line: number) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const read = useQuery(memoryTextQuery(client, agentId, file));
  if (read.data === undefined) {
    return read.error ? (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    ) : (
      <Skeleton lines={3} label={t("agent.memory.files.bodyLoading")} />
    );
  }
  const body = shownBody(read.data.body);
  const found = read.data.secret_lines;
  if (source) {
    return (
      <CodeBlock dir="ltr" translate="no">
        {found.length === 0
          ? body
          : body.split("\n").map((line, at) =>
              found.includes(at + 1) ? (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: a read text's lines are never reordered
                  key={at}
                  className="-mx-3 flow-root border-(color:--werft-tone-caution-border) border-y bg-(color:--werft-tone-caution-bg) px-3"
                >
                  {line}
                  <LineMark lines={[at + 1]} />
                </span>
              ) : (
                `${line}\n`
              ),
            )}
      </CodeBlock>
    );
  }
  const above = headLines(read.data.body);
  return (
    <div dir="auto">
      <Markdown
        text={withoutFrontMatter(body)}
        tableLabel={t("agent.memory.files.table")}
        newTabLabel={t("agent.memory.files.newTab")}
        mark={(from, to) => {
          const lines = found.filter(
            (line) => above + from <= line && line <= above + to,
          );
          return lines.length === 0 ? null : <LineMark lines={lines} />;
        }}
        beside={
          onLine &&
          ((line) => (
            <button
              type="button"
              // One for each line: the keyboard has the button over the text.
              tabIndex={-1}
              aria-label={t("agent.memory.files.editLine")}
              title={t("agent.memory.files.editLine")}
              onClick={() => onLine(above + line)}
              className="grid size-6 cursor-pointer place-items-center rounded-control border-0 bg-transparent text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              <Pencil aria-hidden="true" className="size-3.5" />
            </button>
          ))
        }
      />
    </div>
  );
}

type View =
  | { readonly as: "read" | "source" | "cut" }
  | { readonly as: "edit"; readonly line: number };

type DocumentProps = {
  readonly agentId: string;
  readonly file: MemoryFile;
  readonly folders: readonly Folder[];
  readonly teamId: string | null;
  /** The place whose reading the list shows; null for every folder. */
  readonly place?: MemoryPlace | null;
  /**
   * Beside a conversation: back to the list. The file is alone there, its
   * changes under it and no column about it.
   */
  readonly onBack?: () => void;
  readonly onSeeAll?: () => void;
  readonly onMove: () => void;
  readonly onDelete: () => void;
  /** Whether the page holds words that are not saved. */
  readonly onUnsaved: (unsaved: boolean) => void;
  /** Says what was saved or deleted, over the list. */
  readonly onDone: (text: string) => void;
};

export function MemoryDocument({
  agentId,
  file,
  folders,
  teamId,
  place = null,
  onBack,
  onSeeAll,
  onMove,
  onDelete,
  onUnsaved,
  onDone,
}: DocumentProps) {
  const { t } = useI18n();
  const { client } = useWerft();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const read = useQuery(memoryTextQuery(client, agentId, file));
  const [view, setView] = useState<View>({ as: "read" });
  const [change, setChange] = useState<OpenedChange | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const aside = useRef<HTMLElement>(null);
  const page = useRef<HTMLElement>(null);
  const titleId = useId();
  const { folder } = file;
  const alone = onBack !== undefined;
  // Where the file takes the list's place, the keyboard goes with it.
  useEffect(() => {
    if (phone || alone) title.current?.focus();
  }, [phone, alone]);
  const show = (next: View) => {
    setView(next);
    title.current?.focus();
  };
  const changing = view.as === "edit" || view.as === "cut";
  const found = read.data?.secret_lines ?? [];
  const edit = (line = found[0] ?? 1) => setView({ as: "edit", line });
  return (
    <>
      <article
        ref={page}
        aria-labelledby={titleId}
        className="flex min-w-0 flex-col gap-3"
      >
        {onBack ? (
          <Button
            type="button"
            variant="link"
            className="w-fit px-0"
            onClick={onBack}
          >
            <ArrowLeft aria-hidden="true" />
            {t("agent.memory.files.back")}
          </Button>
        ) : null}
        <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2">
          <Text
            variant="sub"
            className="flex min-w-0 flex-wrap items-center gap-x-2 [&>*:not(:last-child)]:md:hidden"
          >
            {/* Beside the list its folder is in sight. */}
            {folder?.kind === "channel" ? (
              <Lock
                aria-hidden="true"
                className="size-4 shrink-0"
                strokeWidth={1.5}
              />
            ) : (
              <FolderIcon
                aria-hidden="true"
                className="size-4 shrink-0"
                strokeWidth={1.5}
              />
            )}
            <span>
              {folder === null
                ? t("agent.memory.files.unplaced")
                : folderText(t, folder, folders)}
            </span>
            <span aria-hidden="true">/</span>
            <span
              dir="ltr"
              translate="no"
              className="min-w-0 font-mono wrap-anywhere"
            >
              {shownPath(file.path)}
            </span>
          </Text>
          {changing ? null : (
            <SegmentedControl
              aria-label={t("agent.memory.files.view")}
              value={view.as}
              onValueChange={(as) => setView({ as: as as "read" | "source" })}
            >
              <SegmentedControlItem value="read">
                {t("agent.memory.files.read")}
              </SegmentedControlItem>
              <SegmentedControlItem value="source">
                {t("agent.memory.files.source")}
              </SegmentedControlItem>
            </SegmentedControl>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <Heading
            level={2}
            size="title"
            id={titleId}
            ref={title}
            tabIndex={-1}
            className="wrap-anywhere outline-none"
          >
            {nameOf(file)}
          </Heading>
          {file.description === null ? null : (
            <Text variant="sub" className="wrap-anywhere">
              {shownPath(file.description)}
            </Text>
          )}
        </div>
        {folder === null ? (
          <Unread>{t("agent.memory.files.unplacedLine")}</Unread>
        ) : isAtRest(folder, teamId) ? (
          <Unread>{folderLine(t, folder, folders, teamId)}</Unread>
        ) : alone ? null : (
          <Text
            variant="sub"
            className="flex items-start gap-2 max-md:mb-1 xl:hidden"
          >
            {folder.kind === "everyone" ? (
              <Users
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.5}
              />
            ) : (
              <Lock
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.5}
              />
            )}
            <span>
              {folderLine(t, folder, folders, teamId)}
              {". "}
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0"
                onClick={() => aside.current?.scrollIntoView()}
              >
                {t("agent.memory.files.whoHears")}
              </Button>
            </span>
          </Text>
        )}
        {place !== null && folder !== null && !readIn(folder, place, teamId) ? (
          <Unread>
            {t("agent.memory.files.notReadHere", {
              place: placeName(t, place),
            })}{" "}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto px-0"
              onClick={onSeeAll}
            >
              {t("agent.memory.files.place.seeAll")}
            </Button>
          </Unread>
        ) : null}
        {changing ? null : (
          <div className="flex flex-wrap items-center gap-2 border-b pb-4">
            {/* One with no folder can only be read, moved and deleted. */}
            {folder === null ? null : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => edit()}
                >
                  <Pencil aria-hidden="true" />
                  {t("agent.memory.files.edit")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-md:hidden"
                  onClick={() => show({ as: "cut" })}
                >
                  <ListMinus aria-hidden="true" />
                  {t("agent.memory.files.cut")}
                </Button>
              </>
            )}
            {folder?.kind === "person" ? null : !file.movable ? (
              <Text variant="sub">{t("agent.memory.files.notMovable")}</Text>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-md:hidden"
                onClick={onMove}
              >
                <FolderInput aria-hidden="true" />
                {t("agent.memory.files.moveFile")}
              </Button>
            )}
            <Button
              type="button"
              variant="danger"
              size="sm"
              className="ml-auto max-md:hidden"
              onClick={onDelete}
            >
              <Trash2 aria-hidden="true" />
              {t("agent.memory.files.deleteFile")}
            </Button>
            <span className="ml-auto md:hidden">
              <RowMenu
                label={nameOf(file)}
                trigger={{ variant: "outline", className: "size-9" }}
              >
                {(close) => (
                  <>
                    {folder === null ? null : (
                      <RowMenuItem
                        onSelect={() => {
                          close();
                          show({ as: "cut" });
                        }}
                      >
                        {t("agent.memory.files.cut")}
                      </RowMenuItem>
                    )}
                    {file.movable ? (
                      <RowMenuItem
                        onSelect={() => {
                          close()?.focus();
                          onMove();
                        }}
                      >
                        {t("agent.memory.files.moveFile")}
                      </RowMenuItem>
                    ) : null}
                    <RowMenuItem
                      tone="danger"
                      onSelect={() => {
                        close()?.focus();
                        onDelete();
                      }}
                    >
                      {t("agent.memory.files.deleteFile")}
                    </RowMenuItem>
                  </>
                )}
              </RowMenu>
            </span>
          </div>
        )}
        {changing || found.length === 0 ? null : (
          <FoundLines
            lines={found}
            whole={
              folder === null ||
              found.some((line) => line <= headLines(read.data?.body ?? ""))
            }
            placed={folder !== null}
            onLine={(line) => {
              if (goToLine(page.current, line)) return;
              // The name and the description stand in the source alone.
              flushSync(() => setView({ as: "source" }));
              goToLine(page.current, line);
            }}
          />
        )}
        {view.as === "edit" ? (
          <EditText
            agentId={agentId}
            file={file}
            line={view.line}
            onUnsaved={onUnsaved}
            onClose={() => show({ as: "read" })}
            onSaved={() => {
              show({ as: "read" });
              onDone(t("agent.memory.files.saved"));
            }}
          />
        ) : view.as === "cut" ? (
          <CutLines
            agentId={agentId}
            file={file}
            onClose={() => show({ as: "read" })}
            onCut={(count, left) => {
              if (left) show({ as: "read" });
              onDone(
                left
                  ? t("agent.memory.files.cutDone", { count })
                  : t("agent.memory.files.deletedOne", { name: nameOf(file) }),
              );
            }}
          />
        ) : (
          <MemoryBody
            agentId={agentId}
            file={file}
            source={view.as === "source"}
            {...(folder === null || phone ? {} : { onLine: edit })}
          />
        )}
      </article>
      {alone ? (
        changing ? null : (
          <MemoryChanges
            changes={read.data?.changes ?? null}
            folders={folders}
            onOpen={setChange}
          />
        )
      ) : (
        <MemoryAside
          ref={aside}
          file={file}
          folders={folders}
          teamId={teamId}
          changes={read.data?.changes ?? null}
          onOpen={setChange}
        />
      )}
      {change === null ? null : (
        <MemoryChangeWindow
          agentId={agentId}
          file={file}
          change={change}
          onClose={() => setChange(null)}
          onDone={onDone}
        />
      )}
    </>
  );
}

function Unread({ children }: { readonly children: ReactNode }) {
  return (
    <Text
      as="div"
      className="flex items-start gap-2 text-(color:--werft-tone-caution-fg)"
    >
      <EyeOff
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0"
        strokeWidth={1.5}
      />
      <span>{children}</span>
    </Text>
  );
}

/** Said when the file was written since it was read, with a way to read it. */
function Changed({
  text,
  onReload,
}: {
  readonly text: string;
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  return (
    <Alert variant="amber" role="alert">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-60">{text}</span>
        <Button type="button" variant="outline" size="sm" onClick={onReload}>
          {t("agent.memory.files.reload")}
        </Button>
      </div>
    </Alert>
  );
}

function EditText({
  agentId,
  file,
  line,
  onUnsaved,
  onClose,
  onSaved,
}: {
  readonly agentId: string;
  readonly file: MemoryFile;
  readonly line: number;
  readonly onUnsaved: (unsaved: boolean) => void;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const read = useQuery(memoryTextQuery(client, agentId, file));
  /** What was typed, over the text it was typed into; null before that. */
  const [draft, setDraft] = useState<{
    readonly text: string;
    readonly over: MemoryText;
  } | null>(null);
  const [badHead, setBadHead] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const over = draft?.over ?? read.data;
  const text = draft?.text ?? over?.body ?? "";
  const unsaved = over !== undefined && text !== over.body;
  useEffect(() => {
    onUnsaved(unsaved);
    return () => onUnsaved(false);
  }, [unsaved, onUnsaved]);
  const ready = over !== undefined;
  // The cursor goes to the line that was pointed at, once there is a text.
  useLayoutEffect(() => {
    const field = box.current;
    if (!ready || field === null) return;
    const lines = field.value.split("\n");
    const at = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    field.focus();
    field.setSelectionRange(at, at);
  }, [ready, line]);
  const save = useMutation<unknown, ApiError, { text: string; from: number }>({
    mutationFn: ({ text: body, from }) =>
      unwrap(
        client.PUT("/v1/agents/{id}/memory/files/{document_id}", {
          params: { path: { id: agentId, document_id: file.document_id } },
          body: { revision: from, body },
        }),
      ),
    onSuccess: async () => {
      await readAgain();
      onSaved();
    },
  });
  if (over === undefined) {
    return read.error ? (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    ) : (
      <Skeleton lines={4} label={t("agent.memory.files.bodyLoading")} />
    );
  }
  const changed =
    save.error !== null && reasonCode(save.error) === "file_changed";
  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        const lost =
          headLines(over.body) > 0 && text !== "" && headLines(text) === 0;
        setBadHead(lost);
        if (!lost) save.mutate({ text, from: over.revision });
      }}
    >
      <Textarea
        ref={box}
        aria-label={t("agent.memory.files.edit")}
        aria-describedby={hintId}
        dir="auto"
        translate="no"
        spellCheck={false}
        value={text}
        disabled={save.isPending}
        className="max-h-none min-h-80 font-mono text-description"
        onChange={(event) => {
          setBadHead(false);
          if (!changed) save.reset();
          setDraft({ text: event.target.value, over });
        }}
      />
      {badHead ? (
        <RefusalNote>{t("agent.memory.files.badHead")}</RefusalNote>
      ) : changed ? (
        <Changed
          text={t("agent.memory.files.changed")}
          onReload={() => {
            save.reset();
            setDraft(null);
            void readAgain();
          }}
        />
      ) : save.error ? (
        <RefusalNote>
          {secretLines(save.error) === ""
            ? reasonRefusal(t, save.error, REFUSED, "agent.manage", role)
            : t("agent.memory.files.refused.secretLines", {
                lines: secretLines(save.error),
              })}
        </RefusalNote>
      ) : null}
      <Text variant="meta" id={hintId}>
        {t("agent.memory.files.editHint")}
      </Text>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!unsaved || save.isPending || changed}>
          {t("agent.memory.files.save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending}
          onClick={onClose}
        >
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

function CutLines({
  agentId,
  file,
  onClose,
  onCut,
}: {
  readonly agentId: string;
  readonly file: MemoryFile;
  readonly onClose: () => void;
  /** In how many places, and whether anything is left of the file. */
  readonly onCut: (places: number, left: boolean) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const read = useQuery(memoryTextQuery(client, agentId, file));
  /** The pieces picked, by their place in the text they were picked in. */
  const [pick, setPick] = useState<{
    readonly pieces: ReadonlySet<number>;
    readonly over: MemoryText;
  } | null>(null);
  const over = pick?.over ?? read.data;
  const picked: ReadonlySet<number> = pick?.pieces ?? new Set();
  const hintId = useId();
  const cut = useMutation<
    DeleteMemoryFileLinesResponse,
    ApiError,
    { readonly revision: number; readonly lines: number[] }
  >({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/agents/{id}/memory/files/{document_id}/delete-lines", {
          params: { path: { id: agentId, document_id: file.document_id } },
          body,
        }),
      ) as Promise<DeleteMemoryFileLinesResponse>,
    onSuccess: async ({ revision }, { lines }) => {
      await readAgain([
        {
          document_id: file.document_id,
          ...(revision === null ? {} : { left: revision }),
        },
      ]);
      const taken = new Set(lines);
      onCut(
        lines.filter((line) => !taken.has(line - 1)).length,
        revision !== null,
      );
    },
  });
  if (over === undefined) {
    return read.error ? (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    ) : (
      <Skeleton lines={4} label={t("agent.memory.files.bodyLoading")} />
    );
  }
  const { body, revision, secret_lines: found } = over;
  const above = headLines(body);
  const pieces = markdownPieces(withoutFrontMatter(body));
  const lines = pieces.flatMap(({ from, to }, at) =>
    picked.has(at)
      ? Array.from({ length: to - from + 1 }, (_, line) => above + from + line)
      : [],
  );
  const changed =
    cut.error !== null && reasonCode(cut.error) === "file_changed";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Text variant="sub" id={hintId}>
        {t("agent.memory.files.cutHint")}
      </Text>
      {pieces.length === 0 ? (
        <Text variant="sub">{t("agent.memory.files.cutEmpty")}</Text>
      ) : (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot be the text above it
        <div
          role="group"
          aria-labelledby={hintId}
          dir="auto"
          className="flex min-w-0 flex-col divide-y rounded-card border"
        >
          {pieces.map((piece, at) => {
            const marked = found.filter(
              (line) => above + piece.from <= line && line <= above + piece.to,
            );
            return (
              // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox in it is a button
              <label
                // biome-ignore lint/suspicious/noArrayIndexKey: a read text's pieces are never reordered
                key={at}
                className="flex min-h-10 min-w-0 cursor-pointer items-start gap-3 px-3 py-2.5 text-control leading-5 hover:bg-hover has-data-[state=checked]:bg-(--werft-tone-danger-bg) max-lg:min-h-11"
              >
                <Checkbox
                  className="mt-0.5"
                  checked={picked.has(at)}
                  disabled={cut.isPending}
                  onCheckedChange={(checked) => {
                    const next = new Set(picked);
                    if (checked === true) next.add(at);
                    else next.delete(at);
                    if (!changed) cut.reset();
                    setPick(next.size === 0 ? null : { pieces: next, over });
                  }}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 wrap-anywhere",
                    piece.kind === "heading" && "font-medium",
                  )}
                >
                  {marked.length === 0 ? null : <LineMark lines={marked} />}
                  {shownPath(piece.text)}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {changed ? (
        <Changed
          text={t("agent.memory.files.cutChanged")}
          onReload={() => {
            cut.reset();
            setPick(null);
            void readAgain();
          }}
        />
      ) : cut.error ? (
        <RefusalNote>
          {reasonRefusal(t, cut.error, REFUSED, "agent.manage", role)}
        </RefusalNote>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="destructive"
          disabled={lines.length === 0 || cut.isPending || changed}
          onClick={() => cut.mutate({ revision, lines })}
        >
          {picked.size > 0
            ? t("agent.memory.files.cutGoCount", { count: picked.size })
            : t("agent.memory.files.cutGo")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={cut.isPending}
          onClick={onClose}
        >
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
