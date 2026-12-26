import type { Caller } from "./policy.ts";

/**
 * Of `channelIds`, those whose name the caller may be told now: a public
 * channel's, and a private one's while they are in it. One whose kind or
 * members cannot be confirmed is left out.
 */
export type ChannelNameGate = (
  caller: Caller,
  agentId: string,
  channelIds: readonly string[],
) => Promise<ReadonlySet<string>>;

type KeptChannel = { readonly id: string; readonly name: string | null };

/** A kept name as the caller is told it; `is_private` when it is withheld. */
export type ToldChannelName =
  | { name: string | null }
  | { name: null; is_private: true };

/**
 * How to tell the caller of `channels`, whose names were kept when each was
 * read: judged as they are now, whatever they were then.
 */
export async function channelNamesFor(
  gate: ChannelNameGate,
  caller: Caller,
  agentId: string,
  channels: readonly KeptChannel[],
): Promise<(channel: KeptChannel) => ToldChannelName> {
  const named = new Set(
    channels.flatMap(({ id, name }) => (name === null ? [] : [id])),
  );
  const told =
    named.size === 0
      ? new Set<string>()
      : await gate(caller, agentId, [...named]);
  return ({ id, name }) =>
    name === null || told.has(id) ? { name } : { name: null, is_private: true };
}
