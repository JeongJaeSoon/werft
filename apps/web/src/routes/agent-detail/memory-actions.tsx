import { useMutation } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  MemoryMoveRefusal,
  MoveMemoryFilesBackResponse,
  MoveMemoryFilesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Alert, Button, ConfirmDialog } from "@werft-ai/ui";
import { Check, X } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from "react";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { DeleteFiles, MoveFiles } from "./memory-dialogs.tsx";
import {
  type Folder,
  type MemoryFile,
  nameOf,
  useReadAgain,
} from "./memory-files-data.ts";
import { channelName } from "./memory-folder-words.ts";

const REFUSED = {
  changed: "agent.memory.files.left.changed",
  not_found: "agent.memory.files.left.not_found",
  not_movable: "agent.memory.files.left.not_movable",
  name_taken: "agent.memory.files.left.name_taken",
  no_room: "agent.memory.files.left.no_room",
} as const satisfies Record<MemoryMoveRefusal, MessageKey>;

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
  readonly files: readonly MemoryFile[];
};

const leftLine = (t: Translate, name: string, reason: MessageKey) =>
  t("agent.memory.files.left", { name, reason: t(reason) });

function toldLines(
  t: Translate,
  locale: string,
  tells: MessageKey,
  notices: MoveMemoryFilesResponse["notices"],
): string[] {
  const line = (said: boolean, words: MessageKey) => {
    const names = notices
      .filter(({ told }) => told === said)
      .map(({ channel }) => channelName(t, channel));
    return names.length === 0
      ? []
      : [t(words, { channels: names.join(locale === "ja" ? "、" : ", ") })];
  };
  return [...line(true, tells), ...line(false, "agent.memory.files.toldNot")];
}

/** Moving and deleting files: the windows that ask, and what was done after. */
export function useMemoryActions({
  agentId,
  teamId,
  folders,
  onDone,
}: {
  readonly agentId: string;
  readonly teamId: string | null;
  readonly folders: readonly Folder[];
  /** Some were moved or deleted: nothing is picked any more. */
  readonly onDone?: () => void;
}): {
  readonly ask: (what: Asking["what"], files: readonly MemoryFile[]) => void;
  readonly say: (done: string) => void;
  /** Takes away what was said, but not a way back that is still open. */
  readonly hush: () => void;
  /** Where the notice stands, for a page that lost what had the keyboard. */
  readonly focusNotice: () => void;
  readonly notice: ReactNode;
  readonly windows: ReactNode;
} {
  const { t, locale } = useI18n();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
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
  const answered = (next: Said) => {
    setAsking(null);
    setSaid(next);
    onDone?.();
  };
  const say = useCallback((done: string) => setSaid({ done, left: [] }), []);
  const hush = useCallback(
    () => setSaid((now) => (now?.undo ? now : null)),
    [],
  );
  const focusNotice = useCallback(
    // After the notice is drawn.
    () => void requestAnimationFrame(() => notice.current?.focus()),
    [],
  );
  return {
    ask: (what, files) => {
      opener.current = document.activeElement as HTMLElement | null;
      setAsking({ what, files });
    },
    say,
    hush,
    focusNotice,
    notice:
      said === null ? null : (
        <WhatWasDone
          agentId={agentId}
          said={said}
          focusRef={notice}
          onSaid={setSaid}
        />
      ),
    windows:
      asking?.what === "move" ? (
        <MoveFiles
          agentId={agentId}
          teamId={teamId}
          folders={folders}
          files={asking.files.filter((file) => file.movable)}
          leftOut={asking.files.filter((file) => !file.movable).length}
          onClose={() => setAsking(null)}
          onMoved={(folder, { files, notices }) => {
            const moved = files.flatMap(({ document_id, receipt_id }) =>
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
            const done =
              only === undefined
                ? null
                : moved.length === 1
                  ? t("agent.memory.files.movedOne", {
                      name: only.name,
                      folder,
                    })
                  : t("agent.memory.files.movedMany", {
                      count: moved.length,
                      folder,
                    });
            answered({
              done:
                done === null
                  ? null
                  : [
                      done,
                      ...toldLines(
                        t,
                        locale,
                        "agent.memory.files.tells",
                        notices,
                      ),
                    ].join(" "),
              left: left(files),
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
      ) : asking?.what === "delete" ? (
        <DeleteFiles
          agentId={agentId}
          folders={folders}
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
                    ? t("agent.memory.files.deletedOne", {
                        name: names.get(only.document_id) ?? "",
                      })
                    : t("agent.memory.files.deletedMany", {
                        count: gone.length,
                      }),
              left: left(answers),
            });
          }}
          fallbackFocus={() => notice.current}
        />
      ) : null,
  };
}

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
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const back = useMutation<
    MoveMemoryFilesBackResponse,
    ApiError,
    readonly MovedFile[]
  >({
    mutationFn: (files) =>
      unwrap(
        client.POST("/v1/agents/{id}/memory/files/move-back", {
          params: { path: { id: agentId } },
          body: { receipt_ids: files.map(({ receiptId }) => receiptId) },
        }),
      ) as Promise<MoveMemoryFilesBackResponse>,
    onSuccess: async (answer, files) => {
      onSaid({
        done: answer.files.some(({ refused }) => refused === null)
          ? [
              t("agent.memory.files.undone"),
              ...toldLines(
                t,
                locale,
                "agent.memory.files.tellsToo",
                answer.notices,
              ),
            ].join(" ")
          : null,
        left: answer.files.flatMap(({ receipt_id, refused }) =>
          refused === null
            ? []
            : [
                leftLine(
                  t,
                  files.find(({ receiptId }) => receiptId === receipt_id)
                    ?.name ?? "",
                  `agent.memory.files.back.${refused}`,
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
            {t("agent.memory.files.undo")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("agent.memory.files.closeNotice")}
          onClick={() => onSaid(null)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    </Alert>
  );
}

/**
 * Asks before words that are not saved are left, by another page too. `leave`
 * runs what would lose them, at once when there are none; `openedBy` is the
 * part of the address that keeps what holds them open.
 */
export function useUnsaved(openedBy?: string): {
  readonly onUnsaved: (unsaved: boolean) => void;
  readonly leave: (go: () => void) => void;
  readonly window: ReactNode;
} {
  const { t } = useI18n();
  const unsaved = useRef(false);
  const [going, setGoing] = useState<{ readonly go: () => void } | null>(null);
  const page = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      unsaved.current &&
      (current.pathname !== next.pathname ||
        (openedBy !== undefined &&
          (current.search as Record<string, unknown>)[openedBy] !==
            (next.search as Record<string, unknown>)[openedBy])),
    enableBeforeUnload: () => unsaved.current,
    withResolver: true,
  });
  return {
    onUnsaved: useCallback((next: boolean) => {
      unsaved.current = next;
    }, []),
    leave: (go) => (unsaved.current ? setGoing({ go }) : go()),
    window: (
      <ConfirmDialog
        open={going !== null || page.status === "blocked"}
        onOpenChange={(open) => {
          if (open) return;
          setGoing(null);
          page.reset?.();
        }}
        title={t("agent.memory.files.dropAsk")}
        consequence={t("agent.memory.files.dropBody")}
        confirmLabel={t("agent.memory.files.drop")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        onConfirm={() => {
          unsaved.current = false;
          setGoing(null);
          going?.go();
          page.proceed?.();
        }}
      />
    ),
  };
}
