import { useQuery } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { AgentCharacter } from "@werft-ai/contracts";
import { agentsQuery } from "@werft-ai/core";
import {
  Avatar,
  avatarInitials,
  CHARACTER_COLORS,
  CHARACTER_KINDS,
  CharacterTile,
} from "@werft-ai/ui";
import type { JSX } from "react";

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

/**
 * An agent beside its name, wherever one is named. An answer that carries no
 * character takes it from the list of agents the host has already read; this
 * never reads that list itself. Two letters stand in for an agent the list
 * does not have, or a character newer than this build.
 */
export function AgentFace(props: AgentFaceProps): JSX.Element {
  const client = useOptionalWerft()?.client;
  return props.agent.character || !client ? (
    <Face {...props} character={props.agent.character} />
  ) : (
    <LookedUpFace {...props} client={client} />
  );
}

function LookedUpFace({
  client,
  ...props
}: AgentFaceProps & { readonly client: ApiClient }) {
  const { id, name } = props.agent;
  const agents = useQuery({ ...agentsQuery(client), enabled: false }).data;
  const found = agents?.items.filter((one) =>
    id ? one.id === id : one.name === name,
  );
  // Two agents of one name: neither's character says which this is.
  return (
    <Face
      {...props}
      character={found?.length === 1 ? found[0]?.character : undefined}
    />
  );
}

function Face({
  agent,
  size = "default",
  className,
  character,
}: AgentFaceProps & { readonly character: AgentCharacter | undefined }) {
  const drawn =
    character &&
    CHARACTER_KINDS.includes(character.kind) &&
    Object.hasOwn(CHARACTER_COLORS, character.color);
  return drawn ? (
    <CharacterTile character={character} size={size} className={className} />
  ) : (
    <Avatar
      shape="square"
      size={size}
      initials={avatarInitials(agent.name)}
      className={className}
    />
  );
}
