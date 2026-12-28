import { Link, Text } from "@werft-ai/ui";
import type { ReactNode } from "react";

/** One notice between the messages; `href` is what it names, on GitHub. */
export function NoticeLine({
  time,
  text,
  href,
  children,
}: {
  readonly time: ReactNode;
  readonly text: string;
  readonly href?: string | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <Text variant="meta" className="text-center">
      {time} ·{" "}
      {href === undefined ? (
        text
      ) : (
        <Link href={href} target="_blank" rel="noreferrer">
          {text}
        </Link>
      )}
      {children}
    </Text>
  );
}
