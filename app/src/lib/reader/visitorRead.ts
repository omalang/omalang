import { storedLanguageFor } from "../content";
import { ANONYMOUS_ACCOUNT_ID } from "../localNamespace";
import { visitorGeneration, visitorSignal } from "./catalogue";
import { currentVisitor, visitorLanguage, type ReaderSnapshot } from "./readerAccess";

export function guestReaderLanguage() {
  return visitorLanguage(storedLanguageFor(ANONYMOUS_ACCOUNT_ID));
}

// Check again at commit time, including after promises which ignore abort.
export function visitorRead(snapshot: ReaderSnapshot, controller: AbortController) {
  const language = guestReaderLanguage();
  if (!language || !currentVisitor(snapshot)) return null;
  const generation = visitorGeneration();
  const signal = visitorSignal(AbortSignal.any([controller.signal, snapshot.signal]));
  return {
    signal, language,
    current: () => !signal.aborted && generation === visitorGeneration() &&
      currentVisitor(snapshot) && language === guestReaderLanguage(),
  };
}
