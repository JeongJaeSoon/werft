import { CopyButton } from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { withNodes } from "./with-nodes.tsx";

const LONG_ID = /^(sha256:[0-9a-f]{12})[0-9a-f]+$/;

type Translated = (vars: { release: string }) => string;

/**
 * A translated line whose `{release}` is that release's id: twelve hex digits
 * on screen, the whole id to a screen reader and, from the button after the
 * line, to the clipboard. `copy={false}` where no button may sit.
 */
export function releaseLine(
  translate: Translated,
  id: string,
  { copy = true }: { readonly copy?: boolean } = {},
): ReactNode {
  return <ReleaseLine key={id} translate={translate} id={id} copy={copy} />;
}

function ReleaseLine({
  translate,
  id,
  copy,
}: {
  readonly translate: Translated;
  readonly id: string;
  readonly copy: boolean;
}) {
  const { t } = useI18n();
  // A clipboard that refuses leaves the whole id on screen to select.
  const [refused, setRefused] = useState(false);
  const short = LONG_ID.exec(id)?.[1];
  if (short === undefined) return translate({ release: id });
  const shown = refused ? (
    id
  ) : (
    // relative: holds the screen-reader text, which is absolute.
    <span className="relative">
      <span aria-hidden="true" title={id} className="whitespace-nowrap">
        {short}
      </span>
      {/* select-none: a selection over the line copies the id once. */}
      <span className="sr-only select-none">{id}</span>
    </span>
  );
  return (
    <>
      {withNodes((vars) => translate({ release: vars.release ?? "" }), {
        release: shown,
      })}
      {copy ? (
        <>
          {" "}
          <CopyButton
            value={id}
            variant="outline"
            size="sm"
            // Its own colour: the line may be an error's.
            className="align-middle text-foreground"
            iconClassName="size-3.5"
            label={t("release.copyId")}
            copiedLabel={t("agent.card.copied")}
            description={id}
            onResult={(ok) => setRefused(!ok)}
          />
        </>
      ) : null}
    </>
  );
}
