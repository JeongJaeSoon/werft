import type { ReceiptRead, TurnSummary } from "@werft-ai/contracts";
import {
  checkedByRules,
  checkedWith,
  maskForReader,
  SecretFilterError,
  type WorkspaceRulesOf,
  withheldTextFor,
} from "@werft-ai/system";
import { routineNameFor } from "../access-control/index.ts";

/**
 * How a run's input begins, for a turn that took one on without being the
 * routine's own, such as one a person carries on.
 */
const RUN_INPUT = /\bThis is a scheduled (?:look-around )?run of a routine\b/;

export const holdsRunInput = (message: string): boolean =>
  RUN_INPUT.test(message);

type Words = Pick<TurnSummary, "message"> &
  Partial<Pick<TurnSummary, "routine" | "person_message" | "brief">>;

/**
 * The turns with what a routine asked its run as people read it: with what the
 * masking rules find hidden, whoever wrote the routine. What could not be
 * checked is withheld.
 */
export async function withRunWordsShown<T extends Words>(
  rulesOf: WorkspaceRulesOf | undefined,
  sessionId: string,
  turns: readonly T[],
): Promise<T[]> {
  const ofRun = turns.filter(
    ({ routine, message }) => routine != null || holdsRunInput(message),
  );
  if (ofRun.length === 0) return [...turns];
  const rules = (await rulesOf?.({ sessionId })) ?? null;
  const shown = new Map(
    await Promise.all(
      ofRun.map(async (turn) => {
        const { message, person_message, brief } = turn;
        const words = {
          message,
          ...(person_message != null && { person_message }),
          ...(brief && { brief }),
        };
        try {
          const masked = await checkedWith(rules && { rules }, () =>
            maskForReader(words),
          );
          return [turn, { ...turn, ...masked }] as const;
        } catch (error) {
          if (!(error instanceof SecretFilterError)) throw error;
          const { person_message: _, brief: __, ...rest } = turn;
          return [
            turn,
            { ...rest, message: withheldTextFor(message) } as T,
          ] as const;
        }
      }),
    ),
  );
  return turns.map((turn) => shown.get(turn) ?? turn);
}

/**
 * A receipt of a routine's making with its name as everyone who may read the
 * receipt does: with what the masking rules find hidden.
 */
export async function withRoutineNameShown(
  rulesOf: WorkspaceRulesOf | undefined,
  workspaceId: string,
  receipt: ReceiptRead,
): Promise<ReceiptRead> {
  const { operation, result } = receipt;
  if (
    operation !== "create_routine" ||
    typeof result !== "object" ||
    result === null ||
    !("name" in result) ||
    typeof result.name !== "string"
  ) {
    return receipt;
  }
  const name = await routineNameFor(
    checkedByRules(rulesOf),
    workspaceId,
    { name: result.name, nameShownTo: null },
    null,
  );
  return { ...receipt, result: { ...result, name } };
}
