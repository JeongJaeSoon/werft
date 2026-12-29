import { lastPress, markRefused, SayAsideContext } from "@werft-ai/ui";
import { useContext, useEffect, useRef } from "react";

/**
 * For a write sent without a mutation of its own, which would do this. Called
 * as the write is sent, it keeps the press; what it returns is called with
 * the reason once refused, before that is drawn, so it stands by that press
 * and not by one made meanwhile. False when the component is gone: the reason
 * is said over the page's foot then, and there is nothing left to draw.
 */
export function useSentPress(): () => (reason: string) => boolean {
  const aside = useContext(SayAsideContext);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return () => {
    const press = lastPress();
    return (reason) => {
      markRefused(press);
      if (!here.current) aside?.(reason, "error");
      return here.current;
    };
  };
}
