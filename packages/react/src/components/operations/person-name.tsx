import type { SeatSession } from "@werft-ai/contracts/execution-queue";
import { Avatar, personInitials } from "@werft-ai/ui";
import type { JSX } from "react";

/** A person in a table cell: their photo, then their name, cut where it must be. */
export function PersonName({
  person,
}: {
  readonly person: NonNullable<SeatSession["created_by"]>;
}): JSX.Element {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar
        initials={personInitials(person.display_name)}
        photo={person.photo_url ?? undefined}
        className="size-5"
      />
      <span className="truncate">{person.display_name}</span>
    </span>
  );
}
