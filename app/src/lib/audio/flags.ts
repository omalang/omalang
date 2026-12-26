/** Public build variables stay direct references so Next.js can inline them. */
export function audioBaseUrl(): string | null {
  const origin = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  return origin ? `${origin}/storage/v1/object/public/audio/` : null;
}

// "0" turns clips and the device's own voice off; "device" turns off the recorded clips only.
export function audioBuildEnabled(): boolean {
  const flag = process.env.NEXT_PUBLIC_POLKU_AUDIO;
  return flag !== "0" && flag !== "device" && audioBaseUrl() !== null;
}
