import {
  type BudgetRootKind,
  type TurnRequester,
  userIdSchema,
} from "@werft-ai/contracts";
import type { BudgetAmount } from "./ports/budget-ledger.ts";

/**
 * The root of the chain a call serves: who started it. A key is the API key
 * that started it, a personal one kept with the person who made it. The root
 * says which line of the agent's budget holds the call (admitsBudgetReserve),
 * never whose account it is.
 */
export type BudgetRoot =
  | { kind: "user"; userId: string }
  | {
      kind: "key";
      keyKind: "personal" | "agent" | "operator";
      createdByUserId: string | null;
    }
  // An allowed Slack bot's message: an outside request, as a key with no
  // person.
  | { kind: "slack_bot" }
  | { kind: "none" };

/**
 * Whose account a reservation is held on. A new one is the agent's; `user`
 * and `team` are read back from a reservation made before agents had
 * accounts, which settles where it was held.
 */
export type BudgetOwner =
  | { kind: "user"; userId: string }
  | { kind: "team"; teamId: string }
  | { kind: "agent"; agentId: string };

/**
 * Where a call is charged, and the root kind kept beside it. `owner` is null
 * for a call with no agent to charge.
 */
export type BudgetChoice = {
  rootKind: BudgetRootKind;
  owner: BudgetOwner | null;
};

/**
 * Every call is charged to its agent, whoever started it. `agentId` is the
 * agent as the caller read it, null when there is none.
 */
export function chooseBudgetAccount(
  root: BudgetRoot,
  agentId: string | null,
): BudgetChoice {
  return {
    rootKind: root.kind,
    owner: agentId === null ? null : { kind: "agent", agentId },
  };
}

/** A turn's requester columns as stored, its credential unparsed. */
export type StoredTurnRequester = {
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: unknown;
};

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * The root a running turn's calls are charged to. A push follow-up is the
 * agent's turn, and its root is the push request's (requester_auth.root); so
 * is one a comment on GitHub asked for, whose root is the person it runs for.
 * Every other turn, a carried one too, holds its root in its own columns.
 * Null when they say nothing this can read: such a call is held on the
 * session's limit alone, never refused as the agent's own work.
 */
export function budgetRootOfTurn(turn: StoredTurnRequester): BudgetRoot | null {
  const auth = objectOf(turn.requesterAuth);
  if (auth?.method !== "push_decision" && auth?.method !== "github_mention") {
    return rootOfColumns(turn);
  }
  const root = objectOf(auth.root);
  if (root === null) return null;
  const asked = {
    requesterKind:
      typeof root.requester_kind === "string" ? root.requester_kind : null,
    requesterId:
      typeof root.requester_id === "string" ? root.requester_id : null,
    requesterAuth: root.requester_auth ?? null,
  };
  // Roots never nest; one that says it is a push decision is not read.
  if (objectOf(asked.requesterAuth)?.method === "push_decision") return null;
  return rootOfColumns(asked);
}

function rootOfColumns(turn: StoredTurnRequester): BudgetRoot | null {
  const kind = turn.requesterKind as TurnRequester["kind"] | null;
  const method = objectOf(turn.requesterAuth)?.method;
  switch (kind) {
    case "user": {
      const userId = userIdSchema.safeParse(turn.requesterId);
      if (!userId.success) return null;
      // A personal key's requester is the person who made it.
      return method === "personal_key"
        ? { kind: "key", keyKind: "personal", createdByUserId: userId.data }
        : { kind: "user", userId: userId.data };
    }
    case "api_key":
      return {
        kind: "key",
        keyKind: method === "agent_key" ? "agent" : "operator",
        createdByUserId: null,
      };
    case "slack_bot":
      return { kind: "slack_bot" };
    case "agent":
    case "routine":
      return { kind: "none" };
    default:
      return null;
  }
}

/** A monthly budget, in dollars alone. */
export type BudgetLimit = { costUsd: number };

/** An agent's monthly budget: 0 with no row. */
export function agentBudgetOf(stored: BudgetLimit | null): BudgetLimit {
  return { costUsd: stored?.costUsd ?? 0 };
}

/** One account period as its row keeps it. */
export type BudgetHeld = { spent: BudgetAmount; reserved: BudgetAmount };

/**
 * The share of a limit, in percent, past which a reserve of root kind `none`
 * (no person and no key behind it) is refused: the agent's own work stops first
 * and leaves the rest of the month to the people and keys the account also
 * serves.
 */
export const ROOT_NONE_LIMIT_PERCENT = 80;

/** The share of its limit, in percent, a call of `rootKind` may reach. */
export const budgetLinePercent = (rootKind: BudgetRootKind): number =>
  rootKind === "none" ? ROOT_NONE_LIMIT_PERCENT : 100;

/**
 * Whether an agent's budget, as read, takes its own work: not once that work
 * has stopped, which a budget of 0 always has. The judgment is the one a
 * reserve of nothing gets, read from the same account.
 */
export function budgetTakesAgentWork(
  read: Parameters<typeof agentWorkBudget>[0],
): boolean {
  return agentWorkBudget(read) === "takes";
}

