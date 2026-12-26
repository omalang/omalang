import { PRODUCT } from "@/lib/product";
import { createManifest } from "@/lib/webManifest";

export const dynamic = "force-static";

export function GET(): Response {
  return new Response(JSON.stringify(createManifest(PRODUCT)), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
