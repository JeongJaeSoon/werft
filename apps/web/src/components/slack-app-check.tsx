import { Button, Code, Link, StatusText, Text } from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/** Where Slack lists the apps a person made or collaborates on. */
const SLACK_APP_LIST = "https://api.slack.com/apps";

/**
 * A Slack app Werft cannot tell the state of: what a person looks for in
 * Slack, then the button that goes on once they have. Without an action the
 * reader is someone who can only wait for an admin.
 */
export function SlackAppCheck({
  name,
  appId = null,
  action,
  children,
}: {
  readonly name: string;
  readonly appId?: string | null;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 text-control">
          <Text as="span" weight="medium" className="wrap-anywhere">
            {name}
          </Text>
          {appId ? (
            <Code className="text-muted-foreground">{appId}</Code>
          ) : null}
          <StatusText status="wait">{t("slack.state.uncertain")}</StatusText>
        </span>
        <Text variant="sub">{children}</Text>
      </div>
      {action ? (
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link
              href={SLACK_APP_LIST}
              target="_blank"
              newTabLabel={t("slack.newTab")}
              className="text-foreground hover:no-underline"
            >
              {t("slack.appCheck.openList")}
              <ExternalLink aria-hidden="true" />
            </Link>
          </Button>
          {action}
        </div>
      ) : null}
    </div>
  );
}
