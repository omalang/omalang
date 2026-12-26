"use client";

import { useEffect, useState } from "react";
import { ReaderKnowledgeDocument } from "@/components/reader/ReaderKnowledgeDocument";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { useReaderSnapshot } from "@/hooks/useReaderSnapshot";
import { parsePrivateDocumentId } from "@/lib/reader/ids";
import { admitsReaderLanguage, isReaderAvailable } from "@/lib/reader/language";
import { stillCurrent } from "@/lib/reader/readerAccess";
import { getDocument, readerStore, type ReaderStore } from "@/lib/reader/repository";
import { SHELL_PARAM, useRouteParam } from "@/lib/routeParam";

export default function ReaderDocumentPage() {
  const documentId = useRouteParam("/reader/[documentId]");
  if (!isReaderAvailable()) return <ReaderUnavailable />;
  if (documentId === SHELL_PARAM) return <p role="status">Loading document...</p>;
  try {
    parsePrivateDocumentId(documentId);
  } catch {
    return <ReaderUnavailable />;
  }
  return <AdmittedImportedDocument key={documentId} documentId={documentId} />;
}

function AdmittedImportedDocument({ documentId }: { documentId: string }) {
  const snapshot = useReaderSnapshot();
  const [binding, setBinding] = useState<ReaderStore | null>();
  useEffect(() => {
    let active = true;
    async function resolve() {
      const device = new URLSearchParams(window.location.search).get("store") === "device";
      const choices: ReaderStore["store"][] =
        snapshot.mode.kind === "owner" && !device ? ["account", "device"] : ["device"];
      for (const choice of choices) {
        if (!active || !stillCurrent(snapshot)) return null;
        const store = readerStore(snapshot, choice);
        const row = await getDocument(documentId, store);
        if (row) return admitsReaderLanguage(row.targetLang) ? store : null;
      }
      return null;
    }
    void resolve()
      .catch(() => null)
      .then((value) => {
        if (active && stillCurrent(snapshot)) setBinding(value);
      });
    return () => {
      active = false;
    };
  }, [snapshot, documentId]);
  if (binding === undefined) return <p role="status">Loading document...</p>;
  return binding && stillCurrent(snapshot) ? (
    <ReaderKnowledgeDocument documentId={documentId} binding={binding} />
  ) : (
    <ReaderUnavailable />
  );
}
