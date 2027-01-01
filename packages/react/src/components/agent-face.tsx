import { useQuery } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { AgentCharacter } from "@werft-ai/contracts";
import { agentsQuery, usableAgentsQuery } from "@werft-ai/core";
import {
  Avatar,
  avatarInitials,
  CHARACTER_COLORS,
  CHARACTER_KINDS,
  CharacterFigure,
  type CharacterState,
  CharacterTile,
  cn,
} from "@werft-ai/ui";
import { createContext, type JSX, useContext } from "react";

import { useOptionalWerft } from "../provider.tsx";

/** What an answer says of an agent; most name it without its character. */
export interface FacedAgent {
  readonly id?: string | null | undefined;
  readonly name: string;
  readonly character?: AgentCharacter | undefined;
}

export interface AgentFaceProps {
  readonly agent: FacedAgent;
  /** 24px in a menu, a table or a line; `lg`, 32px, beside two lines. */
  readonly size?: "default" | "lg" | undefined;
  readonly className?: string | undefined;
}

type Draw = (character: AgentCharacter | undefined) => JSX.Element;

/**
 * An agent beside its name, wherever one is named. Two letters stand in for
 * an agent whose character is not known.
 */
export function AgentFace({
  agent,
  size = "default",
  className,
}: AgentFaceProps): JSX.Element {
  return (
    <Drawn
      agent={agent}
      draw={(character) =>
        character ? (
          <CharacterTile
            character={character}
            size={size}
            className={className}
          />
        ) : (
          <Letters agent={agent} size={size} className={className} />
        )
      }
    />
  );
}

/**
 * The agent itself, large and without a tile, moving by what it is at: beside
 * the name its conversation is headed with, and under the last message.
 */
export function AgentFigure({
  agent,
  state,
  className,
}: {
  readonly agent: FacedAgent;
  readonly state?: CharacterState | undefined;
  readonly className?: string | undefined;
}): JSX.Element {
  return (
    <Drawn
      agent={agent}
      draw={(character) =>
        character ? (
          <CharacterFigure
            character={character}
            state={state}
            className={className}
          />
        ) : (
          <Letters
            agent={agent}
            size="lg"
            className={cn("self-center", className)}
          />
        )
      }
    />
  );
}

function Letters({ agent, size, className }: AgentFaceProps) {
  return (
    <Avatar
      shape="square"
      size={size}
      initials={avatarInitials(agent.name)}
      className={className}
    />
  );
}

const Read = createContext<FacedAgent | undefined>(undefined);
/** An agent the host has read by itself, for the faces of it inside. */
export const ReadAgentProvider = Read.Provider;

/**
 * Hands over the character to draw. An answer that carries none takes it from
 * the agent or the lists of agents the host has already read; this never reads
 * those lists itself. There is none for an agent none of them has, or for a
 * character newer than this build.
 */
function Drawn({
  agent,
  draw,
}: {
  readonly agent: FacedAgent;
  readonly draw: Draw;
}) {
  const client = useOptionalWerft()?.client;
  const read = useContext(Read);
  const character =
    agent.character ??
    (read && read.id === agent.id ? read.character : undefined);
  return character || !client ? (
    draw(known(character))
  ) : (
    <LookedUp agent={agent} client={client} draw={draw} />
  );
}

function LookedUp({
  agent: { id, name },
  client,
  draw,
}: {
  readonly agent: FacedAgent;
  readonly client: ApiClient;
  readonly draw: Draw;
}) {
  const agents = useQuery({ ...agentsQuery(client), enabled: false }).data;
  // Those of other teams the person may talk to are in this one alone.
  const usable = useQuery({ ...usableAgentsQuery(client), enabled: false });
  const found = new Map<string, FacedAgent>();
  for (const one of [...(agents?.items ?? []), ...(usable.data ?? [])])
    if ((id ? one.id === id : one.name === name) && !found.has(one.id))
      found.set(one.id, one);
  const [only, another] = found.values();
  // Two agents of one name: neither's character says which this is.
  return draw(known(another ? undefined : only?.character));
}

const known = (character: AgentCharacter | undefined) =>
  character &&
  CHARACTER_KINDS.includes(character.kind) &&
  Object.hasOwn(CHARACTER_COLORS, character.color)
    ? character
    : undefined;
