import { useMutation, useQuery } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  MemoryDestination as AnyDestination,
  DeleteMemoryFilesResponse,
  MoveMemoryFilesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  APP_NAV_BESIDE,
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  RadioGroup,
  RadioGroupItem,
  RowList,
  RowListItem,
  SettingRow,
  Sheet,
  SheetContent,
  Skeleton,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { ArrowRight, ChevronRight, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { FormError } from "../../components/auth-page.tsx";
import { useNamed } from "../../components/change-managing-team.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonCode, reasonRefusal } from "../../components/refusal.ts";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import { withParticle } from "../../i18n/korean-particle.ts";
import {
  asShown,
  nameOf,
  type UnplacedFile,
  unplacedPreviewQuery,
  useReadAgain,
} from "./memory-unplaced-data.ts";
import { FileText } from "./memory-unplaced-file.tsx";

type Moved = MoveMemoryFilesResponse["files"];
type Deleted = DeleteMemoryFilesResponse["files"];
type MemoryDestination = Extract<AnyDestination, { kind: "everyone" | "team" }>;

const folderName = (t: Translate, to: MemoryDestination) =>
  to.kind === "team" ? to.team_name : t("agent.memory.unplaced.everyone");

/**
 * Moves files into a folder: which, who hears them there, and their texts to
 * read first. The narrower folder is picked; everyone's a person picks.
 */
export function MoveFiles({
  agentId,
  files,
  leftOut,
  onClose,
  onMoved,
  returnFocus,
}: {
  readonly agentId: string;
  /** Those that can be moved, of the ones picked. */
  readonly files: readonly UnplacedFile[];
  /** How many of those picked cannot be moved. */
  readonly leftOut: number;
  readonly onClose: () => void;
  readonly onMoved: (folder: string, moved: Moved) => void;
  readonly returnFocus: (event: Event) => void;
}) {
  const { t } = useI18n();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [busy, setBusy] = useState(false);
  const [only] = files;
  const title =
    files.length === 1 && only
      ? t("agent.memory.unplaced.moveOne", { name: nameOf(only) })
      : t("agent.memory.unplaced.moveMany", { count: files.length });
  const onOpenChange = (open: boolean) => {
    if (!open && !busy) onClose();
  };
  const form = (
    <MoveForm
      agentId={agentId}
      files={files}
      leftOut={leftOut}
      onBusy={setBusy}
      onClose={onClose}
      onMoved={onMoved}
    />
  );
  if (phone) {
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          title={title}
          closeLabel={t("common.close")}
          onCloseAutoFocus={returnFocus}
          className="max-h-[90dvh] [--werft-control-height:--spacing(11)]"
        >
          {form}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={returnFocus}
        className="max-h-[calc(100dvh-var(--werft-space-10))] gap-3 overflow-y-auto p-6 sm:max-w-160"
      >
        <div className="flex min-w-0 items-start justify-between gap-3">
          <DialogTitle className="min-w-0 wrap-anywhere">{title}</DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-my-1.5 -mr-1.5"
              aria-label={t("common.close")}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        {form}
      </DialogContent>
    </Dialog>
  );
}

function MoveForm({
  agentId,
  files,
  leftOut,
  onBusy,
  onClose,
  onMoved,
}: {
  readonly agentId: string;
  readonly files: readonly UnplacedFile[];
  readonly leftOut: number;
  readonly onBusy: (busy: boolean) => void;
  readonly onClose: () => void;
  readonly onMoved: (folder: string, moved: Moved) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const preview = useQuery(unplacedPreviewQuery(client, agentId, files));
  const [picked, setPicked] = useState<MemoryDestination["kind"]>("team");
  const destinations = (preview.data?.destinations ?? []).filter(
    (to): to is MemoryDestination =>
      to.kind === "everyone" || to.kind === "team",
  );
  // None until a person picks, when no team manages the agent.
  const goal = destinations.find(({ kind }) => kind === picked);
  const move = useMutation<Moved, ApiError, MemoryDestination>({
    mutationFn: async (to) => {
      const answer = await unwrap(
        client.POST("/v1/agents/{id}/memory/files/move", {
          params: { path: { id: agentId } },
          body: {
            to:
              to.kind === "team"
                ? { kind: "team", team_id: to.team_id }
                : { kind: "everyone" },
            files: files.map(asShown),
          },
        }),
      );
      return (answer as MoveMemoryFilesResponse).files;
    },
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: async (moved, to) => {
      // The list first: closed before it, the dialog would give the keyboard
      // back to a button that goes with the files.
      await readAgain();
      onMoved(folderName(t, to), moved);
    },
    // Who hears the folder may have changed with what refused it.
    onError: () => void preview.refetch(),
  });
  if (preview.data === undefined) {
    return preview.error ? (
      <LoadFailure
        error={preview.error}
        onRetry={() => void preview.refetch()}
      />
    ) : (
      <Skeleton lines={4} label={t("agent.memory.unplaced.whereToLoading")} />
    );
  }
  return (
    <form
      className="flex min-w-0 flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (goal && !move.isPending) move.mutate(goal);
      }}
    >
      <Destinations
        destinations={destinations}
        value={goal?.kind ?? ""}
        disabled={move.isPending}
        onPick={(kind) => {
          move.reset();
          setPicked(kind);
        }}
      />
      {goal ? <Hearers goal={goal} count={files.length} /> : null}
      <Part title={t("agent.memory.unplaced.toMove")}>
        <RowList variant="joined">
          {files.map((file) => (
            <RowListItem key={file.document_id} className="p-0">
              <FoldedFile agentId={agentId} file={file} />
            </RowListItem>
          ))}
        </RowList>
        <Text variant="meta">
          {leftOut > 0
            ? `${t("agent.memory.unplaced.notMovableCount", { count: leftOut })} `
            : null}
          {t("agent.memory.unplaced.audit")}
        </Text>
      </Part>
      {move.error ? (
        <FormError>
          {reasonCode(move.error) === "team_changed"
            ? t("agent.memory.unplaced.teamChanged")
            : refusalText(t, move.error, "agent.manage", role)}
        </FormError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="h-auto min-h-(--werft-control-height) min-w-0 shrink whitespace-normal wrap-anywhere"
          disabled={goal === undefined || move.isPending}
        >
          {goal === undefined
            ? t("agent.memory.unplaced.move")
            : files.length > 1
              ? t("agent.memory.unplaced.goMany", {
                  folder: folderName(t, goal),
                  count: files.length,
                })
              : t("agent.memory.unplaced.goOne", {
                  folder: folderName(t, goal),
                })}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={move.isPending}
          onClick={onClose}
        >
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

function Part({
  title,
  titleId,
  children,
}: {
  readonly title: string;
  readonly titleId?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 id={titleId} className="m-0 font-medium text-control leading-5">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Destinations({
  destinations,
  value,
  disabled,
  onPick,
}: {
  readonly destinations: readonly MemoryDestination[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onPick: (kind: MemoryDestination["kind"]) => void;
}) {
  const { t } = useI18n();
  const named = useNamed();
  const titleId = useId();
  return (
    <Part title={t("agent.memory.unplaced.whereTo")} titleId={titleId}>
      <RadioGroup
        value={value}
        onValueChange={(kind) => onPick(kind as MemoryDestination["kind"])}
        disabled={disabled}
        aria-labelledby={titleId}
      >
        <RowList variant="joined">
          {destinations.map((to) => (
            <SettingRow
              key={to.kind}
              title={folderName(t, to)}
              description={
                to.kind === "team"
                  ? t("agent.memory.unplaced.teamLine", {
                      teamWith: named(to.team_name, withParticle),
                    })
                  : t("agent.memory.unplaced.everyoneLine")
              }
              control={<RadioGroupItem value={to.kind} />}
            />
          ))}
        </RowList>
      </RadioGroup>
    </Part>
  );
}

/** Nobody hears the files now, so everyone the folder is read to is new. */
function Hearers({
  goal,
  count,
}: {
  readonly goal: MemoryDestination;
  readonly count: number;
}) {
  const { t, locale } = useI18n();
  const names = goal.people
    .map(({ name }) => name || t("teamChange.unnamedPerson"))
    .join(locale === "ja" ? "、" : ", ");
  const more = goal.people_count - goal.people.length;
  return (
    <Part title={t("agent.memory.unplaced.whoHears")}>
      <RowList variant="joined">
        <SettingRow
          title={
            <>
              {t("agent.memory.unplaced.title")}{" "}
              <Text as="span" variant="sub">
                {t("agent.memory.unplaced.count", { count })}
              </Text>
            </>
          }
          description={
            goal.people_count === 0
              ? t("agent.memory.unplaced.newHearersNone")
              : more > 0
                ? t("agent.memory.unplaced.newHearersMore", {
                    names,
                    count: more,
                  })
                : t("agent.memory.unplaced.newHearers", { names })
          }
          actions={
            <span className="flex items-center gap-1 whitespace-nowrap text-control text-muted-foreground tabular-nums">
              {t("agent.memory.unplaced.people", { count: 0 })}
              <ArrowRight
                aria-hidden="true"
                className="size-3.5"
                strokeWidth={1.5}
              />
              <strong className="font-medium text-foreground">
                {t("agent.memory.unplaced.people", {
                  count: goal.people_count,
                })}
              </strong>
            </span>
          }
        />
      </RowList>
      {(goal.people_count > 0
        ? (["warnRead", "warnSaid"] as const)
        : (["warnRead"] as const)
      ).map((warning) => (
        <Alert
          key={warning}
          icon={<TriangleAlert strokeWidth={1.5} />}
          className="border-transparent bg-surface-sunken"
        >
          {t(WARNING[warning])}
        </Alert>
      ))}
    </Part>
  );
}

const WARNING = {
  warnRead: "agent.memory.unplaced.warnRead",
  warnSaid: "agent.memory.unplaced.warnSaid",
} as const;

/** One of the texts to move, read once it is unfolded. */
function FoldedFile({
  agentId,
  file,
}: {
  readonly agentId: string;
  readonly file: UnplacedFile;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="group w-full min-w-0"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-(--werft-row-padding-x) py-2 text-control hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2 max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 wrap-anywhere">{nameOf(file)}</span>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
          strokeWidth={1.5}
        />
      </summary>
      <div className="border-t px-(--werft-row-padding-x) py-3">
        {open ? <FileText agentId={agentId} file={file} /> : null}
      </div>
    </details>
  );
}

/** Deletes files with their history, after what stays known is said. */
export function DeleteFiles({
  agentId,
  files,
  onClose,
  onDeleted,
  fallbackFocus,
}: {
  readonly agentId: string;
  readonly files: readonly UnplacedFile[];
  readonly onClose: () => void;
  readonly onDeleted: (deleted: Deleted) => void;
  readonly fallbackFocus: () => HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const preview = useQuery(unplacedPreviewQuery(client, agentId, files));
  const running = preview.data?.running_sessions ?? 0;
  const remove = useMutation<Deleted, ApiError>({
    mutationFn: async () => {
      const answer = await unwrap(
        client.POST("/v1/agents/{id}/memory/files/delete", {
          params: { path: { id: agentId } },
          body: { files: files.map(asShown) },
        }),
      );
      return (answer as DeleteMemoryFilesResponse).files;
    },
    onSuccess: async (deleted) => {
      // The list first, as after a move.
      await readAgain(files);
      onDeleted(deleted);
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
      title={
        files.length === 1
          ? t("agent.memory.unplaced.deleteOneAsk")
          : t("agent.memory.unplaced.deleteManyAsk", { count: files.length })
      }
      consequence={
        <>
          {t("agent.memory.unplaced.deleteAll")}
          {running > 0
            ? ` ${t("agent.memory.unplaced.deleteRunning", { count: running })}`
            : null}
        </>
      }
      confirmLabel={t("agent.memory.unplaced.delete")}
      cancelLabel={t("common.cancel")}
      tone="danger"
      role="alertdialog"
      busy={remove.isPending}
      confirmDisabled={preview.data === undefined}
      onConfirm={() => remove.mutate()}
      fallbackFocus={fallbackFocus}
    >
      <ul className="m-0 flex max-h-60 list-none flex-col gap-1 overflow-y-auto p-0 text-control">
        {files.map((file) => (
          <li key={file.document_id} className="wrap-anywhere">
            {nameOf(file)}
          </li>
        ))}
      </ul>
      {preview.data ? null : preview.error ? (
        <LoadFailure
          error={preview.error}
          onRetry={() => void preview.refetch()}
        />
      ) : (
        <Skeleton lines={1} label={t("agent.memory.unplaced.deleteChecking")} />
      )}
      {remove.error ? (
        <FormError>
          {reasonRefusal(
            t,
            remove.error,
            {
              deletion_record_not_written: "agent.memory.held.eraseNotRecorded",
              deletion_record_unconfirmed: "agent.memory.held.eraseUnconfirmed",
            },
            "agent.manage",
            role,
          )}
        </FormError>
      ) : null}
    </ConfirmDialog>
  );
}
