import { AGENT_FACES, agentFaceSvg } from "@/lib/agent-face";

// The faces an installation's agents write on GitHub with: GitHub fetches them
// without a login, and a posted text keeps the address for good.
export const revalidate = false;
export const dynamicParams = false;

export function generateStaticParams() {
  return [...AGENT_FACES.keys()].map((file) => ({ file }));
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const face = AGENT_FACES.get((await params).file);
  if (face === undefined) return new Response(null, { status: 404 });
  // Next refuses a static import of it under app/.
  const { renderToStaticMarkup } = await import("react-dom/server");
  return new Response(agentFaceSvg(face, renderToStaticMarkup), {
    headers: { "Content-Type": "image/svg+xml" },
  });
}
