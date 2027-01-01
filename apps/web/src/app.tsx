import { QueryClientProvider } from "@tanstack/react-query";
import {
  Link,
  type RouterHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { type RenderLink, WerftProvider } from "@werft-ai/react";
import {
  cn,
  SettingRowLabelsProvider,
  TimeDisplayProvider,
} from "@werft-ai/ui";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTimeDisplay } from "./components/time-display.ts";
import { useToast } from "./components/toast.tsx";
import { I18nProvider, type Locale, useI18n } from "./i18n/i18n.tsx";
import { createAppRouter } from "./router.tsx";
import { createServices, type Services } from "./services.tsx";

export interface AppProps {
  readonly services?: Services;
  readonly history?: RouterHistory;
  readonly locale?: Locale;
}

// The parts set their own underline; the colour defaults to the link colour.
const renderLink: RenderLink = ({
  to,
  id,
  children,
  className,
  title,
  "aria-label": label,
}) =>
  to === "agent" ? (
    <Link
      to="/agents/$id"
      params={{ id }}
      // A parent path counts as active by default; an agent link names no tab.
      activeOptions={{ exact: true }}
      className={cn("text-link", className)}
      title={title}
      aria-label={label}
    >
      {children}
    </Link>
  ) : to === "account" ? (
    <Link
      to="/account"
      hash={id}
      className={cn("text-link", className)}
      title={title}
      aria-label={label}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/sessions/$id"
      params={{ id }}
      className={cn("text-link", className)}
      title={title}
      aria-label={label}
    >
      {children}
    </Link>
  );

function Platform({
  services,
  children,
}: {
  readonly services: Services;
  readonly children: ReactNode;
}) {
  const { locale, t } = useI18n();
  const rowLabels = useMemo(
    () => ({
      on: t("limits.switch.on"),
      off: t("limits.switch.off"),
      details: t("common.more"),
      close: t("common.close"),
    }),
    [t],
  );
  // Read at call time: App sets services.onUnauthorized once its router exists.
  const onUnauthorized = useCallback(
    () => services.onUnauthorized(),
    [services],
  );
  return (
    <WerftProvider
      client={services.client}
      locale={locale}
      renderLink={renderLink}
      onUnauthorized={onUnauthorized}
      {...(services.eventRetry ? { eventRetry: services.eventRetry } : {})}
    >
      <SettingRowLabelsProvider value={rowLabels}>
        <TimeDisplayProvider value={useTimeDisplay()}>
          {children}
        </TimeDisplayProvider>
      </SettingRowLabelsProvider>
    </WerftProvider>
  );
}

/** Says that a key in what the person wrote was masked, whichever screen sent it. */
function MaskedNotice({ services }: { readonly services: Services }) {
  const { t } = useI18n();
  const { notify, toast } = useToast(t("common.dismiss"));
  useEffect(() => {
    services.onMasked = () => notify(t("common.reasonMasked"), { at: "top" });
    return () => {
      services.onMasked = () => {};
    };
  }, [services, notify, t]);
  return toast;
}

export function App({ services: given, history, locale }: AppProps) {
  const [services] = useState(() => given ?? createServices());
  const [router] = useState(() => {
    const created = createAppRouter(services, history);
    services.onUnauthorized = () => {
      const { pathname, href } = created.state.location;
      if (pathname === "/login" || pathname === "/bootstrap") return;
      services.queryClient.clear();
      void created.navigate({ to: "/login", search: { redirect: href } });
    };
    return created;
  });
  return (
    <I18nProvider {...(locale ? { locale } : {})}>
      <QueryClientProvider client={services.queryClient}>
        <Platform services={services}>
          <RouterProvider router={router} />
          <MaskedNotice services={services} />
        </Platform>
      </QueryClientProvider>
    </I18nProvider>
  );
}
