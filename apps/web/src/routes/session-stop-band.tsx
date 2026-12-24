import { cn, Text } from "@werft-ai/ui";
import type { ComponentProps, ReactNode } from "react";

/**
 * A stopped session's band: what its requester reads and who, when and why
 * under it, with the one way on beside the words, or under them where the
 * line is too narrow for both.
 */
export function SessionStopBand({
  title,
  meta,
  action,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  readonly title: ReactNode;
  readonly meta: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div
      data-slot="session-stop-band"
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-(color:--werft-tone-danger-border) px-3 py-2.5 text-description",
        className,
      )}
      {...props}
    >
      <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
        <Text as="p" className="m-0 font-medium text-foreground">
          {title}
        </Text>
        <Text as="p" variant="meta" className="m-0 text-muted-foreground">
          {meta}
        </Text>
      </div>
      {action ? (
        <div className="flex flex-wrap items-center gap-2">{action}</div>
      ) : null}
    </div>
  );
}
