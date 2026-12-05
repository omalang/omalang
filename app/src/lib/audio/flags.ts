/** Public build variables stay direct references so Next.js can inline them. */
export function audioBaseUrl(): string | null {
  const origin = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  return origin ? `${origin}/storage/v1/object/public/audio/` : null;
}

export function audioBuildEnabled(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_AUDIO !== "0" && audioBaseUrl() !== null;
}
