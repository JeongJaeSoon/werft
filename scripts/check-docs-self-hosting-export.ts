import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import baseline from "../tests/fixtures/self-hosting-public-urls.json";

const output = join(import.meta.dir, "../apps/docs/out");
const prefix = "run-server/self-hosting";
const failures: string[] = [];
interface Page {
  ids: Set<string>;
  links: string[];
  // Without `to` the page stays and only the listed fragments leave it.
  move: { to?: string; anchors: Record<string, string> } | undefined;
}
const cache = new Map<string, Page>();

function inspect(path: string): Page {
  const file = join(output, path, "index.html");
  const cached = cache.get(file);
  if (cached) return cached;
  const html = readFileSync(file, "utf8");
  // A page apps/docs/redirects.json names: its script carries where each old fragment goes.
  const moved = html.match(/const \{ (?:to, )?anchors \} = (\{.*?\});\n/)?.[1];
  const page: Page = {
    ids: new Set([...html.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1] ?? "")),
    links: [...html.matchAll(/\shref="([^"]*)"/g)].map((m) =>
      (m[1] ?? "").replaceAll("&amp;", "&"),
    ),
    move: moved ? JSON.parse(moved) : undefined,
  };
  if (page.move) {
    page.links.push(...Object.values(page.move.anchors));
    if (page.move.to) page.links.push(page.move.to);
  }
  cache.set(file, page);
  return page;
}

/** Where a moved page sends `#id`: its own target, else `to` with the fragment kept. */
function movedHref(move: NonNullable<Page["move"]>, id: string) {
  const own = Object.hasOwn(move.anchors, id) ? move.anchors[id] : undefined;
  if (own !== undefined || !move.to) return own;
  return move.to.includes("#") ? move.to : `${move.to}#${id}`;
}

let fragments = 0;
for (const old of baseline.pages) {
  const path = `${old.locale}/${prefix}${old.page ? `/${old.page}` : ""}`;
  try {
    const { ids, move } = inspect(path);
    for (const id of old.fragments) {
      fragments++;
      const kept = !move?.to && ids.has(id);
      if (!kept && !Object.hasOwn(move?.anchors ?? {}, id))
        failures.push(`${path}#${id}: missing fragment`);
    }
  } catch {
    failures.push(`${path}: missing export`);
  }
}
for (const locale of ["ko", "en", "ja"]) {
  for (const file of new Bun.Glob(`${locale}/${prefix}/**/index.html`).scanSync(
    output,
  ))
    inspect(file.replace(/\/index\.html$/, ""));
}

for (const [file, page] of cache) {
  for (const href of page.links) {
    if (!href.startsWith("/werft/") && !href.startsWith("#")) continue;
    const current = file.slice(output.length).replace(/\/index\.html$/, "/");
    const url = new URL(href, `https://docs.invalid/werft${current}`);
    const target = decodeURIComponent(url.pathname.replace(/^\/werft\//, ""));
    if (/^api(\/|$)/.test(target)) continue;
    const pathname = target.replace(/\/$/, "");
    const exact = join(output, pathname);
    const html = join(exact, "index.html");
    if (!existsSync(html) && !existsSync(exact)) {
      failures.push(`${current} -> ${href}: missing output`);
      continue;
    }
    if (!url.hash || !existsSync(html)) continue;
    const id = decodeURIComponent(url.hash.slice(1));
    const { ids, move } = inspect(pathname);
    const moved = move && movedHref(move, id);
    if (moved) {
      const next = new URL(moved, "https://docs.invalid");
      const nextPath = decodeURIComponent(next.pathname)
        .replace(/^\/werft\//, "")
        .replace(/\/$/, "");
      if (
        !existsSync(join(output, nextPath, "index.html")) ||
        (next.hash &&
          !inspect(nextPath).ids.has(decodeURIComponent(next.hash.slice(1))))
      )
        failures.push(
          `${current} -> ${href}: redirect reaches no output fragment`,
        );
    } else if (!ids.has(id)) {
      failures.push(`${current} -> ${href}: missing output fragment`);
    }
  }
}

if (failures.length) {
  console.error([...new Set(failures)].join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Self-hosting export: ${baseline.pages.length} previous pages, ${fragments} fragments, ${cache.size} HTML pages checked; all links present.`,
  );
}
