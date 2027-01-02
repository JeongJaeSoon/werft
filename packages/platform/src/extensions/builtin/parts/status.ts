import type { AuthorizationRequest } from "@werft-ai/contracts";
import {
  AGENT_WHERE,
  type AgentPlace,
  type AgentWhere,
  agentError,
  agentMenuOf,
  agentWhereOf,
  agentWhoOf,
} from "@werft-ai/contracts/agent-error";
import { CONSOLE_NAMES } from "@werft-ai/contracts/console-menu";
import { z } from "zod";
import type { AuthorizationPolicy } from "../../../access-control/index.ts";
import { maskSecretsIn } from "../../../text-checks.ts";
import { agentMcpToolsShown } from "../../ports/agent-workspace-mcp-store.ts";
import type {
  StatusAddress,
  StatusAsk,
  StatusConnections,
  StatusStopped,
  StatusSwitch,
  WerftStatusStore,
  WordsWriter,
} from "../../ports/status-store.ts";
import { asTold, NETWORK_CODE, UNREACHED_CODES } from "../named-address.ts";
import {
  errorResult,
  type WerftMcpTool,
  type WerftMcpToolResult,
  werftTool,
} from "../part.ts";
import {
  addressReaderOf,
  personHolds,
  personReads,
  personSubject,
  unlessUndecided,
} from "../person-holds.ts";
import { addressRequestView, approvalView } from "./find-work.ts";

export const WERFT_STATUS_TOOL = "get_status";

export const STATUS_ABOUT_VALUES = [
  "connections",
  "network",
  "packages",
  "secrets",
  "budget",
  "approvals",
  "waits",
  "session",
] as const;
export type StatusAbout = (typeof STATUS_ABOUT_VALUES)[number];

// Every console link reads this one site, as the console's does.
const DOCS_SITE_URL = "https://jeongjaesoon.github.io/werft/";
const docsOf = (page: string) => ({
  ko: `${DOCS_SITE_URL}ko/${page}/`,
  en: `${DOCS_SITE_URL}en/${page}/`,
  ja: `${DOCS_SITE_URL}ja/${page}/`,
});

function setupOf(agentId: string) {
  const screen = (where: AgentWhere) => ({
    menu: agentMenuOf(where),
    path: AGENT_WHERE[where].path.replace("{agent}", agentId),
  });
  const own = agentMenuOf("own_accounts");
  const { mcp } = CONSOLE_NAMES;
  return {
    githubApp: {
      ...screen("workspace_github"),
      docs: docsOf("integrations/github"),
    },
    githubAgent: {
      ...screen("agent_github"),
      docs: docsOf("integrations/github"),
    },
    slack: { ...screen("agent_slack"), docs: docsOf("integrations/slack") },
    mcp: {
      first: screen("workspace_mcp"),
      ...screen("agent_mcp"),
      docs: docsOf("agents/mcp-servers"),
      who: `This menu is where ${agentWhoOf("agent_manager")} connects the agent's own account. A person connects their own account of a server at \`own_account\`, and no manager does it for them.`,
      own_account: screen("own_accounts"),
    },
    ownMcp: {
      menu: {
        en: `${own.en} > ${mcp.en}`,
        ko: `${own.ko} > ${mcp.ko}`,
        ja: `${own.ja} > ${mcp.ja}`,
      },
      path: "/account#linked-accounts",
      docs: docsOf("agents/assistant"),
    },
    skills: {
      first: screen("workspace_skills"),
      ...screen("agent_skills"),
      docs: docsOf("agents/skills"),
    },
    tools: { ...screen("agent_history"), docs: docsOf("agents/permissions") },
    network: {
      ...screen("agent_network"),
      docs: docsOf("agents/network-access"),
    },
    secrets: {
      ...screen("agent_secrets"),
      docs: docsOf("agents/network-access"),
    },
    budget: screen("agent_budget"),
  };
}

