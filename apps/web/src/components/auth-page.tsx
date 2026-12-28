import { Heading, Text } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { Main } from "./main.tsx";

// Not copies: the screens' import path for the blocks in @werft-ai/react.
export { FormError, Notice } from "@werft-ai/react/components";

/**
 * The mark, the title and what follows as one unframed column. The auth-page
 * class is how RootLayout knows to centre it in the viewport.
 */
export function AuthPage({
  title,
  description,
  status,
  alert = false,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  /** `data-status` of a page that is an outcome, such as a spent link. */
  readonly status?: string | undefined;
  /** Reads the outcome out as it takes the page's place. */
  readonly alert?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <Main className="auth-page px-4 py-8">
      <div
        className="mx-auto flex w-full max-w-[22.5rem] flex-col gap-6 [--werft-control-height:--spacing(10)]"
        data-status={status}
        role={alert ? "alert" : undefined}
      >
        <div className="flex flex-col gap-4">
          {/* The document's title and the address bar name the product. */}
          <img
            src="/werft-face-180.png"
            alt=""
            className="size-10 rounded-[var(--werft-radius-row)]"
          />
          <div className="flex flex-col gap-2">
            <Heading level={1} size="title">
              {title}
            </Heading>
            {description ? <Text variant="sub">{description}</Text> : null}
          </div>
        </div>
        {children}
      </div>
    </Main>
  );
}

/** An outcome's ways on: side by side, each the width of a phone. */
export function AuthActions({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-2 max-sm:flex-col max-sm:items-stretch">
      {children}
    </div>
  );
}
