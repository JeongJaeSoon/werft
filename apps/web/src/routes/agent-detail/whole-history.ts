import { useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  AgentDetail,
  ListAgentSettingsHistoryResponse,
  ListAgentVersionsResponse,
} from "@werft-ai/contracts";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";

const LIMIT = 100;

/** Every page from `cursor` on. */
async function olderPages<Page extends { next_cursor: string | null }>(
  cursor: string | null | undefined,
  read: (query: { cursor: string; limit: number }) => Promise<Page>,
): Promise<Page[]> {
  const pages: Page[] = [];
  for (let next = cursor; next; next = pages.at(-1)?.next_cursor) {
    pages.push(await read({ cursor: next, limit: LIMIT }));
  }
  return pages;
}

async function readOlder(client: ApiClient, detail: AgentDetail) {
  const path = { id: detail.agent.id };
  const [versions, settings] = await Promise.all([
    olderPages(
      detail.versions_next_cursor,
      (query) =>
        unwrap(
          client.GET("/v1/agents/{id}/versions", { params: { path, query } }),
        ) as Promise<ListAgentVersionsResponse>,
    ),
    olderPages(
      detail.settings_history_next_cursor,
      (query) =>
        unwrap(
          client.GET("/v1/agents/{id}/settings-history", {
            params: { path, query },
          }),
        ) as Promise<ListAgentSettingsHistoryResponse>,
    ),
  ]);
  return { versions, settings };
}

/** Older rows first, each once: the answer may hold an older one in use. */
function joined<Row extends { readonly id: string }>(
  older: readonly Row[],
  held: readonly Row[],
): Row[] {
  const known = new Set(older.map((row) => row.id));
  return [...older, ...held.filter((row) => !known.has(row.id))];
}

/**
 * The agent with every version and settings ever saved for it. Its own answer
 * holds the newest page; while `shown`, the older pages are read too. Until
 * they are, `detail` is what the answer held and `whole` is false.
 */
export function useWholeHistory(detail: AgentDetail, shown: boolean) {
  const { client } = useWerft();
  const cursors = [
    detail.versions_next_cursor ?? null,
    detail.settings_history_next_cursor ?? null,
  ];
  const more = cursors.some((cursor) => cursor !== null);
  const older = useQuery({
    queryKey: [
      ...queryKeysOf(client).agent(detail.agent.id),
      "older-history",
      ...cursors,
    ],
    queryFn: () => readOlder(client, detail),
    enabled: shown && more,
    // Older rows change with the agent alone, and its changes invalidate this.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  if (!more) return { detail, whole: true, older };
  if (!older.data) return { detail, whole: false, older };
  const { versions, settings } = older.data;
  return {
    detail: {
      ...detail,
      versions: joined(
        versions.flatMap((page) => page.items).reverse(),
        detail.versions,
      ),
      settings_history: joined(
        settings.flatMap((page) => page.items).reverse(),
        detail.settings_history,
      ),
      unreadable_settings: joined(
        settings.flatMap((page) => page.unreadable_settings).reverse(),
        detail.unreadable_settings,
      ),
      people: [
        ...(detail.people ?? []),
        ...settings.flatMap((page) => page.people ?? []),
      ],
    } satisfies AgentDetail,
    whole: true,
    older,
  };
}
