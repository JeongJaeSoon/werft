import { Avatar, avatarInitials, avatarTone } from "@werft-ai/ui";

/**
 * A person's two letters. A Korean name is written family name first and read
 * by the given name, so one of three or four syllables gives its last two.
 */
export function personInitials(name: string) {
  const whole = name.trim();
  return /^\p{Script=Hangul}{3,4}$/u.test(whole)
    ? whole.slice(-2)
    : avatarInitials(whole);
}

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
}: {
  readonly name: string;
  readonly size?: "default" | "lg" | "two-line";
}) {
  return (
    <Avatar
      size={size}
      shape="square"
      tone={avatarTone(name)}
      initials={avatarInitials(name)}
    />
  );
}
