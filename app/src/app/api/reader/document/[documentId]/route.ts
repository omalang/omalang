import "server-only";
import type { NextRequest } from "next/server";
import { isPrivateDocumentId } from "@/lib/reader/documentManifest";
import { loadAccountManifest } from "@/lib/reader/privateQueries";
import { json, privateResponse } from "../../privateResponse";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ documentId: string }> }) {
  const { documentId } = await params;
  if (!isPrivateDocumentId(documentId)) return json({ error: "Malformed document id" }, 400);
  return privateResponse(request, ({ client, id }) =>
    loadAccountManifest(client, id, documentId, request.signal),
  );
}
