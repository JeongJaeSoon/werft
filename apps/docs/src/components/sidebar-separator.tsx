"use client";
import type * as PageTree from "fumadocs-core/page-tree";
import { Server } from "lucide-react";
import { SECTION_DEPLOY } from "@/lib/sidebar-sections";

/** A sidebar section heading; only the self-hosting half has one. */
export function SidebarSectionSeparator({
  item,
}: {
  item: PageTree.Separator;
}) {
  const ruled = item.$id === SECTION_DEPLOY;
  return (
    <p
      className={`mb-2 flex items-center gap-2 px-2 font-medium text-fd-foreground text-sm ${ruled ? "mt-6 border-fd-border border-t pt-5" : "mt-2"}`}
    >
      {ruled && <Server aria-hidden className="size-4 text-fd-primary" />}
      {item.name}
    </p>
  );
}
