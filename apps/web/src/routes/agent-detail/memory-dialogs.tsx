import { useMutation, useQuery } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  DeleteMemoryFilesResponse,
  MemoryDestination,
  MoveMemoryFilesRequest,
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
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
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
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonCode, reasonRefusal } from "../../components/refusal.ts";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { MemoryBody } from "./memory-document.tsx";
import {
  apartBy,
  asShown,
  type Folder,
  type MemoryFile,
  type MemoryTextOf,
  memoryPreviewQuery,
  nameOf,
  useReadAgain,
} from "./memory-files-data.ts";
import {
  channelName,
  destinationRef,
  folderLine,
  folderText,
  sameFolder,
} from "./memory-folder-words.ts";

type Deleted = DeleteMemoryFilesResponse["files"];

const asAsked = (to: MemoryDestination): MoveMemoryFilesRequest["to"] =>
  to.kind === "team"
    ? { kind: "team", team_id: to.team_id }
    : to.kind === "channel" || to.kind === "shared_channel"
      ? {
          kind: to.kind,
          slack_team_id: to.channel.slack_team_id,
          channel_id: to.channel.channel_id,
        }
      : { kind: to.kind };

const isIn = (file: MemoryFile, to: MemoryDestination) =>
  file.folder !== null && sameFolder(file.folder, destinationRef(to));

type MoveProps = {
  readonly agentId: string;
  readonly teamId: string | null;
  readonly folders: readonly Folder[];
  /** Those that can be moved, of the ones picked. */
  readonly files: readonly MemoryFile[];
  /** How many of those picked cannot be moved. */
  readonly leftOut: number;
  readonly onClose: () => void;
  /** `folder` is the name of the one they went to. */
  readonly onMoved: (folder: string, moved: MoveMemoryFilesResponse) => void;
};

/**
 * Moves files into a folder: which, who hears them there, what a channel is
 * told, and their texts to read first. The narrower folder is picked;
 * everyone's a person picks.
 */
