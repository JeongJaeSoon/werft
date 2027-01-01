import { useQuery } from "@tanstack/react-query";
import { isApiError } from "@werft-ai/client";
import type { AgentListItem } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Heading, Skeleton, Text } from "@werft-ai/ui";
import { FileText } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { useMemoryActions } from "./memory-actions.tsx";
import { MemoryDocument } from "./memory-document.tsx";
import {
  filesIn,
  filesInNone,
  type MemoryFile,
  memoryFilesQuery,
  nameOf,
  unplacedQuery,
  useAskedFile,
} from "./memory-files-data.ts";
import { FoundMark } from "./memory-found.tsx";
import { shownPath } from "./memory-text.ts";

/**
 * The files an agent wrote about the person reading, from their 1:1
 * conversation. The assistant keeps none outside a folder, and is asked for none.
 */
export function useOwnMemory(agentId: string, { assistant = false } = {}) {
  const { client } = useWerft();
  const list = useQuery(memoryFilesQuery(client, agentId, true));
  // Whoever manages the agent is given places, and every file without a
  // folder: whose each is they are not told, so those stay on its page.
  const manages = (list.data?.places.length ?? 0) > 0;
  const none = useQuery(
    unplacedQuery(
      client,
      agentId,
      !assistant && list.data !== undefined && !manages,
    ),
  );
  const folders = (list.data?.folders ?? []).filter(
    ({ kind }) => kind === "person",
  );
  return {
    list,
    none,
    folders,
    files: filesIn(folders),
    unplaced: manages ? [] : filesInNone(none.data?.files ?? []),
    /** An api from before the files were listed answers 404 for the path. */
    absent: isApiError(list.error) && list.error.status === 404,
  };
}

/** One's own memory beside the conversation: the list, or one file in its place. */
export function OwnMemory({
  agent,
  memory,
  onUnsaved,
  leave,
  hint,
}: {
  /** Whose files they are and who reads them, where that is not an agent's. */
  readonly hint?: string;
  readonly agent: Pick<AgentListItem, "id" | "name">;
  readonly memory: ReturnType<typeof useOwnMemory>;
  readonly onUnsaved: (unsaved: boolean) => void;
  readonly leave: (go: () => void) => void;
}) {
  const { t } = useI18n();
  const { list, none, folders, files, unplaced } = memory;
  const [openId, setOpenId] = useState<string | null>(useAskedFile());
  const rowId = useId();
  const actions = useMemoryActions({
    agentId: agent.id,
    teamId: null,
    folders,
  });
  const { focusNotice } = actions;
  const file = [...unplaced, ...files].find(
    (one) => one.document_id === openId,
  );
  const gone = openId !== null && file === undefined && list.isSuccess;
  useEffect(() => {
    if (!gone) return;
    setOpenId(null);
    focusNotice();
  }, [gone, focusNotice]);

  if (list.data === undefined) {
    return list.error ? (
      <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
    ) : (
      <Skeleton lines={3} label={t("agent.memory.files.loading")} />
    );
  }
  const open = (id: string) => {
    actions.hush();
    setOpenId(id);
  };
  return (
    <>
      {actions.notice}
      {file ? (
        <MemoryDocument
          key={file.document_id}
          alone
          agentId={agent.id}
          file={file}
          folders={folders}
          teamId={null}
          onBack={() =>
            leave(() => {
              setOpenId(null);
              requestAnimationFrame(() =>
                document
                  .getElementById(`${rowId}-${file.document_id}`)
                  ?.focus(),
              );
            })
          }
          // One's own has nowhere else to go.
          onMove={
            file.folder === null ? () => actions.ask("move", [file]) : null
          }
          onDelete={() => actions.ask("delete", [file])}
          onUnsaved={onUnsaved}
          onDone={actions.say}
        />
      ) : (
        <>
          <Text variant="sub">
            {hint ?? t("agent.memory.own.hint", { agent: agent.name })}
          </Text>
          {none.error ? (
            <LoadFailure
              error={none.error}
              onRetry={() => void none.refetch()}
            />
          ) : null}
          {unplaced.length > 0 ? (
            <section
              aria-labelledby={`${rowId}-none`}
              className="flex min-w-0 flex-col gap-1"
            >
              <Heading level={2} id={`${rowId}-none`} className="text-control">
                {t("agent.memory.files.unplaced")}
              </Heading>
              <Text variant="sub">{t("agent.memory.own.unplacedWhy")}</Text>
              <Rows files={unplaced} rowId={rowId} onOpen={open} />
            </section>
          ) : null}
          {files.length > 0 ? (
            <Rows files={files} rowId={rowId} onOpen={open} />
          ) : unplaced.length === 0 ? (
            <Text variant="sub">{t("agent.memory.own.none")}</Text>
          ) : null}
        </>
      )}
      {actions.windows}
    </>
  );
}

function Rows({
  files,
  rowId,
  onOpen,
}: {
  readonly files: readonly MemoryFile[];
  readonly rowId: string;
  readonly onOpen: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {files.map((file) => (
        <li key={file.document_id}>
          <button
            type="button"
            id={`${rowId}-${file.document_id}`}
            onClick={() => onOpen(file.document_id)}
            className="flex min-h-11 w-full min-w-0 cursor-pointer items-start gap-2.5 border-0 border-b bg-transparent py-2.5 text-left text-foreground hover:bg-hover"
          >
            <FileText
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.5}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                dir="auto"
                className="font-medium text-control wrap-anywhere"
              >
                {nameOf(file)}
              </span>
              {file.description === null ? null : (
                <Text variant="sub" className="wrap-anywhere">
                  {shownPath(file.description)}
                </Text>
              )}
              <Text
                variant="meta"
                dir="ltr"
                translate="no"
                className="font-mono wrap-anywhere"
              >
                {shownPath(file.path)}
              </Text>
            </span>
            {file.secret_lines.length > 0 ? (
              <FoundMark title={t("agent.memory.found.file")} />
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
