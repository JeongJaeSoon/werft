import type { SettingValue, Unit } from "@werft-ai/react";
import {
  NativeSelect,
  NativeSelectOption,
  SettingInput,
  type SettingInputKind,
} from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { type Draft, unitsOf } from "../routes/execution-limits-data.ts";

/**
 * The field each kind of value is typed or chosen in, and so its width. A kind
 * with null is not typed in one: it is turned on its row, or drawn by its own
 * screen.
 */
export const FIELD_OF = {
  number: "number",
  switch: "choice",
  choice: "choice",
  zone: "choice",
  text: "text",
  address: "address",
  lines: "lines",
  secret: "secret",
  state: null,
  group: null,
  screen: null,
} as const satisfies Record<SettingValue["kind"], SettingInputKind | null>;

/** The runtime's IANA zones, UTC first, and the saved one if it lacks it. */
const zoneChoices = (saved: string) => [
  ...new Set(["UTC", saved, ...Intl.supportedValuesOf("timeZone")]),
];

/** The field of a setting, drawn from what its definition says of its value. */
export function SettingField({
  value: rule,
  draft,
  onChange,
  title,
  optionText = (option) => option,
  saved,
  props,
}: {
  readonly value: SettingValue;
  readonly draft: Draft;
  readonly onChange: (draft: Draft) => void;
  readonly title: string;
  /** The words of a choice. */
  readonly optionText?: (option: string) => string;
  /** The saved value, which a list of choices keeps even where it is not one. */
  readonly saved?: unknown;
  readonly props: {
    readonly id: string;
    readonly name: string;
    readonly disabled?: boolean | undefined;
    readonly "aria-invalid"?: boolean | undefined;
    readonly "aria-describedby"?: string | undefined;
  };
}) {
  const { t } = useI18n();
  const shared = {
    ...props,
    value: draft.text,
    onChange: (event: { target: { value: string } }) =>
      onChange({ ...draft, text: event.target.value }),
  };
  const choices = (options: readonly (readonly [string, string])[]) => (
    <SettingInput kind="choice" {...shared}>
      {options.map(([option, label]) => (
        <NativeSelectOption key={option} value={option}>
          {label}
        </NativeSelectOption>
      ))}
    </SettingInput>
  );
  switch (rule.kind) {
    case "zone":
      return choices(zoneChoices(`${saved}`).map((zone) => [zone, zone]));
    case "choice":
      return choices(rule.values.map((option) => [option, optionText(option)]));
    case "switch":
      return choices([
        ["true", t("limits.switch.on")],
        ["false", t("limits.switch.off")],
      ]);
    case "number": {
      const units = unitsOf(rule).map(([unit]) => unit);
      const unitText = (unit: Unit) =>
        unit === "ratio" ? "" : t(`limits.unit.${unit}`, { value: "" }).trim();
      return (
        <SettingInput
          kind="number"
          {...shared}
          unit={
            units.length > 1 ? (
              <NativeSelect
                aria-label={t("limits.unitOf", { name: title })}
                value={draft.unit}
                disabled={props.disabled}
                onChange={(event) =>
                  onChange({ ...draft, unit: event.target.value as Unit })
                }
              >
                {units.map((unit) => (
                  <NativeSelectOption key={unit} value={unit}>
                    {unitText(unit)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : (
              unitText(units[0] as Unit)
            )
          }
        />
      );
    }
    default: {
      const kind = FIELD_OF[rule.kind];
      return kind === null ? null : <SettingInput kind={kind} {...shared} />;
    }
  }
}
