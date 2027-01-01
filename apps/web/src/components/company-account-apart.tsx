import type { MemberRow } from "@werft-ai/contracts";
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

type CompanyAccount = NonNullable<MemberRow["company_account"]>;

/** Whether the member has no way to sign in for sure and connect an account. */
export const isStuck = (account: CompanyAccount | undefined) =>
  account?.way_in === "none" || account?.way_in === "earlier";

/** What an owner does about a member who is stuck. */
export function WayForStuck({
  account,
  off,
}: {
  readonly account: CompanyAccount;
  readonly off: boolean;
}) {
  const { t } = useI18n();
  if (account.way_in === "earlier")
    return t(
      off
        ? "members.companyAccount.onlyEarlier"
        : "members.companyAccount.onlyEarlierNow",
    );
  const withPassword = t(
    off
      ? "members.companyAccount.withPassword"
      : "members.companyAccount.withPasswordNow",
  );
  const without = t(
    off
      ? "members.companyAccount.withoutPassword"
      : "members.companyAccount.withoutPasswordNow",
  );
  const known = account.has_password ?? null;
  return (
    <>
      <span className="block">
        {t(
          off
            ? "members.companyAccount.noWayIn"
            : "members.companyAccount.noWayInNow",
        )}
      </span>
      {/* An older server does not say which of them it is. */}
      {known === null ? (
        <>
          <span className="mt-2 block">
            {t("members.companyAccount.ifPassword")} {withPassword}
          </span>
          <span className="mt-2 block">
            {t("members.companyAccount.ifNoPassword")} {without}
          </span>
        </>
      ) : (
        <span className="mt-2 block">{known ? withPassword : without}</span>
      )}
    </>
  );
}

/**
 * That a member's company account came apart; opened, what to do about it.
 * With no `unlinked_from`, that they are to connect one, whichever they use
 * now.
 */
export function CompanyAccountApart({
  name,
  account,
  off,
}: {
  readonly name: string;
  readonly account: CompanyAccount;
  /** The member is disabled, or cannot sign in. */
  readonly off: boolean;
}) {
  const { t } = useI18n();
  const provider = account.unlinked_from;
  const stuck = isStuck(account);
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
        {stuck ? (
          <>
            {provider === null ? null : (
              <span className="mb-2 block">
                {t(
                  off
                    ? "members.companyAccount.apartStaysOff"
                    : "members.companyAccount.apartInStuck",
                  { provider },
                )}
              </span>
            )}
            <WayForStuck account={account} off={off} />
          </>
        ) : provider === null ? (
          t("members.companyAccount.toConnect")
        ) : (
          t(
            off
              ? "members.companyAccount.apartOff"
              : "members.companyAccount.apartIn",
            { provider },
          )
        )}
      </TooltipContent>
    </Tooltip>
  );
}
