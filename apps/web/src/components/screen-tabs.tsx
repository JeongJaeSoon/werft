import { Link, type LinkProps } from "@tanstack/react-router";
import { LinkTab, LinkTabs } from "@werft-ai/ui";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

export interface ScreenTab {
  readonly to: NonNullable<LinkProps["to"]>;
  readonly label: MessageKey;
  readonly count?: number | undefined;
  /** The count is of what waits for the reader. */
  readonly waits?: boolean | undefined;
}

/** The screens that share one page title, as tabs with an address each. */
export function ScreenTabs({
  label,
  current,
  tabs,
}: {
  readonly label: MessageKey;
  /** The address of the screen on show. */
  readonly current: ScreenTab["to"];
  readonly tabs: readonly ScreenTab[];
}) {
  const { t } = useI18n();
  return (
    // What the tabs switch starts 24px under their line, not a section's 32.
    <LinkTabs aria-label={t(label)} className="md:-mb-2.5">
      {tabs.map((tab) => (
        <LinkTab
          key={tab.to}
          asChild
          current={tab.to === current}
          count={tab.count}
          countTone={tab.waits ? "attention" : undefined}
        >
          <Link to={tab.to} activeOptions={{ exact: true }}>
            {t(tab.label)}
          </Link>
        </LinkTab>
      ))}
    </LinkTabs>
  );
}
