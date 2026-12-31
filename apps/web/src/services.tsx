import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { rootRouteId, useRouteContext } from "@tanstack/react-router";
import { type ApiClient, isApiError, type RetryTiming } from "@werft-ai/client";
import type {
  MASKED_HEADER_NAME,
  WEB_BUILD_HEADER_NAME,
} from "@werft-ai/contracts";
import { lastPress, markRefused, type Press, standing } from "@werft-ai/ui";
import { useSyncExternalStore } from "react";
import { createApiClient, type WebClientOptions } from "./api/client.ts";
import { isLaterBuild, justRefreshed, ownBuild } from "./new-version.ts";

// Spelled again because the web takes only types from contracts.
const maskedHeader: typeof MASKED_HEADER_NAME = "x-werft-masked";
const buildHeader: typeof WEB_BUILD_HEADER_NAME = "x-werft-web-build";

/**
 * What the app builds once at start. The client and the cache reach screens
 * through WerftProvider and QueryClientProvider; the rest is the
 * app's own and rides on the router's context.
 */
export interface Services {
  readonly client: ApiClient;
  readonly queryClient: QueryClient;
  /** Reconnect timing of session event streams; tests shorten it. */
  readonly eventRetry?: RetryTiming;
  /** How the skill repository page reads on during a check; tests shorten it. */
  readonly repositoryWait?: RepositoryWait;
  /** Set by the app once its router exists; a 401 anywhere calls it. */
  onUnauthorized: () => void;
  /**
   * Set by the app's notice; an answer saying a key was masked in what the
   * person wrote calls it.
   */
  onMasked: () => void;
  /**
   * Set by the root layout; a write refused after its screen was left calls
   * it, unless marked `meta.quiet`.
   */
  onLeftBehind: (error: Error) => void;
  /**
   * Leaves the app for another site (an identity provider's consent page).
   * `false` when the page stays where it is (the demo).
   */
  readonly leave: (url: string) => unknown;
  /** Whether a flow at a login provider is being started; see `useLeave`. */
  readonly leaving: Flag;
  /** Set for good once a server answers that serves a later console than this. */
  readonly newVersion: Flag;
}

interface RepositoryWait {
  readonly pollMs: number;
  readonly waitMs: number;
}

interface Flag {
  readonly get: () => boolean;
  readonly set: (next: boolean) => void;
  readonly subscribe: (follow: () => void) => () => void;
}

/**
 * A 401 from any query, or from any mutation not marked `meta.public` (login
 * and bootstrap answer 401 for a wrong password or token), means the session
 * is gone: cached data would keep showing the old identity otherwise.
 */
export function createServices(
  options: WebClientOptions & {
    readonly leave?: (url: string) => unknown;
    readonly eventRetry?: RetryTiming;
    readonly repositoryWait?: RepositoryWait;
  } = {},
): Services {
  const leaving = flag();
  const sentFrom = new WeakMap<
    object,
    { readonly press: Press | null; readonly path: string }
  >();
  // Back from the other site the browser restores the page as it was left
  // (bfcache), with this still set. The first show of a page is not that:
  // a start may already be out by then.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) leaving.set(false);
  });
  const services: Services = {
    // A production answer outside the contract is logged, not thrown: the
    // screen keeps the value as it came.
    client: createApiClient({
      validate: import.meta.env.DEV ? "strict" : "warn",
      ...options,
    }),
    ...(options.eventRetry ? { eventRetry: options.eventRetry } : {}),
    ...(options.repositoryWait
      ? { repositoryWait: options.repositoryWait }
      : {}),
    queryClient: new QueryClient({
      // The client already asks again for a read a gateway failed; a query
      // retrying on top would multiply that, and a mutation is never resent.
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
      queryCache: new QueryCache({
        onError: (error) => {
          if (isApiError(error, "UNAUTHORIZED")) services.onUnauthorized();
        },
      }),
      mutationCache: new MutationCache({
        onMutate: (_variables, mutation) => {
          sentFrom.set(mutation, {
            press: lastPress(),
            path: window.location.pathname,
          });
        },
        // Runs before the mutation's own handlers, so whatever they draw
        // stands by the button this write came from.
        onError: (error, _variables, _context, mutation) => {
          const from = sentFrom.get(mutation);
          markRefused(from?.press ?? null);
          if (
            from?.press &&
            mutation.meta?.quiet !== true &&
            from.path !== window.location.pathname &&
            standing(from.press) === null &&
            !isApiError(error, "UNAUTHORIZED")
          )
            services.onLeftBehind(error);
          if (
            mutation.meta?.public !== true &&
            isApiError(error, "UNAUTHORIZED")
          )
            services.onUnauthorized();
        },
      }),
    }),
    onUnauthorized: () => {},
    onMasked: () => {},
    onLeftBehind: () => {},
    leave: options.leave ?? ((url) => window.location.assign(url)),
    leaving,
    newVersion: flag(),
  };
  const own = ownBuild();
  services.client.use({
    onResponse({ response }) {
      const theirs = response.headers.get(buildHeader);
      if (own && theirs && isLaterBuild(theirs, own) && !justRefreshed())
        services.newVersion.set(true);
      // A refused request stored nothing, so there is nothing to tell.
      if (response.ok && response.headers.has(maskedHeader)) {
        services.onMasked();
      }
    },
  });
  return services;
}

export function useAppServices(): Services {
  return useRouteContext({ from: rootRouteId });
}

/**
 * Leaving for a flow at a login provider, and holding what starts one
 * meanwhile: from the moment a start is sent until the page is shown again.
 * The API keeps one such flow per browser, so a second start would replace
 * the flow the browser is on its way to, and the first callback would be
 * refused. `leaveFor` owns a start from its request to the departure: it
 * takes the hold, asks for the address, leaves, and lets go when the request
 * fails or the page stays. The hold is the app's and lives outside the query
 * cache: a screen replaced and mounted again finds it as it is, and so does
 * a sign-in or sign-out that clears the cache while a start is still out.
 */
export function useLeave(): readonly [
  held: boolean,
  leaveFor: (address: () => Promise<string>) => Promise<void>,
] {
  const { leave, leaving } = useAppServices();
  const held = useSyncExternalStore(leaving.subscribe, leaving.get);
  return [
    held,
    async (address) => {
      // A second start before the buttons are drawn as held.
      if (leaving.get()) return;
      leaving.set(true);
      let stays = true;
      try {
        stays = leave(await address()) === false;
      } finally {
        if (stays) leaving.set(false);
      }
    },
  ];
}

/** A value screens follow that outlives any of them. */
function flag(): Flag {
  let on = false;
  const followers = new Set<() => void>();
  return {
    get: () => on,
    set: (next) => {
      if (on === next) return;
      on = next;
      for (const follow of followers) follow();
    },
    subscribe: (follow) => {
      followers.add(follow);
      return () => void followers.delete(follow);
    },
  };
}
