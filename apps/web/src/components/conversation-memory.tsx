import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationMemoryFile,
  ListConversationMemoryResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  formatTableDateTime,
  RowList,
  SettingRow,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";
import {
  DeleteFiles,
  FoldedFile,
} from "../routes/agent-detail/memory-dialogs.tsx";
import { nameOf } from "../routes/agent-detail/memory-files-data.ts";
import { LoadFailure } from "./load-failure.tsx";
import { useNotify } from "./toast.tsx";

/**
 * That the agent's memory stays, and what of it the conversation wrote: the
 * same words and button whatever there is, and for whoever sees it or not.
 */
export function ConversationMemoryRow({
  conversation,
}: {
  /** An id or a link that names it. */
  readonly conversation: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingRow
        danger
        title={t("hiddenConversations.memory")}
        description={t("hiddenConversations.memoryHint")}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen(true)}
          >
            {t("hiddenConversations.memoryOpen")}
          </Button>
        }
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("hiddenConversations.memoryTitle")}</DialogTitle>
            <DialogDescription>
              {t("hiddenConversations.memoryLimits")}
            </DialogDescription>
          </DialogHeader>
          <MemoryFiles conversation={conversation} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.close")}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function MemoryFiles({ conversation }: { readonly conversation: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  const top = useRef<HTMLDivElement>(null);
  const [deleting, setDeleting] = useState<ConversationMemoryFile | null>(null);
  const queryKey = scopedKey(client, "conversation-memory", conversation);
  const read = useQuery<ListConversationMemoryResponse, ApiError>({
    queryKey,
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/conversation-memory", {
          params: { query: { conversation } },
        }),
      ) as Promise<ListConversationMemoryResponse>,
    retry: false,
    staleTime: 0,
  });
  if (read.data === undefined)
    return read.error ? (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    ) : (
      <Skeleton lines={3} label={t("status.loading.title")} />
    );
  const { files } = read.data;
  return (
    <div
      ref={top}
      tabIndex={-1}
      className="flex max-h-[60dvh] min-w-0 flex-col gap-3 overflow-y-auto"
    >
      <Text variant="sub">{t("hiddenConversations.memoryShared")}</Text>
      {files.length === 0 ? (
        <Text role="status">{t("hiddenConversations.memoryNone")}</Text>
      ) : (
        <RowList variant="joined" framed={false}>
          {files.map((file) => (
            <li
              key={`${file.agent.id}/${file.document_id}`}
              className="flex min-w-0 items-start gap-2 pr-(--werft-row-padding-x)"
            >
              <FoldedFile
                agentId={file.agent.id}
                file={{
                  ...file,
                  folder:
                    file.folder_id === null ? null : { id: file.folder_id },
                }}
              >
                <span className="flex min-w-0 flex-col wrap-anywhere">
                  {nameOf(file)}
                  <Text as="span" variant="meta">
                    {`${file.agent.name} · ${formatTableDateTime(file.written_at, locale, { now: Date.now() })}`}
                  </Text>
                </span>
              </FoldedFile>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                aria-label={t("hiddenConversations.memoryDeleteOf", {
                  name: nameOf(file),
                })}
                onClick={() => setDeleting(file)}
              >
                {t("agent.memory.files.delete")}
              </Button>
            </li>
          ))}
        </RowList>
      )}
      {deleting ? (
        <DeleteFiles
          agentId={deleting.agent.id}
          folders={[]}
          files={[
            {
              ...deleting,
              folder: null,
              movable: false,
              firstWrittenAt: deleting.first_written_at,
              writtenAt: deleting.written_at,
            },
          ]}
          note={t("hiddenConversations.memoryShared")}
          onClose={() => setDeleting(null)}
          onDeleted={(answers) => {
            const refused = answers.some((answer) => answer.refused !== null);
            notify(
              refused
                ? t("agent.memory.files.left.changed")
                : t("agent.memory.files.deletedOne", {
                    name: nameOf(deleting),
                  }),
              refused ? { tone: "error" } : undefined,
            );
            setDeleting(null);
            void cache.invalidateQueries({ queryKey });
          }}
          fallbackFocus={() => top.current}
        />
      ) : null}
    </div>
  );
}
