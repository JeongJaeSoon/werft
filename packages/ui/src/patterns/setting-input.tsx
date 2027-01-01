import type { ComponentProps, JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import { Input } from "../primitives/input.tsx";
import { NativeSelect } from "../primitives/native-select.tsx";
import { Textarea } from "../primitives/textarea.tsx";

/**
 * How wide a setting's field is, by the kind of its value: a number is as
 * wide as the longest one typed there, anything else takes its window, or up
 * to a window's width on a page. Settings screens write no width of their own
 * (tests/setting-widths.test.ts).
 */
const WIDTHS = {
  /** The unit stands beside the number. */
  number: "w-(--werft-setting-number-width) shrink-0",
  choice: "w-full max-w-(--werft-setting-field-width)",
  text: "w-full max-w-(--werft-setting-field-width)",
  address: "w-full max-w-(--werft-setting-field-width) font-mono",
  lines: "w-full max-w-(--werft-setting-field-width)",
  secret: "w-full max-w-(--werft-setting-field-width)",
} as const;
export type SettingInputKind = keyof typeof WIDTHS;

export type SettingInputProps =
  | (Omit<ComponentProps<"input">, "className" | "type"> & {
      readonly kind: "number";
      /** For an amount that may be pasted with its currency sign and commas. */
      readonly type?: "text";
      /** Words, or the select that picks the unit. */
      readonly unit: ReactNode;
    })
  | (Omit<ComponentProps<"input">, "className" | "type"> & {
      readonly kind: "text" | "address" | "secret";
    })
  | (Omit<ComponentProps<"textarea">, "className"> & {
      readonly kind: "lines";
    })
  /** Its options are its children. */
  | (Omit<ComponentProps<"select">, "className" | "size"> & {
      readonly kind: "choice";
    });

/** The field a setting is typed or chosen in, in a window or on a page. */
export function SettingInput(props: SettingInputProps): JSX.Element {
  switch (props.kind) {
    case "number": {
      const { kind, unit, ...rest } = props;
      return (
        <div className="flex min-w-0 items-center gap-2">
          <Input
            type="number"
            inputMode="decimal"
            // The range is said in words on a refusal, not in the browser's.
            step="any"
            {...rest}
            className={WIDTHS[kind]}
          />
          {typeof unit === "string" ? (
            <span className="text-control text-muted-foreground">{unit}</span>
          ) : (
            unit
          )}
        </div>
      );
    }
    case "lines": {
      const { kind, ...rest } = props;
      return (
        <Textarea
          rows={4}
          spellCheck={false}
          autoCapitalize="off"
          {...rest}
          className={WIDTHS[kind]}
        />
      );
    }
    case "choice": {
      const { kind, ...rest } = props;
      return (
        // The select's own wrapper is as wide as its words.
        <div className={cn(WIDTHS[kind], "*:w-full")}>
          <NativeSelect {...rest} />
        </div>
      );
    }
    default: {
      const { kind, ...rest } = props;
      return (
        <Input
          type={
            kind === "secret" ? "password" : kind === "address" ? "url" : "text"
          }
          spellCheck={false}
          {...rest}
          className={WIDTHS[kind]}
        />
      );
    }
  }
}
