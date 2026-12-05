import {
  appendCustomAdd,
  appendCustomRemove,
  appendMarkKnown,
  appendMarkUnknown,
} from "../events";
import { markLemmaKnown } from "./repository";

/** Reader ladder rungs that carry a course action. These are the reader's own
 *  0-5 numbering, which KNOWLEDGE_LADDER is expected to replace; naming them
 *  keeps that swap to one place rather than scattered literals. */
export const READER_LEARNING_RUNG = 3;
export const READER_KNOWN_RUNG = 5;

interface LemmaKnownDependencies {
  persistLemmaKnown: typeof markLemmaKnown;
  appendMarkKnown: typeof appendMarkKnown;
}

const lemmaKnownDefaults: LemmaKnownDependencies = {
  persistLemmaKnown: markLemmaKnown,
  appendMarkKnown,
};

/**
 * The two steps of "Mark word known — every document".
 *
 * The first (`cascadeToCard: false`) records the Reader-wide mark, which
 * clears the word's older occurrence overrides. The second, when the learner
 * accepts the flashcard prompt, only marks the flashcard Already knew. Running
 * the Reader-wide step again there also erased any occurrence the learner had
 * marked since the first step, in another document or another tab.
 */
export async function cascadeLemmaKnown(
  params: {
    ownerProfileId: string;
    notionId: string;
    cascadeToCard: boolean;
  },
  dependencies: LemmaKnownDependencies = lemmaKnownDefaults
): Promise<void> {
  if (params.cascadeToCard) {
    await dependencies.appendMarkKnown({ concept: params.notionId });
    return;
  }
  await dependencies.persistLemmaKnown(params.ownerProfileId, params.notionId);
}

interface FromReadingDependencies {
  appendCustomAdd: typeof appendCustomAdd;
}

export async function routeWordFromReading(
  params: { notionId: string; approved: boolean; lang?: string },
  dependencies: FromReadingDependencies = { appendCustomAdd }
): Promise<void> {
  if (params.approved) {
    await dependencies.appendCustomAdd({
      concept: params.notionId,
      source: "reader",
      lang: params.lang,
    });
  }
}

/**
 * What a rung on the reader's ladder does to the course.
 *
 * Marking is an ACTION, not a state: "Learning" stages the word in Words from
 * Reading, and "Known" seeds a card at the already-known interval -- 90 days
 * by default, which is exactly the `mature` rung of KNOWLEDGE_LADDER, so a
 * word the reader calls known and a word FSRS matured land in one state
 * rather than two that need reconciling.
 *
 * The intermediate rungs stage nothing. "Seen" and "Almost" are things a
 * learner observes about themselves mid-page, not requests to change what
 * their course teaches, and turning every glance into a card is how a first
 * section becomes 247 reviews.
 *
 * "Known" removes the word from the queue, because it is finished with it.
 * Dropping BELOW Known reverses that: it appends mark_unknown, the existing
 * inverse of mark_known. Without it Known is a one-way door -- the seeded card
 * outranks any local mark, so the word goes on showing as known however many
 * times you tell the reader otherwise.
 *
 * That un-know only cancels an already-known SEED. A word matured by real
 * reviews keeps its interval and goes on reading as Known, which is right:
 * the reader is not a place to erase study history.
 *
 * The lower rungs still do not UN-STAGE. "I know this less well than I
 * thought" is not a request to drop the word from the course, and dropping it
 * belongs with the queue's own interface where you can see what you are
 * losing.
 */
export function courseActionForRung(
  level: number
): "stage" | "know" | "none" {
  if (level >= READER_KNOWN_RUNG) return "know";
  if (level === READER_LEARNING_RUNG) return "stage";
  return "none";
}

/**
 * Whether this mark takes back an earlier "known".
 *
 * Separate from the action above because it is a MODIFIER, not a competing
 * choice: dropping a known word to Learning both un-knows it and stages it,
 * and collapsing the two into one verb would silently lose the staging.
 *
 * `current` is what the word shows right now, and gating on it is what keeps
 * this from becoming log noise -- without it every tap on Seen would append a
 * mark_unknown for a word nobody ever called known.
 */
export function undoesKnown(
  level: number,
  current?: number,
  markedKnown = false
): boolean {
  return (
    (markedKnown || (current !== undefined && current >= READER_KNOWN_RUNG)) &&
    level < READER_KNOWN_RUNG
  );
}

interface MarkFromReadingDependencies {
  routeWordFromReading: typeof routeWordFromReading;
  appendMarkKnown: typeof appendMarkKnown;
  appendMarkUnknown: typeof appendMarkUnknown;
  appendCustomRemove: typeof appendCustomRemove;
}

/**
 * Apply one reader mark to the course. Returns what it did, so a caller can
 * say so; resolves to "none" for rungs that mean nothing to the course.
 *
 * `realizationId` is the id the section payload carries, and it is already the
 * nid: the content index stores members as ['46978', 'olla', <hash>] and 46978
 * is `olla`'s realization id. No join is needed, and inventing one would be a
 * second source of truth for an identity that already agrees.
 *
 * `lang` is the SECTION's language and is required, not defaulted. The event
 * helpers fall back to whichever language the app is currently set to, which
 * is right for search and wrong here: a reader can have the app in Swedish and
 * a Finnish document open, and realization ids are language-scoped, so the
 * default files a Finnish word under Swedish where it hydrates as nothing or
 * as something else. Observed doing exactly that before this argument existed.
 */
export async function markFromReading(
  params: {
    realizationId: number;
    level: number;
    lang: string;
    /** The rung the word is showing now, so a drop from Known can undo it. */
    current?: number;
    /** An explicit seed can show Almost when its configured interval is 30 days. */
    markedKnown?: boolean;
  },
  dependencies: MarkFromReadingDependencies = {
    routeWordFromReading,
    appendMarkKnown,
    appendMarkUnknown,
    appendCustomRemove,
  }
): Promise<"stage" | "know" | "none"> {
  const action = courseActionForRung(params.level);
  const concept = String(params.realizationId);
  // Applied first and independently of the action below, so dropping a known
  // word to Learning both takes the seed back AND stages it.
  if (undoesKnown(params.level, params.current, params.markedKnown)) {
    await dependencies.appendMarkUnknown({ concept, lang: params.lang });
  }
  if (action === "stage") {
    await dependencies.routeWordFromReading({
      notionId: concept,
      approved: true,
      lang: params.lang,
    });
  } else if (action === "know") {
    await dependencies.appendMarkKnown({ concept, lang: params.lang });
    // Knowing a word takes it OUT of the queue, and this is the one removal
    // the reader performs. The queue's own auto-leave rule only fires on a
    // replayable REVIEW, and mark_known is not one -- so a word staged while
    // reading and then marked known stayed queued for study forever, which is
    // exactly the study nobody needs. Observed in the event log before this.
    //
    // Not the same as the lower rungs, which remove nothing: those say "I know
    // this less well than I thought", where this says "I am done with it".
    await dependencies.appendCustomRemove({ concept, lang: params.lang });
  }
  return action;
}
