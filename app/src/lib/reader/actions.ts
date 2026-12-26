import type { KnownLevel } from "@/components/reader/SectionReader";
import { loadCourseCardIds, type LanguageCode } from "../content";
import { deriveCustomStaging, type CustomStagedEntry } from "../customLesson";
import {
  appendCustomAdd,
  appendCustomRemove,
  appendMarkKnown,
  appendMarkUnknown,
  buildMarkUnknownEvent,
  buildReviewEvent,
  compareEventKey,
  discardEventLogSnapshot,
  getDeviceId,
  svProofTransaction,
  type AnyEvent,
  type CustomAddEvent,
  type ReviewEvent,
} from "../events";
import { graduationStepPayload } from "../learningSteps";
import { getActiveAccountId, type LocalAccountId } from "../localNamespace";
import { PRODUCT } from "../product";
import { resetEpochFor } from "../progressBoundary";
import { invalidate, replayScheduler } from "../scheduler";
import { getStoredAlreadyKnownScheduling } from "../settings";
import { getStoredImmediateReviewEnabled } from "../studyPreferences";
import { dismissToast, showToast, subscribeToasts } from "../toast";
import { ulid } from "../ulid";
import { markLemmaKnown, type ReaderStore } from "./repository";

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
    binding?: ReaderStore;
  },
  dependencies: LemmaKnownDependencies = lemmaKnownDefaults,
): Promise<void> {
  if (params.cascadeToCard) {
    await dependencies.appendMarkKnown({ concept: params.notionId });
    return;
  }
  if (params.binding)
    await dependencies.persistLemmaKnown(params.ownerProfileId, params.notionId, params.binding);
  else await dependencies.persistLemmaKnown(params.ownerProfileId, params.notionId);
}

interface FromReadingDependencies {
  appendCustomAdd: typeof appendCustomAdd;
}

