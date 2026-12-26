import { afterAll, beforeAll } from "bun:test";
import { SLACK_FEATURES, type SlackFeatureId } from "@werft-ai/contracts";

/**
 * For the tests of this file, the features as they will be once their scopes
 * are asked for: a feature that is `held` stays off whatever Slack granted.
 */
export function askForHeldSlackFeatures(...ids: SlackFeatureId[]): void {
  // The catalog is a constant to the code under test, not to its tests.
  const features = SLACK_FEATURES as unknown as Record<
    SlackFeatureId,
    { held?: true }
  >;
  const held = ids.filter((id) => features[id].held === true);
  beforeAll(() => {
    for (const id of held) delete features[id].held;
  });
  afterAll(() => {
    for (const id of held) features[id].held = true;
  });
}
