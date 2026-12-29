import {
  approvalFieldsOf,
  GITHUB_TOOL_PREFIX,
  isRecord,
} from "@werft-ai/contracts";
import { maskForReader, storable } from "@werft-ai/system";

/**
 * The fields of `input` that decide what the GitHub tool `name` does, of those
 * `hidden` picks. None for a tool that is not in the table.
 */
export function hiddenFields(
  name: string,
  input: unknown,
  hidden: (field: string, value: unknown) => boolean,
): string[] {
  if (!name.startsWith(GITHUB_TOOL_PREFIX) || !isRecord(input)) return [];
  const kinds = approvalFieldsOf(name);
  if (kinds === undefined) return [];
  return Object.keys(input).filter(
    (field) => kinds[field] !== "text" && hidden(field, input[field]),
  );
}

/**
 * Arguments as an approval card shows them: masked as the worker masks them,
 * with the characters storage keeps.
 */
export function shownInput(
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(maskForReader(args)), storable);
}

/**
 * What the agent is told when a card cannot show what a call does: the fields,
 * never their values, and what a person can do instead.
 */
export function maskedFieldsMessage(fields: readonly string[]): string {
  return `The call was not run: ${fields.join(", ")} holds a value that is masked on the approval card, so a person cannot see what they would approve. The same call is refused every time, so do not repeat it. Tell the person which field it is, without its value, and that they can do this on GitHub themselves.`;
}
