import type { Page } from "playwright-core";

/**
 * What a phone's reader meets on the screen drawn now, as a list of what is
 * wrong with it: words too small, wrapped lines too close, something to press
 * that is less than a thumb tall or taken by its neighbour, a page or a window
 * wider than the phone, a button's words cut, a table's row with more room on
 * one side of its words, past the lines beside it or with a ground on part of
 * it. Measured from the laid-out page, so it does not matter which class or
 * token made it so.
 */

export type PhoneFault = {
  readonly rule: "size" | "leading" | "target" | "sideways" | "cut" | "row";
  readonly what: string;
};

/** Words, and lines of them, on a phone. */
const MIN_FONT = 14;
/** The line under each size of type; between two sizes, the smaller one's share. */
const LINES = [
  [32, 40],
  [24, 32],
  [16, 24],
  [0, 20 / 14],
] as const;
/** 44px, less the pixel a fractional edge can lose. */
const MIN_TARGET = 43;
/** A row's room above and below its words: what two sizes of type differ by. */
const UNEVEN = 3;

/** The only words under 14px: the tab bar's, the count on the ⋯ above, and the letters of a face or of a service with no icon. */
const SMALL_ON_PURPOSE =
  "[data-slot=phone-tab-bar], [data-slot=phone-header] [data-slot=item-count], [data-slot=avatar], [data-slot=avatar-fallback], [data-slot=service-mark]";

