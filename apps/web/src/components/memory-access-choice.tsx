import type { MemoryAccess } from "@werft-ai/contracts";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  RadioGroup,
  RadioGroupItem,
} from "@werft-ai/ui";
import { useId } from "react";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";

// The web reads contracts as types only, so the order is kept here; the
// record makes a new value a type error until it is ranked.
const RANK = {
  off: 0,
  read_only: 1,
  read_write: 2,
} as const satisfies Record<MemoryAccess, number>;

export const MEMORY_ACCESS_VALUES = [
  "off",
  "read_only",
  "read_write",
] as const satisfies readonly MemoryAccess[];

const LABEL = {
  off: "memoryAccess.value.off",
  read_only: "memoryAccess.value.read_only",
  read_write: "memoryAccess.value.read_write",
} as const satisfies Record<MemoryAccess, MessageKey>;

const HELP = {
  off: "memoryAccess.help.off",
  read_only: "memoryAccess.help.read_only",
  read_write: "memoryAccess.help.read_write",
} as const satisfies Record<MemoryAccess, MessageKey>;

/** Whether a setting would sit above the ceiling, as the server judges it. */
export const aboveCeiling = (access: MemoryAccess, ceiling: MemoryAccess) =>
  RANK[access] > RANK[ceiling];

export const memoryAccessLabel = (t: Translate, access: MemoryAccess) =>
  t(LABEL[access]);

/**
 * The three settings as radios, each with what it does or, when withheld,
 * why it cannot be picked.
 */
export function MemoryAccessChoice({
  legend,
  value,
  onChange,
  disabled,
  describedBy,
  withheld,
}: {
  readonly legend: string;
  readonly value: MemoryAccess | undefined;
  readonly onChange: (next: MemoryAccess) => void;
  readonly disabled: boolean;
  readonly describedBy?: string;
  readonly withheld?: (access: MemoryAccess) => string | undefined;
}) {
  const { t } = useI18n();
  const legendId = useId();
  const itemId = useId();
  const whyId = (access: MemoryAccess) => `${itemId}-${access}-why`;
  // A disabled radio is out of the arrow-key loop, so its reason also
  // describes the group a keyboard user does reach.
  const described = [
    describedBy,
    ...MEMORY_ACCESS_VALUES.filter(
      (access) => withheld?.(access) !== undefined,
    ).map(whyId),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <FieldSet>
      {/* The section's title says it; the legend names the group for a screen reader. */}
      <FieldLegend id={legendId} variant="label" className="sr-only">
        {legend}
      </FieldLegend>
      <RadioGroup
        value={value ?? ""}
        onValueChange={(next) => onChange(next as MemoryAccess)}
        disabled={disabled}
        aria-labelledby={legendId}
        aria-describedby={described || undefined}
      >
        {MEMORY_ACCESS_VALUES.map((access) => {
          const why = withheld?.(access);
          return (
            <Field
              key={access}
              orientation="horizontal"
              className="items-start"
            >
              <RadioGroupItem
                id={`${itemId}-${access}`}
                value={access}
                disabled={why !== undefined}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${itemId}-${access}`}>
                  {t(LABEL[access])}
                </FieldLabel>
                <FieldDescription
                  id={why === undefined ? undefined : whyId(access)}
                >
                  {why ?? t(HELP[access])}
                </FieldDescription>
              </FieldContent>
            </Field>
          );
        })}
      </RadioGroup>
    </FieldSet>
  );
}
