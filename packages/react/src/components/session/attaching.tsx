import { isApiError } from "@werft-ai/client";
import {
  HANDED_FILE_STATE_VALUES,
  type HandedFileState,
  isRecord,
  MESSAGE_FILES_MAX,
  TURN_FILE_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  Button,
  cn,
  FileCard,
  FileCards,
  formatBytes,
  Link,
  Textarea,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import { Download, Plus, X } from "lucide-react";
import {
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type JSX,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type AttachedFile,
  type AttachedFiles,
  type AttachFailure,
  type Attachments,
  gateOf,
  readyIds,
  useAttached,
} from "../../attachments.ts";
import { useBlockText } from "../../blocks/text.ts";
import { HeldFileName, useFileDownload } from "./file-download.tsx";

export { withoutFileNames } from "@werft-ai/contracts";

const LOCALE_TAG = { ko: "ko-KR", en: "en-US", ja: "ja-JP" } as const;

/** The server has not the files a message named: they are to go up again. */
export const filesUnavailable = (error: unknown): boolean =>
  isApiError(error) &&
  isRecord(error.details) &&
  error.details.reason_code === "file_unavailable";

/** What a message box asks of the files being attached to its message. */
export interface Attaching {
  readonly attachments: Attachments;
  readonly now: AttachedFiles;
  /** The ids of those a message would send now. */
  readonly ids: readonly string[];
  /** Why the message cannot go now, for the send button; null when it can. */
  readonly wait: string | undefined;
  /** Says `wait` under the box, for a send that was pressed anyway. */
  readonly say: () => void;
  readonly said: boolean;
  /**
   * Sends with the ids of the files, and lets go of them once taken; a refusal
   * for the files puts each up for another try.
   */
  readonly send: <T>(deliver: (ids: string[]) => Promise<T>) => Promise<T>;
}

export function useAttaching(attachments: Attachments): Attaching {
  const { t } = useBlockText();
  const now = useAttached(attachments);
  const [said, setSaid] = useState(false);
  const gate = gateOf(now);
  if (said && gate === null) setSaid(false);
  return {
    attachments,
    now,
    ids: readyIds(now),
    wait: gate === null ? undefined : t(`attach.wait.${gate}`),
    say: () => setSaid(true),
    said,
    send: async (deliver) => {
      const ids = readyIds(attachments.snapshot());
      try {
        const answer = await deliver(ids);
        attachments.sent(ids);
        return answer;
      } catch (error) {
        if (filesUnavailable(error)) attachments.lost(ids);
        throw error;
      }
    },
  };
}

/**
 * A pasted picture has a name the browser made up. Cells copied from a sheet
 * come with a picture of themselves: their text is what was meant.
 */
function pastedFiles(
  { clipboardData }: ClipboardEvent,
  unnamed: string,
): { file: File; name: string }[] {
  const { files, types } = clipboardData;
  if (types.includes("text/html") && clipboardData.getData("text/plain") !== "")
    return [];
  return Array.from(files, (file) => ({
    file,
    name:
      file.name === "" || (files.length === 1 && file.name === "image.png")
        ? unnamed
        : file.name,
  }));
}

const carriesFiles = (event: { dataTransfer: DataTransfer | null }) =>
  event.dataTransfer?.types.includes("Files") ?? false;

/** A file dropped beside the box would open in place of the page. */
function useDropsStayHere(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = ref.current?.ownerDocument;
    const stay = (event: globalThis.DragEvent) => {
      if (carriesFiles(event) && !event.defaultPrevented) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
      }
    };
    page?.addEventListener("dragover", stay);
    page?.addEventListener("drop", stay);
    return () => {
      page?.removeEventListener("dragover", stay);
      page?.removeEventListener("drop", stay);
    };
  }, [ref]);
}

/**
 * The box a message is written in: the files going with it over the text, the
 * button that picks more, `children` the text field and `end` what stands
 * after it. Files also come in dropped on it or pasted into it.
 */
