import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  ListPackageAlertsResponse,
  ListPackageBlocksQuery,
  ListPackageBlocksResponse,
  ListPackageInstallsResponse,
  ListRepositoryUpdatesQuery,
  ListRepositoryUpdatesResponse,
  PackageBlockQuery,
  PackageBlockResponse,
  PackageInstallQuery,
  PackageInstallResponse,
  RepositoryUpdateResponse,
} from "@werft-ai/contracts/package-security";
import { scopedKey } from "../api/queries.ts";
import { LIST_READ } from "../components/list-pages.tsx";

export type RepositoryUpdate = ListRepositoryUpdatesResponse["items"][number];
export type PackageBlock = ListPackageBlocksResponse["items"][number];
export type PackageInstall = ListPackageInstallsResponse["items"][number];
export type PackageAlert = ListPackageAlertsResponse["items"][number];
export type PackageSessions = Pick<
  PackageInstallResponse,
  "sessions" | "session_count" | "hidden_session_count"
>;
export type UpdatesFilter = ListRepositoryUpdatesQuery["filter"];
export type BlocksFilter = ListPackageBlocksQuery["filter"];

/** Matches everything the package security screen reads. */
export const packageSecurityKey = (client: ApiClient) =>
  scopedKey(client, "package-security");
const keyOf = (client: ApiClient, ...rest: readonly unknown[]) => [
  ...packageSecurityKey(client),
  ...rest,
];

const paged = {
  initialPageParam: null as string | null,
  getNextPageParam: (page: { readonly next_cursor: string | null }) =>
    page.next_cursor,
  retry: false,
} as const;
const pageOf = (cursor: string | null) => ({
  limit: LIST_READ,
  ...(cursor ? { cursor } : {}),
});

/** How often a list is read again while an agent works on one of its rows. */
const WORKING_REFETCH_MS = 15_000;
/** And while the Dependabot alerts that opening it asked for are read. */
const READING_REFETCH_MS = 5_000;

export const updatePagesQuery = (client: ApiClient, filter: UpdatesFilter) =>
  infiniteQueryOptions({
    ...paged,
    queryKey: keyOf(client, "updates", filter ?? "all"),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/workspace/package-security/updates", {
          params: {
            query: { ...pageOf(pageParam), ...(filter ? { filter } : {}) },
          },
        }),
      ) as Promise<ListRepositoryUpdatesResponse>,
    refetchInterval: ({ state: { data } }) => {
      if (data?.pages[0]?.dependabot.reading) return READING_REFETCH_MS;
      return data?.pages.some((page) =>
        page.items.some((row) => row.state === "in_progress"),
      )
        ? WORKING_REFETCH_MS
        : false;
    },
  });

export const updateQuery = (client: ApiClient, repositoryId: string) =>
  queryOptions({
    queryKey: keyOf(client, "update", repositoryId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/package-security/update", {
          params: { query: { repository_id: repositoryId } },
        }),
      ) as Promise<RepositoryUpdateResponse>,
    retry: false,
  });

export const blockPagesQuery = (client: ApiClient, filter: BlocksFilter) =>
  infiniteQueryOptions({
    ...paged,
    queryKey: keyOf(client, "blocks", filter ?? "all"),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/workspace/package-security/blocks", {
          params: {
            query: { ...pageOf(pageParam), ...(filter ? { filter } : {}) },
          },
        }),
      ) as Promise<ListPackageBlocksResponse>,
  });

/** What names a version in an address: the lists say its registry as any text. */
const versionOf = (row: {
  readonly registry: string;
  readonly name: string;
  readonly version: string;
}) => ({
  registry: row.registry as PackageInstallQuery["registry"],
  name: row.name,
  version: row.version,
});
export const refusedVersionOf = (row: PackageBlock): PackageBlockQuery => ({
  ...versionOf(row),
  reason: row.reason,
});

export const blockQuery = (client: ApiClient, row: PackageBlock) => {
  const query = refusedVersionOf(row);
  return queryOptions({
    queryKey: keyOf(client, "block", query),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/package-security/block", {
          params: { query },
        }),
      ) as Promise<PackageBlockResponse>,
    retry: false,
  });
};

export const installPagesQuery = (client: ApiClient, q: string | undefined) =>
  infiniteQueryOptions({
    ...paged,
    queryKey: keyOf(client, "installs", q ?? ""),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/workspace/package-security/installs", {
          params: { query: { ...pageOf(pageParam), ...(q ? { q } : {}) } },
        }),
      ) as Promise<ListPackageInstallsResponse>,
  });

export const installQuery = (client: ApiClient, row: PackageInstall) => {
  const query = versionOf(row);
  return queryOptions({
    queryKey: keyOf(client, "install", query),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/package-security/install", {
          params: { query },
        }),
      ) as Promise<PackageInstallResponse>,
    retry: false,
  });
};

export const packageAlertsQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: keyOf(client, "alerts"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/package-security/alerts"),
      ) as Promise<ListPackageAlertsResponse>,
    retry: false,
  });
