import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
} from "react";
import { draftKey, keepDraft, keptDraft } from "./draft-store.ts";
import { useWerft } from "./provider.tsx";

/** The reader's draft at `place`, as state of the component that shows it. */
export function useKeptDraft(
  place: string,
): readonly [string, Dispatch<SetStateAction<string>>] {
  const key = draftKey(useWerft().client, place);
  const [draft, setDraft] = useState(() => ({ key, text: keptDraft(key) }));
  let shown = draft;
  if (draft.key !== key) {
    shown = { key, text: keptDraft(key) };
    setDraft(shown);
  }
  const { text } = shown;
  useEffect(() => keepDraft(key, text), [key, text]);
  const setText = useCallback<Dispatch<SetStateAction<string>>>(
    (next) =>
      setDraft((current) => ({
        ...current,
        text: typeof next === "function" ? next(current.text) : next,
      })),
    [],
  );
  return [text, setText];
}
