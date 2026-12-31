import defaultMdxComponents from "fumadocs-ui/mdx";
import { Children, type ComponentProps } from "react";

/** "1. Make an agent" shows its number as a badge; the text and its id stay. */
export function StepHeading({ children, ...props }: ComponentProps<"h2">) {
  const [first, ...rest] = Children.toArray(children);
  const step = typeof first === "string" && /^(\d+)(\. )(.*)$/s.exec(first);
  return (
    <defaultMdxComponents.h2 {...props}>
      {step ? (
        <>
          <span className="step-number">{step[1]}</span>
          <span className="sr-only">{step[2]}</span>
          {step[3]}
          {rest}
        </>
      ) : (
        children
      )}
    </defaultMdxComponents.h2>
  );
}
