import { Callout } from "fumadocs-ui/components/callout";
import { Cards } from "fumadocs-ui/components/card";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import type { ComponentProps } from "react";
import { Flow } from "@/components/flow";
import { SiblingLink } from "@/components/sibling-link";
import { StepHeading } from "@/components/step-heading";

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    Callout: (props: ComponentProps<typeof Callout>) => (
      <Callout {...props} className="callout" />
    ),
    Cards,
    h2: StepHeading,
    Flow,
    SiblingLink,
    Tab,
    Tabs,
    ...components,
  } satisfies MDXComponents;
}

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
