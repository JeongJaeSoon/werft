import { i18n, type Locale } from "@/lib/i18n";
import { sidebarTree } from "@/lib/source";

export const revalidate = false;

export function generateStaticParams() {
  return i18n.languages.map((lang) => ({ lang }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ lang: string }> },
) {
  // Only the languages above are exported.
  return Response.json(sidebarTree((await params).lang as Locale));
}
