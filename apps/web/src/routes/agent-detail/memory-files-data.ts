import {
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ListMemoryFilesResponse,
  ListMemoryUnplacedFilesResponse,
  MemoryFileChangeResponse,
  MemoryFileResponse,
  MemoryUnplacedFileResponse,
  PreviewMemoryFilesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../../api/queries.ts";
import { shownPath } from "./memory-text.ts";

export type Folder = ListMemoryFilesResponse["folders"][number];

/** A file of the agent's memory: in a folder, or waiting for one. */
export type MemoryFile = {
  readonly document_id: string;
  readonly path: string;
  readonly revision: number;
  readonly name: string | null;
  readonly description: string | null;
  /** Null for one that has no folder yet. */
  readonly folder: Folder | null;
  /** False for one that can only be read and deleted. */
  readonly movable: boolean;
  /** Null where it is not known: a file with no folder does not say. */
  readonly firstWrittenAt: string | null;
  readonly writtenAt: string | null;
  /** The numbers of its lines that look like a secret. */
  readonly secret_lines: readonly number[];
};

/** The file an address opens a list of memory at. */
export const useAskedFile = (): string | null =>
  useSearch({
    strict: false,
    // Not a param any route declares, so no route's types hold it.
    select: (search) => {
      const { file } = search as Record<string, unknown>;
      return typeof file === "string" ? file : null;
    },
  });

export const filesIn = (folders: readonly Folder[]): MemoryFile[] =>
  folders.flatMap((folder) =>
    folder.files.map(({ first_written_at, written_at, ...file }) => ({
      ...file,
      folder,
      movable: true,
      firstWrittenAt: first_written_at,
      writtenAt: written_at,
    })),
  );

export const filesInNone = (
  files: ListMemoryUnplacedFilesResponse["files"],
): MemoryFile[] =>
  files.map((file) => ({
    ...file,
    folder: null,
    firstWrittenAt: null,
    writtenAt: null,
  }));

/** What a file is called: its own name, else its path without the ending. */
export const nameOf = (file: Pick<MemoryFile, "name" | "path">) =>
  shownPath(file.name ?? file.path.replace(/\.md$/, ""));

type Named = Pick<MemoryFile, "document_id" | "path" | "name" | "description">;

/**
 * What tells a file from the others of its name among `files`: what it says
 * it is about, or its path when that is no different. Null when none has it.
 */
export function apartBy(file: Named, files: readonly Named[]): string | null {
  const alike = files.filter(
    (one) =>
      one.document_id !== file.document_id && nameOf(one) === nameOf(file),
  );
  if (alike.length === 0) return null;
  const { description } = file;
  return shownPath(
    description === null || alike.some((one) => one.description === description)
      ? file.path
      : description,
  );
}

/** The revision shown is the one a move or a deletion is of. */
export const asShown = ({ document_id, revision }: MemoryFile) => ({
  document_id,
  revision,
});

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const isNew = ({ firstWrittenAt }: MemoryFile, now = Date.now()) =>
  firstWrittenAt !== null && now - Date.parse(firstWrittenAt) < WEEK_MS;

export const memoryFilesQuery = (
  client: ApiClient,
  agentId: string,
  enabled: boolean,
) =>
  queryOptions<ListMemoryFilesResponse, ApiError>({
    queryKey: scopedKey(client, "agent-memory-files", agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/files", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<ListMemoryFilesResponse>,
    enabled,
    retry: false,
  });

/** The files with `q` in their path or text; the texts are the server's to search. */
export const memorySearchQuery = (
  client: ApiClient,
  agentId: string,
  q: string,
) =>
  queryOptions<ListMemoryFilesResponse, ApiError>({
    queryKey: scopedKey(client, "agent-memory-files", agentId, "search", q),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/files", {
          params: { path: { id: agentId }, query: { q } },
        }),
      ) as Promise<ListMemoryFilesResponse>,
    enabled: q !== "",
    retry: false,
    placeholderData: keepPreviousData,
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

/** One file's text; a placed one's with its changes. */
export type MemoryText = {
  readonly body: string;
  /** Of the text read, which may be newer than the list's. */
  readonly revision: number;
  readonly secret_lines: readonly number[];
  readonly changes: MemoryFileResponse["changes"] | null;
};

/** What names a file's text: which file, of which revision, and whether it is in a folder. */
export type MemoryTextOf = Pick<MemoryFile, "document_id" | "revision"> & {
  readonly folder: Pick<Folder, "id"> | null;
};

const textKey = (client: ApiClient, agentId: string, documentId: string) =>
  scopedKey(client, "agent-memory-file", agentId, documentId);

export const memoryTextQuery = (
  client: ApiClient,
  agentId: string,
  file: MemoryTextOf,
) =>
  queryOptions<MemoryText, ApiError>({
    queryKey: [...textKey(client, agentId, file.document_id), file.revision],
    queryFn: async () => {
      const params = {
        path: { id: agentId, document_id: file.document_id },
      };
      if (file.folder === null) {
        const { body, revision, secret_lines } = (await unwrap(
          client.GET("/v1/agents/{id}/memory/unplaced/{document_id}", {
            params,
          }),
        )) as MemoryUnplacedFileResponse;
        return { body, revision, secret_lines, changes: null };
      }
      const { body, revision, secret_lines, changes } = (await unwrap(
        client.GET("/v1/agents/{id}/memory/files/{document_id}", { params }),
      )) as MemoryFileResponse;
      return { body, revision, secret_lines, changes };
    },
    retry: false,
  });

/** What a change made of the file, asked again with every opening. */
export const memoryChangeQuery = (
  client: ApiClient,
  agentId: string,
  file: MemoryFile,
  revision: number,
) =>
  queryOptions<MemoryFileChangeResponse, ApiError>({
    queryKey: [
      ...textKey(client, agentId, file.document_id),
      "change",
      revision,
      file.revision,
    ],
    queryFn: () =>
      unwrap(
        client.GET(
          "/v1/agents/{id}/memory/files/{document_id}/changes/{revision}",
          {
            params: {
              path: { id: agentId, document_id: file.document_id, revision },
            },
          },
        ),
      ) as Promise<MemoryFileChangeResponse>,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

/** Who hears each folder and what runs now: asked again with every opening. */
export const memoryPreviewQuery = (
  client: ApiClient,
  agentId: string,
  files: readonly MemoryFile[],
) => {
  const documentIds = files.map((file) => file.document_id);
  return queryOptions<PreviewMemoryFilesResponse, ApiError>({
    queryKey: scopedKey(
      client,
      "agent-memory-preview",
      agentId,
      documentIds.join(),
    ),
    queryFn: () =>
      unwrap(
        client.POST("/v1/agents/{id}/memory/files/preview", {
          params: { path: { id: agentId } },
          body: { document_ids: documentIds },
        }),
      ) as Promise<PreviewMemoryFilesResponse>,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
};

/**
 * Reads the lists again after files were changed, moved or deleted: what was
 * not kept of a file is told of by where the file is.
 */
export function useReadAgain(agentId: string) {
  const { client } = useWerft();
  const queryClient: QueryClient = useQueryClient();
  return async (
    erased: readonly {
      readonly document_id: string;
      /** The one revision whose text may still be read; none when left out. */
      readonly left?: number;
    }[] = [],
  ) => {
    await Promise.all(
      [
        "agent-memory-files",
        "agent-memory-unplaced",
        "agent-memory-held",
        "agent-memory-refusals",
        "agent-memory-index",
      ].map((list) =>
        queryClient.invalidateQueries({
          queryKey: scopedKey(client, list, agentId),
        }),
      ),
    );
    // A text read before it was deleted must not stay in this tab's cache.
    // After the list, so a file still open is not asked for again.
    for (const { document_id, left } of erased) {
      queryClient.removeQueries({
        queryKey: textKey(client, agentId, document_id),
        predicate: ({ queryKey }) => queryKey.at(-1) !== left,
      });
    }
    await queryClient.invalidateQueries({
      queryKey: scopedKey(client, "agent-memory-file", agentId),
    });
  };
}
