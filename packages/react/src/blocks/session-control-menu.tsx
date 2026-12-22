import { RowMenu, RowMenuItem } from "@werft-ai/ui";

/** The session commands behind the ⋯ at the end of the button row. */
export function SessionControlMenu<Action extends string>({
  actions,
  label,
  disabled,
  labelOf,
  reasonOf,
  onChoose,
}: {
  readonly actions: readonly Action[];
  readonly label: string;
  readonly disabled: boolean;
  readonly labelOf: (action: Action) => string;
  /** Why it cannot be chosen now; undefined when it can. */
  readonly reasonOf: (action: Action) => string | undefined;
  /** With the ⋯ button, for a dialog the item opens to give focus back to. */
  readonly onChoose: (action: Action, opener: HTMLButtonElement | null) => void;
}) {
  if (actions.length === 0) return null;
  return (
    <RowMenu label={label} disabled={disabled}>
      {(close) =>
        actions.map((action) => (
          <RowMenuItem
            key={action}
            reason={reasonOf(action)}
            onSelect={() => onChoose(action, close())}
          >
            {labelOf(action)}
          </RowMenuItem>
        ))
      }
    </RowMenu>
  );
}
