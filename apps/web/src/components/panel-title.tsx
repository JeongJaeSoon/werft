import {
  PageBreadcrumb,
  PageBreadcrumbLink,
  PageHeader,
  usePanelPage,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

/**
 * The name of what a list opened. In the list's place it is the page's title,
 * with the way back to the list above it; in a sheet it heads the sheet.
 */
export function PanelTitle({
  under,
  aside,
  children,
}: {
  /** The list's screen. */
  readonly under: MessageKey;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const page = usePanelPage();
  const title = useRef<HTMLHeadingElement>(null);
  const shown = page !== null;
  useEffect(() => {
    // Not from a field of the page's own that asked for it.
    if (
      shown &&
      !title.current
        ?.closest("[data-slot=detail-panel-page]")
        ?.contains(document.activeElement)
    )
      title.current?.focus({ preventScroll: true });
  }, [shown]);
  if (!page)
    return (
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="m-0 min-w-0 font-semibold text-part [overflow-wrap:anywhere]">
          {children}
        </h2>
        {aside}
      </div>
    );
  return (
    <PageHeader
      className="-mb-1 md:mb-1"
      titleRef={title}
      title={children}
      titleAside={aside}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          {under === "menu.teams" ? null : (
            <span>{t("menu.workspaceSettings")}</span>
          )}
          <PageBreadcrumbLink asChild>
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0"
              onClick={page.close}
            >
              {t(under)}
            </button>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    />
  );
}
