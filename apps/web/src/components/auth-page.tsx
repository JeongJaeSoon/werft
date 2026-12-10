import { Card, Heading } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { Main } from "./main.tsx";

// Not copies: the screens' import path for the blocks in @werft-ai/react.
export { FormError, Notice } from "@werft-ai/react/components";

/**
 * Title and card as one block. The auth-page class is how RootLayout knows
 * to centre it in the viewport.
 */
export function AuthPage({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <Main className="auth-page px-4 py-8">
      <div className="mx-auto flex w-full max-w-[25rem] flex-col gap-6">
        <Heading level={1} size="title" className="text-center">
          {title}
        </Heading>
        <Card className="gap-4 px-4">{children}</Card>
      </div>
    </Main>
  );
}