type Judge = {
  /** The one person who reads the answer holds it; false for any other place. */
  holds(action: AuthorizationRequest["action"]): Promise<boolean>;
  /** The private channels they are in; `pending` while one is being checked. */
  privateChannels(): Promise<{ ids: ReadonlySet<string>; pending: boolean }>;
};

/** What the person alone with the agent may be told. */
function judgeOf(
  authorization: AuthorizationPolicy,
  ask: StatusAsk,
  requestId: string,
): Judge {
  const { alone, workspaceId, agentId } = ask;
  return {
    holds: async (action) =>
      alone !== null &&
      !ask.outsiders &&
      personHolds(
        authorization,
        { workspaceId, agentId, userId: alone },
        action,
        requestId,
      ),
    async privateChannels() {
      const none = { ids: new Set<string>(), pending: false };
      if (alone === null) return none;
      try {
        // Cached member lists alone: a model's call never waits on Slack.
        const found = await authorization.privateChannelsOf?.(
          personSubject(workspaceId, alone),
          workspaceId,
        );
        return found === undefined
          ? none
          : {
              ids: new Set(found.conversationIds.map((id) => id.toLowerCase())),
              pending: found.pending,
            };
      } catch (error) {
        return unlessUndecided(error, none);
      }
    },
  };
}

type Section = { state: string } & Record<string, unknown>;

const notTold = (who: string): Section => ({
  state: "not_told_here",
  reason: `Only ${who} are told this, and only where they talk with you alone.`,
});
const NOT_TOLD = notTold(
  "this agent's managers, the team it is assigned to and workspace owners",
);
const MANAGERS_ALONE = notTold("this agent's managers and workspace owners");
/** The assistant has no team and no managers of its own. */
const OWNERS_ALONE = notTold("workspace owners");
/** What one of the session's parts says where not all may open the session. */
const ONLY_HOW_IT_IS = {
  reason:
    "Someone who reads this place may not open the session, so no more of it is told here.",
};
const OUTSIDERS: Section = {
  state: "not_told_here",
  reason:
    "Someone from outside the company may read this place, or that could not be checked. A member can ask you in a direct message.",
};

/** The most of one list; the rest is only counted. */
const LISTED_MAX = 50;
const listed = <T>(name: string, items: readonly T[]) => ({
  [name]: items.slice(0, LISTED_MAX),
  ...(items.length > LISTED_MAX
    ? { [`${name}_not_listed`]: items.length - LISTED_MAX }
    : {}),
});

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

type OfSession = {
  session_id: string;
  session_title: string | null;
  agent_name: string | null;
};
/** What of the inbox's list is told. */
type WaitingWork = {
  items: (OfSession & {
    request: { created_at: string } & (
      | { kind: "permission"; tool: string }
      | { kind: "question"; questions: { prompt: string }[] }
    );
  })[];
  account_notices?:
    | (OfSession & { server_name: string; need: string; asked_at: string })[]
    | undefined;
  more: boolean;
};

/** All that waits on the person the assistant works for. */
async function waitingTold(
  { items, account_notices = [], more }: WaitingWork,
  linkOf: (sessionId: string) => Promise<string | null>,
): Promise<Told> {
  const of = async (item: OfSession) => ({
    agent: item.agent_name,
    session: item.session_title,
    link: await linkOf(item.session_id),
  });
  const shown = items.slice(0, LISTED_MAX);
  const accounts = account_notices.slice(0, LISTED_MAX);
  const requests = await Promise.all(
    shown.map(async (item) => ({
      kind: item.request.kind,
      what:
        item.request.kind === "question"
          ? item.request.questions.map(({ prompt }) => prompt).join("\n")
          : item.request.tool,
      since: item.request.created_at,
      ...(await of(item)),
    })),
  );
  const signIns = await Promise.all(
    accounts.map(async (item) => ({
      kind: "account" as const,
      what: item.server_name,
      need: item.need,
      since: item.asked_at,
      ...(await of(item)),
    })),
  );
  const waiting = maskSecretsIn([...requests, ...signIns]);
  const total = items.length + account_notices.length;
  return {
    line:
      total === 0
        ? "Nothing waits on the person you work for."
        : `${count(total, "thing")} the person you work for has to settle.`,
    section: {
      state: total === 0 ? "none_waiting" : "waiting",
      waits_for_them: waiting,
      ...(more || waiting.length < total ? { not_all: true } : {}),
      note: "Give each with its link. The person settles it there: you cannot allow or answer it for them.",
    },
    attention: waiting
      .slice(0, 5)
      .map((item) => ({ waits_for_a_person: item })),
    words: [...shown, ...accounts].map(({ session_id }) => ({
      sessionId: session_id,
    })),
  };
}