/**
 * Whether it takes work a person asked for: not once the whole of it is used,
 * or a call was refused as larger than what is left.
 */
export function budgetTakesAskedWork(
  read: {
    limit: { costUsd: number };
    usage: { costUsd: { stopped: boolean }; shortOfPercent: number | null };
  } | null,
): boolean {
  return (
    read !== null &&
    read.limit.costUsd > 0 &&
    !read.usage.costUsd.stopped &&
    read.usage.shortOfPercent !== 100
  );
}

/**
 * How an agent's budget, as read, stands for its own work: `takes` it,
 * `short` (the month's use has stopped that work, which passes), or `none`
 * (a budget of 0, which only a person raises).
 */
export function agentWorkBudget(
  read: {
    limit: { costUsd: number };
    usage: { costUsd: { agentStopped: boolean } };
  } | null,
): "takes" | "short" | "none" {
  if (read === null || read.limit.costUsd === 0) return "none";
  return read.usage.costUsd.agentStopped ? "short" : "takes";
}

/**
 * Whether one more reserve fits. Spent, held (an unknown end included) and the
 * new reserve together must stay under the limit, the predicate the session
 * limits use (limitsReached): a limit is reached once the sum gets to it, so
 * a limit of 0 always is. Root kind `none` is held to
 * ROOT_NONE_LIMIT_PERCENT of it. An agent always has a limit (agentBudgetOf);
 * a call with none is charged to no agent, and there only work nobody asked
 * for is refused.
 */
export function admitsBudgetReserve(input: {
  rootKind: BudgetRootKind;
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
  reserve: BudgetAmount;
}): boolean {
  const { limit, held, reserve } = input;
  if (limit === null) return input.rootKind !== "none";
  // Summed as integers, micro-USD at the columns' scale, so a sum that
  // reaches the limit exactly is never read as just under it.
  const used = [held?.spent, held?.reserved, reserve].reduce(
    (total, amount) => total + (amount ? BigInt(microsOf(amount.costUsd)) : 0n),
    0n,
  );
  const percent = BigInt(budgetLinePercent(input.rootKind));
  // used / limit < percent / 100, in integers.
  return used * 100n < BigInt(microsOf(limit.costUsd)) * percent;
}

/**
 * Why admitsBudgetReserve refused a reserve: the budget is 0 (`zero`), only
 * what running calls hold is in its way (`held`), what the account spent
 * already reaches its line (`spent`), or money is left but less than this
 * call's reserve (`reserve`). The same sums; it judges nothing
 * admitsBudgetReserve does not. `held` alone passes with no one's help: the
 * calls that hold it end. A reservation of unknown end (`unknownHeld`) has no
 * call left to give it back, so it stands with what was spent.
 */
export type BudgetRefusalReason = "zero" | "held" | "spent" | "reserve";

export function budgetRefusalReason(input: {
  rootKind: BudgetRootKind;
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
  /** The part of `held.reserved` whose calls' ends are unknown. */
  unknownHeld: BudgetAmount;
  reserve: BudgetAmount;
}): BudgetRefusalReason {
  if (input.limit?.costUsd === 0) return "zero";
  const onceTheyEnd = {
    ...input,
    held: input.held && { ...input.held, reserved: input.unknownHeld },
  };
  if (admitsBudgetReserve(onceTheyEnd)) return "held";
  return admitsBudgetReserve({
    ...onceTheyEnd,
    reserve: { costUsd: 0, tokens: 0 },
  })
    ? "reserve"
    : "spent";
}

/**
 * What is left of the budget under the line a call of `rootKind` is held to,
 * in USD: the amount a reserve admitsBudgetReserve refused did not fit in.
 * Null with no budget.
 */
export function budgetLeftUsd(input: {
  rootKind: BudgetRootKind;
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
}): number | null {
  if (input.limit === null) return null;
  const percent = budgetLinePercent(input.rootKind);
  const line = Math.floor((microsOf(input.limit.costUsd) * percent) / 100);
  const used =
    microsOf(input.held?.spent.costUsd ?? 0) +
    microsOf(input.held?.reserved.costUsd ?? 0);
  return Math.max(0, line - used) / 1_000_000;
}

/** A cost at the ledger's scale (six decimals), as an integer. */
export const microsOf = (costUsd: number): number =>
  Math.round(costUsd * 1_000_000);

/**
 * Refuses what the ledger must not hold: a cost that is not a finite,
 * non-negative number, or tokens that are not a non-negative safe integer.
 * A NaN would pass every comparison and turn a limit off.
 */
export function assertBudgetAmount({ costUsd, tokens }: BudgetAmount): void {
  if (!(Number.isFinite(costUsd) && costUsd >= 0)) {
    throw new RangeError(
      `budget cost must be a finite amount >= 0: ${costUsd}`,
    );
  }
  if (!(Number.isSafeInteger(tokens) && tokens >= 0)) {
    throw new RangeError(
      `budget tokens must be a safe integer >= 0: ${tokens}`,
    );
  }
}
