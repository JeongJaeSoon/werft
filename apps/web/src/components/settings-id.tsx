import { Code, CopyButton, cn } from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { withNodes } from "./with-nodes.tsx";

const LONG_ID = /^sha256:[0-9a-f]{13,}$/;
// "sha256:" and twelve hex digits of the mono face. Clipped, not cut: the
// text stays whole for a screen reader, a selection and a find in the page.
// overflow-clip, unlike hidden, leaves the baseline with the sentence's.
const CLIPPED =
  "inline-block max-w-[19ch] overflow-clip whitespace-nowrap align-baseline";

type Translated = (vars: { settings: string }) => string;

/**
 * A translated line whose `{settings}` is their id, twelve hex digits
 * of it on screen, with a button after the line that copies all of it.
 * `copy={false}` where no button may sit.
 */
export function settingsLine(
  translate: Translated,
  id: string,
  { copy = true }: { readonly copy?: boolean } = {},
): ReactNode {
  return <SettingsLine key={id} translate={translate} id={id} copy={copy} />;
}

function SettingsLine({
  translate,
  id,
  copy,
}: {
  readonly translate: Translated;
  readonly id: string;
  readonly copy: boolean;
}) {
  const { t } = useI18n();
  // A clipboard that refuses leaves the whole id on screen, selected. Counted,
  // so that a second refusal selects it again.
  const [refusals, setRefusals] = useState(0);
  const refused = refusals > 0;
  const whole = useRef<HTMLElement>(null);
  useEffect(() => {
    if (refusals === 0 || !whole.current) return;
    whole.current.focus();
    window.getSelection()?.selectAllChildren(whole.current);
  }, [refusals]);
  if (!LONG_ID.test(id)) return translate({ settings: id });
  return (
    <>
      {withNodes((vars) => translate({ settings: vars.settings ?? "" }), {
        settings: (
          <Code
            ref={whole}
            size="inherit"
            tabIndex={refused ? -1 : undefined}
            data-settings-id=""
            className={cn(refused ? "wrap-anywhere" : CLIPPED)}
          >
            {id}
          </Code>
        ),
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
            label={t("agent.settingsId.copy")}
            copiedLabel={t("agent.card.copied")}
            description={id}
            onResult={(ok) => setRefusals((count) => (ok ? 0 : count + 1))}
          />
          {/* Mounted while empty, so the failure put in later is read out. */}
          <output className={refused ? "block" : "sr-only"}>
            {refused ? t("agent.card.copyFailed") : null}
          </output>
        </>
      ) : null}
    </>
  );
}