const stoppedView = ({ error, at, still, request }: StatusStopped) => ({
  ...error,
  at: at.toISOString(),
  still,
  ...(request === undefined
    ? {}
    : { address_request_now: addressRequestView(request) }),
});

/** What was stopped, and apart from it the addresses only not reached. */
function apart(every: readonly StatusStopped[]) {
  const isUnreached = ({ error }: StatusStopped) =>
    UNREACHED_CODES.includes(error.code);
  return {
    stopped: every.filter((one) => !isUnreached(one)),
    unreached: every.filter(isUnreached),
  };
}

const switchView = (
  state: StatusSwitch,
  code: "REVIEW_OFF" | "ACTIONS_OFF" | "MERGE_OFF",
  place: AgentPlace,
) => {
  if (state === "on") return { state: "on" };
  if (state === "never_here") {
    return { state: "off", reason: agentError("MERGES_NOT_HERE").message };
  }
  if (state === "not_asked") {
    return { state: "off", reason: agentError("MERGE_NOT_ASKED").message };
  }
  const { message, who, where } = agentError(
    state === "off_for_workspace" ? "OVER_WORKSPACE_CEILING" : code,
    { place },
  );
  return { state: "off", reason: message, who, where };
};

/** What was stopped here, read once for the whole answer. */
type Lately = () => Promise<StatusStopped[]>;

type Told = {
  /** What a section says in one line of the summary. */
  line: string;
  section: Section;
  /** What someone should look at, in the shape every error has. */
  attention?: readonly unknown[];
  /** Who wrote the words of the section, and of `attention` where it has any. */
  words?: readonly WordsWriter[];
};

/** What is told where someone from outside may read: these two, on or not. */
function connectedAtAll(facts: StatusConnections): Told {
  const github =
    githubStateOf(facts) === "connected" ? "connected" : "not_connected";
  const slack = facts.slack.identity ? "connected" : "not_connected";
  return {
    line: `GitHub ${spoken(github)}, Slack ${spoken(slack)}.`,
    section: {
      state: "told",
      github: { state: github },
      slack: { state: slack },
    },
  };
}

const githubStateOf = ({ github }: StatusConnections) =>
  !github.app
    ? "not_connected"
    : github.agentEnabled && github.repositories.length > 0
      ? "connected"
      : "not_allowed";

const spoken = (state: string) => state.replaceAll("_", " ");

