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

type PolicyDeps = NonNullable<Parameters<typeof createAuthorizationPolicy>[0]>;

/**
 * createAuthorizationPolicy, which can also decide for one read, over the
 * stores `readDeps` makes for that read. What answers for many sessions or
 * requests at once is such a read by itself.
 */
export function createReadingPolicy(
  deps: PolicyDeps,
  readDeps: () => Partial<PolicyDeps> = () => ({}),
) {
  const forOneRead = () => {
    const read = { ...deps, ...readDeps() };
    return createAuthorizationPolicy({
      ...read,
      identity: askedOnce(read.identity ?? authenticatedIdentity),
      agents: askedOnce(read.agents ?? noAgentAuthority),
      ...(read.permissions && { permissions: askedOnce(read.permissions) }),
      ...(read.slackGuests && { slackGuests: askedOnce(read.slackGuests) }),
      ...(read.linkedSlack && { linkedSlack: askedOnce(read.linkedSlack) }),
      ...(read.sessions && { sessions: askedOnce(read.sessions) }),
      ...(read.channelMembers && {
        channelMembers: askedOnce(read.channelMembers),
      }),
    });
  };
  return {
    ...createAuthorizationPolicy(deps),
    forOneRead,
    privateChannelsOf: (
      ...asked: Parameters<
        NonNullable<AuthorizationPolicy["privateChannelsOf"]>
      >
    ) => forOneRead().privateChannelsOf(...asked),
    conversationViewerOf: (
      ...asked: Parameters<
        NonNullable<AuthorizationPolicy["conversationViewerOf"]>
      >
    ) => forOneRead().conversationViewerOf(...asked),
    answerableAmong: (
      ...asked: Parameters<NonNullable<AuthorizationPolicy["answerableAmong"]>>
    ) => forOneRead().answerableAmong(...asked),
  };
}

/** The store, answering a call it has had before with the answer it gave. */
export function askedOnce<T extends object>(store: T): T {
  const asked = new Map<string, { args: unknown[]; answer: unknown }[]>();
  return new Proxy(store, {
    get(target, name) {
      const method = Reflect.get(target, name);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        // Alike as text is only where to look: a Set of any kind is `{}`.
        const key = `${String(name)} ${JSON.stringify(args)}`;
        const alike = asked.get(key) ?? [];
        const before = alike.find((call) => isDeepStrictEqual(call.args, args));
        if (before) return before.answer;
        const answer = method.apply(target, args);
        asked.set(key, [...alike, { args, answer }]);
        return answer;
      };
    },
  });
}
