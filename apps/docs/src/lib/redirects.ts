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
 *
 * An entry with `anchors` and no `to` is for a page that stays but gave some of
 * its sections away: only those fragments leave it.
 */
type Entry = string | { to?: string; anchors?: Record<string, string[]> };

export interface Move {
  /** Absent while the old path is still a page. */
  to?: string | undefined;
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
 * Fails the build on an entry that would serve nothing: a malformed old path, a
 * removed path that is still a page, a kept page that is not one or still has a
 * fragment it gives away, or a target that is not a page. `idsOf` answers the
 * heading ids of a page in every language, or nothing for a missing page.
 */
export function checkMoves(
  idsOf: (slugs: string[]) => string[] | undefined,
  entries: ReadonlyMap<string, Move> = moves,
) {
  for (const [from, { to, anchors }] of entries) {
    if (!/^\/[^#]*[^/#]$/.test(from))
      throw new Error(
        `redirects.json: ${from} must start with / and have no trailing slash or #`,
      );
    const ids = idsOf(slugsOf(from));
    if (to === undefined) {
      if (Object.keys(anchors).length === 0)
        throw new Error(`redirects.json: ${from} has neither to nor anchors`);
      if (!ids) throw new Error(`redirects.json: ${from} is not a page`);
      const kept = Object.keys(anchors).find((id) => ids.includes(id));
      if (kept) throw new Error(`redirects.json: ${from} still has #${kept}`);
    } else if (ids) {
      throw new Error(`redirects.json: ${from} is still a page`);
    }
    for (const target of [to, ...Object.values(anchors)]) {
      if (target === undefined) continue;
      if (!target.startsWith("/") || !idsOf(slugsOf(target)))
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
