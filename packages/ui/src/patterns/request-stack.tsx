import {
  type ComponentProps,
  type JSX,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";

export type RequestStackProps = Omit<ComponentProps<"div">, "children"> & {
  /** Says how many wait, over the first one; left out for a single request. */
  readonly count?: ReactNode;
  /** The message box stands right under it: the two are drawn as one card. */
  readonly joined?: boolean;
  /** The requests, a list. */
  readonly children: ReactNode;
};

/**
 * What waits for an answer, stacked in one box over the message box. It takes
 * at most three fifths of the window and scrolls inside, its end faded while
 * there is more below.
 */
export function RequestStack({
  count,
  joined = true,
  className,
  children,
  ...props
}: RequestStackProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const element = box.current;
    if (!element) return;
    setMore(
      element.scrollHeight - element.scrollTop - element.clientHeight > 1,
    );
  }, []);
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [measure]);
  return (
    <div
      data-slot="request-stack"
      className={cn(
        "min-w-0 overflow-hidden border bg-card",
        joined ? "rounded-t-card border-b-0" : "rounded-card",
        className,
      )}
      {...props}
    >
      <div
        ref={box}
        data-more={more || undefined}
        onScroll={measure}
        className="max-h-[min(60vh,28.75rem)] overflow-y-auto overscroll-contain data-more:[mask-image:linear-gradient(#000_calc(100%-1.25rem),transparent)]"
      >
        {count === undefined ? null : (
          <p className="m-0 px-3 pt-2 text-caption text-muted-foreground leading-4">
            {count}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}