function connectionsTold(
  facts: StatusConnections,
  seen: {
    names: boolean;
    manages: boolean;
    privateChannels: ReadonlySet<string>;
    pending: boolean;
  },
  ask: StatusAsk,
  place: AgentPlace,
  version: string,
): Told {
  const setup = setupOf(ask.agentId);
  const { github, slack } = facts;
  const githubState = githubStateOf(facts);
  const slackState = slack.identity ? "connected" : "not_connected";
  const channels = slack.channels.filter(
    (channel) =>
      !channel.private ||
      (channel.conversationId !== null &&
        seen.privateChannels.has(channel.conversationId.toLowerCase())),
  );
  /** By name to those who may read the agent, and to others how many. */
  const named = (name: string, items: readonly unknown[]) =>
    seen.names ? listed(name, items) : { [name]: items.length };
  const ofAssistant = ask.assistantOf !== undefined;
  const mcpNames = seen.names || ofAssistant;
  const mcpSetup = ofAssistant ? setup.ownMcp : setup.mcp;
  const servers = facts.mcpServers.map(({ toolsOff: off, ...server }) => ({
    ...server,
    off: agentMcpToolsShown(off, seen.manages),
  }));
  const signIns = servers.filter(({ state }) => state === "sign_in_needed");
  const off = servers.flatMap((server) => server.off);
  const toolsOff = off.length;
  const theirs = off.filter(({ personTurnsOn }) => personTurnsOn).length;
  const ofServers = [
    ...(signIns.length === 0
      ? []
      : [`${signIns.length} without a sign-in that works`]),
    ...(toolsOff === 0 ? [] : [`${count(toolsOff, "tool")} not turned on yet`]),
  ].join(", ");
  return {
    line: `GitHub ${spoken(githubState)}, Slack ${spoken(slackState)}, ${count(
      facts.mcpServers.length,
      "MCP server",
    )}${ofServers && ` (${ofServers})`}, ${count(facts.skills.length, "skill")}.`,
    section: {
      state: "told",
      names: seen.names ? "shown" : "hidden",
      ...(seen.pending ? { incomplete: true } : {}),
      werft_version: version,
      github: {
        state: githubState,
        app: github.app ? "connected" : "not_connected",
        agent: github.agentEnabled ? "on" : "off",
        ...named(
          "repositories",
          github.repositories.map(({ owner, name }) => `${owner}/${name}`),
        ),
        // Werft's settings alone: GitHub's own rules still decide.
        approve_reviews: switchView(github.approveReviews, "REVIEW_OFF", place),
        run_workflows: switchView(github.runWorkflows, "ACTIONS_OFF", place),
        merge_pull_requests: switchView(
          github.mergePullRequests,
          "MERGE_OFF",
          place,
        ),
        setup: github.app ? setup.githubAgent : setup.githubApp,
      },
      slack: {
        state: slackState,
        app: slack.app ? "connected" : "not_connected",
        ...named(
          "channels",
          channels.map((channel) => ({
            id: channel.channelId,
            name: channel.name,
            private: channel.private,
            listen: channel.listen,
          })),
        ),
        setup: setup.slack,
      },
      mcp_servers: {
        ...(mcpNames
          ? listed(
              "servers",
              servers.map(({ off, ...server }) => ({
                ...server,
                ...(off.length === 0
                  ? {}
                  : {
                      tools_off: {
                        count: off.length,
                        ...listed(
                          "names",
                          off.map(({ name }) => name),
                        ),
                      },
                    }),
              })),
            )
          : { servers: servers.length }),
        ...(toolsOff === theirs
          ? {}
          : {
              tools_off: {
                count: toolsOff - theirs,
                reason:
                  "The servers added or changed these tools, and each stays off until a person turns it on. You cannot turn them on.",
                who: agentWhoOf("workspace_owner"),
                where: agentWhereOf("workspace_mcp", place),
              },
            }),
        ...(theirs === 0
          ? {}
          : {
              own_tools_off: {
                count: theirs,
                reason:
                  "The servers added or changed these tools of the person's own account, and each stays off until they turn it on. You cannot turn them on.",
                who: agentWhoOf("requester"),
                setup: setup.ownMcp,
              },
            }),
        setup: mcpSetup,
      },
      skills: { ...named("skills", facts.skills), setup: setup.skills },
      tools: { ...named("tools", facts.tools), setup: setup.tools },
    },
    attention: mcpNames
      ? signIns.map(({ name, state }) => ({
          mcp_server: name,
          state,
          setup: mcpSetup,
        }))
      : signIns.length === 0
        ? []
        : [
            {
              mcp_servers: signIns.length,
              state: "sign_in_needed",
              setup: setup.mcp,
            },
          ],
  };
}

