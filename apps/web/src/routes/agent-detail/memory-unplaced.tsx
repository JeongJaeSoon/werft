import { useMutation, useQuery } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  MemoryMoveRefusal,
  MoveMemoryFilesBackResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Alert, Button, Checkbox, cn, Text } from "@werft-ai/ui";
import { Check, ChevronRight, EyeOff, FileText, X } from "lucide-react";
import { type RefObject, useId, useRef, useState } from "react";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  nameOf,
  type UnplacedFile,
  unplacedQuery,
  useReadAgain,
} from "./memory-unplaced-data.ts";
import { DeleteFiles, MoveFiles } from "./memory-unplaced-dialogs.tsx";
import { UnplacedDocument } from "./memory-unplaced-file.tsx";

const REFUSED = {
  changed: "agent.memory.unplaced.refused.changed",
  not_found: "agent.memory.unplaced.refused.not_found",
  not_movable: "agent.memory.unplaced.refused.not_movable",
  name_taken: "agent.memory.unplaced.refused.name_taken",
  no_room: "agent.memory.unplaced.refused.no_room",
} as const satisfies Record<MemoryMoveRefusal, MessageKey>;

const NOT_BACK = {
  changed: "agent.memory.unplaced.back.changed",
  not_found: "agent.memory.unplaced.back.not_found",
  name_taken: REFUSED.name_taken,
  no_room: REFUSED.no_room,
} as const;

/** A file that was moved, by the receipt that moving it back names. */
type MovedFile = { readonly receiptId: string; readonly name: string };

type Said = {
  /** What was done; null when nothing was. */
  readonly done: string | null;
  /** The files left as they were, each with why. */
  readonly left: readonly string[];
  readonly undo?: readonly MovedFile[];
};

type Asking = {
  readonly what: "move" | "delete";
  readonly files: readonly UnplacedFile[];
};

/**
 * The memory files no folder could be chosen for, which no answer uses until
 * someone who manages the agent moves them; nothing at all once none is left.
 */
