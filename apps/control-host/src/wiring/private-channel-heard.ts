// What a role sends its Slack calls through: when an answer says a channel is
// private, whoever asked and for whatever, the channel's record is private
// before the asker goes on, moved as Slack's own event of it would move it.
import { createHash, randomUUID } from "node:crypto";
import {
  createPostgresChannelMemberStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
  type Database,
  insideChannelMove,
  publicChannelPlaces,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { ChannelSessionPlace, SecretBox } from "@werft-ai/platform";
import { z } from "zod";
import {
  type ChannelKindAnswer,
  followChannelKind,
  slackChannelKindOf,
} from "./channel-kind-sweep.ts";
import { createSlackBotApi, createSlackSystemAppApi } from "./chat-slack.ts";
import { slackApiOptions } from "./slack-api.ts";

/** How long an asker waits for the record; the move goes on past it. */
export const PRIVATE_CHANNEL_WAIT_MS = 3_000;

const channel = z.object({
  id: z.string().optional(),
  is_private: z.boolean().optional(),
  is_mpim: z.boolean().optional(),
});
type Asked = "conversations.info" | "conversations.list";
const answers: Record<Asked, z.ZodType<z.infer<typeof channel>[]>> = {
  "conversations.info": z
    .object({ ok: z.literal(true), channel })
    .transform((answer) => [answer.channel]),
  "conversations.list": z
    .object({ ok: z.literal(true), channels: z.array(channel) })
    .transform((answer) => answer.channels),
};

/** The channels the answer says are private; a flag it leaves out says nothing. */
function privateIn(
  method: Asked,
  asked: RequestInit["body"],
  text: string,
): string[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return [];
  }
  const said = answers[method].safeParse(body);
  if (!said.success) return [];
  // The id asked about is the one the record has.
  const askedId =
    method === "conversations.info" && typeof asked === "string"
      ? new URLSearchParams(asked).get("channel")
      : null;
  return said.data.flatMap(({ id, is_private, is_mpim }) => {
    const channelId = askedId ?? id;
    return channelId && (is_private === true || is_mpim === true)
      ? [channelId]
      : [];
  });
}

export function hearingPrivateChannels(deps: {
  db: Database;
  secretKey: SecretBox;
  apiUrl: string;
  fetch?: typeof fetch;
  logger: Pick<StructuredLogger, "info" | "warn">;
  kindOf?: (place: ChannelSessionPlace) => Promise<ChannelKindAnswer>;
  waitMs?: number;
}): { apiUrl: string; fetch: typeof fetch } {
  const { db, logger } = deps;
  const send = deps.fetch ?? fetch;
  const bindings = createPostgresSurfaceBindingStore(db);
  const members = createPostgresChannelMemberStore(db);
  const ownKindOf =
    deps.kindOf ??
    slackChannelKindOf({
      apps: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: createPostgresSecretStore(db, deps.secretKey),
      api: createSlackBotApi(slackApiOptions(deps)),
    });
  // One move of a place at a time: the others that heard the same wait for it.
  const moves = new Map<string, Promise<void>>();
  // A bot token is of one Slack team for good.
  const teams = new Map<string, string>();
  const accounts = createSlackSystemAppApi({
    apiUrl: deps.apiUrl,
    fetch: send,
  });

  /** The Slack team whose bot asked; null when Slack does not say. */
  async function teamAsking(init: RequestInit | undefined) {
    const token = new Headers(init?.headers)
      .get("authorization")
      ?.replace(/^Bearer /, "");
    if (!token) return null;
    const key = createHash("sha256").update(token).digest("base64url");
    const known = teams.get(key);
    if (known !== undefined) return known;
    try {
      const { teamId } = await accounts.botAccount(token);
      teams.set(key, teamId);
      return teamId;
    } catch (error) {
      logger.warn("The Slack team a channel was asked for is not known", {
        event: "slack.channel_answered_private_team_unknown",
        error_name: error instanceof Error ? error.name : typeof error,
      });
      return null;
    }
  }

  // True when a session linked while the move ran was left out of it.
  async function move(
    place: ChannelSessionPlace,
    sameTeam: boolean,
  ): Promise<boolean> {
    const { changed } = await followChannelKind(bindings, place, {
      // Asked again with the place's own app, and nothing is widened here.
      // Where that app says neither, the answer heard is of this channel only
      // in its own Slack team: an id may name another channel in another.
      kindOf: async (at) => {
        const own = await ownKindOf(at);
        const kind = "kind" in own ? own.kind : null;
        if (kind === "public_channel") return { unconfirmed: "seen_public" };
        return kind === "private_channel" || sameTeam
          ? { kind: "private_channel" }
          : { unconfirmed: "other_team" };
      },
      ref: { run_id: randomUUID() },
      reason: "slack_answered_private",
      by: "slack_answer",
    });
    if (changed === null) return false;
    // As on Slack's event: who may read the channel is asked again.
    await members.forget(place.installationId, place.channelId);
    logger.info("Slack answered that a channel is private; sessions moved", {
      event: "slack.channel_answered_private",
      agent_id: place.agentId,
      channel_id: place.channelId,
      binding: changed.binding,
      sessions_moved: changed.moves.length,
      sessions_skipped: changed.skipped.length,
    });
    return changed.skipped.some((skip) => skip.reason === "share_changed");
  }

  async function narrow(
    place: ChannelSessionPlace,
    sameTeam: boolean,
  ): Promise<void> {
    try {
      // Its record is private after the first move, so no later answer would
      // come back for a session left out of it.
      if (await move(place, sameTeam)) await move(place, sameTeam);
    } catch (error) {
      logger.warn("A channel Slack answered is private could not be moved", {
        event: "slack.channel_answered_private_failed",
        agent_id: place.agentId,
        channel_id: place.channelId,
        error_name: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  async function heard(
    channelIds: string[],
    init: RequestInit | undefined,
  ): Promise<void> {
    try {
      for (const { onlyTeam, ...place } of await publicChannelPlaces(
        db,
        channelIds,
      )) {
        const sameTeam = onlyTeam || (await teamAsking(init)) === place.teamId;
        const key = `${place.installationId}/${place.agentId}/${place.channelId}/${sameTeam}`;
        const under =
          moves.get(key) ??
          narrow(place, sameTeam).finally(() => moves.delete(key));
        moves.set(key, under);
        await under;
      }
    } catch (error) {
      logger.warn("The records of private channels could not be read", {
        event: "slack.channel_answered_private_failed",
        error_name: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  const hearing = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const response = await send(input, init);
    const url = input instanceof Request ? input.url : String(input);
    const method = url.slice(url.lastIndexOf("/") + 1);
    if (
      (method !== "conversations.info" && method !== "conversations.list") ||
      !response.ok ||
      // The move that asks holds the channel's lock, and writes the answer.
      insideChannelMove()
    ) {
      return response;
    }
    // Read here in full: the request's timeout would cut a body left unread.
    const text = await response.text();
    const channelIds = privateIn(method, init?.body, text);
    if (channelIds.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        heard(channelIds, init),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, deps.waitMs ?? PRIVATE_CHANNEL_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    return new Response(text, {
      status: response.status,
      headers: response.headers,
    });
  };
  return {
    apiUrl: deps.apiUrl,
    fetch: Object.assign(hearing, { preconnect: send.preconnect }),
  };
}
