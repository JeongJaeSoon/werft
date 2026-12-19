import { Avatar, avatarInitials, avatarTone } from "@werft-ai/ui";

/** The sidebar's small agent tile: one colour for every agent, as designed. */
export function AgentTile({ name }: { readonly name: string }) {
  return (
    <Avatar
      shape="square"
      tone={1}
      initials={avatarInitials(name)}
      className="rounded-[var(--werft-radius-sm)]"
    />
  );
}

/** A square initials mark, one colour per name. */
export function AgentAvatar({
  name,
  size = "lg",
  className,
}: {
  readonly name: string;
  readonly size?: "default" | "lg" | "two-line";
  readonly className?: string;
}) {
  return (
    <Avatar
      size={size}
      className={className}
      shape="square"
      tone={avatarTone(name)}
      initials={avatarInitials(name)}
    />
  );
}
