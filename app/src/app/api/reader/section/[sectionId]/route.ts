import "server-only";
import type { NextRequest } from "next/server";
import { parsePrivateSectionId } from "@/lib/reader/sectionSource";
import { loadAccountSection } from "@/lib/reader/privateQueries";
import { json, privateResponse } from "../../privateResponse";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ sectionId: string }> }) {
  const { sectionId } = await params;
  if (!parsePrivateSectionId(sectionId)) return json({ error: "Malformed section id" }, 400);
  return privateResponse(request, ({ client, id }) =>
    loadAccountSection(client, id, sectionId, request.signal),
  );
}
