import { useInfiniteQuery } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { memberCandidatesQuery, memberPagesQuery } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";

/** Someone who can be picked; only who reads the member list has their email. */
export interface PickablePerson {
  readonly user_id: string;
  readonly display_name: string | null;
  readonly email?: string | undefined;
}

/**
 * The active people to pick from for a team or an agent, a page at a time.
 * Who reads the member list searches it, by email too; anyone else who may
 * make the choice is offered names only.
 */
export function usePeople(
  to: Parameters<typeof memberCandidatesQuery>[1],
  term: string,
  enabled = true,
) {
  const { client } = useWerft();
  const listsMembers = useHasPermission("member.manage");
  const q = term.trim() || undefined;
  const members = useInfiniteQuery({
    ...memberPagesQuery(client, q),
    enabled: enabled && listsMembers,
  });
  const candidates = useInfiniteQuery({
    ...memberCandidatesQuery(client, to, q),
    enabled: enabled && !listsMembers,
  });
  const read = listsMembers ? members : candidates;
  const people: readonly PickablePerson[] = listsMembers
    ? (members.data?.pages ?? [])
        .flatMap((page) => page.items)
        .filter((member) => member.disabled_at === null)
    : (candidates.data?.pages ?? []).flatMap((page) => page.items);
  return {
    people,
    byEmail: listsMembers,
    error: read.error as ApiError | null,
    isSuccess: read.isSuccess,
    isPending: read.isPending,
    isFetching: read.isFetching,
    hasNextPage: read.hasNextPage,
    fetchNextPage: () => void read.fetchNextPage(),
  };
}
