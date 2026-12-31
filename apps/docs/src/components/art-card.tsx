import { Card } from "fumadocs-ui/components/card";
import type { ComponentProps } from "react";
import { Art } from "@/components/picture/art";

/** A card; with `art`, one of the picture's drawings stands on it. */
export function ArtCard({
  art,
  ...props
}: ComponentProps<typeof Card> & { art?: string }) {
  return art ? (
    <Card {...props} className="art-card" icon={<Art id={art} />} />
  ) : (
    <Card {...props} />
  );
}
