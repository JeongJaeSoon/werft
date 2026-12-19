import { NativeSelect, NativeSelectOption } from "@werft-ai/ui";

export function SelectFilter({
  label,
  value,
  onChange,
  options,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly (readonly [string, string])[];
}) {
  return (
    <div className="max-w-85 min-w-0 [&_[data-slot=native-select-icon]]:right-2">
      <NativeSelect
        className="pr-7 pl-2.5"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([option, text]) => (
          <NativeSelectOption key={option} value={option}>
            {text}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