export function AttachBox({
  attaching: { attachments, now, wait, said },
  refused,
  className,
  children,
  end,
}: {
  readonly attaching: Attaching;
  /** The box takes no more files now, and why where that is worth saying. */
  readonly refused?: { readonly why?: string } | undefined;
  readonly className?: string;
  readonly children: ReactNode;
  readonly end?: ReactNode;
}): JSX.Element {
  const { t } = useBlockText();
  const boxRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [turnedAway, setTurnedAway] = useState(false);
  if (turnedAway && refused === undefined) setTurnedAway(false);
  useDropsStayHere(boxRef);
  const write = () =>
    boxRef.current?.querySelector<HTMLElement>("textarea")?.focus();
  const add = (picked: { file: File; name: string }[]) => {
    if (picked.length === 0) return;
    if (refused !== undefined) setTurnedAway(true);
    else attachments.add(picked);
    write();
  };
  const named = (files: FileList | null) =>
    Array.from(files ?? [], (file) => ({ file, name: file.name }));
  const note = now.tooMany
    ? t("attach.tooMany", { count: MESSAGE_FILES_MAX })
    : turnedAway
      ? refused?.why
      : said
        ? wait
        : undefined;
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a second way in; the button beside the text does the same from the keyboard. */}
      <div
        ref={boxRef}
        data-slot="attach-box"
        data-over={over || undefined}
        className={cn("relative flex-wrap", className)}
        onPaste={(event) => {
          const pasted = pastedFiles(event, t("attach.pasted"));
          if (pasted.length > 0) event.preventDefault();
          add(pasted);
        }}
        onDragOver={(event: DragEvent) => {
          if (!carriesFiles(event) || refused !== undefined) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={(event: DragEvent) => {
          if (!boxRef.current?.contains(event.relatedTarget as Node | null))
            setOver(false);
        }}
        onDrop={(event: DragEvent) => {
          setOver(false);
          if (!carriesFiles(event)) return;
          event.preventDefault();
          add(named(event.dataTransfer.files));
        }}
      >
        {now.files.length === 0 ? null : (
          <FileCards
            aria-label={t("attach.list")}
            className="max-h-52 basis-full overflow-y-auto overscroll-contain p-1 max-md:max-h-54"
          >
            {now.files.map((file) => (
              <AttachedCard
                key={file.key}
                file={file}
                onRemove={() => {
                  attachments.remove(file.key);
                  write();
                }}
                onRetry={() => {
                  attachments.retry(file.key);
                  write();
                }}
              />
            ))}
          </FileCards>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="flex-none rounded-row"
          aria-label={t("attach.add")}
          title={refused?.why ?? t("attach.add")}
          disabled={refused !== undefined}
          onClick={() => pickRef.current?.click()}
        >
          <Plus className="size-4.5" strokeWidth={1.5} aria-hidden="true" />
        </Button>
        <input
          ref={pickRef}
          type="file"
          multiple={true}
          hidden={true}
          onChange={(event) => {
            add(named(event.target.files));
            // The same file may be picked again after it was removed.
            event.target.value = "";
          }}
        />
        {children}
        {end}
        {over ? (
          <p
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 grid place-items-center rounded-card border border-primary bg-card font-medium text-control text-link"
          >
            {t("attach.drop")}
          </p>
        ) : null}
      </div>
      {/* Always there, so a screen reader hears what comes into it. */}
      <output
        data-slot="attach-note"
        className="px-1 text-caption text-destructive empty:absolute"
      >
        {note}
      </output>
      <Heard files={now.files} />
    </>
  );
}

/** A form's own field for a message that files go with. */
export function AttachTextarea({
  attaching,
  ...field
}: ComponentProps<typeof Textarea> & {
  readonly attaching: Attaching;
}): JSX.Element {
  return (
    <AttachBox
      attaching={attaching}
      refused={field.readOnly ? {} : undefined}
      // As a field is drawn (`FIELD_CLASS`), around the files, the text and,
      // under it, the button: the text starts at the field's own edge.
      className="flex min-w-0 items-end gap-1 [&>button]:order-1 rounded-control border border-transparent bg-card p-1 shadow-control outline-focus-ring outline-offset-2 has-[textarea:focus-visible]:outline-2 has-[textarea[aria-invalid=true]]:border-destructive"
    >
      <Textarea
        {...field}
        className={cn(
          "basis-full border-0 bg-transparent px-2 py-1 shadow-none focus-visible:outline-0",
          field.className,
        )}
      />
    </AttachBox>
  );
}

const failureWords = (
  t: ReturnType<typeof useBlockText>["t"],
  reason: AttachFailure,
) => t(`attach.failed.${reason}`, { max: TURN_FILE_MAX_BYTES / (1024 * 1024) });

/** Tells a screen reader how each upload ended; the cards show it. */
function Heard({ files }: { readonly files: readonly AttachedFile[] }) {
  const { t } = useBlockText();
  const [before, setBefore] = useState(files);
  const [heard, setHeard] = useState("");
  if (before !== files) {
    setBefore(files);
    const ended = files.filter(
      ({ key, state }) =>
        state.kind !== "uploading" &&
        before.find((file) => file.key === key)?.state.kind !== state.kind,
    );
    if (ended.length > 0)
      setHeard(
        ended
          .map(({ name, state }) =>
            state.kind === "failed"
              ? t("attach.notReady", {
                  name,
                  reason: failureWords(t, state.reason),
                })
              : t("attach.ready", { name }),
          )
          .join(" "),
      );
  }
  // A field gives its hidden child the width of its words: long file names.
  return <output className="sr-only w-px!">{heard}</output>;
}

/** With many files the list scrolls: one just added may say it cannot go. */
const showCard = (card: HTMLLIElement | null) =>
  card?.scrollIntoView({ block: "nearest" });

function AttachedCard({
  file: { name, bytes, image, state },
  onRemove,
  onRetry,
}: {
  readonly file: AttachedFile;
  readonly onRemove: () => void;
  readonly onRetry: () => void;
}) {
  const { t, locale } = useBlockText();
  const percent =
    state.kind === "uploading" ? Math.floor(state.part * 100) : undefined;
  const retries = state.kind === "failed" && state.reason === "failed";
  return (
    <FileCard
      ref={showCard}
      name={name}
      image={image}
      failed={state.kind === "failed"}
      percent={percent}
      detail={
        state.kind === "failed"
          ? failureWords(t, state.reason)
          : percent === undefined
            ? formatBytes(bytes, LOCALE_TAG[locale])
            : t("attach.uploading", { percent })
      }
      className={cn("max-md:w-full", retries && "w-79")}
      actions={
        <>
          {retries ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t("attach.retryNamed", { name })}
              onClick={onRetry}
            >
              {t("attach.retry")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="flex-none"
            aria-label={t("attach.remove", { name })}
            onClick={onRemove}
          >
            <X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </>
      }
    />
  );
}

/** A file the session keeps, with its download, or why that was refused. */
function KeptFileCard({
  sessionId,
  id,
  name,
  detail,
  ...card
}: Omit<ComponentProps<typeof FileCard>, "id" | "failed" | "actions"> & {
  readonly sessionId: string | undefined;
  readonly id: string;
}) {
  const { t } = useBlockText();
  const { link, refusal } = useFileDownload(sessionId, { id }, name);
  const label = t("attach.download", { name });
  return (
    <FileCard
      {...card}
      name={name}
      detail={detail}
      actions={
        sessionId === undefined ? null : (
          <>
            <Button
              asChild
              variant="ghost"
              size="icon"
              className={cn(TOUCH_CLASS, "flex-none")}
            >
              <Link {...link} aria-label={label} title={label}>
                <Download
                  className="size-4.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </Link>
            </Button>
            {refusal}
          </>
        )
      }
    />
  );
}

/**
 * The files that went with a message, downloaded from the session that has
 * them; one still in a DM alone only shows them.
 */
export function MessageFileCards({
  files,
  sessionId,
  own = false,
}: {
  readonly files:
    | readonly {
        readonly id: string;
        readonly name: string;
        readonly bytes: number;
      }[]
    | undefined;
  readonly sessionId?: string | undefined;
  /** The reader's own message, which stands at the right. */
  readonly own?: boolean;
}): JSX.Element | null {
  const { t, locale } = useBlockText();
  if (files === undefined || files.length === 0) return null;
  return (
    <FileCards
      aria-label={t("attach.list")}
      className={own ? "justify-end" : undefined}
    >
      {files.map(({ id, name, bytes }) => (
        <KeptFileCard
          key={id}
          sessionId={sessionId}
          id={id}
          name={name}
          // As wide as a phone's message may be: a name in wide letters is
          // told by its start as well as its end.
          className="max-md:w-80"
          detail={formatBytes(bytes, LOCALE_TAG[locale])}
        />
      ))}
    </FileCards>
  );
}

const HANDED_WORDS = {
  preparing: "attach.preparing",
  too_large: "attach.keptTooLarge",
  missing: "attach.missing",
} as const satisfies Record<Exclude<HandedFileState, "ready">, string>;

/** What the agent handed over with an answer, to download under it. */
export function HandedFileCards({
  files,
  sessionId,
}: {
  readonly files: readonly {
    readonly id: string;
    readonly path: string;
    readonly held?: "secret" | "unchecked" | undefined;
    readonly bytes: number | null;
    readonly state: HandedFileState;
  }[];
  readonly sessionId: string | undefined;
}): JSX.Element {
  const { t, locale } = useBlockText();
  return (
    <FileCards aria-label={t("attach.made")}>
      {files.map(({ id, path, held, bytes, state: sent }) => {
        const name = path.slice(path.lastIndexOf("/") + 1);
        // A newer server may send a state this build does not know.
        const state = HANDED_FILE_STATE_VALUES.includes(sent)
          ? sent
          : "preparing";
        const card = { name, title: path, className: "w-80 max-md:w-full" };
        if (held !== undefined)
          return (
            <FileCard
              key={id}
              {...card}
              failed
              detail={<HeldFileName held={held} />}
            />
          );
        return state === "ready" ? (
          <KeptFileCard
            key={id}
            {...card}
            sessionId={sessionId}
            id={id}
            detail={
              bytes === null ? null : formatBytes(bytes, LOCALE_TAG[locale])
            }
          />
        ) : (
          <FileCard
            key={id}
            {...card}
            failed={state !== "preparing"}
            detail={t(HANDED_WORDS[state])}
          />
        );
      })}
    </FileCards>
  );
}
