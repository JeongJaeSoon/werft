import type { WayBackIn } from "@werft-ai/contracts";
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

/** What is said of a member who cannot sign in another way and connect it. */
export const NO_OTHER_WAY = {
  none: "members.companyAccount.noWayIn",
  earlier: "members.companyAccount.onlyEarlier",
} as const;

/**
 * That a member's company account came apart; opened, what to do about it.
 * With no `provider`, that they are to connect one, whichever they use now.
 */
export function CompanyAccountApart({
  name,
  provider,
  off,
  wayIn,
}: {
  wayIn: WayBackIn | null;
  name: string;
  provider: string | null;
  /** The member is disabled, or cannot sign in. */
  off: boolean;
}) {
  const { t } = useI18n();
  const stuck = wayIn === "none" || wayIn === "earlier" ? wayIn : null;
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
        {provider === null ? (
          t(
            stuck === null
              ? "members.companyAccount.toConnect"
              : "members.companyAccount.toConnectStuck",
          )
        ) : stuck === null ? (
          t(
            off
              ? "members.companyAccount.apartOff"
              : "members.companyAccount.apartIn",
            { provider },
          )
        ) : off ? (
          <>
            <span className="block">
              {t("members.companyAccount.apartStaysOff", { provider })}
            </span>
            <span className="mt-2 block">{t(NO_OTHER_WAY[stuck])}</span>
          </>
        ) : (
          t("members.companyAccount.apartInStuck", { provider })
        )}
      </TooltipContent>
    </Tooltip>
  );
}