export async function phoneFaults(
  page: Page,
  /** Measures only what is in here: an open window. */
  within = "body",
): Promise<PhoneFault[]> {
  return page.evaluate(
    ({ within, MIN_FONT, LINES, MIN_TARGET, UNEVEN, SMALL_ON_PURPOSE }) => {
      const found = new Map<string, PhoneFault>();
      const add = (
        rule: PhoneFault["rule"],
        element: Element,
        detail: string,
      ) => {
        const slot = element.closest("[data-slot]")?.getAttribute("data-slot");
        const words = (
          element.getAttribute("aria-label") ??
          element.textContent ??
          ""
        )
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 40);
        const what = `${element.tagName.toLowerCase()}[${slot ?? ""}] "${words}" ${detail}`;
        found.set(`${rule} ${what}`, { rule, what });
      };
      const root = document.querySelector(within);
      if (!root) throw new Error(`nothing at ${within}`);
      // Where a reader starts: a bar that sticks is pushed out at the end.
      window.scrollTo(0, 0);
      root.scrollTo(0, 0);
      const seen = (element: Element) =>
        element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) && !element.closest("[inert], [data-covered]");
      /** Kept for a screen reader alone: a pixel, clipped. */
      const unseen = (rect: DOMRect) => rect.width <= 1 || rect.height <= 1;

      const width = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > width)
        add(
          "sideways",
          document.documentElement,
          `${document.documentElement.scrollWidth} in ${width}`,
        );
      if (root !== document.body && root.scrollWidth > root.clientWidth + 1)
        add("sideways", root, `${root.scrollWidth} in ${root.clientWidth}`);

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!node.textContent?.trim() || !parent || !seen(parent)) continue;
        if (parent.closest("script, style, select, noscript")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter((r) => r.width > 1);
        if (rects.length === 0) continue;
        let box: Element | null = parent;
        while (box && getComputedStyle(box).display === "inline")
          box = box.parentElement;
        if (box && unseen(box.getBoundingClientRect())) continue;
        const style = getComputedStyle(parent);
        const size = Number.parseFloat(style.fontSize);
        if (size < MIN_FONT && !parent.closest(SMALL_ON_PURPOSE))
          add("size", parent, `${size}px`);
        const lines = new Set(rects.map((r) => Math.round(r.top))).size;
        const [of, line] = LINES.find(([from]) => size >= from) ?? [0, 0];
        const least = of === 0 ? line * size : line;
        if (lines > 1 && Number.parseFloat(style.lineHeight) < least - 0.1)
          add("leading", parent, `${style.lineHeight} for ${size}px`);
      }

      for (const row of root.querySelectorAll("[data-narrow] > tbody > tr")) {
        if (!seen(row)) continue;
        const { top, bottom, left, right } = row.getBoundingClientRect();
        const drawn: DOMRect[] = [];
        const inRow = document.createTreeWalker(row, NodeFilter.SHOW_ALL);
        for (let node = inRow.nextNode(); node; node = inRow.nextNode()) {
          const element = node instanceof Element ? node : node.parentElement;
          if (!element || !seen(element)) continue;
          if (node instanceof Element) {
            if (node.matches("svg, img, [data-slot=button], [role=switch]"))
              drawn.push(node.getBoundingClientRect());
            continue;
          }
          if (!node.textContent?.trim()) continue;
          const words = document.createRange();
          words.selectNodeContents(node);
          drawn.push(...words.getClientRects());
        }
        const inside = drawn.filter((rect) => !unseen(rect));
        if (inside.length === 0) continue;
        const above = Math.min(...inside.map((rect) => rect.top)) - top;
        const line = Number.parseFloat(getComputedStyle(row).borderBottomWidth);
        const below =
          bottom - line - Math.max(...inside.map((rect) => rect.bottom));
        if (Math.abs(above - below) > UNEVEN)
          add("row", row, `${above}px above and ${below}px below`);

        const place = row.closest("[data-slot=table-container]")?.parentElement;
        if (place) {
          const box = place.getBoundingClientRect();
          const { paddingLeft, paddingRight } = getComputedStyle(place);
          const from = box.left + Number.parseFloat(paddingLeft);
          const to = box.right - Number.parseFloat(paddingRight);
          if (left < from - 0.5 || right > to + 0.5)
            add("row", row, `${left}–${right} in ${from}–${to}`);
        }

        // A ground belongs to the row: on a cell it would stop at the padding.
        const ground = [...row.children].find(
          (cell) =>
            seen(cell) &&
            getComputedStyle(cell).backgroundColor !== "rgba(0, 0, 0, 0)" &&
            (cell.getBoundingClientRect().height < bottom - top - 1.5 ||
              cell.getBoundingClientRect().width < right - left - 0.5),
        );
        if (ground) add("row", row, "a ground on part of it");
      }

      const targets = root.querySelectorAll<HTMLElement>(
        "button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=switch], [role=checkbox], [role=radio]",
      );
      for (const target of targets) {
        if (!seen(target) || target.matches(":disabled, [aria-hidden=true]"))
          continue;
        if (target.tabIndex < 0 && target.matches("input, select")) continue;
        // For the keyboard alone: a chart's columns, the way past the menu.
        if (getComputedStyle(target).pointerEvents === "none") continue;
        if (target.matches("[data-slot=skip-link]")) continue;
        // A link among words is read, not aimed at. One that stands alone on
        // its line is pressed like a button, whatever it is drawn as.
        if (
          target.matches("a") &&
          getComputedStyle(target).display === "inline"
        ) {
          let line = target.parentElement;
          while (line && getComputedStyle(line).display === "inline")
            line = line.parentElement;
          const words = (part: Element | null) =>
            (part?.textContent ?? "").replace(/\s+/g, "").length;
          if (words(line) > words(target)) continue;
        }
        const label = target.closest("label");
        // A checkbox is pressed over the whole of its label.
        const pressed = target.matches("input, [role=checkbox], [role=radio]")
          ? (label ?? target)
          : target;
        pressed.scrollIntoView({ block: "center", inline: "center" });
        const rect = pressed.getBoundingClientRect();
        if (unseen(rect)) continue;
        // A row's name reaches over the row, under what else is in it: it is
        // tall enough where nothing else is.
        const after = getComputedStyle(target, "::after");
        const reach =
          after.position === "absolute" ? Number.parseFloat(after.width) : 0;
        // A link at a card's end reaches over the card from its start.
        const over =
          getComputedStyle(target).position === "static"
            ? target.offsetParent
            : null;
        const from = over
          ? Math.min(rect.left, over.getBoundingClientRect().left)
          : rect.left;
        const columns =
          reach > rect.width + 1
            ? [0.1, 0.5, 0.9].map((at) => from + at * (reach - 8))
            : [Math.min(Math.max(rect.left + rect.width / 2, 1), width - 1)];
        const own = (x: number, y: number) => {
          const at = document.elementFromPoint(x, y);
          return (
            at !== null &&
            (pressed.contains(at) ||
              target.contains(at) ||
              at.closest("label")?.control === target)
          );
        };
        const middle = rect.top + rect.height / 2;
        const reaches = columns.map((x) => {
          if (!own(x, middle)) return { x, top: middle, bottom: middle };
          let top = middle;
          while (top > middle - 45 && own(x, top - 0.5)) top -= 0.5;
          let bottom = middle;
          while (bottom < middle + 45 && own(x, bottom + 0.5)) bottom += 0.5;
          return { x, top, bottom };
        });
        const tallest = reaches.reduce((most, one) =>
          one.bottom - one.top > most.bottom - most.top ? one : most,
        );
        const { x, top, bottom } = tallest;
        // As wide as a thumb too, up to where its neighbour or the edge begins.
        // A link's words are as long as they are; one drawn as a button is one.
        if (
          !target.matches(
            "a:not([data-werft-button], [data-slot=phone-header-button], [data-slot=link-tab])",
          ) &&
          own(x, middle)
        ) {
          let from = x;
          while (from > x - 45 && own(from - 0.5, middle)) from -= 0.5;
          let to = x;
          while (to < x + 45 && own(to + 0.5, middle)) to += 0.5;
          if (to - from < MIN_TARGET) {
            const beside = [from - 1, to + 1].map((at) => {
              const there = document.elementFromPoint(at, middle);
              return `${there?.tagName.toLowerCase()}[${there?.getAttribute("data-slot") ?? ""}]`;
            });
            add(
              "target",
              target,
              `${to - from}px wide between ${beside.join(" and ")}`,
            );
          }
        }
        if (bottom - top < MIN_TARGET) {
          const beside = [top - 1, bottom + 1].map((y) => {
            const at = document.elementFromPoint(x, y);
            const slot = at?.getAttribute("data-slot");
            return `${at?.tagName.toLowerCase()}[${slot ?? ""}]`;
          });
          add(
            "target",
            target,
            `${bottom - top}px between ${beside.join(" and ")} at ${top}`,
          );
        }
        // A row is two lines, so its name ends in an ellipsis; what the row
        // opens says the whole.
        if (
          target.matches("button, a, [role=tab], [role=menuitem]") &&
          !target.closest("[data-narrow] > tbody > tr > td:first-child") &&
          target.scrollWidth > target.clientWidth + 1 &&
          getComputedStyle(target).overflowX !== "visible"
        )
          add("cut", target, `${target.scrollWidth} in ${target.clientWidth}`);
      }
      return [...found.values()];
    },
    { within, MIN_FONT, LINES, MIN_TARGET, UNEVEN, SMALL_ON_PURPOSE },
  );
}

