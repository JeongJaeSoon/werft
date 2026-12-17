import type { AgentDetail, AgentRelease } from "@werft-ai/contracts";
import { Button } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { PreviewDialog } from "../../components/agent-preview.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { AgentBudget } from "./budget.tsx";
import { CardEditor } from "./card-editor.tsx";
import { AgentDangerZone } from "./delete-agent.tsx";
import { EffectiveBehavior } from "./effective-behavior.tsx";
import { CardSummary } from "./overview.tsx";
import { type Placed, PlacedOutcome } from "./placement.tsx";

export function CardTab({
  detail,
  manages,
  placed,
  onOutcome,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly placed: Placed | null;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const [connectionId, setConnectionId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [previewing, setPreviewing] = useState<AgentRelease | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  // Closing the editor hands the keyboard back to the button that opened it.
  const editReturns = useRef(false);
  useEffect(() => {
    if (!editing && editReturns.current) {
      editReturns.current = false;
      editButton.current?.focus();
    }
  }, [editing]);
  return (
    <>
      <EffectiveBehavior detail={detail} manages={manages} />
      {/* The panel stays mounted, so an open editor keeps its input across tabs. */}
      {editing && manages ? (
        <CardEditor
          detail={detail}
          connectionId={connectionId}
          onConnectionChange={setConnectionId}
          result={<PlacedOutcome placed={placed} at="card" />}
          onOutcome={onOutcome}
          onPreview={setPreviewing}
          onClose={(cancelled) => {
            setEditing(false);
            editReturns.current = cancelled;
          }}
        />
      ) : (
        <>
          <CardSummary
            detail={detail}
            edit={
              manages ? (
                <Button
                  ref={editButton}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditing(true)}
                >
                  {t("agent.card.edit")}
                </Button>
              ) : null
            }
          />
          {placed?.at === "card" ? (
            <PlacedOutcome placed={placed} at="card" />
          ) : null}
        </>
      )}
      <AgentBudget agentId={detail.agent.id} />
      {manages ? <AgentDangerZone agent={detail.agent} /> : null}
      <PreviewDialog
        release={previewing}
        agentName={detail.agent.name}
        onClose={() => setPreviewing(null)}
        // The save that opened it closed the form and its button.
        returnTo={editButton}
      />
    </>
  );
}
