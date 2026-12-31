import { useQueryClient } from "@tanstack/react-query";
import type { ApiClient, RetryTiming } from "@werft-ai/client";
import {
  type QueryScope,
  queryScopeFilter,
  withQueryScope,
} from "@werft-ai/core";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { forgetDrafts } from "./draft-store.ts";
import {
  defaultMessages,
  LOCALES,
  type Locale,
  type ModuleMessageKey,
  type ModuleMessages,
} from "./messages/index.ts";

/**
 * A place a module links to; the host app turns it into its own URL. Of
 * `account`, the reader's own settings, `id` names the section.
 */
export type LinkTarget =
  | { readonly to: "session" | "agent"; readonly id: string }
  | { readonly to: "account"; readonly id: "linked-accounts" };

export type RenderLink = (
  link: LinkTarget & {
    readonly children: ReactNode;
    // Set by a module's link; the host's anchor carries them as given.
    readonly className?: string;
    readonly title?: string;
    readonly "aria-label"?: string;
  },
) => ReactNode;

export interface WerftProviderProps {
  /** Made by the host app; the modules never build one. */
  readonly client: ApiClient;
  readonly locale: Locale;
  /** Replaces the default wording key by key. */
  readonly messages?: Partial<Record<ModuleMessageKey, string>>;
  readonly renderLink: RenderLink;
  /**
   * Called when a session event stream is refused for a missing login. Keep
   * it stable: a new function reopens every open stream.
   */
  readonly onUnauthorized?: () => void;
  /** Reconnect timing of session event streams; tests shorten it. */
  readonly eventRetry?: RetryTiming;
  readonly children: ReactNode;
}

export interface WerftContextValue {
  readonly client: ApiClient;
  readonly locale: Locale;
  /** The locale's default messages with the host's replacements applied. */
  readonly messages: ModuleMessages;
  readonly renderLink: RenderLink;
  readonly onUnauthorized?: () => void;
  readonly eventRetry?: RetryTiming;
}

/**
 * The full tag first, then its language part, ignoring case: a host that
 * passes `navigator.language` gets en for en-US. A locale the types do not
 * allow reads in Korean, not as blanks.
 */
function catalogFor(locale: string): ModuleMessages {
  const tag = String(locale).toLowerCase();
  const language = tag.split("-")[0];
  const found =
    LOCALES.find((known) => known === tag) ??
    LOCALES.find((known) => known === language);
  return defaultMessages[found ?? "ko"];
}

const WerftContext = createContext<WerftContextValue | null>(null);

/**
 * What every hook and block of this package reads. It sits inside the host's
 * QueryClientProvider, which owns the cache.
 */
export function WerftProvider({
  client,
  locale,
  messages,
  renderLink,
  onUnauthorized,
  eventRetry,
  children,
}: WerftProviderProps) {
  const value = useMemo<WerftContextValue>(
    () => ({
      client,
      locale,
      messages: { ...catalogFor(locale), ...messages },
      renderLink,
      ...(onUnauthorized ? { onUnauthorized } : {}),
      ...(eventRetry ? { eventRetry } : {}),
    }),
    [client, locale, messages, renderLink, onUnauthorized, eventRetry],
  );
  return <WerftContext value={value}>{children}</WerftContext>;
}

/**
 * Gives the tree below a client whose queries are cached under `scope`, the
 * signed-in principal and its workspace. When the scope changes, the tree
 * mounts afresh, so no observer's kept data or component state carries the
 * previous scope over, and what the previous one cached is dropped. Drafts any
 * other scope left in the tab are forgotten.
 */
export function QueryScopeProvider({
  scope,
  children,
}: {
  readonly scope: QueryScope;
  readonly children: ReactNode;
}) {
  const parent = useWerft();
  const queryClient = useQueryClient();
  const { actor, workspace } = scope;
  const value = useMemo<WerftContextValue>(
    () => ({
      ...parent,
      client: withQueryScope(parent.client, { actor, workspace }),
    }),
    [parent, actor, workspace],
  );
  const previous = useRef<QueryScope | null>(null);
  useEffect(() => {
    const before = previous.current;
    if (before && (before.actor !== actor || before.workspace !== workspace)) {
      queryClient.removeQueries(queryScopeFilter(before));
    }
    previous.current = { actor, workspace };
    forgetDrafts({ actor, workspace });
  }, [queryClient, actor, workspace]);
  return (
    <WerftContext value={value}>
      <Fragment key={`${actor}\n${workspace}`}>{children}</Fragment>
    </WerftContext>
  );
}

/**
 * The provider's messages, or the Korean defaults outside one: a component
 * drawn without a provider still reads in words.
 */
export function useModuleMessages(): ModuleMessages {
  return useContext(WerftContext)?.messages ?? defaultMessages.ko;
}

/** The provider's locale, Korean outside one or for an unsupported one. */
export function useModuleLocale(): Locale {
  const locale = useContext(WerftContext)?.locale;
  return locale && Object.hasOwn(defaultMessages, locale) ? locale : "ko";
}

/** Null outside a provider, for a component that can be drawn without one. */
export function useOptionalWerft(): WerftContextValue | null {
  return useContext(WerftContext);
}

export function useWerft(): WerftContextValue {
  const value = useContext(WerftContext);
  if (!value) throw new Error("useWerft outside WerftProvider");
  return value;
}
