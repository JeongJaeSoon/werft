import { cn, Input, TOUCH_CLASS } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { type JSX, type ReactNode, useCallback } from "react";

/**
 * The text button beside a deny button that unfolds the reason field. The
 * deny button itself sends at once, so a reason is written before it, or not.
 */
export function ReasonToggle({
  open,
  controls,
  onToggle,
  children,
}: {
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={(event) => {
        if (open) event.currentTarget.focus();
        onToggle();
      }}
      className={`${TOUCH_CLASS} ml-1 inline-flex items-center gap-1 rounded-control py-px text-description text-muted-foreground hover:text-foreground`}
    >
      <ChevronRight
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn(
          "size-3.5 transition-transform motion-reduce:transition-none",
          open && "rotate-90",
        )}
      />
      {children}
    </button>
  );
}

/**
 * The optional reason a denial carries, shown once unfolded. The deny button
 * sends at once with whatever is typed here, empty or not.
 */
export function DenyReason({
  id,
  value,
  onChange,
  label,
  readOnly,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  /** What is typed while the denial is sent would go nowhere. */
  readonly readOnly: boolean;
}): JSX.Element {
  const focusOnMount = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
  }, []);

  return (
    <Input
      ref={focusOnMount}
      id={id}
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
