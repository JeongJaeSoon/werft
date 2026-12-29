import { isDeepStrictEqual } from "node:util";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
} from "./policy.ts";
import { authenticatedIdentity, noAgentAuthority } from "./policy-readers.ts";

/**
 * A policy that may be asked for one read's own: it decides as the other
 * does, but puts each question to its stores once and shares the answer
 * between that read's decisions. Made for a single request and dropped with
 * it; kept any longer it would go on allowing what has been taken away.
 */
export type ReadingPolicy = AuthorizationPolicy & {
  forOneRead?(): AuthorizationPolicy;
};

/** createAuthorizationPolicy, which can also decide for one read. */
export function createReadingPolicy(
  deps: NonNullable<Parameters<typeof createAuthorizationPolicy>[0]>,
) {
  return {
    ...createAuthorizationPolicy(deps),
    forOneRead: () =>
      createAuthorizationPolicy({
        ...deps,
        identity: askedOnce(deps.identity ?? authenticatedIdentity),
        agents: askedOnce(deps.agents ?? noAgentAuthority),
        ...(deps.sessions && { sessions: askedOnce(deps.sessions) }),
      }),
  };
}

/** The store, answering a call it has had before with the answer it gave. */
export function askedOnce<T extends object>(store: T): T {
  const calls: { name: PropertyKey; args: unknown[]; answer: unknown }[] = [];
  return new Proxy(store, {
    get(target, name) {
      const method = Reflect.get(target, name);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        const before = calls.find(
          (call) => call.name === name && isDeepStrictEqual(call.args, args),
        );
        if (before) return before.answer;
        const answer = method.apply(target, args);
        calls.push({ name, args, answer });
        return answer;
      };
    },
  });
}