const PACKAGE_CODES = new Set([
  "packages_off",
  "packages_stopped",
  "packages_no_agent",
  "package_malicious",
  "package_not_checked",
  "package_not_checkable",
  "package_host_direct",
  "release_too_new",
  "github_package_refused",
  "github_package_unclear",
]);

const addressView = (entry: StatusAddress) => ({
  address: `${entry.host}:${entry.port}`,
  ...(entry.methods === null ? {} : { methods: entry.methods }),
  ...(entry.pathPatterns.length === 0 ? {} : { paths: entry.pathPatterns }),
  for: entry.forWorkspace ? "every agent" : "this agent",
});

const input = z
  .strictObject({
    about: z
      .enum(STATUS_ABOUT_VALUES)
      .optional()
      .describe(
        "One part in full, such as `connections` (GitHub, Slack, MCP servers, skills, tools), `network` (addresses refused and allowed) or `approvals` (what a person has to answer; for the assistant, all that waits on the person it works for, in every agent's sessions). Left out: a line of each, and what needs attention.",
      ),
    error: z
      .string()
      .regex(/^e_[0-9a-f]{8}$/)
      .optional()
      .describe(
        "The `id` of an error of this session: whether it still stands. Leave `about` out.",
      ),
  })
  .refine(
    ({ about, error }) => about === undefined || error === undefined,
    "With `error`, leave `about` out",
  );

const definition = {
  name: WERFT_STATUS_TOOL,
  description:
    "Says how you stand in Werft now, read only: your connections, what was stopped or failed here and whether it still is, what waits on a person, your budget. Look here before you say what you can or cannot do, or how to connect something: people do that in the Werft console, never with a command-line login. It never gives a secret value.",
  input,
};

const answered = (value: Record<string, unknown>): WerftMcpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

export type StatusToolDeps<Call> = {
  store: WerftStatusStore;
  authorization: AuthorizationPolicy;
  /**
   * Who asks and who reads the answer, by the server's records alone; null
   * for a call whose turn is over.
   */
  askOf(call: Call): Promise<StatusAsk | null>;
  /**
   * Keeps that the call's turn read these stored sources, before it is given
   * what rests on them; false for a turn that can read no more. Absent where
   * the turn has them already, as a session's has those of its own turns.
   */
  keepRead?(call: Call, sources: readonly unknown[]): Promise<boolean>;
  /**
   * Keeps that the call's turn hears what these wrote, before it is given any
   * of it; false for a turn that can hear no more. What a session wrote itself
   * is nothing it hears.
   */
  keepHeard(call: Call, from: readonly WordsWriter[]): Promise<boolean>;
  /**
   * What waits on a person in any session, as their inbox lists it: told where
   * the assistant answers the person it works for.
   */
  waitingFor?(
    person: { workspaceId: string; userId: string },
    requestId: string,
  ): Promise<WaitingWork>;
  version: string;
  /** Where the screens it names are; null when no console is known. */
  consoleOrigin: string | null;
};

/**
 * The one tool an agent reads its own standing with, the same in a session and
 * in a conversation; `askOf` alone tells them apart.
 */
