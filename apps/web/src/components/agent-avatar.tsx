import type { SessionSummary } from "@werft-ai/contracts";
import { AgentFace } from "@werft-ai/react/components";
import { Avatar, cn, personInitials } from "@werft-ai/ui";
import { EyeOff } from "lucide-react";
import { useMe } from "../auth/guard.tsx";

/** The signed-in person's photo or letters, beside their name. */
export function MyAvatar() {
  const me = useMe();
  return (
    <Avatar
      initials={personInitials(
        me?.user?.display_name ?? me?.workspace?.name ?? "",
      )}
      photo={me?.user?.photo_url}
    />
  );
}

/** A member's photo or letters before their name in a table. */
export function MemberPhoto({
  name,
  photo,
}: {
  readonly name: string;
  readonly photo: string | undefined;
}) {
  return <Avatar initials={personInitials(name)} photo={photo} />;
}

/**
 * The agent's tile where the server says there is an agent and not which: a
 * grey mark with no letters, so nothing hints at its name.
 */
export function HiddenAgentTile({
  size,
}: {
  /** 32px, beside two lines. */
  readonly size?: "lg" | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="hidden-agent"
      className={cn(
        "inline-grid flex-none place-items-center bg-active text-muted-foreground",
        size === "lg" ? "size-8 rounded-control" : "size-6 rounded-sm",
      )}
    >
      <EyeOff className="size-3.5" strokeWidth={1.5} />
    </span>
  );
}

/** A session's agent as its small tile; nothing where it has none. */
export function SessionAgentTile({
  session,
}: {
  readonly session: Pick<SessionSummary, "agent" | "agent_hidden">;
}) {
  if (session.agent) return <AgentFace agent={session.agent} />;
  return session.agent_hidden ? <HiddenAgentTile /> : null;
}
