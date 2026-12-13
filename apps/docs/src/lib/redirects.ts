import list from "../../redirects.json";
import { i18n, type Locale } from "./i18n";
import { basePath } from "./shared";

/**
 * Pages that moved or were removed, from `apps/docs/redirects.json`. GitHub
 * Pages has no server redirects, so the build still writes a page at every old
 * path, in every language, that sends the browser on.
 *
 * Keys are old paths without language or trailing slash. A value is the new
 * path, or `{ "to": new path, "anchors": { "new path#section": [old ids] } }`
 * so old `#fragments` land on the section that replaced them. Any other
 * fragment is kept on `to`.
 */
type Entry = string | { to: string; anchors?: Record<string, string[]> };

export interface Move {
  to: string;
  /** Old fragment → new path with its fragment. */
  anchors: Record<string, string>;
}

export const moves: ReadonlyMap<string, Move> = new Map(
  Object.entries(list as Record<string, Entry>).map(([from, entry]) => {
    if (typeof entry === "string") return [from, { to: entry, anchors: {} }];
    const anchors: Record<string, string> = {};
    for (const [target, ids] of Object.entries(entry.anchors ?? {})) {
      for (const id of ids) {
        if (id in anchors)
          throw new Error(`redirects.json: ${from} lists #${id} twice`);
        anchors[id] = target;
      }
    }
    return [from, { to: entry.to, anchors }];
  }),
);

export function slugsOf(path: string): string[] {
  return (path.split("#")[0] ?? "").split("/").filter(Boolean);
}

export function moveAt(slugs: string[]): Move | undefined {
  return moves.get(`/${slugs.join("/")}`);
}

/**
 * Fails the build on an entry that would serve nothing: a malformed old path,
 * an old path that is still a page, or a target that is not one.
 */
export function checkMoves(isPage: (slugs: string[]) => boolean) {
  for (const [from, { to, anchors }] of moves) {
    if (!/^\/[^#]*[^/#]$/.test(from))
      throw new Error(
        `redirects.json: ${from} must start with / and have no trailing slash or #`,
      );
    if (isPage(slugsOf(from)))
      throw new Error(`redirects.json: ${from} is still a page`);
    for (const target of [to, ...Object.values(anchors)]) {
      if (!target.startsWith("/") || !isPage(slugsOf(target)))
        throw new Error(`redirects.json: ${from} → ${target} is not a page`);
    }
  }
}

/** `/a/b#c` → `/werft/en/a/b/#c`: Pages serves `b/index.html`. */
export function movedHref(target: string, lang: Locale = i18n.defaultLanguage) {
  const [path = "", hash] = target.split("#");
  const dir = path.endsWith("/") ? path : `${path}/`;
  return `${basePath}/${lang}${dir}${hash === undefined ? "" : `#${hash}`}`;
}