/**
 * What of a screen is off the one frame of a phone's pages, in words: the
 * title's line, the tabs right under it, the room before the first content, and
 * how a list's rows stand.
 */
export async function offPhoneFrame(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad = new Set<string>();
    window.scrollTo(0, 0);
    const box = (part: Element) => part.getBoundingClientRect();
    const drawn = (part: Element) =>
      part.checkVisibility({ visibilityProperty: true }) &&
      box(part).width > 1 &&
      box(part).height > 1;
    const near = (at: number, wanted: number) => Math.abs(at - wanted) <= 1;
    const style = (part: Element) => getComputedStyle(part);
    /** What is around it, out to the page. */
    const around = (part: Element) => {
      const all: Element[] = [];
      for (
        let one = part.parentElement;
        one && one !== main;
        one = one.parentElement
      )
        all.push(one);
      return all;
    };
    const card = (part: Element) => style(part).boxShadow !== "none";
    /** Where its line begins: words stand in the middle of a taller one. */
    const lineTop = (part: Element) => {
      let top = part;
      // A field pressed past its edges stands where its edges are drawn.
      if (
        part.matches("input") &&
        part.parentElement &&
        box(part).height > box(part.parentElement).height
      )
        top = part.parentElement;
      while (top.parentElement && style(top).display.startsWith("inline"))
        top = top.parentElement;
      while (
        top.parentElement &&
        style(top.parentElement).display.endsWith("flex") &&
        style(top.parentElement).flexDirection === "row" &&
        style(top.parentElement).alignItems === "center" &&
        box(top.parentElement).height <= 48
      )
        top = top.parentElement;
      // A button taller than the title beside it reaches past their line.
      const reach = [top, top.parentElement ?? top].map((one) =>
        Number.parseFloat(style(one).marginTop),
      );
      return box(top).top - Math.min(...reach, 0);
    };
    /** The lines its words take, in the cell that has the most of them. */
    const linesOf = (row: Element) =>
      Math.max(
        ...[...row.children].map((cell) => {
          const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          const tops: number[] = [];
          for (let node = words.nextNode(); node; node = words.nextNode()) {
            if (!node.parentElement || !drawn(node.parentElement)) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const { width, top, bottom } of range.getClientRects())
              if (width > 1) tops.push((top + bottom) / 2);
          }
          tops.sort((one, next) => one - next);
          return tops.filter((at, i) => at - (tops[i - 1] ?? -99) > 10).length;
        }),
      );
    const said = (part: Element) =>
      (part.textContent ?? "").trim().slice(0, 24).replace(/\s+/g, " ");
    const main = document.querySelector("main") as HTMLElement;

    const line = document.querySelector("[data-slot=phone-header]");
    if (!line || !near(box(line).top, 0) || !near(box(line).height, 48))
      bad.add(`the title's line ${line ? box(line).height : "is missing"}`);
    const tabs = main.querySelector(
      ":scope > [data-slot=phone-tabs-place]:not(:empty)",
    );
    if (tabs && !(near(box(tabs).top, 48) && near(box(tabs).bottom, 93)))
      bad.add(`the tabs from ${box(tabs).top} to ${box(tabs).bottom}`);
    const loose = [
      ...main.querySelectorAll(
        "[data-slot=tabs-list][data-variant=line], [data-slot=link-tabs] > [data-variant=line]",
      ),
    ].filter(
      (row) =>
        drawn(row) &&
        !tabs?.contains(row) &&
        !row.closest("[role=dialog], [data-slot=detail-panel]"),
    );
    for (const row of loose) bad.add(`tabs off their place: ${said(row)}`);

    // A talk fills the screen and frames its own body.
    if (!main.querySelector(":scope > [data-slot=page-flush]")) {
      const from = tabs ? box(tabs).bottom : 48;
      const first = Math.min(
        ...[...main.querySelectorAll("*")]
          .filter(
            (part) =>
              !tabs?.contains(part) &&
              part !== tabs &&
              drawn(part) &&
              around(part).every(
                (one) => drawn(one) || style(one).display === "contents",
              ) &&
              (part.matches("img, svg, input, button, select, tr, li") ||
                style(part).borderTopWidth !== "0px" ||
                card(part) ||
                [...part.childNodes].some(
                  (node) => node.nodeType === 3 && node.textContent?.trim(),
                )),
          )
          .map(lineTop),
      );
      if (Number.isFinite(first) && !near(first - from, 16))
        bad.add(`the first content ${first - from}px under the frame`);
    }

    const lists = [
      ...main.querySelectorAll(
        "[data-slot=table][data-narrow] > tbody, [data-slot=inbox-list], [data-slot=phone-menu]",
      ),
    ].filter(
      // In a card the row is the card's. A row whose every cell keeps a line of
      // its own is as tall as it has cells.
      (list) =>
        drawn(list) &&
        !list.closest("[data-framed], [data-card]") &&
        !around(list).some(card) &&
        ![...list.children].some((row) => style(row).flexWrap === "wrap"),
    );
    for (const list of lists) {
      const rows = [...list.children].filter(
        (row) => drawn(row) && !row.matches("[data-slot=table-day]"),
      );
      // What a second line cannot hold goes on under it, and the row with it.
      const heights = new Set(
        rows
          .filter((row) => linesOf(row) <= 2)
          .map((row) => Math.round(box(row).height)),
      );
      if (
        heights.size > 0 &&
        ![...heights].every((one) => [56, 72].includes(one))
      )
        bad.add(`rows of ${[...heights].join(", ")}: ${said(list)}`);
      if (heights.size > 1)
        bad.add(`rows of ${heights.size} heights: ${said(list)}`);
      for (const row of rows) {
        // The mark that a row unfolds stands before its words, as on a PC.
        if (row.querySelector("[aria-expanded] > svg:first-child")) continue;
        const [picture] = [
          ...row.querySelectorAll(
            "img, svg, [data-slot^=avatar], [class*=size-8]",
          ),
        ].filter((part) => drawn(part) && near(box(part).left, 16));
        const words = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let text: number | undefined;
        for (let node = words.nextNode(); node; node = words.nextNode()) {
          const parent = node.parentElement;
          if (!node.textContent?.trim() || !parent || !drawn(parent)) continue;
          if (picture?.contains(parent)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          text = range.getBoundingClientRect().left;
          break;
        }
        if (picture && !near(box(picture).width, 32))
          bad.add(`a picture of ${box(picture).width}: ${said(row)}`);
        // A state's dot stands before its word.
        const wanted = picture ? 60 : 16;
        if (text !== undefined && !near(text, wanted))
          bad.add(`words at ${text}, not ${wanted}: ${said(row)}`);
      }
    }

    // What adds to a list is the + of its line, or an outlined button. Blue is
    // for what sends what was written, and for an answer.
    const blue = document.createElement("i");
    blue.className = "bg-primary";
    main.append(blue);
    const filled = style(blue).backgroundColor;
    blue.remove();
    for (const button of document.querySelectorAll("[data-werft-button]"))
      if (
        drawn(button) &&
        style(button).backgroundColor === filled &&
        !button.closest("form, [role=dialog], [data-slot=request-answers]")
      )
        bad.add(`a blue button: ${said(button)}`);
    return [...bad];
  });
}
