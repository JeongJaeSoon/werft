import { RequestPages, RequestStack } from "@werft-ai/ui";
import { type JSX, type ReactNode, useEffect, useState } from "react";

import { useBlockText } from "./text.ts";

/** Which of several waiting requests is in view, by their ids. */
export interface RequestView {
  /** Undefined while none waits. */
  readonly id: string | undefined;
  readonly at: number;
  readonly ids: readonly string[];
  readonly see: (id: string) => void;
}

/**
 * One request in view at a time. It stays in view while others come and go;
 * once it goes itself, the one that takes its place is.
 */
export function useRequestView(ids: readonly string[]): RequestView {
  const [viewed, setViewed] = useState<{ id: string; at: number } | null>(null);
  const found = viewed === null ? -1 : ids.indexOf(viewed.id);
  const at =
    found >= 0 ? found : Math.max(0, Math.min(viewed?.at ?? 0, ids.length - 1));
  const id = ids[at];
  useEffect(() => {
    if (id !== undefined) setViewed({ id, at });
  }, [id, at]);
  return {
    id,
    at,
    ids,
    see: (one) => setViewed({ id: one, at: Math.max(0, ids.indexOf(one)) }),
  };
}

/** The way through several requests; nothing where one waits alone. */
export function RequestViewPages({
  view: { ids, at, see },
}: {
  readonly view: RequestView;
}): ReactNode {
  const { t } = useBlockText();
  if (ids.length < 2) return null;
  return (
    <RequestPages
      label={t("request.waiting", { count: ids.length })}
      at={at + 1}
      total={ids.length}
      previousLabel={t("request.previous")}
      nextLabel={t("request.next")}
      onMove={(to) => {
        const id = ids[to - 1];
        if (id !== undefined) see(id);
      }}
    />
  );
}

/**
 * One card on the message box for what several sessions wait for, each drawn
 * by its own `PendingAnswers` given the same `view` as `among`.
 */
export function SharedRequests({
  view,
  children,
}: {
  readonly view: RequestView;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <RequestStack
      // With none left it may still say how the last answer went.
      className={view.id === undefined ? "border-0 bg-transparent" : undefined}
      pages={<RequestViewPages view={view} />}
    >
      {children}
    </RequestStack>
  );
}
