import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import { isRecord } from "@werft-ai/contracts";
import { lastPress, markRefused, RefusalNote } from "@werft-ai/ui";
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { type BlockText, useBlockText } from "../../blocks/text.ts";
import type { ModuleMessageKey } from "../../messages/index.ts";
import { useWerft } from "../../provider.tsx";
import { guidanceFor } from "../feedback/error-guidance.ts";

/** A file under `out/`, or one of a message or an answer. */
export type SessionFile = { readonly output: string } | { readonly id: string };

const hrefOf = (sessionId: string, file: SessionFile) => {
  const [list, name] =
    "output" in file ? ["outputs", file.output] : ["files", file.id];
  return `/v1/sessions/${encodeURIComponent(sessionId)}/${list}/${encodeURIComponent(name)}`;
};

const read = (
  client: ApiClient,
  id: string,
  file: SessionFile,
  signal: AbortSignal,
) =>
  "output" in file
    ? client.GET("/v1/sessions/{id}/outputs/{path}", {
        params: { path: { id, path: file.output } },
        parseAs: "blob",
        signal,
      })
    : client.GET("/v1/sessions/{id}/files/{file_id}", {
        params: { path: { id, file_id: file.id } },
        parseAs: "blob",
        signal,
      });

const HELD: Readonly<Record<string, ModuleMessageKey>> = {
  file_secret: "session.file.held.secret",
  file_too_large: "session.file.held.too_large",
  file_unchecked: "session.file.held.unchecked",
};

/** Why a download was refused, a masking rule by its name. */
function whyRefused(
  t: BlockText,
  locale: Parameters<typeof guidanceFor>[1],
  error: unknown,
): string {
  const failed = t("session.file.failed");
  if (!isApiError(error)) return failed;
  const details = isRecord(error.details) ? error.details : {};
  const held = HELD[String(details.reason_code)];
  if (held === undefined) return guidanceFor(error.code, locale) ?? failed;
  const rules = Array.isArray(details.rules) ? details.rules : [];
  return t(held, { rules: rules.join(", ") });
}

function save(page: Document, file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = page.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * A link that downloads a session's file, and what the server said where it
 * did not give it: a browser that follows such a link by itself tells no more
 * than that it failed.
 */
export function useFileDownload(
  sessionId: string | undefined,
  file: SessionFile,
  name: string,
): {
  readonly link: {
    readonly href: string;
    readonly download: string;
    readonly "aria-busy": true | undefined;
    readonly onClick: (event: MouseEvent) => void;
  };
  /** Why it was not given, in a note beside the link. */
  readonly refusal: ReactNode;
} {
  const { client } = useWerft();
  const { t, locale } = useBlockText();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function get(id: string, page: Document) {
    const controller = new AbortController();
    running.current = controller;
    const press = lastPress();
    setBusy(true);
    setError(null);
    try {
      // An empty file comes as no body at all.
      const body = (await unwrap(
        read(client, id, file, controller.signal),
      )) as unknown as Blob | undefined;
      if (!controller.signal.aborted) save(page, body ?? new Blob([]), name);
    } catch (refused) {
      if (!controller.signal.aborted) {
        markRefused(press);
        setError(refused);
      }
    } finally {
      running.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return {
    link: {
      href: sessionId === undefined ? "" : hrefOf(sessionId, file),
      download: name,
      "aria-busy": busy || undefined,
      onClick: (event) => {
        // A press that opens it elsewhere is the browser's.
        const elsewhere =
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
        if (event.defaultPrevented || elsewhere || sessionId === undefined)
          return;
        event.preventDefault();
        if (running.current === null)
          void get(sessionId, event.currentTarget.ownerDocument);
      },
    },
    refusal:
      error === null ? null : (
        <RefusalNote>{whyRefused(t, locale, error)}</RefusalNote>
      ),
  };
}

/** Why a file listed by another name than its own cannot be downloaded. */
export function HeldFileName({
  held,
}: {
  readonly held: "secret" | "unchecked";
}) {
  const { t } = useBlockText();
  return (
    <span className="text-destructive">
      {t(`session.file.heldName.${held}`)}
    </span>
  );
}
