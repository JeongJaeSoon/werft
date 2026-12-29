// Reads each linked Slack team's people now and then, a page a pass, to learn
// which accounts Slack turned off: Slack does not promise an event for it. Only
// an account a page names is told on. One missing from the list, a list that
// cannot be read and an app that is gone say nothing about anybody.
import {
  createPostgresAccessEnds,
  type Database,
  type LinkedSlackTeam,
  linkedSlackTeams,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { AccessEnds } from "@werft-ai/platform";
import {
  agentSlackBotToken,
  type SlackPeopleDirectoryApi,
  SlackRateLimitedError,
} from "../wiring/chat-slack.ts";
import type { SecretStoreSource } from "../wiring/slack-api.ts";

/** From one read of a team to its next: with a long read, within the hour. */
export const PEOPLE_READ_EVERY_MS = 30 * 60_000;
/** Under Slack's 20 `users.list` calls a minute, beside the guest check's. */
export const PEOPLE_PAGE_SPACING_MS = 6_000;
/** How soon a list of teams is read again, and a team that failed is asked. */
export const PEOPLE_READ_PAUSE_MS = 60_000;

/** What a process keeps between passes. */
export type PeopleReadState = {
  nextAt: number;
  /** When each team is due, by workspace and team. */
  due: Map<string, number>;
  reading: {
    team: LinkedSlackTeam;
    began: number;
    /** The apps not refused yet; the first is the one asked. */
    agentIds: string[];
    cursors: string[];
    /** Somebody of a page was not settled: the list is read again soon. */
    unsettled: boolean;
  } | null;
};

export const peopleReadState = (): PeopleReadState => ({
  nextAt: 0,
  due: new Map(),
  reading: null,
});

const shared = peopleReadState();

type SlackSide = {
  slack: SlackPeopleDirectoryApi;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<StructuredLogger, "warn">;
};

export const slackDeactivatedAccountStep = ({
  db,
  appStore,
  secrets,
  slack,
  logger,
}: Omit<SlackSide, "botToken"> & {
  db: Database;
  appStore: Parameters<typeof agentSlackBotToken>[0]["apps"];
  secrets: SecretStoreSource;
}) =>
  slackDeactivatedAccounts({
    slack,
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: appStore, secrets: secrets() },
        workspaceId,
        agentId,
      ),
    logger,
    teams: () => linkedSlackTeams(db),
    accountsSeen: createPostgresAccessEnds(db).slackAccountsSeen,
  });

/** One pass's step. One that fails is logged and leaves the pass its others. */
export async function slackDeactivatedAccounts(
  deps: SlackSide & {
    teams(): Promise<LinkedSlackTeam[]>;
    accountsSeen: AccessEnds["slackAccountsSeen"];
    state?: PeopleReadState;
    now?: () => number;
  },
): Promise<void> {
  const state = deps.state ?? shared;
  const at = (deps.now ?? Date.now)();
  if (at < state.nextAt) return;
  state.nextAt = at + PEOPLE_READ_PAUSE_MS;
  const failed = (error: unknown) =>
    deps.logger.warn("Slack accounts could not be checked", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  const keyOf = ({ workspaceId, teamId }: LinkedSlackTeam) =>
    `${workspaceId}/${teamId}`;
  try {
    if (state.reading === null) {
      const teams = await deps.teams();
      const keys = new Set(teams.map(keyOf));
      for (const key of state.due.keys()) {
        if (!keys.has(key)) state.due.delete(key);
      }
      const dueAt = (team: LinkedSlackTeam) => state.due.get(keyOf(team)) ?? 0;
      const [team] = teams
        .filter((one) => dueAt(one) <= at)
        .sort((a, b) => dueAt(a) - dueAt(b));
      if (team === undefined) return;
      state.reading = {
        team,
        began: at,
        agentIds: [...team.agentIds],
        cursors: [],
        unsettled: false,
      };
    }
    const { reading } = state;
    const { team, agentIds, cursors } = reading;
    const over = (due: number) => {
      state.due.set(keyOf(team), due);
      state.reading = null;
    };
    const [agentId] = agentIds;
    if (agentId === undefined) return over(at + PEOPLE_READ_PAUSE_MS);
    try {
      const token = await deps.botToken(team.workspaceId, agentId);
      if (token === null) {
        agentIds.shift();
        state.nextAt = at;
        return;
      }
      const page = await deps.slack.listPeople(token, cursors.at(-1) ?? null);
      await deps
        .accountsSeen({
          workspaceId: team.workspaceId,
          teamId: team.teamId,
          at: new Date(at),
          accounts: page.people.flatMap(({ id, deleted }) =>
            deleted === undefined
              ? []
              : [{ slackUserId: id, deactivated: deleted }],
          ),
        })
        // One person's failure keeps nobody on the pages after from being told.
        .catch((error: unknown) => {
          reading.unsettled = true;
          failed(error);
        });
      state.nextAt = at + PEOPLE_PAGE_SPACING_MS;
      // A cursor given twice would go round for ever.
      if (page.nextCursor === null || cursors.includes(page.nextCursor)) {
        return over(
          reading.unsettled
            ? at + PEOPLE_READ_PAUSE_MS
            : reading.began + PEOPLE_READ_EVERY_MS,
        );
      }
      cursors.push(page.nextCursor);
    } catch (error) {
      if (error instanceof SlackRateLimitedError) {
        state.nextAt = at + error.retryAfterSeconds * 1000;
        return;
      }
      // Another agent's app may still be let in; it reads from the start.
      agentIds.shift();
      cursors.length = 0;
      throw error;
    }
  } catch (error) {
    failed(error);
  }
}
