import { Input } from "@werft-ai/ui";
import type { JSX } from "react";

/**
 * The optional reason a denial carries. The deny button sends at once with
 * whatever is typed here, empty or not, so there is no second step to confirm.
 */
export function DenyReason({
  value,
  onChange,
  label,
  readOnly,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  /** What is typed while the denial is sent would go nowhere. */
  readonly readOnly: boolean;
}): JSX.Element {
  return (
    <Input
      aria-label={label}
      placeholder={label}
      value={value}
      maxLength={1000}
      readOnly={readOnly}
      className="max-w-sm"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
