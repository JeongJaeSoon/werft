import { useMutation, useQuery } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  Button,
  cn,
  RefusalNote,
  RelativeTime,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId } from "react";
import { useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonCode, reasonRefusal } from "../../components/refusal.ts";
import { type DiffLine, diffLines } from "../../components/revision-diff.tsx";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  type MemoryFile,
  memoryChangeQuery,
  nameOf,
  useReadAgain,
} from "./memory-files-data.ts";
import { shownBody, withoutFrontMatter } from "./memory-text.ts";
import { MemoryWindow } from "./memory-window.tsx";

/** A change of the file, as its line in the list of changes says it. */
export type OpenedChange = {
  readonly revision: number;
  readonly at: string;
  readonly text: string;
};

/** What a change made of the file, with a way back to before it. */
export function MemoryChangeWindow({
  agentId,
  file,
  change,
  onClose,
  onDone,
}: {
  readonly agentId: string;
  readonly file: MemoryFile;
  readonly change: OpenedChange;
  readonly onClose: () => void;
  readonly onDone: (text: string) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const readAgain = useReadAgain(agentId);
  const read = useQuery(
    memoryChangeQuery(client, agentId, file, change.revision),
  );
  const revert = useMutation<unknown, ApiError, number>({
    mutationFn: (revision) =>
      unwrap(
        client.POST(
          "/v1/agents/{id}/memory/files/{document_id}/changes/{revision}/revert",
          {
            params: {
              path: {
                id: agentId,
                document_id: file.document_id,
                revision: change.revision,
              },
            },
            body: { revision },
          },
        ),
      ),
    onSuccess: async () => {
      await readAgain();
      onDone(t("agent.memory.change.done", { name: nameOf(file) }));
      onClose();
    },
    // The text as it is now takes the place of the one that was shown.
    onError: (error) =>
      reasonCode(error) === "file_changed" ? readAgain() : undefined,
  });
  const texts = read.data;
  const now = texts === undefined ? "" : (texts.current ?? texts.after);
  return (
    <MemoryWindow
      title={t("agent.memory.change.title")}
      closable={!revert.isPending}
      sheetCloses
      onClose={onClose}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex min-w-0 flex-col">
          <Text as="p" className="font-medium text-control wrap-anywhere">
            {nameOf(file)}
          </Text>
          <Text variant="meta" className="wrap-anywhere">
            {change.text}
            {" · "}
            <RelativeTime value={change.at} locale={locale} />
          </Text>
        </div>
        {texts === undefined ? (
          read.error ? (
            <LoadFailure
              error={read.error}
              onRetry={() => void read.refetch()}
            />
          ) : (
            <Skeleton lines={4} label={t("agent.memory.change.loading")} />
          )
        ) : (
          <>
            {texts.current === null ? (
              <Lines
                label={t("agent.memory.change.title")}
                before={texts.before}
                after={texts.after}
              />
            ) : (
              <>
                <Part title={t("agent.memory.change.then")}>
                  {(label) => (
                    <Lines
                      labelledBy={label}
                      before={texts.before}
                      after={texts.after}
                    />
                  )}
                </Part>
                {texts.before === now ? null : (
                  <Part title={t("agent.memory.change.now")}>
                    {(label) => (
                      <Lines
                        labelledBy={label}
                        before={now}
                        after={texts.before}
                      />
                    )}
                  </Part>
                )}
              </>
            )}
            {revert.error === null ? null : reasonCode(revert.error) ===
              "file_changed" ? (
              <Alert variant="amber" role="alert">
                {t("agent.memory.change.changed")}
              </Alert>
            ) : (
              <RefusalNote>
                {reasonRefusal(
                  t,
                  revert.error,
                  { folder_size: "agent.memory.files.refused.folder_size" },
                  "agent.manage",
                  role,
                )}
              </RefusalNote>
            )}
            {texts.before_has_secret ? (
              <Text variant="sub">{t("agent.memory.change.secret")}</Text>
            ) : texts.before === now ? (
              <Text variant="sub">{t("agent.memory.change.same")}</Text>
            ) : (
              <Button
                type="button"
                variant="outline"
                className="w-fit max-md:w-full"
                disabled={revert.isPending || read.isFetching}
                onClick={() => revert.mutate(texts.revision)}
              >
                {t("agent.memory.change.back")}
              </Button>
            )}
          </>
        )}
      </div>
    </MemoryWindow>
  );
}

function Part({
  title,
  children,
}: {
  readonly title: string;
  readonly children: (labelId: string) => ReactNode;
}) {
  const id = useId();
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 id={id} className="m-0 font-medium text-control leading-5">
        {title}
      </h3>
      {children(id)}
    </section>
  );
}

/** A file's text with its name and description named, not as it is stored. */
function plain(t: Translate, text: string): string {
  const body = withoutFrontMatter(text);
  const head = text
    .slice(0, text.length - body.length)
    .split(/\r?\n/)
    .filter((line) => line !== "---")
    .map((line) =>
      line
        .replace(/^name:/, `${t("agent.memory.change.name")}:`)
        .replace(/^description:/, `${t("agent.memory.change.about")}:`),
    );
  // Without blank lines, what was changed one after another stands together.
  const lines = [...head, ...body.split("\n")];
  return shownBody(lines.filter((line) => line.trim() !== "").join("\n"));
}

/** Unchanged lines kept on either side of a change. */
const AROUND = 2;

type Row = DiffLine | { readonly kind: "left_out"; readonly count: number };

/** The lines but those far from any change, which are only counted. */
function rowsOf(lines: readonly DiffLine[]): Row[] {
  const rows: Row[] = [];
  let left = 0;
  for (const [at, line] of lines.entries()) {
    const near = lines
      .slice(Math.max(0, at - AROUND), at + AROUND + 1)
      .some(({ kind }) => kind !== "same");
    if (!near) left += 1;
    if (left > 0 && (near || at === lines.length - 1)) {
      rows.push({ kind: "left_out", count: left });
      left = 0;
    }
    if (near) rows.push(line);
  }
  return rows;
}

const MARK = { same: "", added: "+", removed: "−" } as const;

function Lines({
  label,
  labelledBy,
  before,
  after,
}: {
  readonly label?: string;
  readonly labelledBy?: string;
  readonly before: string;
  readonly after: string;
}) {
  const { t } = useI18n();
  const rows = rowsOf(diffLines(plain(t, before), plain(t, after)));
  return (
    <ul
      aria-label={label}
      aria-labelledby={labelledBy}
      className="m-0 flex list-none flex-col overflow-hidden rounded-card border p-0 text-control leading-5"
    >
      {rows.map((row, at) => (
        <li
          // Lines repeat, and a text once read is not reordered.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={at}
          data-kind={row.kind}
          className={cn(
            "flex min-w-0 gap-2 px-3 py-2",
            row.kind === "added" && "bg-(--werft-tone-progress-bg)",
            row.kind === "removed" && "bg-(--werft-tone-danger-bg)",
            (row.kind === "same" || row.kind === "left_out") &&
              "text-muted-foreground",
          )}
        >
          {row.kind === "left_out" ? (
            <span className="pl-5">
              {t("agent.memory.change.leftOut", { count: row.count })}
            </span>
          ) : (
            <>
              <span aria-hidden="true" className="w-3 shrink-0 text-center">
                {MARK[row.kind]}
              </span>
              <span
                dir="auto"
                className="min-w-0 whitespace-pre-wrap wrap-anywhere"
              >
                {row.kind === "same" ? null : (
                  <span className="sr-only">
                    {t(row.kind === "added" ? "diff.added" : "diff.removed")}
                  </span>
                )}
                {row.text}
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
