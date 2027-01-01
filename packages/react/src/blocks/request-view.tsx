import { RequestPages, RequestStack } from "@werft-ai/ui";
import {
  type JSX,
  type ReactNode,
  useCallback,
  useReducer,
  useRef,
  useState,
} from "react";

import { useBlockText } from "./text.ts";

/** Which of several waiting requests is in view, by their ids. */
export interface RequestView {
  /** Undefined while none waits. */
  readonly id: string | undefined;
  readonly at: number;
  /** Those that wait, and those held. */
  readonly ids: readonly string[];
  readonly see: (id: string) => void;
  /** Keeps one where it is though the list drops it, until it is let go. */
  readonly hold: (id: string) => void;
  /** `later`: it stays for this drawing, as the list may yet bring it back. */
  readonly letGo: (id: string, later?: "later") => void;
}

/**
 * One request in view at a time, `first` to begin with. It stays in view while
 * others come and go; once it goes itself, the first of `listed` is, which
 * has waited longest.
 */
export function useRequestView(
  listed: readonly string[],
  first?: string,
): RequestView {
  const held = useRef(new Map<string, number>());
  const [, redraw] = useReducer((drawn: number) => drawn + 1, 0);
  const ids = [...listed];
  for (const [id, at] of held.current)
    if (!ids.includes(id)) ids.splice(at, 0, id);
  const [viewed, setViewed] = useState<{
    id: string;
    at: number;
    asked?: true;
  } | null>(first === undefined ? null : { id: first, at: 0, asked: true });
  const found = viewed === null ? -1 : ids.indexOf(viewed.id);
  // `asked`: one not listed yet leaves the one in view where it is.
  const from = viewed?.asked ? Math.min(viewed.at, ids.length - 1) : 0;
  const at = found >= 0 ? found : Math.max(0, from);
  const id = ids[at];
  // One asked for stays asked for until it is listed. While drawing, not in an
  // effect, so that a list just shown is not drawn again.
  const waitedFor = viewed?.asked === true && !listed.includes(viewed.id);
  if (
    id !== undefined &&
    !waitedFor &&
    (viewed?.id !== id || viewed.at !== at || viewed.asked)
  )
    setViewed({ id, at });
  const letGo = useCallback((one: string, later?: "later") => {
    if (held.current.delete(one) && later === undefined) redraw();
  }, []);
  return {
    id,
    at,
    ids,
    see: (one) => {
      const seen = ids.indexOf(one);
      setViewed({ id: one, at: seen < 0 ? at : seen, asked: true });
    },
    hold: (one) => {
      held.current.set(one, Math.max(0, ids.indexOf(one)));
    },
    letGo,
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
