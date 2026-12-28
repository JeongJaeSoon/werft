import {
  type QueryClient,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ListMemoryUnplacedFilesResponse,
  MemoryUnplacedFileResponse,
  PreviewMemoryUnplacedFilesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../../api/queries.ts";
import { shownPath } from "./memory-text.ts";

export type UnplacedFile = ListMemoryUnplacedFilesResponse["files"][number];

/** What a file is called: its own name, else its path without the ending. */
export const nameOf = (file: UnplacedFile) =>
  shownPath(file.name ?? file.path.replace(/\.md$/, ""));

/** The revision shown is the one a move or a deletion is of. */
export const asShown = ({ document_id, revision }: UnplacedFile) => ({
  document_id,
  revision,
});

export const unplacedQuery = (
  client: ApiClient,
  agentId: string,
  enabled: boolean,
) =>
  queryOptions<ListMemoryUnplacedFilesResponse, ApiError>({
    queryKey: scopedKey(client, "agent-memory-unplaced", agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/unplaced", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<ListMemoryUnplacedFilesResponse>,
    enabled,
    retry: false,
  });

export const unplacedFileQuery = (
  client: ApiClient,
  agentId: string,
  file: UnplacedFile,
  enabled = true,
) =>
  queryOptions<MemoryUnplacedFileResponse, ApiError>({
    queryKey: scopedKey(
      client,
      "agent-memory-unplaced-file",
      agentId,
      file.document_id,
      String(file.revision),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/unplaced/{document_id}", {
          params: { path: { id: agentId, document_id: file.document_id } },
        }),
      ) as Promise<MemoryUnplacedFileResponse>,
    enabled,
    retry: false,
  });

/** Who hears each folder and what runs now: asked again with every opening. */
export const unplacedPreviewQuery = (
  client: ApiClient,
  agentId: string,
  files: readonly UnplacedFile[],
) => {
  const documentIds = files.map((file) => file.document_id);
  return queryOptions<PreviewMemoryUnplacedFilesResponse, ApiError>({
    queryKey: scopedKey(
      client,
      "agent-memory-unplaced-preview",
      agentId,
      documentIds.join(),
    ),
    queryFn: () =>
      unwrap(
        client.POST("/v1/agents/{id}/memory/unplaced/preview", {
          params: { path: { id: agentId } },
          body: { document_ids: documentIds },
        }),
      ) as Promise<PreviewMemoryUnplacedFilesResponse>,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
};

/**
 * Reads the lists again after files were moved, moved back or deleted: what
 * was not kept of a file is told of by where the file is.
 */
export function useReadAgain(agentId: string) {
  const { client } = useWerft();
  const queryClient: QueryClient = useQueryClient();
  return async (gone: readonly UnplacedFile[] = []) => {
    await Promise.all(
      [
        "agent-memory-unplaced",
        "agent-memory-held",
        "agent-memory-refusals",
      ].map((list) =>
        queryClient.invalidateQueries({
          queryKey: scopedKey(client, list, agentId),
        }),
      ),
    );
    // A text read before it was deleted must not stay in this tab's cache.
    // After the list, so a file still open is not asked for again.
    for (const file of gone) {
      queryClient.removeQueries({
        queryKey: unplacedFileQuery(client, agentId, file).queryKey,
      });
    }
  };
}
