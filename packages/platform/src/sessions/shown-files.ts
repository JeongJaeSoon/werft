import {
  CHECKPOINT_CHANGE_PATH_MAX,
  type SessionCheckpoint,
  type TurnSummary,
} from "@werft-ai/contracts";
import type { WorkspaceRulesOf } from "@werft-ai/system";
import { shownFileNames } from "../secrets/index.ts";

/** The turns with the names of their agent's files as people read them. */
export async function withFileNamesShown<
  T extends Pick<TurnSummary, "sent_files" | "unsent_files">,
>(
  rulesOf: WorkspaceRulesOf | undefined,
  sessionId: string,
  turns: readonly T[],
): Promise<T[]> {
  const names = await shownFileNames(
    rulesOf,
    sessionId,
    turns.flatMap(({ sent_files = [], unsent_files = [] }) =>
      [...sent_files, ...unsent_files].map(({ path }) => path),
    ),
  );
  let at = 0;
  const next = () => names[at++];
  return turns.map((turn) => ({
    ...turn,
    ...(turn.sent_files && {
      sent_files: turn.sent_files.map((file) => ({ ...file, ...next() })),
    }),
    ...(turn.unsent_files && {
      unsent_files: turn.unsent_files.map((file) => ({
        ...file,
        path: next()?.path ?? file.path,
      })),
    }),
  }));
}

/** Checkpoints with the names of the files they changed as people read them. */
export async function withChangedNamesShown<
  T extends Pick<SessionCheckpoint, "changes">,
>(
  rulesOf: WorkspaceRulesOf | undefined,
  sessionId: string,
  checkpoints: readonly T[],
): Promise<T[]> {
  const paths = checkpoints.flatMap(({ changes }) =>
    (changes?.files ?? []).flatMap(({ path, previous_path }) =>
      previous_path === null ? [path] : [path, previous_path],
    ),
  );
  const names = await shownFileNames(rulesOf, sessionId, paths);
  let at = 0;
  const next = (path: string) =>
    (names[at++]?.path ?? path).slice(0, CHECKPOINT_CHANGE_PATH_MAX);
  return checkpoints.map((checkpoint) =>
    checkpoint.changes === null
      ? checkpoint
      : {
          ...checkpoint,
          changes: {
            ...checkpoint.changes,
            files: checkpoint.changes.files.map((file) => ({
              ...file,
              path: next(file.path),
              previous_path:
                file.previous_path === null ? null : next(file.previous_path),
            })),
          },
        },
  );
}
