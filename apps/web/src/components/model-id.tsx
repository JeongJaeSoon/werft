import { Code, ModelMark } from "@werft-ai/ui";

/** A model's id in a list, behind its maker's mark. */
export function ModelId({ model }: { readonly model: string }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-2 align-middle">
      <ModelMark model={model} />
      <Code className="min-w-0 wrap-anywhere">{model}</Code>
    </span>
  );
}
