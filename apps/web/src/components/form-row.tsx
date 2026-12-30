import { Text } from "@werft-ai/ui";

/** A row's small print under its controls, read as one description. */
export function Notes({
  id,
  lines,
}: {
  readonly id: string;
  readonly lines: readonly string[];
}) {
  return (
    <div id={id} className="flex min-w-0 flex-col gap-2">
      {lines.map((line) => (
        <Text key={line} variant="meta">
          {line}
        </Text>
      ))}
    </div>
  );
}