export function UnplacedMemory({
  agentId,
  enabled,
}: {
  readonly agentId: string;
  readonly enabled: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const list = useQuery(unplacedQuery(client, agentId, enabled));
  const [unfolded, setUnfolded] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  /** Null while no files are being picked. */
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const rowId = useId();

  const files = list.data?.files ?? [];
  const open = files.find((file) => file.document_id === openId);
  const chosen = files.filter((file) => picked?.has(file.document_id));

  const ask = (what: Asking["what"], of: readonly UnplacedFile[]) => {
    opener.current = document.activeElement as HTMLElement | null;
    setAsking({ what, files: of });
  };
  const answered = (next: Said) => {
    setAsking(null);
    setPicked(null);
    setSaid(next);
  };
  const names = new Map(
    asking?.files.map((file) => [file.document_id as string, nameOf(file)]),
  );
  const left = (
    answers: readonly {
      readonly document_id: string;
      readonly refused: MemoryMoveRefusal | null;
    }[],
  ) =>
    answers.flatMap(({ document_id, refused }) =>
      refused === null
        ? []
        : [leftLine(t, names.get(document_id) ?? "", REFUSED[refused])],
    );

  if (files.length === 0 && said === null && asking === null) {
    // An api from before these files were listed answers 404 for the path.
    return list.error === null ||
      (isApiError(list.error) && list.error.status === 404) ? null : (
      <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
    );
  }
  return (
    <section
      aria-label={t("agent.memory.unplaced.title")}
      className="flex min-w-0 flex-col gap-4"
    >
      {said === null ? null : (
        <WhatWasDone
          agentId={agentId}
          said={said}
          focusRef={notice}
          onSaid={setSaid}
        />
      )}
      {files.length === 0 ? null : (
        <div className="grid min-w-0 items-start gap-x-10 gap-y-6 md:grid-cols-[--spacing(66)_minmax(0,1fr)] xl:grid-cols-[--spacing(66)_minmax(0,1fr)_--spacing(56)]">
          <div
            className={cn(
              "flex min-w-0 flex-col gap-2",
              open && "max-md:hidden",
            )}
          >
            {picked === null ? null : (
              <PickedBar
                chosen={chosen}
                onMove={() => ask("move", chosen)}
                onDelete={() => ask("delete", chosen)}
                onEnd={() => setPicked(null)}
              />
            )}
            <FileList
              files={files}
              unfolded={unfolded}
              onUnfold={setUnfolded}
              openId={openId}
              onOpen={setOpenId}
              rowId={rowId}
              picked={picked}
              onPick={(next) => {
                setSaid(null);
                setPicked(next);
              }}
            />
          </div>
          {open ? (
            <UnplacedDocument
              key={open.document_id}
              agentId={agentId}
              file={open}
              onBack={() => {
                setOpenId(null);
                requestAnimationFrame(() =>
                  document
                    .getElementById(`${rowId}-${open.document_id}`)
                    ?.focus(),
                );
              }}
              onMove={() => ask("move", [open])}
              onDelete={() => ask("delete", [open])}
            />
          ) : null}
        </div>
      )}
      {asking?.what === "move" ? (
        <MoveFiles
          agentId={agentId}
          files={asking.files.filter((file) => file.movable)}
          leftOut={asking.files.filter((file) => !file.movable).length}
          onClose={() => setAsking(null)}
          onMoved={(folder, answers) => {
            const moved = answers.flatMap(({ document_id, receipt_id }) =>
              receipt_id === null
                ? []
                : [
                    {
                      receiptId: receipt_id,
                      name: names.get(document_id) ?? "",
                    },
                  ],
            );
            const [only] = moved;
            answered({
              done:
                only === undefined
                  ? null
                  : moved.length === 1
                    ? t("agent.memory.unplaced.movedOne", {
                        name: only.name,
                        folder,
                      })
                    : t("agent.memory.unplaced.movedMany", {
                        count: moved.length,
                        folder,
                      }),
              left: left(answers),
              ...(only === undefined ? {} : { undo: moved }),
            });
          }}
          returnFocus={(event) => {
            event.preventDefault();
            (opener.current?.isConnected
              ? opener.current
              : notice.current
            )?.focus();
          }}
        />
      ) : null}
      {asking?.what === "delete" ? (
        <DeleteFiles
          agentId={agentId}
          files={asking.files}
          onClose={() => setAsking(null)}
          onDeleted={(answers) => {
            const gone = answers.filter(({ refused }) => refused === null);
            const [only] = gone;
            answered({
              done:
                only === undefined
                  ? null
                  : gone.length === 1
                    ? t("agent.memory.unplaced.deletedOne", {
                        name: names.get(only.document_id) ?? "",
                      })
                    : t("agent.memory.unplaced.deletedMany", {
                        count: gone.length,
                      }),
              left: left(answers),
            });
          }}
          fallbackFocus={() => notice.current}
        />
      ) : null}
    </section>
  );
}

const leftLine = (t: Translate, name: string, reason: MessageKey) =>
  t("agent.memory.unplaced.left", { name, reason: t(reason) });

/** What was just done, with the way back from a move. */
function WhatWasDone({
  agentId,
  said,
  focusRef,
  onSaid,
}: {
  readonly agentId: string;
  readonly said: Said;
  readonly focusRef: RefObject<HTMLDivElement | null>;
  readonly onSaid: (said: Said | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const back = useMutation<
    MoveMemoryFilesBackResponse["files"],
    ApiError,
    readonly MovedFile[]
  >({
    mutationFn: async (moved) => {
      const answer = await unwrap(
        client.POST("/v1/agents/{id}/memory/files/move-back", {
          params: { path: { id: agentId } },
          body: { receipt_ids: moved.map(({ receiptId }) => receiptId) },
        }),
      );
      return (answer as MoveMemoryFilesBackResponse).files;
    },
    onSuccess: async (answers, moved) => {
      onSaid({
        done: answers.some(({ refused }) => refused === null)
          ? t("agent.memory.unplaced.undone")
          : null,
        left: answers.flatMap(({ receipt_id, refused }) =>
          refused === null
            ? []
            : [
                leftLine(
                  t,
                  moved.find(({ receiptId }) => receiptId === receipt_id)
                    ?.name ?? "",
                  NOT_BACK[refused],
                ),
              ],
        ),
      });
      focusRef.current?.focus();
      await readAgain();
    },
  });
  const { undo } = said;
  return (
    <Alert
      ref={focusRef}
      tabIndex={-1}
      role="status"
      variant={said.done === null ? "amber" : "default"}
      {...(said.done === null ? {} : { icon: <Check strokeWidth={1.5} /> })}
      className="items-center outline-none"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
          {said.done === null ? null : <span>{said.done}</span>}
          {said.left.map((line) => (
            <span key={line}>{line}</span>
          ))}
          {back.error ? (
            <span>{refusalText(t, back.error, "agent.manage", role)}</span>
          ) : null}
        </div>
        {undo ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={back.isPending}
            onClick={() => back.mutate(undo)}
          >
            {t("agent.memory.unplaced.undo")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("agent.memory.unplaced.closeNotice")}
          onClick={() => onSaid(null)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    </Alert>
  );
}

/** What can be done with the files picked; moving, only when one can be. */
function PickedBar({
  chosen,
  onMove,
  onDelete,
  onEnd,
}: {
  readonly chosen: readonly UnplacedFile[];
  readonly onMove: () => void;
  readonly onDelete: () => void;
  readonly onEnd: () => void;
}) {
  const { t } = useI18n();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot sit in the flex row
    <div
      role="group"
      aria-label={t("agent.memory.unplaced.picked")}
      className="flex min-h-8 min-w-0 flex-wrap items-center gap-1.5"
    >
      <Text as="span" weight="medium" className="mr-auto" aria-live="polite">
        {chosen.length === 0
          ? t("agent.memory.unplaced.pickHint")
          : t("agent.memory.unplaced.pickedCount", { count: chosen.length })}
      </Text>
      {chosen.some((file) => file.movable) ? (
        <Button type="button" variant="outline" size="sm" onClick={onMove}>
          {t("agent.memory.unplaced.move")}
        </Button>
      ) : null}
      {chosen.length > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={onDelete}>
          {t("agent.memory.unplaced.delete")}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("agent.memory.unplaced.pickEnd")}
        onClick={onEnd}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

/** The files behind one line, folded until it is pressed. */
function FileList({
  files,
  unfolded,
  onUnfold,
  openId,
  onOpen,
  rowId,
  picked,
  onPick,
}: {
  readonly files: readonly UnplacedFile[];
  readonly unfolded: boolean;
  readonly onUnfold: (unfolded: boolean) => void;
  readonly openId: string | null;
  readonly onOpen: (id: string) => void;
  /** What a file's button is found by: this, then its id. */
  readonly rowId: string;
  readonly picked: ReadonlySet<string> | null;
  readonly onPick: (picked: ReadonlySet<string>) => void;
}) {
  const { t } = useI18n();
  const panelId = useId();
  const all = new Set<string>(files.map((file) => file.document_id));
  const count = files.filter((file) => picked?.has(file.document_id)).length;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        {picked === null ? null : (
          <Checkbox
            aria-label={t("agent.memory.unplaced.pickFolder")}
            checked={
              count === files.length
                ? true
                : count > 0
                  ? "indeterminate"
                  : false
            }
            onCheckedChange={(checked) =>
              onPick(checked === true ? all : new Set())
            }
          />
        )}
        <button
          type="button"
          aria-expanded={unfolded}
          aria-controls={panelId}
          onClick={() => onUnfold(!unfolded)}
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 py-1 text-left text-foreground hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              unfolded && "rotate-90",
            )}
            strokeWidth={1.5}
          />
          {picked === null ? (
            <EyeOff
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.5}
            />
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col">
            <Text as="span" weight="medium">
              {t("agent.memory.unplaced.title")}
            </Text>
            <Text as="span" variant="meta">
              {t("agent.memory.unplaced.sub")}
            </Text>
          </span>
          <Text as="span" variant="sub" className="tabular-nums">
            {files.length}
          </Text>
        </button>
      </div>
      <div id={panelId} hidden={!unfolded} className="min-w-0">
        <Text variant="meta" className="py-1 pl-6">
          {t("agent.memory.unplaced.why")}{" "}
          {picked === null ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="relative h-auto px-0 text-caption max-md:after:absolute max-md:after:-inset-x-1 max-md:after:-inset-y-3"
              onClick={() => onPick(all)}
            >
              {t("agent.memory.unplaced.pickAll")}
            </Button>
          ) : null}
        </Text>
        <ul className="m-0 flex list-none flex-col p-0">
          {files.map((file) => {
            const id = file.document_id;
            const name = nameOf(file);
            const current = id === openId;
            return (
              <li
                key={id}
                className={cn(
                  "flex min-w-0 items-center gap-2 rounded-control pl-6",
                  current ? "bg-sidebar-selected" : "hover:bg-hover",
                )}
              >
                {picked === null ? null : (
                  <Checkbox
                    aria-label={t("agent.memory.unplaced.pickOne", { name })}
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
                    "flex min-h-8.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent py-1 pr-2 text-left text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-md:min-h-11",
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
                  <span className="min-w-0 wrap-anywhere">{name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
