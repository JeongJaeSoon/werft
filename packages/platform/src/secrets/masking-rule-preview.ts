import type {
  MaskingRulePreview,
  PreviewMaskingRuleRequest,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import type { SessionViewer } from "../sessions/ports/session-share-store.ts";
import { fileOfRules } from "./masking-rule-file.ts";
import { maskingRuleManager, ruleRefused } from "./masking-rules-service.ts";
import type {
  MaskedSpan,
  MaskingPreviewTexts,
  MaskingRuleFinder,
  MaskingRuleReader,
} from "./ports/masking-rules.ts";

// What a rule would mask, tried on what the sessions the caller may see
// already show. Nothing of it is kept: not the example, not the result.

const LOOKED_BACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Somebody waits for the answer while they type. */
const LOOK_MS = 3_000;
const HITS = 5;
/** Of a hit's text, how much stands before it and how much follows. */
const BEFORE = 80;
const AFTER = 240;

type Part = MaskingRulePreview["hits"][number]["parts"][number];

/** In order and apart from each other. */
function merged(spans: readonly MaskedSpan[]): MaskedSpan[] {
  const out: MaskedSpan[] = [];
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last !== undefined && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      out.push({ start, end });
    }
  }
  return out;
}

/** The text around its first hit, with every hit in it told apart. */
function partsOf(
  text: string,
  spans: readonly MaskedSpan[],
  blocksPush: boolean,
): Part[] {
  // Not inside a character of two units.
  const cutAt = (at: number) =>
    /[\uDC00-\uDFFF]/.test(text[at] ?? "") ? at - 1 : at;
  const from = cutAt(Math.max(0, (spans[0]?.start ?? 0) - BEFORE));
  const to = cutAt(Math.min(text.length, (spans[0]?.start ?? 0) + AFTER));
  const parts: Part[] = [];
  const add = (start: number, end: number, masked: boolean) => {
    const cut = text.slice(start, end);
    if (cut === "") return;
    parts.push({
      text: masked && blocksPush ? `${[...cut].slice(0, 3).join("")}•••` : cut,
      masked,
    });
  };
  let at = from;
  for (const { start, end } of spans) {
    if (start >= to) break;
    add(at, start, false);
    add(start, Math.min(end, to), true);
    at = Math.min(end, to);
  }
  add(at, to, false);
  return parts;
}

export function createMaskingRulePreview(deps: {
  authorization: AuthorizationPolicy;
  reader: MaskingRuleReader & MaskingRuleFinder;
  texts: MaskingPreviewTexts;
  viewerOf: (caller: Caller) => Promise<SessionViewer>;
  now?: () => number;
}) {
  const { authorization, reader, texts } = deps;
  const now = deps.now ?? Date.now;

  return async (
    caller: Caller,
    rule: PreviewMaskingRuleRequest,
  ): Promise<MaskingRulePreview> => {
    const { workspaceId } = await maskingRuleManager(authorization, caller);
    const file = fileOfRules([
      { name: "preview", regex: rule.regex, blocks_push: rule.blocks_push },
    ]);
    const reading = await reader.read(file);
    if (reading.kind === "invalid") throw ruleRefused(reading.issues);

    let coversExample: boolean | null = null;
    if (rule.example !== undefined) {
      const [spans = []] = await reader.find(file, [rule.example]);
      const [whole] = merged(spans);
      coversExample = whole?.start === 0 && whole.end === rule.example.length;
    }

    const started = now();
    const since = new Date(started - LOOKED_BACK_MS);
    const hits: MaskingRulePreview["hits"] = [];
    let looked = 0;
    let matched = 0;
    let from = new Date(started);
    for await (const page of texts.pages({
      workspaceId,
      viewer: await deps.viewerOf(caller),
      since,
    })) {
      const found = await reader.find(file, page.texts);
      page.texts.forEach((text, index) => {
        const spans = merged(found[index] ?? []);
        if (spans.length === 0) return;
        matched += 1;
        if (hits.length < HITS) {
          hits.push({ parts: partsOf(text, spans, rule.blocks_push) });
        }
      });
      looked += page.texts.length;
      from = page.from;
      if (now() - started >= LOOK_MS) break;
    }
    return {
      covers_example: coversExample,
      texts: looked,
      matched,
      // One of a handful is no sign of a wide rule.
      too_wide: matched > looked / 10 + 1,
      since: from.toISOString(),
      complete: from <= since,
      hits,
    };
  };
}
