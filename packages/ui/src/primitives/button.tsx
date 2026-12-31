import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import {
  Children,
  type ComponentProps,
  isValidElement,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { cn } from "../foundations/cn.ts";
import { hearPresses } from "../foundations/pressed.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";

/*
 * shadcn/ui new-york Button. Changed from upstream: no `dark:` variants (the
 * tokens already switch theme, including the manual `data-theme` toggle that
 * Tailwind's `dark:` cannot see), `destructive` uses its own foreground token
 * instead of white, transitions stop under reduced motion, its own sizing (the
 * control heights of tokens.css and no `lg`), and its own focus outline, hovers,
 * `danger` and `icon-sm`. No `outline-none`: Tailwind 4 carries
 * its `none` into `outline-2`. `aria-disabled` fades like `disabled` but keeps
 * pointer events, so a busy button keeps its focus. Pressed, it is drawn a
 * little smaller; its `::after` grows as much, so a press on the very edge does
 * not slip off it.
 */
export const buttonVariants = cva(
  `inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium text-button transition-[background-color,border-color,scale] duration-[var(--werft-motion-fast)] after:absolute after:inset-0 after:content-[''] motion-safe:not-aria-disabled:active:scale-(--werft-press-scale) motion-safe:not-aria-disabled:active:after:scale-[calc(1/var(--werft-press-scale))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive motion-reduce:transition-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0 ${TOUCH_CLASS}`,
  {
    variants: {
      variant: {
        // Every variant keeps a 1px border, in its own fill or clear, so each
        // is as wide as the next with the same label. A button on the page
        // draws its edge with the control shadow.
        default:
          "border border-primary bg-primary text-primary-foreground hover:bg-primary-hover",
        destructive:
          "border border-destructive-solid bg-destructive-solid text-destructive-foreground hover:brightness-92",
        outline:
          "border border-transparent bg-card shadow-control hover:bg-hover hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "border border-transparent text-muted-foreground hover:bg-hover hover:text-foreground",
        link: "text-link underline-offset-4 [--werft-press-scale:1] hover:underline",
        danger:
          "border border-transparent bg-card text-destructive shadow-control hover:bg-[var(--werft-tone-danger-bg)]",
      },
      size: {
        default: "h-[var(--werft-control-height)] px-3",
        // Lower only inside a row: styles.css says which it stands in.
        sm: "h-[var(--werft-button-sm-height)] px-[var(--werft-button-sm-padding)]",
        icon: "size-[var(--werft-control-height)]",
        "icon-sm": "size-[var(--werft-control-height-sm)]",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    /** Render the single child (a link) with the button's look. */
    readonly asChild?: boolean;
    /**
     * The press sends a write, so a second click or a held Enter must not send
     * it again. Not needed on a form's submit button, or inside `DialogFooter`
     * or `FormActions`: those are held already.
     */
    readonly once?: boolean;
    /**
     * What a press is doing, such as "Saving…", until it is answered. Its
     * words are read out; a spinner stands where the label was, so the button
     * stays as wide. Swapping the label instead moves what is beside it.
     * It takes no press meanwhile, and keeps the focus: `disabled` gives way
     * to `aria-disabled`. Nothing is drawn for the first 0.2 seconds, so a
     * quick answer flickers nothing. Not with `asChild`.
     */
    readonly busy?: ReactNode;
  };

/*
 * The later clicks of a double click are not more decisions, and a request's
 * busy state reaches its button only after a render. `detail` counts the clicks
 * in a row; a key press says 0.
 */
function dropRepeatClick(event: MouseEvent): void {
  if (event.detail <= 1) return;
  event.preventDefault();
  event.stopPropagation();
}

/** A held Enter clicks a button again with every repeat of the key. */
function dropKeyRepeat(event: KeyboardEvent): void {
  if (event.repeat && event.key === "Enter") event.preventDefault();
}

/** Spread on a write button, or on the box that holds them. */
export const holdRepeats = {
  onClickCapture: dropRepeatClick,
  onKeyDownCapture: dropKeyRepeat,
};

/**
 * Marks a label with an icon before it: an icon's side looks emptier than a
 * word's, so styles.css draws it 2px in. CSS cannot see a word before an icon.
 */
export const iconFirst = (children: ReactNode) => {
  const [first, ...rest] = Children.toArray(children);
  return isValidElement(first) && rest.length > 0 ? "" : undefined;
};

const submitsForm = (element: HTMLButtonElement): boolean =>
  element.form != null && element.type === "submit";

export function Button({
  className,
  variant,
  size,
  asChild = false,
  once = false,
  busy,
  children,
  onClickCapture,
  ...props
}: ButtonProps): JSX.Element {
  hearPresses();
  const working = busy !== undefined && busy !== null && busy !== false;
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      data-slot="button"
      data-size={size ?? undefined}
      data-variant={variant ?? undefined}
      className={cn(
        buttonVariants({ variant, size, className }),
        working && "werft-button__busy",
      )}
      onKeyDownCapture={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (once || submitsForm(event.currentTarget)) dropKeyRepeat(event);
      }}
      {...props}
      onClickCapture={(event: MouseEvent<HTMLButtonElement>) => {
        if (working) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (once || submitsForm(event.currentTarget)) dropRepeatClick(event);
        onClickCapture?.(event);
      }}
      {...(working && { disabled: undefined, "aria-disabled": true })}
      // A `…Trigger asChild` overrides data-slot; this mark survives it, so
      // an inactive table row can still find its actions (styles.css).
      data-werft-button=""
      data-icon-first={iconFirst(
        asChild && isValidElement<{ children?: ReactNode }>(children)
          ? children.props.children
          : children,
      )}
    >
      {working ? (
        <>
          {/* Laid out, unseen: `contents` keeps the button's own gaps. */}
          <span aria-hidden="true" className="werft-button__held contents">
            {children}
          </span>
          <span
            aria-hidden="true"
            data-slot="busy"
            className="werft-button__spinner absolute inset-0 m-auto"
          />
          <span className="sr-only">{busy}</span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
}
