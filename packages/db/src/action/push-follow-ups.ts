// The three wordings the Slack decision wrote (two versions of the approved
// one), matched whole and nothing looser: a person's own message that merely
// starts like one of them, or differs by a sentence, is not ours to rewrite.
const LEGACY_SUBJECT = "push request \\S+ \\(repository [^,]+, branch [^)]+\\)";
const LEGACY_APPROVED_TAILS = [
  "wait a few seconds and call it again\\.",
  "with push_request_state approved or pushing, wait a few seconds and call it again\\. In any other state, calling it again will not change the answer: say what it answered instead\\.",
];
const LEGACY_APPROVED = new RegExp(
  `^Platform note: a person approved (${LEGACY_SUBJECT}) in Slack\\. The push runs in the background: call open_pull_request now, and if it answers not_pushed(?:, ${LEGACY_APPROVED_TAILS[0]}| ${LEGACY_APPROVED_TAILS[1]}) Then finish what you were asked to do\\.$`,
);
const LEGACY_REJECTED = new RegExp(
  `^Platform note: a person rejected (${LEGACY_SUBJECT}) in Slack, so nothing was pushed\\. Do not ask to push it again unless you are asked to\\. Say in one short reply that the push was rejected\\.$`,
);

/**
 * Turns queued before the wording became facts carry directives; the text is
 * rewritten when it is delivered.
 */
export function followUpFact(message: string): string {
  const approved = LEGACY_APPROVED.exec(message);
  if (approved?.[1] !== undefined) {
    return `A person approved ${approved[1]}. The push runs in the background.`;
  }
  const rejected = LEGACY_REJECTED.exec(message);
  if (rejected?.[1] !== undefined) {
    return `A person rejected ${rejected[1]}. Nothing was pushed.`;
  }
  return message;
}
