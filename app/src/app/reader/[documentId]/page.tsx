"use client";

import { ReaderKnowledgeDocument } from "@/components/reader/ReaderKnowledgeDocument";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { isReaderEnabled } from "@/lib/reader/flag";

export default function ReaderDocumentPage() {
  if (!isReaderEnabled()) return <ReaderUnavailable />;
  return <ReaderKnowledgeDocument />;
}
