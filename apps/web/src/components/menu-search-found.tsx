import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type {
  ListAgentsResponse,
  ListSessionsResponse,
} from "@werft-ai/contracts";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { AgentFace, shortSessionId } from "@werft-ai/react/components";
import type { CommandSearchItem } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { dmOn } from "../routes/dm-state.ts";
import { talkAddress } from "../routes/team-talk-data.ts";
import { useAgentsAllowing } from "./assigned-agents.ts";
import {
  matchesAgentQuery,
  readsAgent,
  useOutsideAgents,
} from "./outside-agents.ts";
import { useSearchTerm } from "./search-term.ts";
import { SessionStateDot } from "./session-state.tsx";
import { workAgents } from "./work-nav.tsx";

/** Rows of each group the server answers. */
const GROUP_ROWS = 4;

export type FoundTarget =
  | ReturnType<typeof talkAddress>
  | { readonly to: "/agents/$id"; readonly params: { id: string } }
  | { readonly to: "/sessions/$id"; readonly params: { id: string } };

/**
 * The agents and sessions the dialog lists: the first few at rest, those the
 * server finds for the words typed after. A group whose read failed is left
 * out, and the rest is listed as it is.
 */
export function useFoundRows(
  open: boolean,
  typed: string,
): {
  readonly items: CommandSearchItem[];
  readonly targets: ReadonlyMap<string, FoundTarget>;
  /** The server has not yet answered for the words typed: none found is not yet said. */
  readonly pending: boolean;
} {
  const { t } = useI18n();
  const { client } = useWerft();
  const q = useSearchTerm(typed);
  // Words typed but not yet the ones sent: the rows listed, at rest or of
  // words typed before, are not theirs, and are not listed, or Enter would
  // open one of them.
  const waiting = typed.trim() !== "" && q !== typed.trim();
  const agents = useQuery({
    queryKey: [...queryKeysOf(client).agents, "search", q ?? null],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents", {
          // At rest only agents switched on are listed, and the list has no
          // filter for that: the first page is read and narrowed here.
          params: { query: q ? { q } : {} },
        }),
      ) as Promise<ListAgentsResponse>,
    enabled: open && !waiting,
    retry: false,
  });
  const sessions = useQuery({
    queryKey: [...queryKeysOf(client).sessions, "search", q ?? null],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: q ? { q } : { limit: GROUP_ROWS } },
        }),
      ) as Promise<ListSessionsResponse>,
    enabled: open && !waiting,
    retry: false,
  });
  // Until it is read nobody manages: the conversation opens for everyone.
  const administers = useAgentsAllowing("agent.manage", open);
  const outside = useOutsideAgents();

  const items: CommandSearchItem[] = [];
  const targets = new Map<string, FoundTarget>();
  const foundAgents = waiting
    ? []
    : (agents.data?.items ?? []).filter(
        (agent) => q || agent.activation === "active",
      );
  const foundOutside = waiting
    ? []
    : outside.filter((agent) => matchesAgentQuery(agent, q ?? ""));
  const foundSessions = waiting ? [] : (sessions.data?.items ?? []);
  for (const agent of [...foundAgents, ...foundOutside].slice(0, GROUP_ROWS)) {
    // The agent's page is for those who manage it; anyone else is taken to
    // the conversation, which says why when conversations are off.
    const ownPage =
      readsAgent(agent) &&
      administers.on(agent.id) &&
      (!dmOn(agent) || workAgents([agent]).length === 0);
    const id = `agent:${agent.id}`;
    targets.set(
      id,
      !ownPage
        ? talkAddress(agent)
        : { to: "/agents/$id", params: { id: agent.id } },
    );
    items.push({
      id,
      group: t("shell.group.agents"),
      label: agent.name,
      sub: agent.description ?? undefined,
      icon: <AgentFace agent={agent} />,
      matched: true,
    });
  }
  for (const session of foundSessions.slice(0, GROUP_ROWS)) {
    const short = shortSessionId(session.id);
    const id = `session:${session.id}`;
    targets.set(id, { to: "/sessions/$id", params: { id: session.id } });
    const agent = session.agent?.name;
    items.push({
      id,
      group: t("shell.group.sessions"),
      label:
        session.title ??
        (session.title_deleted_at ? t("session.sourceDeleted") : short),
      sub: agent ? `${agent} · ${short}` : short,
      icon: <AgentFace agent={session.agent ?? { name: "" }} />,
      end: <SessionStateDot session={session} />,
      matched: true,
    });
  }
  return {
    items,
    targets,
    pending: waiting || agents.isLoading || sessions.isLoading,
  };
}
