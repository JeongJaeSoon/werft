// The scheduled check of whether channels with sessions are public or private,
// for a change whose Slack event never arrived. A run is spread over passes,
// one channel a pass, by the one replica that took its moment.
import { randomUUID } from "node:crypto";
import {
  channelSessionPlaces,
  claimScheduledMoment,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { ChannelSessionPlace, SecretKey } from "@werft-ai/platform";
import {
  type ChannelKindAnswer,
  followChannelKind,
  slackChannelKindOf,
} from "../wiring/channel-kind-sweep.ts";
import { createSlackBotApi } from "../wiring/chat-slack.ts";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import { slackApiOptions } from "../wiring/slack-api.ts";

const CLAIM_KEY = "slack_channel_kind_check_claim";
/** Under Slack's 50 `conversations.info` calls a minute. */
export const CHANNEL_KIND_CHECK_SPACING_MS = 1_200;
/** Below the shortest interval, so a run ends before the next one is due. */
export const CHANNEL_KIND_CHECK_RUN_LIMIT_MS = 50 * 60_000;

/** Time to the next check: the same moment for every replica, never at once. */
export function untilNextChannelKindCheck(
  now: number,
  utcMinute: number,
  intervalHours: number,
): number {
  const interval = intervalHours * 60 * 60_000;
  return interval - ((now - utcMinute * 60_000) % interval);
}

type Run = {
  id: string;
  startedAt: number;
  queue: ChannelSessionPlace[];
  channels: number;
  sessionsMoved: number;
  bindingsChanged: number;
  unconfirmed: number;
};

/** What a process keeps between passes. */
export type ChannelKindCheckState = {
  /** When the last pass looked: a moment before the first one is not run. */
  seenAt: number | null;
  askedAt: number;
  run: Run | null;
  /** Channels a run out of time left: the next one starts with them. */
  left: ChannelSessionPlace[];
};

export const channelKindCheckState = (): ChannelKindCheckState => ({
  seenAt: null,
  askedAt: 0,
  run: null,
  left: [],
});

const shared = channelKindCheckState();

const placeKey = (place: ChannelSessionPlace) =>
  `${place.installationId}:${place.agentId}:${place.channelId}`;

export function slackChannelKindCheck(deps: {
  db: Database;
  secretKey: SecretKey;
  config: Pick<InstallationConfigSource, "read">;
  apiUrl: string;
  fetch?: typeof fetch;
  logger: Pick<StructuredLogger, "info" | "warn">;
  state?: ChannelKindCheckState;
  now?: () => number;
  kindOf?: (place: ChannelSessionPlace) => Promise<ChannelKindAnswer>;
}) {
  const { db, logger } = deps;
  const state = deps.state ?? shared;
  const now = deps.now ?? Date.now;
  const bindings = createPostgresSurfaceBindingStore(db);
  const kindOf =
    deps.kindOf ??
    slackChannelKindOf({
      apps: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: createPostgresSecretStore(db, deps.secretKey),
      api: createSlackBotApi(slackApiOptions(deps)),
    });

  const finish = (run: Run) => {
    state.run = null;
    state.left = run.queue;
    logger.info("Slack channel kinds checked", {
      event: "slack.channel_kind_check",
      channels: run.channels,
      sessions_moved: run.sessionsMoved,
      bindings_changed: run.bindingsChanged,
      unconfirmed_channels: run.unconfirmed,
      channels_left: run.queue.length,
      run_id: run.id,
    });
  };

  const startIfDue = async () => {
    const at = now();
    const read = await deps.config.read();
    const minute = read.get("slack_channel_kind_check_utc_minute");
    const hours = read.get("slack_channel_kind_check_interval_hours");
    const due =
      at + untilNextChannelKindCheck(at, minute, hours) - hours * 60 * 60_000;
    const seenAt = state.seenAt;
    if (seenAt === null || due <= seenAt) {
      state.seenAt = at;
      return;
    }
    // A run lasts at most the limit, so none starts while one of any replica
    // is under way, also after an admin moves the time.
    const claimed = await claimScheduledMoment(
      db,
      CLAIM_KEY,
      due,
      CHANNEL_KIND_CHECK_RUN_LIMIT_MS,
    );
    // Only now: a claim that failed is tried again by the next pass.
    state.seenAt = at;
    if (!claimed) return;
    if (state.run !== null) finish(state.run);
    const places = await channelSessionPlaces(db);
    const left = new Set(state.left.map(placeKey));
    const run: Run = {
      id: randomUUID(),
      startedAt: at,
      queue: [
        ...places.filter((place) => left.has(placeKey(place))),
        ...places.filter((place) => !left.has(placeKey(place))),
      ],
      channels: places.length,
      sessionsMoved: 0,
      bindingsChanged: 0,
      unconfirmed: 0,
    };
    state.run = run;
    if (places.length === 0) finish(run);
  };

  const checkNext = async (run: Run) => {
    const place = run.queue.shift() as ChannelSessionPlace;
    state.askedAt = now();
    try {
      const { changed, unconfirmed, noInstall } = await followChannelKind(
        bindings,
        place,
        {
          kindOf,
          ref: { run_id: run.id },
          reason: "daily_channel_kind_check",
          by: "scheduled_check",
          // Members are not read here: who loses the sessions is not counted.
          peopleLosing: null,
        },
      );
      // With no install Slack was not asked, whether or not it was narrowed.
      if (unconfirmed !== null || noInstall !== null) run.unconfirmed += 1;
      run.sessionsMoved += changed?.moves.length ?? 0;
      if (changed !== null && changed.binding !== "unchanged") {
        run.bindingsChanged += 1;
      }
    } catch (error) {
      run.unconfirmed += 1;
      logger.warn("Slack channel kind check could not move a channel", {
        agent_id: place.agentId,
        channel_id: place.channelId,
        error_name: error instanceof Error ? error.name : typeof error,
      });
    }
    if (run.queue.length === 0) finish(run);
  };

  return async () => {
    await startIfDue();
    const run = state.run;
    if (run === null) return;
    if (now() - run.startedAt >= CHANNEL_KIND_CHECK_RUN_LIMIT_MS) finish(run);
    else if (now() - state.askedAt >= CHANNEL_KIND_CHECK_SPACING_MS) {
      await checkNext(run);
    }
  };
}

/** Runs the check's step: one that fails is logged and leaves the pass its others. */
export async function slackChannelKindCheckStep(
  run: () => Promise<void>,
  logger: Pick<StructuredLogger, "warn">,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    logger.warn("Slack channel kind check step failed", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  }
}