export async function routeWordFromReading(
  params: { notionId: string; approved: boolean; lang?: string },
  dependencies: FromReadingDependencies = { appendCustomAdd },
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
 *
 */
export function courseActionForRung(level: number): "stage" | "know" | "none" {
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
export function undoesKnown(level: number, current?: number, markedKnown = false): boolean {
  return (
    (markedKnown || (current !== undefined && current >= READER_KNOWN_RUNG)) && level < READER_KNOWN_RUNG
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
 * nid: the content index stores members as [<realization id>, <word>, <hash>].
 * No join is needed, and inventing one would be a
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
    currentReader?: () => boolean;
    realizationId: number;
    level: number;
    lang: string;
    /** The rung the word is showing now, so a drop from Known can undo it. */
    current?: number;
    /** An explicit seed can show Almost when its configured interval is 30 days. */
    markedKnown?: boolean;
    /** The page's save of the marks; the course writes nothing if it failed. */
    saved?: Promise<boolean>;
  },
  dependencies: MarkFromReadingDependencies = {
    routeWordFromReading,
    appendMarkKnown,
    appendMarkUnknown,
    appendCustomRemove,
  },
): Promise<"stage" | "know" | "none"> {
  if (params.currentReader?.() === false) return "none";
  const action = courseActionForRung(params.level);
  const concept = String(params.realizationId);
  // The page calls this while `tapLearning` or its Undo is setting the mark.
  if (marking?.tap.concept === concept && marking.tap.lang === params.lang) {
    const { tap, undo } = marking;
    const work = (undo ? restoreCourse : stageTap)(tap, params.currentReader, params.saved);
    if (!undo) tap.staged = work;
    await work;
    return undo ? "none" : "stage";
  }
  // Another mark on the word whose line still shows takes that tap's place.
  if (openTap?.concept === concept && openTap.lang === params.lang) {
    const replaced = openTap;
    closeTap(replaced);
    await replaced.staged?.catch(() => {});
    if (params.currentReader?.() === false) return "none";
    // Its older Already knew was never taken back: that one stays, with its date.
    if (action === "know") {
      if (!replaced.alreadyKnew) await dependencies.appendMarkKnown({ concept, lang: params.lang });
      if (params.currentReader?.() === false) return "none";
      await writeFrom(replaced, (stored) => [listEvent(replaced, stored, { type: "custom_remove" })]);
      return action;
    }
  }
  // Applied first and independently of the action below, so dropping a known
  // word to Learning both takes the seed back AND stages it.
  if (undoesKnown(params.level, params.current, params.markedKnown)) {
    await dependencies.appendMarkUnknown({ concept, lang: params.lang });
    if (params.currentReader?.() === false) return "none";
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
    if (params.currentReader?.() === false) return "none";
    await dependencies.appendCustomRemove({ concept, lang: params.lang });
  }
  return action;
}

/**
 * Marking a new course word "Learning" makes it learned. The mark and the place in Words from
 * Reading come at once; the learned record is written when the line with Undo
 * goes away, so a slip costs nothing.
 */
interface LearningTap {
  concept: string;
  lang: string;
  account: LocalAccountId;
  mark: (level: KnownLevel) => void;
  previous: KnownLevel;
  /** The course's side of the tap; missing when the page didn't pass it on. */
  staged?: Promise<void>;
  wasListed: boolean;
  /** Its place in Learn now, which the reader's add takes over. */
  fromSearch?: CustomStagedEntry;
  /** Not learned when the tap came: it gets the line and the record. */
  counts: boolean;
  /** Already knew until the learned record is written, which takes it back. */
  alreadyKnew: boolean;
  show?: (learning: boolean) => void;
  line?: number;
  unsubscribe?: () => void;
  /** Left before the line stood: write without one. */
  leaving: boolean;
  closed: boolean;
  /** The word as it stood when it was listed. */
  stored?: Stored;
  writing: boolean;
  finished: Promise<void>;
  finish: () => void;
}

const courseCards = new Map<string, Promise<ReadonlySet<string>>>();

/** Which words the course has. Asked for with the text, so a tap needs no network. */
export function readerCourseCards(lang: string): Promise<ReadonlySet<string>> {
  let cards = courseCards.get(lang);
  if (!cards) {
    cards = loadCourseCardIds(lang as LanguageCode);
    courseCards.set(lang, cards);
    cards.catch(() => courseCards.delete(lang));
  }
  return cards;
}

let openTap: LearningTap | null = null;
/** Taps whose record is still to be written or given up. */
const unfinished = new Set<LearningTap>();
let marking: { tap: LearningTap; undo: boolean } | null = null;

function markAs(tap: LearningTap, undo: boolean) {
  marking = { tap, undo };
  try {
    tap.mark(undo ? tap.previous : READER_LEARNING_RUNG);
  } finally {
    marking = null;
  }
}

export function tapLearning(params: {
  realizationId: number;
  /** The text's language. */
  lang: string;
  word: string;
  /** The rung the word shows now. */
  previous?: KnownLevel;
  /** The page's own way to mark; it reaches `markFromReading` in the same call. */
  mark: (level: KnownLevel) => void;
  /** An Already knew word shows as Learning from `true` to `false`, while its record still says otherwise. */
  show?: (learning: boolean) => void;
}): void {
  const concept = String(params.realizationId);
  if (openTap?.concept === concept && openTap.lang === params.lang) return;
  settleLearningTap();
  let finish = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const tap: LearningTap = {
    concept,
    lang: params.lang,
    account: getActiveAccountId(),
    mark: params.mark,
    previous: params.previous ?? 1,
    wasListed: false,
    counts: false,
    alreadyKnew: false,
    show: params.show,
    leaving: false,
    closed: false,
    writing: false,
    finished,
    finish,
  };
  openTap = tap;
  unfinished.add(tap);
  markAs(tap, false);
  void offerUndo(tap, params.word).catch(() => closeTap(tap));
}

/**
 * Takes back the tap that `mark` was given for, unless its record is being written: no record, and the list as it was
 * before. False if there was none. For a page that couldn't keep the mark, or puts another in its place; it puts its
 * own marks back itself.
 */
export async function cancelLearningTap(mark: LearningTap["mark"], currentReader?: () => boolean): Promise<boolean> {
  const tap = [...unfinished].find((one) => one.mark === mark && !one.writing);
  if (!tap) return false;
  closeTap(tap);
  await tap.staged?.catch(() => {});
  if (tap.stored) await restoreCourse(tap, currentReader);
  return true;
}

/** The learner leaves the text, or the app is hidden or closed: what the line held back is written now. */
export function settleLearningTap(goingAway = false): void {
  // A write that still waits for the disk's answer wouldn't get it.
  if (goingAway) for (const tap of unfinished) if (tap.writing) void writeUnasked(tap).catch(() => {});
  const tap = openTap;
  if (!tap) return;
  openTap = null;
  if (tap.line === undefined) tap.leaving = true;
  else writeLearned(tap, goingAway);
}

/** What the log holds now about one word, in the text's language and since its last reset. */
interface Stored {
  /** Its latest mark or list entry. */
  last: string;
  /** The id of its first list entry. Every window of this browser finds the same one. */
  listed?: string;
  learned: boolean;
  /** Its Already knew counts: the word wasn't recalled since. */
  marked: boolean;
  /** Only marked so: no answer behind it. */
  alreadyKnew: boolean;
}

function readStored(tap: LearningTap, own: readonly AnyEvent[], resets: readonly AnyEvent[]): Stored {
  const epoch = resetEpochFor(resets, tap.lang);
  const of = <T extends AnyEvent["type"]>(type: T, wanted = true) =>
    (wanted ? own.filter((event) => event.type === type) : []) as Extract<AnyEvent, { type: T }>[];
  const replay = (reviews: boolean, marks: boolean) =>
    replayScheduler(
      of("review", reviews), of("mark_known", marks), of("mark_unknown", marks),
      tap.lang, epoch, getStoredAlreadyKnownScheduling(),
    );
  const answers = replay(true, false);
  const learned = answers.states.has(tap.concept) || answers.learningSteps.has(tap.concept);
  const last = own.reduce((latest, { type, ts }) => (type !== "review" && ts > latest ? ts : latest), "");
  const adds = own.filter((event) => event.type === "custom_add" && event.lang === tap.lang && event.ts >= epoch);
  const marked = replay(false, true).states.has(tap.concept) && !replay(true, true).states.get(tap.concept)?.everQualified;
  return { last, listed: adds.sort(compareEventKey)[0]?.id, learned, marked, alreadyKnew: marked && !learned };
}

/** Now, but always later than what the event answers: ids give no order within a millisecond. */
const after = (last: string) => new Date(Math.max(Date.now(), (Date.parse(last) || 0) + 1)).toISOString();

function listEvent(
  tap: LearningTap,
  stored: Stored,
  what: Pick<CustomAddEvent, "type" | "source" | "notion"> | { type: "custom_remove" },
): AnyEvent {
  return { id: ulid(), device: getDeviceId(), ts: after(stored.last), concept: tap.concept, lang: tap.lang, ...what, synced: false };
}

const markUnknown = (tap: LearningTap, stored: Stored): AnyEvent =>
  ({ ...buildMarkUnknownEvent({ concept: tap.concept, lang: tap.lang }), ts: after(stored.last) });

/** All or none, committed in this turn; `tx.done` tells how it went. */
function addAll(tx: Awaited<ReturnType<typeof svProofTransaction>>, events: readonly AnyEvent[]): void {
  try {
    // A refused add also ends the transaction, which is where it is heard.
    for (const event of events) tx.objectStore("events").add!(event).catch(() => {});
    tx.commit();
  } catch (error) {
    tx.done.catch(() => {});
    tx.abort();
    throw error;
  }
}

/**
 * Reads what is stored for the word and writes what `decide` makes of it, in
 * one transaction: no other tap or window can come between. All events or
 * none, and only in the account that tapped.
 */
async function writeFrom(tap: LearningTap, decide: (stored: Stored) => AnyEvent[]): Promise<Stored> {
  const tx = await svProofTransaction({ product: PRODUCT.id, accountId: tap.account }, true);
  const store = tx.objectStore("events");
  const work = (async () => {
    const [own, resets] = await Promise.all([
      store.index("by-concept").getAll(tap.concept),
      store.index("by-type").getAll("progress_reset"),
    ]);
    const stored = readStored(tap, own, resets);
    // The account can have changed while the store was read.
    addAll(tx, getActiveAccountId() === tap.account ? decide(stored) : []);
    return stored;
  })();
  const [stored] = await Promise.all([work, tx.done]);
  discardEventLogSnapshot();
  return stored;
}

async function stageTap(tap: LearningTap, currentReader?: () => boolean, saved?: Promise<boolean>): Promise<void> {
  const gone = () => currentReader?.() === false;
  // An earlier tap on this word may still be on its way to the disk.
  for (const other of unfinished)
    if (other !== tap && other.concept === tap.concept && other.lang === tap.lang) await other.finished;
  // The page couldn't keep the marks: write nothing, and the tap leaves no record.
  if (saved && !(await saved)) return;
  // Ask first, then change. This also drops what this window remembers: another may have written.
  const before = await writeFrom(tap, (stored) => (stored.learned && stored.marked && !gone() ? [markUnknown(tap, stored)] : []));
  // A learned word marked Already knew afterwards gets its own schedule back, and nothing else.
  if (before.learned && before.marked) invalidate();
  if (before.learned && (await isCourseCard(tap)) !== false) return;
  const [reader, search] = await Promise.all([
    deriveCustomStaging({ source: "reader", lang: tap.lang }),
    deriveCustomStaging({ source: "search", lang: tap.lang }),
  ]);
  tap.wasListed = reader.some((entry) => entry.nid === tap.concept);
  tap.fromSearch = search.find((entry) => entry.nid === tap.concept);
  if (gone()) return;
  // A word that is listed keeps its place.
  const now = await writeFrom(tap, (stored) => {
    if (gone() || (stored.learned && !before.learned) || tap.wasListed) return [];
    const add = listEvent(tap, stored, { type: "custom_add", source: "reader" });
    stored.last = add.ts;
    stored.listed ??= add.id;
    return [add];
  });
  tap.stored = now;
  tap.counts = !now.learned && !gone();
  tap.alreadyKnew = now.alreadyKnew;
}

async function restoreCourse(tap: LearningTap, currentReader?: () => boolean): Promise<void> {
  if (currentReader?.() === false) return;
  const { fromSearch } = tap;
  if (!fromSearch && tap.wasListed) return;
  await writeFrom(tap, (stored) => [listEvent(tap, stored, fromSearch
    ? { type: "custom_add", ...(fromSearch.notion ? { notion: fromSearch.notion } : {}) }
    : { type: "custom_remove" })]);
}

/** Undefined while the course can't be read, after a second try: that isn't "no card". */
const isCourseCard = (tap: LearningTap): Promise<boolean | undefined> =>
  readerCourseCards(tap.lang).catch(() => readerCourseCards(tap.lang)).then((cards) => cards.has(tap.concept), () => undefined);

/** A word without a card gets no learned record, so its Already knew ends with the tap itself. */
async function takeMarkBack(tap: LearningTap): Promise<void> {
  await writeFrom(tap, (stored) => {
    if (tap.closed || !stored.marked || stored.last !== tap.stored?.last) return [];
    tap.alreadyKnew = false;
    return [markUnknown(tap, stored)];
  });
  invalidate();
}

async function offerUndo(tap: LearningTap, word: string): Promise<void> {
  if (!tap.staged) return closeTap(tap);
  await tap.staged;
  const card = tap.stored && (await isCourseCard(tap));
  if (tap.closed) return;
  if (card === false && tap.stored?.marked) await takeMarkBack(tap);
  if (!card || !tap.counts) return closeTap(tap);
  if (tap.leaving) return writeLearned(tap);
  if (tap.alreadyKnew) tap.show?.(true);
  const line = showToast({
    message: `${word} counts as learned.`,
    actionLabel: "Undo",
    stickyUntilNextAnswer: true,
    onAction: () => {
      if (tap.closed) return;
      closeTap(tap);
      markAs(tap, true);
    },
  });
  tap.line = line;
  tap.unsubscribe = subscribeToasts((toast) => {
    if (toast?.id !== line) writeLearned(tap);
  });
}

function finish(tap: LearningTap): void {
  unfinished.delete(tap);
  tap.finish();
  if (tap.alreadyKnew) tap.show?.(false);
}

/** Ends the tap; without a record, unless it is being written. */
function closeTap(tap: LearningTap): void {
  tap.closed = true;
  if (!tap.writing) finish(tap);
  tap.unsubscribe?.();
  if (openTap === tap) openTap = null;
  if (tap.line !== undefined) dismissToast(tap.line);
}

/**
 * Whether the word is still not learned is decided in the write itself. A page
 * that is going away gets no answer from the disk any more, so there the write
 * goes out unasked, and the record's own id keeps a second one out.
 */
function writeLearned(tap: LearningTap, goingAway = false): void {
  if (tap.closed) return;
  tap.writing = true;
  closeTap(tap);
  // Already knew from another window since the tap takes its place, as it does in this one.
  const taken = (stored: Stored) => stored.learned || (stored.alreadyKnew && !tap.alreadyKnew);
  const write = goingAway ? writeUnasked(tap) : writeFrom(tap, (stored) => (taken(stored) ? [] : learnedEvents(tap, stored)));
  void write.catch(() => {}).finally(() => {
    invalidate();
    finish(tap);
  });
}

/** All or none, only in the account that tapped. `add` refuses an id that is stored. */
async function writeUnasked(tap: LearningTap): Promise<void> {
  if (!tap.stored) return;
  const tx = await svProofTransaction({ product: PRODUCT.id, accountId: tap.account }, true);
  addAll(tx, learnedEvents(tap, tap.stored));
  await tx.done;
  discardEventLogSnapshot();
}

/**
 * The record a finished word gets in a lesson. Not `appendReview`: that files
 * it under the app's language. Mode and rating are never read from a
 * graduation; these claim the least a lesson can write.
 */
function learnedEvents(tap: LearningTap, stored: Stored): AnyEvent[] {
  const { concept, lang } = tap;
  const record: ReviewEvent = {
    ...buildReviewEvent({
      concept,
      mode: "mc",
      rating: 2,
      payload: graduationStepPayload(getStoredImmediateReviewEnabled()),
    }),
    id: stored.listed ? learnedId(stored.listed) : ulid(),
    ts: after(stored.last),
    lang,
  };
  return [
    ...(stored.alreadyKnew ? [markUnknown(tap, stored)] : []),
    record,
    listEvent(tap, stored, { type: "custom_remove" }),
  ];
}

const DIGITS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * One id for one word in one browser's store, in the shape every event id has,
 * so that a closing window can't add a second record to another window's. Two
 * devices write two records, as two lessons do: one id for both would leave
 * each device with its own date for good. The list entry alone doesn't tell
 * them apart, because it is synced; nor does the device's number alone, because
 * a guest's outlives the guest's store.
 */
function learnedId(listed: string): string {
  const device = getDeviceId().toUpperCase().padStart(16, "0").slice(-16);
  const digit = (letter: string) => Math.max(0, DIGITS.indexOf(letter));
  return listed.slice(0, 10) + [...listed.slice(10)].map((letter, i) => DIGITS[digit(letter) ^ digit(device[i])]).join("");
}
