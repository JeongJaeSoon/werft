import type { ReceiptStatus } from "@werft-ai/contracts";
import { cn } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { useModuleMessages } from "../../provider.tsx";
import { describeStatus, statusLabel } from "../status/vocabulary.ts";

export interface ReceiptLinkProps {
  readonly receiptId: string;
  readonly status: ReceiptStatus;
  /** Built by the screen that owns routing; this package never builds URLs. */
  readonly href: string;
  readonly children?: ReactNode | undefined;
  readonly className?: string | undefined;
}

/** A receipt id you can follow, carrying its status as tone *and* text. */
export function ReceiptLink({
  receiptId,
  status,
  href,
  children,
  className,
}: ReceiptLinkProps): JSX.Element {
  const descriptor = describeStatus("receipt", status);
  const messages = useModuleMessages();

  return (
    <a
      className={cn("werft-receipt-link", className)}
      href={href}
      data-tone={descriptor.tone}
      data-status={status}
    >
      <span className="werft-receipt-link__dot" aria-hidden="true" />
      <span className="werft-receipt-link__text">
        {children ?? messages["receipt.link"]}
      </span>
      {/* Visible, not hidden: the dot's colour is the same signal, and colour
          alone is not a signal for everyone. */}
      <span className="werft-receipt-link__status">
        {statusLabel("receipt", status, messages)}
      </span>
      <span className="werft-visually-hidden">
        {messages["receipt.linkId"]}
      </span>
      <span className="werft-receipt-link__id">{receiptId}</span>
    </a>
  );
}
