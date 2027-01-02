import { buttonVariants, RowMenu, RowMenuItem } from "@werft-ai/ui";
import { ReasonButton } from "../auth/reason-button.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import type { useDecisionModelSetup } from "./decision-model.tsx";

interface RuleActionsProps {
  readonly setup: ReturnType<typeof useDecisionModelSetup>;
  /** Why no rule can be added now. */
  readonly reason: string | undefined;
  readonly onAdd: () => void;
}

/** What the rules' page can do as a whole, at the end of its title. */
export function RuleActions({ setup, reason, onAdd }: RuleActionsProps) {
  const { t } = useI18n();
  return (
    <>
      <ReasonButton
        className={buttonVariants({ variant: "outline" })}
        reason={setup.reason}
        onClick={(event) => setup.open(event.currentTarget)}
      >
        {t("decisionModel.setup")}
      </ReasonButton>
      <ReasonButton
        className={buttonVariants()}
        reason={reason}
        onClick={onAdd}
      >
        {t("achievementRules.addRule")}
      </ReasonButton>
    </>
  );
}

/** On a phone each list has its own add beside its name; the rest is here. */
export function PhoneRuleActions({ setup }: Pick<RuleActionsProps, "setup">) {
  const { t } = useI18n();
  return (
    <RowMenu label={t("agentSkills.actions")}>
      {(close) => (
        <RowMenuItem
          reason={setup.reason}
          onSelect={() => {
            const button = close();
            if (button) setup.open(button);
          }}
        >
          {t("decisionModel.setup")}
        </RowMenuItem>
      )}
    </RowMenu>
  );
}
