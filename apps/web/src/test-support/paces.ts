import type { QueryClient } from "@tanstack/react-query";

/** How soon the open queries whose key has `part` read again, as they stand. */
export const pacesOf = (queryClient: QueryClient, part: string) =>
  queryClient
    .getQueryCache()
    .findAll({ predicate: (query) => query.queryKey.includes(part) })
    .flatMap((query) =>
      query.observers.map((observer) => {
        const every = observer.options.refetchInterval;
        return typeof every === "function" ? every(query as never) : every;
      }),
    );
