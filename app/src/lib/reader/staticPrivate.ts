import { getAccountClient } from "../account";
import { listAccountDocuments, loadAccountManifest, loadAccountSection } from "./privateQueries";
import { checkCurrent, type ReaderSnapshot } from "./readerAccess";
import { verifyReaderClient, ReaderDenied } from "./verification";
import type { SupabaseClient } from "@supabase/supabase-js";

async function verified<T>(s: ReaderSnapshot, read: (client: SupabaseClient) => Promise<T>) {
  checkCurrent(s);
  if (s.mode.kind !== "owner" || globalThis.navigator?.onLine === false) throw new Error("Unavailable");
  const client = await getAccountClient();
  async function verify() {
    checkCurrent(s);
    const result = await verifyReaderClient(client);
    checkCurrent(s);
    if (result.kind === "denied" || (result.kind === "verified" && result.id !== s.accountId))
      throw new ReaderDenied();
    if (result.kind !== "verified") throw new Error("Unavailable");
  }
  await verify();
  checkCurrent(s);
  const data = await read(client);
  await verify();
  checkCurrent(s);
  return data;
}
export function listMine(s: ReaderSnapshot) {
  return verified(s, (c) => listAccountDocuments(c, s.accountId, s.signal));
}
export function manifestFor(s: ReaderSnapshot, id: string) {
  return verified(s, (c) => loadAccountManifest(c, s.accountId, id, s.signal));
}
export function sectionFor(s: ReaderSnapshot, id: string) {
  return verified(s, (c) => loadAccountSection(c, s.accountId, id, s.signal));
}
