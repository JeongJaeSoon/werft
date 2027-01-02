import { calledModel } from "../shared/called-model.ts";

type ReleaseWithSnapshot = {
  runtime_config_snapshot: Record<string, unknown>;
} | null;

// The model a release's sessions run unless they name another: its card's.
export function releaseModel(release: ReleaseWithSnapshot): string | undefined {
  const model = release?.runtime_config_snapshot.model;
  return typeof model === "string" ? model : undefined;
}

// The model a release's conversation turns call. Their permit opens this one
// alone, so it is the provider's name for it, whatever the card calls it.
export function releaseTurnModel(
  release: ReleaseWithSnapshot,
): string | undefined {
  const model = releaseModel(release);
  return model === undefined ? undefined : calledModel(model);
}

// The model a release's conversation judgments call: its card's judgment
// model, else its card's.
export function releaseJudgmentModel(
  release: ReleaseWithSnapshot,
): string | undefined {
  const model = release?.runtime_config_snapshot.judgment_model;
  return typeof model === "string"
    ? calledModel(model)
    : releaseTurnModel(release);
}