export function statusTool<Call extends { requestId: string }>(
  deps: StatusToolDeps<Call>,
): WerftMcpTool<Call> {
  const { store, authorization, version, consoleOrigin } = deps;

  const READS: Record<
    StatusAbout,
    (
      ask: StatusAsk,
      judge: Judge,
      lately: Lately,
      requestId: string,
    ) => Promise<Told | null>
  > = {
    async connections(ask, judge) {
      const facts = await store.connections(ask);
      if (facts === null) return null;
      if (ask.outsiders) return connectedAtAll(facts);
      const [names, manages] = await Promise.all([
        judge.holds("agent.read"),
        judge.holds("agent.manage"),
      ]);
      const channels = names
        ? await judge.privateChannels()
        : { ids: new Set<string>(), pending: false };
      return connectionsTold(
        facts,
        {
          names,
          manages,
          privateChannels: channels.ids,
          pending: channels.pending,
        },
        ask,
        { consoleOrigin, agentId: ask.agentId },
        version,
      );
    },

    async network(ask, judge, lately) {
      const [every, all] = await Promise.all([
        lately(),
        judge.holds("egress_destination.read"),
      ]);
      const ofNetwork = every.filter(({ error }) =>
        NETWORK_CODE.test(error.code),
      );
      const { stopped, unreached } = apart(ofNetwork);
      const refusals =
        stopped.length === 0
          ? "No address was refused here lately."
          : !ask.opens
            ? "An address was refused here lately."
            : `${count(stopped.length, "refusal")} of an address here lately.`;
      const failures =
        unreached.length === 0
          ? ""
          : !ask.opens
            ? " A connection to an address failed here lately."
            : ` ${count(unreached.length, "connection")} to an address failed here lately.`;
      const addresses = all ? await store.addresses(ask) : null;
      const of = (kind: StatusAddress["kind"]) =>
        addresses?.entries
          .filter((entry) => entry.kind === kind)
          .map(addressView) ?? [];
      return {
        line: `${refusals}${failures}`,
        section: {
          state: stopped.some(({ still }) => still !== false)
            ? "something_refused"
            : "nothing_refused",
          ...(ask.opens
            ? {
                ...listed("refused_here", stopped.map(stoppedView)),
                ...listed("not_reached_here", unreached.map(stoppedView)),
              }
            : ONLY_HOW_IT_IS),
          allowed:
            addresses === null
              ? ask.assistantOf === undefined
                ? NOT_TOLD
                : OWNERS_ALONE
              : {
                  state: "told",
                  public_web_read: addresses.publicWebRead,
                  ...listed("addresses", of("allow")),
                  ...listed("blocked", of("block")),
                },
          setup: setupOf(ask.agentId).network,
        },
      };
    },

    async packages(ask, _judge, lately) {
      const [every, { enabled, minReleaseAgeDays: days }] = await Promise.all([
        lately(),
        store.packages(ask),
      ]);
      const stopped = every.filter(({ error }) =>
        PACKAGE_CODES.has(error.code),
      );
      return {
        line: enabled
          ? `Public package registries are on${days === 0 ? "" : `; a release is used once it is ${count(days, "day")} old`}.`
          : "Public package registries are off.",
        section: {
          state: enabled ? "on" : "off",
          release_age_days: days,
          ...(ask.opens
            ? listed("refused_here", stopped.map(stoppedView))
            : {}),
          setup: setupOf(ask.agentId).network,
        },
      };
    },

    async secrets(ask, judge) {
      if (!(await judge.holds("agent.manage"))) {
        return {
          line: "Not told here.",
          section:
            ask.assistantOf === undefined ? MANAGERS_ALONE : OWNERS_ALONE,
        };
      }
      const secrets = await store.secrets(ask);
      return {
        line: `${count(secrets.length, "secret")} registered.`,
        section: {
          state: "told",
          note: "A variable holds a stand-in in the session. The value itself is never told; Werft puts it on requests to these addresses only.",
          ...listed("secrets", secrets),
          setup: setupOf(ask.agentId).secrets,
        },
      };
    },

    async budget(ask, judge) {
      const [told, read] = await Promise.all([
        judge.holds("agent.budget_read"),
        store.budget(ask),
      ]);
      if (!told && ask.assistantOf !== undefined) {
        return { line: "Not told here.", section: OWNERS_ALONE };
      }
      const { limit, usage } = read ?? { limit: { costUsd: 0 }, usage: null };
      const spent = usage?.costUsd.spent ?? 0;
      const state =
        limit.costUsd === 0
          ? "none"
          : usage?.costUsd.stopped
            ? "used_up"
            : spent >= limit.costUsd * 0.8
              ? "over_80_percent"
              : "within";
      const place = { consoleOrigin, agentId: ask.agentId };
      const action = "make a model call";
      const stopped =
        state === "none"
          ? agentError("BUDGET_ZERO", { place, fill: { action } })
          : state === "used_up"
            ? agentError("BUDGET_EXCEEDED", { place, fill: { action } })
            : null;
      const why =
        stopped === null
          ? {}
          : {
              reason: stopped.message,
              who: stopped.who,
              where: stopped.where,
            };
      if (!told && stopped === null) {
        return { line: "Not told here.", section: NOT_TOLD };
      }
      return {
        line: `Budget for the month: ${spoken(state)}.`,
        section: {
          state,
          ...why,
          ...(told && usage !== null
            ? {
                limit_usd: limit.costUsd,
                spent_usd: spent,
                held_usd: usage.costUsd.reserved,
                month_from: usage.periodStart,
                time_zone: usage.timeZone,
              }
            : {}),
          setup: setupOf(ask.agentId).budget,
        },
        ...(stopped === null ? {} : { attention: [stopped] }),
      };
    },

    async approvals(ask, _judge, _lately, requestId) {
      if (ask.assistantOf !== undefined && deps.waitingFor !== undefined) {
        const person = {
          workspaceId: ask.workspaceId,
          userId: ask.assistantOf,
        };
        return waitingTold(
          await deps.waitingFor(person, requestId),
          // An agent's manager may answer in a session they cannot open.
          async (sessionId) =>
            consoleOrigin === null
              ? null
              : new URL(
                  (await personReads(
                    authorization,
                    person,
                    sessionId,
                    requestId,
                  ))
                    ? `/sessions/${sessionId}`
                    : "/inbox",
                  consoleOrigin,
                ).toString(),
        );
      }
      const open = await store.approvals(ask);
      if (!ask.opens && open.length > 0) {
        return {
          line: "Something waits on a person.",
          section: { state: "waiting", ...ONLY_HOW_IT_IS },
        };
      }
      const items = open.map(approvalView);
      return {
        line:
          open.length === 0
            ? "Nothing waits on a person."
            : `${count(open.length, "request")} a person has to answer.`,
        section: {
          state: open.length === 0 ? "none_waiting" : "waiting",
          ...listed("requests", items),
        },
        attention: items
          .slice(0, 5)
          .map((item) => ({ waits_for_a_person: item })),
        // A question is in the session's own words; a tool's name is not.
        ...(ask.sessionId !== null &&
          open.some(({ kind }) => kind === "question") && {
            words: [{ sessionId: ask.sessionId }],
          }),
      };
    },

    async waits(ask) {
      const waits = await store.waits(ask);
      if (!ask.opens && waits.length > 0) {
        return {
          line: "You wait for something.",
          section: { state: "waiting", ...ONLY_HOW_IT_IS },
        };
      }
      return {
        line:
          waits.length === 0
            ? "You wait for nothing."
            : `You wait for ${count(waits.length, "thing")}.`,
        section: {
          state: waits.length === 0 ? "none" : "waiting",
          ...listed(
            "waits",
            waits.map(({ since, until, note, ...wait }) => ({
              ...wait,
              note: note?.text ?? null,
              since: since.toISOString(),
              until: until.toISOString(),
            })),
          ),
        },
        words: waits.flatMap(({ note }) => note?.by ?? []),
      };
    },

    async session(ask, _judge, lately) {
      const [session, stopped, asked] = await Promise.all([
        store.session(ask),
        lately(),
        store.approvals(ask),
      ]);
      if (session === null) {
        return {
          line: "No task of this thread to tell of here.",
          section: { state: "none" },
        };
      }
      const paused = session.admission === "paused";
      const state =
        asked.length > 0
          ? "waits_for_a_person"
          : paused
            ? "paused"
            : session.status;
      const line = `The ${ask.topicId === null ? "session" : "thread's task"} ${asked.length > 0 ? "" : "is "}${spoken(state)}.`;
      if (!ask.opens) return { line, section: { state, ...ONLY_HOW_IT_IS } };
      return {
        line,
        section: {
          state,
          ...(paused && session.pauseReason !== null
            ? { reason: session.pauseReason }
            : {}),
          id: ask.sessionId,
          started_at: session.startedAt.toISOString(),
          last_active_at: session.lastActiveAt.toISOString(),
          ...listed("stopped_here", stopped.map(stoppedView)),
        },
      };
    },
  };

  const tellOne = async (
    about: StatusAbout,
    ask: StatusAsk,
    judge: Judge,
    lately: Lately,
    requestId: string,
  ): Promise<Told | null> =>
    ask.outsiders && about !== "connections"
      ? { line: "Not told here.", section: OUTSIDERS }
      : READS[about](ask, judge, lately, requestId);

  const NO_AGENT = () =>
    errorResult(
      agentError("NOT_FOUND", {
        next: "stop",
        fill: { what: "agent behind this session" },
      }),
    );

  return werftTool({
    ...definition,
    async call({ about, error }, call: Call) {
      const ask = await deps.askOf(call);
      if (ask === null) return errorResult(agentError("TURN_OVER"));
      const sources: unknown[] = [];
      const answer = async (
        value: Record<string, unknown>,
        words: readonly WordsWriter[] = [],
      ) =>
        (words.length === 0 || (await deps.keepHeard(call, words))) &&
        (sources.length === 0 ||
          deps.keepRead === undefined ||
          (await deps.keepRead(call, sources)))
          ? answered(value)
          : errorResult(agentError("TURN_OVER"));
      /** Each with its address only where that may be told. */
      const asToldHere = async (stopped: readonly StatusStopped[]) => {
        const told =
          ask.opens && stopped.some(({ names }) => names !== undefined)
            ? await store.addressesTold(
                ask,
                await addressReaderOf(
                  authorization,
                  ask,
                  ask.alone,
                  call.requestId,
                ),
              )
            : new Map<string, unknown>();
        return stopped.map((one) => {
          const as = asTold(one, told);
          sources.push(...as.sources);
          return as.stopped;
        });
      };
      if (error !== undefined) {
        const found =
          ask.outsiders || !ask.opens
            ? null
            : await store.stoppedOf(ask, error);
        const [stopped] = found === null ? [] : await asToldHere([found]);
        return stopped === undefined
          ? errorResult(
              agentError("NOT_FOUND", {
                fill: { what: `error with the id ${error}` },
              }),
            )
          : answer({ error: stoppedView(stopped) });
      }
      const judge = judgeOf(authorization, ask, call.requestId);
      let read: Promise<StatusStopped[]> | undefined;
      const lately = () => {
        read ??= store.stopped(ask).then(asToldHere);
        return read;
      };
      if (about !== undefined) {
        const told = await tellOne(about, ask, judge, lately, call.requestId);
        return told === null
          ? NO_AGENT()
          : answer({ about, ...told.section }, told.words);
      }
      const all = await Promise.all(
        STATUS_ABOUT_VALUES.map(
          async (each) =>
            [
              each,
              await tellOne(each, ask, judge, lately, call.requestId),
            ] as const,
        ),
      );
      const told = all.flatMap(([each, one]) =>
        one === null ? [] : [[each, one] as const],
      );
      if (told.length < all.length) return NO_AGENT();
      const { stopped, unreached } = apart(
        ask.outsiders || !ask.opens
          ? []
          : (await lately()).filter(({ still }) => still !== false),
      );
      const standing = [...stopped, ...unreached];
      const summary = {
        // Before the line of `secrets`: behind that name, the ids are hidden as
        // values of it in what a person reads of the session.
        attention: [
          ...standing.slice(0, 5).map(stoppedView),
          ...told.flatMap(([, { attention }]) => attention ?? []),
        ],
        ...(ask.outsiders ? {} : { werft_version: version }),
        ...Object.fromEntries(told.map(([each, { line }]) => [each, line])),
        more: "Give `about` for one of these in full.",
      };
      return answer(
        summary,
        told.flatMap(([, { attention, words }]) =>
          attention === undefined ? [] : (words ?? []),
        ),
      );
    },
  });
}