export function MoveFiles({
  returnFocus,
  ...props
}: MoveProps & { readonly returnFocus: (event: Event) => void }) {
  const { t } = useI18n();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [busy, setBusy] = useState(false);
  const [only] = props.files;
  const title =
    props.files.length === 1 && only
      ? t("agent.memory.files.moveOne", { name: nameOf(only) })
      : t("agent.memory.files.moveMany", { count: props.files.length });
  const onOpenChange = (open: boolean) => {
    if (!open && !busy) props.onClose();
  };
  const form = <MoveForm {...props} onBusy={setBusy} />;
  if (phone) {
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          title={title}
          closeLabel={t("common.close")}
          closeButton={false}
          onCloseAutoFocus={returnFocus}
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
              className="-my-2 -mr-2"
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

const keyOf = (to: MemoryDestination) => JSON.stringify(asAsked(to));

function MoveForm({
  agentId,
  teamId,
  folders,
  files,
  leftOut,
  onBusy,
  onClose,
  onMoved,
}: MoveProps & { readonly onBusy: (busy: boolean) => void }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const preview = useQuery(memoryPreviewQuery(client, agentId, files));
  const [picked, setPicked] = useState<string | null>(null);
  const destinations = (preview.data?.destinations ?? []).filter(
    (to) => !files.every((file) => isIn(file, to)),
  );
  // None until a person picks, when the narrower one is not there.
  const goal = destinations.find((to) =>
    picked === null
      ? to.kind === "team" || to.kind === "person"
      : keyOf(to) === picked,
  );
  const going = files.filter((file) => goal === undefined || !isIn(file, goal));
  const staying = files.length - going.length;
  const named = (to: MemoryDestination) =>
    folderText(t, destinationRef(to), folders);
  const move = useMutation<
    MoveMemoryFilesResponse,
    ApiError,
    MemoryDestination
  >({
    mutationFn: (to) =>
      unwrap(
        client.POST("/v1/agents/{id}/memory/files/move", {
          params: { path: { id: agentId } },
          body: { to: asAsked(to), files: going.map(asShown) },
        }),
      ) as Promise<MoveMemoryFilesResponse>,
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: async (moved, to) => {
      // The list first: closed before it, the dialog would give the keyboard
      // back to a button that goes with the files.
      await readAgain();
      onMoved(named(to), moved);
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
      <Skeleton lines={4} label={t("agent.memory.files.whereToLoading")} />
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
      {destinations.length === 0 ? (
        <Text variant="sub">{t("agent.memory.files.whereToNone")}</Text>
      ) : (
        <Destinations
          rows={destinations.map((to) => ({
            key: keyOf(to),
            name: named(to),
            line: folderLine(t, destinationRef(to), folders, teamId),
          }))}
          value={goal ? keyOf(goal) : ""}
          disabled={move.isPending}
          onPick={(key) => {
            move.reset();
            setPicked(key);
          }}
        />
      )}
      {goal ? <Hearers goal={goal} files={going} folders={folders} /> : null}
      {goal && goal.notices.length > 0 ? <Notices goal={goal} /> : null}
      <Part title={t("agent.memory.files.toMove")}>
        <RowList variant="joined">
          {going.map((file) => (
            <RowListItem key={file.document_id} className="p-0">
              <FoldedFile agentId={agentId} file={file}>
                <PickedName file={file} files={files} folders={folders} />
              </FoldedFile>
            </RowListItem>
          ))}
        </RowList>
        <Text variant="meta">
          {[
            ...(staying > 0
              ? [t("agent.memory.files.stays", { count: staying })]
              : []),
            ...(leftOut > 0
              ? [t("agent.memory.files.notMovableCount", { count: leftOut })]
              : []),
            t("agent.memory.files.audit"),
          ].join(" ")}
        </Text>
      </Part>
      {move.error ? (
        <RefusalNote>
          {reasonCode(move.error) === "team_changed"
            ? t("agent.memory.files.teamChanged")
            : refusalText(t, move.error, "agent.manage", role)}
        </RefusalNote>
      ) : null}
      <div data-window-foot="" className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="h-auto! min-h-(--werft-control-height) min-w-0 shrink whitespace-normal py-1 wrap-anywhere"
          disabled={goal === undefined || move.isPending}
        >
          {goal === undefined
            ? t("agent.memory.files.move")
            : going.length > 1
              ? t("agent.memory.files.goMany", {
                  folder: named(goal),
                  count: going.length,
                })
              : t("agent.memory.files.goOne", { folder: named(goal) })}
        </Button>
        {/* As high as the button beside it, whose words may take two lines. */}
        <Button
          type="button"
          variant="outline"
          className="h-auto! min-h-(--werft-control-height)"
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
  rows,
  value,
  disabled,
  onPick,
}: {
  readonly rows: readonly {
    readonly key: string;
    readonly name: string;
    readonly line: string;
  }[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onPick: (key: string) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Part title={t("agent.memory.files.whereTo")} titleId={titleId}>
      <RadioGroup
        value={value}
        onValueChange={onPick}
        disabled={disabled}
        aria-labelledby={titleId}
      >
        <RowList variant="joined">
          {rows.map(({ key, name, line }) => (
            <RowListItem key={key}>
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel className="wrap-anywhere">{name}</FieldLabel>
                  <FieldDescription className="wrap-anywhere">
                    {line}
                  </FieldDescription>
                </FieldContent>
                <RadioGroupItem value={key} />
              </Field>
            </RowListItem>
          ))}
        </RowList>
      </RadioGroup>
    </Part>
  );
}

const joined = (names: readonly string[], locale: string) =>
  names.join(locale === "ja" ? "、" : ", ");

/** Names, with how many more there are than were given. */
function someOf(
  t: Translate,
  locale: string,
  people: MemoryDestination["people"],
  count: number,
  outside: boolean,
) {
  const names = joined(
    [
      ...people.map(({ name }) => name || t("teamChange.unnamedPerson")),
      // The server counts the company's own people and no one else.
      ...(outside ? [t("agent.memory.files.hears.outside")] : []),
    ],
    locale,
  );
  const more = count - people.length;
  return more > 0
    ? t("agent.memory.files.hearersMore", { names, count: more })
    : names;
}

function Hearers({
  goal,
  files,
  folders,
}: {
  readonly goal: MemoryDestination;
  readonly files: readonly MemoryFile[];
  readonly folders: readonly Folder[];
}) {
  const { t, locale } = useI18n();
  const from = new Map<string, { folder: Folder | null; count: number }>();
  for (const { folder } of files) {
    const key = folder?.id ?? "";
    from.set(key, { folder, count: (from.get(key)?.count ?? 0) + 1 });
  }
  const groups = [...from.values()];
  const outsideNow = groups.flatMap(({ folder }) =>
    folder?.kind === "shared_channel" ? [folder] : [],
  );
  const comesOutside =
    goal.kind === "shared_channel" && outsideNow.length < groups.length;
  const goesOutside = goal.kind !== "shared_channel" && outsideNow.length > 0;
  const gains = goal.gained_count > 0 || comesOutside;
  const loses = goal.lost_count > 0 || goesOutside;
  const difference = [
    gains
      ? t("agent.memory.files.gained", {
          names: someOf(
            t,
            locale,
            goal.gained,
            goal.gained_count,
            comesOutside,
          ),
        })
      : t("agent.memory.files.gainedNone"),
    ...(loses
      ? [
          t("agent.memory.files.lost", {
            names: someOf(t, locale, goal.lost, goal.lost_count, goesOutside),
          }),
        ]
      : []),
  ].map((line) => (
    <span key={line} className="block">
      {line}
    </span>
  ));
  const warnings: [MessageKey, Record<string, string>?][] = [
    ...(from.has("")
      ? [["agent.memory.files.warn.unplaced"] as [MessageKey]]
      : []),
    ...(goal.kind === "shared_channel"
      ? []
      : outsideNow.map((folder): [MessageKey, Record<string, string>] => [
          "agent.memory.files.warn.outside",
          {
            channel: folder.channel ? channelName(t, folder.channel) : "",
          },
        ])),
    ...(gains ? [["agent.memory.files.warn.gained"] as [MessageKey]] : []),
    ...(loses ? [["agent.memory.files.warn.lost"] as [MessageKey]] : []),
  ];
  return (
    <Part title={t("agent.memory.files.hearing")}>
      <RowList variant="joined">
        {groups.map(({ folder, count }) => (
          <SettingRow
            key={folder?.id ?? ""}
            danger
            title={
              <>
                {folder === null
                  ? t("agent.memory.files.unplaced")
                  : folderText(t, folder, folders)}{" "}
                <Text as="span" variant="sub">
                  {t("agent.memory.files.count", { count })}
                </Text>
              </>
            }
            {...(groups.length === 1 ? { description: difference } : {})}
            status={
              <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
                {folder !== null && folder.people_count === null ? null : (
                  <>
                    {t("agent.memory.files.people", {
                      count: folder?.people_count ?? 0,
                    })}
                    <ArrowRight
                      aria-hidden="true"
                      className="size-3.5"
                      strokeWidth={1.5}
                    />
                  </>
                )}
                <strong className="font-medium text-foreground">
                  {t("agent.memory.files.people", { count: goal.people_count })}
                </strong>
              </span>
            }
          />
        ))}
      </RowList>
      {groups.length === 1 ? null : <Text variant="sub">{difference}</Text>}
      {warnings.map(([key, values]) => (
        <Alert
          key={key + (values?.channel ?? "")}
          icon={<TriangleAlert strokeWidth={1.5} />}
          className="border-transparent bg-surface-sunken"
        >
          {t(key, values)}
        </Alert>
      ))}
    </Part>
  );
}

/** What each channel the files were learned in will be told, word for word. */
function Notices({ goal }: { readonly goal: MemoryDestination }) {
  const { t } = useI18n();
  return goal.notices.map(({ channel, text, plain }) => {
    const key = `${channel.slack_team_id}/${channel.channel_id}`;
    const named = { channel: channelName(t, channel) };
    return text === null ? (
      <Text key={key} as="p" className="m-0 wrap-anywhere">
        {t("agent.memory.files.tellsNot", named)}
      </Text>
    ) : (
      <Part key={key} title={t("agent.memory.files.notice", named)}>
        <Text className="whitespace-pre-line rounded-card border px-4 py-3 wrap-anywhere">
          {text}
        </Text>
        {plain ? (
          <Text variant="meta">{t("agent.memory.files.noticePlain")}</Text>
        ) : null}
      </Part>
    );
  });
}

/**
 * One of the files picked: its name, and under it what tells it from another
 * of its name among them, the folder too when they are of several.
 */
function PickedName({
  file,
  files,
  folders,
}: {
  readonly file: MemoryFile;
  readonly files: readonly MemoryFile[];
  readonly folders: readonly Folder[];
}) {
  const { t } = useI18n();
  const apart = apartBy(file, files);
  const across = files.some((one) => one.folder?.id !== file.folder?.id);
  return (
    <span className="flex min-w-0 flex-col wrap-anywhere">
      {nameOf(file)}
      {apart === null ? null : (
        <Text as="span" variant="meta">
          {across && file.folder !== null
            ? `${folderText(t, file.folder, folders)} · ${apart}`
            : apart}
        </Text>
      )}
    </span>
  );
}

/** One of the texts listed, read once it is unfolded. */
export function FoldedFile({
  agentId,
  file,
  children,
}: {
  readonly agentId: string;
  readonly file: MemoryTextOf;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="group w-full min-w-0"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-(--werft-row-padding-x) py-2 text-control hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2 max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
        {children}
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
          strokeWidth={1.5}
        />
      </summary>
      <div className="border-t px-(--werft-row-padding-x) py-3">
        {open ? <MemoryBody agentId={agentId} file={file} /> : null}
      </div>
    </details>
  );
}

/** Deletes files with their history, after what stays known is said. */
export function DeleteFiles({
  agentId,
  folders,
  files,
  onClose,
  onDeleted,
  fallbackFocus,
  note,
}: {
  readonly agentId: string;
  readonly folders: readonly Folder[];
  readonly files: readonly MemoryFile[];
  /** What else is to be known before they go. */
  readonly note?: string;
  readonly onClose: () => void;
  readonly onDeleted: (deleted: Deleted) => void;
  readonly fallbackFocus: () => HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const preview = useQuery(memoryPreviewQuery(client, agentId, files));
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
          ? t("agent.memory.files.deleteOneAsk")
          : t("agent.memory.files.deleteManyAsk", { count: files.length })
      }
      consequence={
        <>
          {t("agent.memory.files.deleteAll")}
          {running > 0
            ? ` ${t("agent.memory.files.deleteRunning", { count: running })}`
            : null}
          {note ? ` ${note}` : null}
        </>
      }
      confirmLabel={t("agent.memory.files.delete")}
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
          <li key={file.document_id}>
            <PickedName file={file} files={files} folders={folders} />
          </li>
        ))}
      </ul>
      {preview.data ? null : preview.error ? (
        <LoadFailure
          error={preview.error}
          onRetry={() => void preview.refetch()}
        />
      ) : (
        <Skeleton lines={1} label={t("agent.memory.files.deleteChecking")} />
      )}
      {remove.error ? (
        <RefusalNote>{deletionRefusal(t, remove.error, role)}</RefusalNote>
      ) : null}
    </ConfirmDialog>
  );
}

/** Why nothing was deleted; the text is still there. */
export const deletionRefusal = (
  t: Translate,
  error: ApiError,
  role: ReturnType<typeof useRole>,
) =>
  reasonRefusal(
    t,
    error,
    {
      deletion_record_not_written: "agent.memory.held.eraseNotRecorded",
      deletion_record_unconfirmed: "agent.memory.held.eraseUnconfirmed",
    },
    "agent.manage",
    role,
  );
