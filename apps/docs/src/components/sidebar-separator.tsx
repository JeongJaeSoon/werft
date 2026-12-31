"use client";
import type * as PageTree from "fumadocs-core/page-tree";
import {
  Bot,
  Building2,
  CodeXml,
  type LucideIcon,
  MessageSquare,
  Server,
} from "lucide-react";
import type { SectionId } from "@/lib/menu";

const ICONS: Record<SectionId, LucideIcon> = {
  use: MessageSquare,
  build: Bot,
  company: Building2,
  api: CodeXml,
  host: Server,
};

/** The heading of a sidebar section. */
export function SidebarSectionSeparator({
  item,
}: {
  item: PageTree.Separator;
}) {
  const Icon = ICONS[item.$id as SectionId];
  return (
    <p className="mt-4 mb-1 flex items-center gap-2 border-fd-border border-t px-2 pt-4 font-medium text-fd-foreground text-sm">
      <Icon aria-hidden className="size-4 flex-none text-fd-primary" />
      {item.name}
    </p>
  );
}
