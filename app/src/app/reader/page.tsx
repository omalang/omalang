import { redirect } from "next/navigation";

/** Preserve the old Reader entry point while sending it to the live shelf. */
export default function ReaderEntryPage() {
  redirect("/reader/library");
}
