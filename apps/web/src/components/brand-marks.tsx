import { cn, GitHubMark, SlackMark } from "@werft-ai/ui";

// The marks themselves live in @werft-ai/ui so the session table in
// @werft-ai/react can draw the Slack mark too; the console keeps importing
// them from here.
export { GitHubMark, SlackMark };

type MarkProps = { readonly className?: string };

/**
 * GitHub's mark takes the tile's text colour. The Slack mark goes on a tile as
 * it is, in its own colours.
 */
export function GitHubTileMark({ className }: MarkProps) {
  return (
    <GitHubMark
      className={cn(className, "text-(--werft-color-tile-foreground)")}
    />
  );
}
