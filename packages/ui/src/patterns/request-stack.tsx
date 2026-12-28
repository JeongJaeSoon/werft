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
  /** `RequestPages`, where several wait. */
  readonly pages?: ReactNode;
  /** The message box stands right under it: the two are drawn as one card. */
  readonly joined?: boolean;
  /** The request in view, in a list. */
  readonly children: ReactNode;
};

/**
 * What waits for an answer, in one box over the message box. It takes at most
 * two thirds of the window and scrolls inside, its end faded while there is
 * more below, but never the answers.
 */
export function RequestStack({
  pages,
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
        className="@container max-h-[min(66vh,35rem)] overflow-y-auto overscroll-contain data-more:after:pointer-events-none data-more:after:sticky data-more:after:bottom-0 data-more:after:block data-more:after:h-3 data-more:after:-mt-3 data-more:after:bg-linear-to-t data-more:after:from-card data-more:after:to-transparent data-more:after:content-['']"
      >
        {pages}
        {children}
      </div>
    </div>
  );
}
