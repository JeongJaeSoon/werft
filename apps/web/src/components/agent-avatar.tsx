import { Avatar, avatarInitials, avatarTone } from "@werft-ai/ui";
import { useMe } from "../auth/guard.tsx";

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

/** The signed-in person's photo or letters, beside their name. */
export function MyAvatar() {
  const me = useMe();
  return (
    <Avatar
      tone={2}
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
  return (
    <Avatar
      tone={avatarTone(name)}
      initials={personInitials(name)}
      photo={photo}
    />
  );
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
