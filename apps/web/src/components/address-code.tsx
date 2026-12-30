import { Code, type CodeProps } from "@werft-ai/ui";

/**
 * An address that may wrap, its port never on a line of its own: a line ends
 * before the last part of the name, not after the colon.
 */
export function AddressCode({
  address,
  size,
}: {
  readonly address: string;
  readonly size?: CodeProps["size"];
}) {
  if (address.length <= 24)
    return (
      <Code size={size} className="whitespace-nowrap">
        {address}
      </Code>
    );
  const at = address.search(/[^.]{0,24}(:\d+)?$/);
  return (
    <Code size={size} className="wrap-anywhere">
      {address.slice(0, at)}
      <wbr />
      <span className="whitespace-nowrap">{address.slice(at)}</span>
    </Code>
  );
}
