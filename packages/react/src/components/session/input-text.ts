import { isRecord, writesToAgent } from "@werft-ai/contracts";

/**
 * A tool's input as the reader sees it: indented JSON, else its string. What
 * another agent is sent is read as it is written, its line breaks kept.
 */
export function inputText(input: unknown, tool = ""): string {
  if (writesToAgent(tool) && isRecord(input)) {
    return Object.entries(input)
      .map(([name, value]) => {
        const text = typeof value === "string" ? value : inputText(value);
        return `${name}:${text.includes("\n") ? "\n" : " "}${text}`;
      })
      .join("\n");
  }
  try {
    return JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    return String(input);
  }
}
