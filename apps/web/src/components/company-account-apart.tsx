import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

/** That a member's company account came apart; opened, what to do about it. */
export function CompanyAccountApart({
  name,
  provider,
  off,
}: {
  name: string;
  provider: string;
  /** The member is disabled, or cannot sign in. */
  off: boolean;
}) {
  const { t } = useI18n();
  return (
    <Tooltip>
      <TooltipTrigger asChild={true}>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto whitespace-normal p-0 text-left"
          aria-label={t("members.companyAccount.apartFor", { name })}
          data-slot="company-account-apart"
        >
          {t("members.companyAccount.apart")}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {t(
          off
            ? "members.companyAccount.apartOff"
            : "members.companyAccount.apartIn",
          { provider },
        )}
      </TooltipContent>
    </Tooltip>
  );
}
