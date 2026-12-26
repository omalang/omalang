"use client";

/**
 * The lake moment: one calm
 * summary screen on the threshold canvas. The arrival plays once (the
 * numbers count up, the unlock cards arrive in turn); reduced motion shows the settled screen at once, and a
 * revisit or another device's lake is still. Nothing advances on its own:
 * Continue is the one primary action, and focus starts on the heading.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ToastDock } from "@/components/ToastDock";
import { Scene } from "@/components/scene/Scene";
import { useShownLookFamily } from "@/hooks/useAppearance";
import { ProgressMeter } from "@/components/ui/ProgressMeter";
import { ActivityGlyph } from "@/components/ui/visual/ActivityGlyph";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import { emblemKindForUnlock, emblemKindsForLake, type UnlockEmblemKind } from "@/components/lakeland/emblemKinds";
import { displayGloss, plainSenses } from "@/lib/displayGloss";
import { MEANING_UNAVAILABLE } from "@/lib/learnerGloss";
import { guidedGrammar, offersGrammar } from "@/lib/guidedGrammar";
import { LANGUAGE_NAMES, shownQuestion, type LanguageCode } from "@/lib/content";
import { gatingPathwayLabels, type CourseGatingState } from "@/lib/courseGatingState";
import {
  eyebrowCopy,
  formatCount,
  groupLakeWords,
  headingCopy,
  nextLakeCopy,
  pathwayOpenCopy,
  pathwayProgressCopy,
  pathwaysOpenBefore,
  startLessonCopy,
  grammarReadyCopy,
  unlockTitle,
  type LakeMomentScreen,
  type LakeWordGroup,
} from "@/lib/lakeMomentScreen";
import { lakeContent, promisedLake, type LakeContent } from "@/lib/lakePromises";
import { isReaderAvailable } from "@/lib/reader/language";
import { getStoredReviewMode } from "@/lib/settings";
import { getStoredExerciseTypes } from "@/lib/exerciseTypes";
import { buildPathwaysReturnTo, missedPracticeLink } from "@/lib/sessionNavigation";
import {
  lessonCardsOf,
  useWordMeanings,
  wordLemmas,
  type GrammarCardData,
  type PathwayProgress,
  type WordMeaning,
} from "./lakeMomentData";
import type { LakeRecap } from "@/lib/lakeRecap";
import { PRACTICE_NOTE, wordsCopy } from "@/lib/learnerTerms";
import { momentNumbers, openTitle, type MomentNumber } from "./momentCopy";
import styles from "./LakeMoment.module.css";

/** An emblem of what is still ahead: --sil is too pale to see on a card. */
const AHEAD = { ["--sil" as string]: "var(--t-text-muted)" };

/** tokens-v4 §7.4: the word count-up (--lk-dur-count), from the first frame. */
const COUNT_MS = 450;

/** A meaning in the recap: marked when it asks, but never a mark after the unavailable note. */
function shownMeaning(gloss: string, lang: LanguageCode, bare: string): string {
  const shown = plainSenses(gloss);
  return shown === MEANING_UNAVAILABLE ? shown : shownQuestion(shown, { language: lang, bare, line: 1 });
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export interface LakeMomentProps {
  readonly recap: LakeRecap | null;
  readonly onFinish: (href: string) => void;
  readonly screen: LakeMomentScreen;
  readonly lang: LanguageCode;
  /** The evaluation the screen was chosen from; it doesn't change under it. */
  readonly state: CourseGatingState;
  readonly grammar: GrammarCardData | null;
  readonly progress: ReadonlyMap<string, PathwayProgress> | null;
  /** Another unseen lake follows: Continue leads to it, so no "Next lake". */
  readonly more: boolean;
  /** Grammar exists in this product (the card leads somewhere). */
  readonly grammarEnabled: boolean;
  /** The summary has rendered (it is seen). */
  readonly onShown: () => void;
  readonly onContinue: () => void;
}

export function LakeMoment(props: LakeMomentProps) {
  const { screen, lang, state } = props;
  const { view } = screen;
  const headingRef = useRef<HTMLHeadingElement>(null);
  // A lesson can hand over with its Undo toast still up: dock it above Continue.
  const dock = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLElement | null>(null);
  const setPrimary = useCallback((element: HTMLElement | null) => {
    primary.current = element;
  }, []);
  // Storybook has its wide view here, the square looks the lesson-end drawing.
  const form = useShownLookFamily() === "storybook" ? "scene" : "end";
  const [reduced] = useState(prefersReducedMotion);
  const arrival = !screen.revisit && !view.otherDevice;
  const labels = useMemo(() => gatingPathwayLabels(state.gating), [state.gating]);
  // Leaving the moment (Continue, or one of its links) stops the words list's
  // reading at once, before the next screen has loaded, not when it unmounts.
  const [leaving, setLeaving] = useState(false);
  const leaveByLink = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest("a[href]")) setLeaving(true);
  };

  const { onShown } = props;
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    onShown();
    // Once per screen: the parent keys this component by its lakes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const heading = headingCopy(screen, lang);
  const readerEnabled = isReaderAvailable();
  const cards = unlockCards(props, labels, readerEnabled);
  const content = momentContent(props, readerEnabled);
  const next = !screen.revisit && !props.more ? nextLakeCopy(state.lakes?.next ?? null, labels, content) : null;
  const promised = next && state.lakes?.next ? promisedLake(state.lakes.next.lake, content) : null;
  const nextKind: UnlockEmblemKind | null = promised ? emblemKindsForLake(promised)[0] ?? "reward" : null;
  const { recap } = props;
  const retry = arrival && recap?.lang === lang ? recap.retry : null;
  const practice = retry && recap
    ? missedPracticeLink(retry.missedId, lang, recap.returnHref, getStoredReviewMode(), getStoredExerciseTypes()) : null;
  const finish = !screen.revisit && !props.more ? recap : null;
  const { line, numbers, lesson } = momentNumbers(screen, recap);
  const listed = recap !== null && recap.words.length > 0;
  // How far the next checkpoint is: nothing done yet, right after this one.
  const ahead = next && state.lakes?.next
    ? { left: state.lakes.next.lessonsRemaining, gap: Math.max(state.lakes.next.lessonsRemaining, state.lakes.next.lake.at - view.lakes[view.lakes.length - 1].event.at) }
    : null;

  return (
    <main className={styles.stage} data-lake-moment={screen.revisit ? "revisit" : view.otherDevice ? "device" : "arrival"} onClickCapture={leaveByLink}>
      <div className={`${styles.column} ${!screen.revisit && !reduced ? styles.animate : ""}`}>
        <div className={styles.picture}>
          <Scene place="session-end" form={form} className={styles.band} />
          <ActivityGlyph kind="checkpoint" state="complete" size="compact" className={styles.mark} />
        </div>

        <div className={styles.content}>
          <p className={styles.eyebrow}>{eyebrowCopy(screen)}</p>
          {heading.kind === "great" ? (
            <h1 ref={headingRef} tabIndex={-1} className={styles.heading} lang={heading.native ? lang : undefined}>
              <span className={heading.native ? styles.greeting : undefined}>
                {heading.native ?? heading.english}
              </span>
              {heading.native && (
                <>
                  {" "}
                  <span lang="en" className={styles.headingEnglish}>
                    {heading.english}
                  </span>
                </>
              )}
            </h1>
          ) : (
            <h1 ref={headingRef} tabIndex={-1} className={screen.revisit ? styles.heading : styles.headingCompact}>
              {heading.text}
            </h1>
          )}
          {cards.length > 0 && (
            <>
              <h2 className={screen.revisit ? styles.openedTitle : "sr-only"}>{screen.revisit ? "What opened here" : "What opened"}</h2>
              <ul className={styles.cards}>
                {cards.map((card, i) => (
                  <li key={card.key} className={`${styles.card} ${styles.opened}`} style={{ ["--i" as string]: i }} data-unlock={card.key}>
                    <div className={styles.about}>
                      <span className={styles.emblem}>{card.kind && <UnlockEmblem kind={card.kind} silhouette={false} size={40} />}</span>
                      <div className={styles.aboutText}>
                        <h3 className={styles.openedName}>{card.title}</h3>
                        <p className={styles.small}>{card.text}</p>
                      </div>
                    </div>
                    {card.action && card.href && (
                      <Link href={card.href} className={styles.row} aria-label={card.label}>
                        {card.action}
                        <Chevron />
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}

          <section className={styles.card} aria-label="Your words">
            <div data-words-line="">
              {line && <p className={styles.line}>{line}</p>}
              {numbers.length > 0 && (
                <div className={styles.numbers}>
                  {numbers.map((number) => <NumberCell key={number.label} number={number} animate={arrival && !reduced} />)}
                </div>
              )}
            </div>
            {view.words.length > 0 && <WordsDisclosure screen={screen} lang={lang} state={state} leaving={leaving} />}
          </section>

          {recap && (lesson || listed || (retry && practice)) && (
            <section className={styles.card} data-lake-recap="" aria-labelledby="lake-recap-title">
              <h2 id="lake-recap-title" className={styles.legend}>This lesson</h2>
              {lesson && <p className={styles.line}>{lesson}</p>}
              {retry && practice && (
                <div data-lk-worth-retry="">
                  <h3 className={styles.cardTitle}>Worth another try</h3>
                  <div className={styles.wordRow}>
                    <span lang={lang} className={styles.word}>{shownQuestion(retry.target, { language: lang, bare: retry.target })}</span>
                    <span aria-hidden="true" className={styles.leader} />
                    <span className={styles.meaning}>{shownMeaning(retry.gloss, lang, retry.target)}</span>
                  </div>
                  <Link href={practice.href} className={styles.cardAction} data-lk-practise-missed="">
                    Practise {wordsCopy(practice.count)} again
                  </Link>{" "}
                  <span className={styles.small}>{PRACTICE_NOTE}</span>
                </div>
              )}
              {listed && (
                <details className={styles.recapWords}>
                  <summary className={styles.row}>Today’s {wordsCopy(recap.total)}<Chevron /></summary>
                  <ul className={styles.wordList}>{recap.words.map((w, i) => (
                    <li key={i} className={styles.wordRow}><span lang={lang} className={styles.word} data-lake-recap-word="">{shownQuestion(w.target, { language: lang, bare: w.target })}</span>
                      <span aria-hidden="true" className={styles.leader} /><span className={styles.meaning} data-lake-recap-meaning="">{shownMeaning(w.gloss, lang, w.target)}</span></li>))}
                  </ul>
                  {recap.total > recap.words.length && <p className={styles.small}>{recap.total - recap.words.length} more in your Library</p>}
                </details>
              )}
            </section>
          )}

          {next && ahead && (
            <section className={`${styles.card} ${styles.next}`} data-lake-next="">
              <div className={styles.about}>
                <span className={styles.emblem}>{nextKind && <UnlockEmblem kind={nextKind} silhouette size={40} style={AHEAD} />}</span>
                <div className={styles.aboutText}>
                  <div className={styles.nextLine}>
                    <h2 className={styles.nextName}>{next.unlocks ? `Next: ${next.unlocks}` : "Next checkpoint"}</h2>
                    <p className={`${styles.small} ${styles.nowrap}`}>{ahead.left} {ahead.left === 1 ? "lesson" : "lessons"} to go</p>
                  </div>
                  <ProgressMeter value={ahead.gap - ahead.left} total={ahead.gap} className={styles.meter} />
                </div>
              </div>
            </section>
          )}
        </div>

        <div ref={dock} className={styles.dock}>
          {screen.revisit ? (
            <Link ref={setPrimary} href="/pathways" data-lake-primary="" data-look-action="main" className={styles.primary}>
              Back to the trail
            </Link>
          ) : (
            <button
              ref={setPrimary}
              type="button"
              data-lake-primary="" data-look-action="main" className={styles.primary}
              onClick={() => {
                setLeaving(true);
                if (finish) props.onFinish(finish.returnHref);
                else props.onContinue();
              }}
            >
              {finish ? finish.returnLabel : "Continue"}
            </button>
          )}
        </div>
      </div>
      <ToastDock dock={dock} actions={primary} />
    </main>
  );
}

/** At the end of a card's row: what it opens lies behind it (or, turned, below). */
function Chevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.chevron}>
      <path d="M9.5 6l6 6-6 6" />
    </svg>
  );
}

/** A count set in bold that counts up once (tokens-v4 §7.4), read out whole. */
function Count({ value, animate }: { value: number; animate: boolean }) {
  const [shown, setShown] = useState(animate ? 0 : value);
  const drawn = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!animate) {
      setShown(value);
      return;
    }
    // Each frame writes the number straight into its (aria-hidden) span, so
    // the count-up renders nothing in React until it lands on the value.
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / COUNT_MS));
      if (progress < 1) {
        if (drawn.current) drawn.current.textContent = formatCount(Math.round(value * (1 - Math.pow(1 - progress, 3))));
        frame = requestAnimationFrame(step);
      } else {
        if (drawn.current) drawn.current.textContent = formatCount(value);
        setShown(value);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, animate]);
  return (
    <b className={styles.count}>
      <span aria-hidden="true" className={styles.countGhost}>{formatCount(value)}</span>
      <span ref={drawn} aria-hidden="true" className={styles.countValue}>{formatCount(shown)}</span>
      <span className="sr-only">{formatCount(value)}</span>
    </b>
  );
}

/** A number over its words: "99" / "new words since you started". */
function NumberCell({ number, animate }: { number: MomentNumber; animate: boolean }) {
  return (
    <p className={styles.number}>
      <Count value={number.value} animate={animate} />{" "}
      <span className={styles.small}>{number.label}</span>
    </p>
  );
}

/**
 * A word's meaning in the lake's words list: each stored line laid out and
 * marked when it asks.
 */
export function WordMeaningText({ meaning, lang, id }: { meaning: WordMeaning; lang: LanguageCode; id: string }) {
  const shown = meaning.gloss
    .split(";\n")
    .map((line, index) => shownQuestion(displayGloss(line), { language: lang, id, bare: meaning.target, line: index + 1 }))
    .filter(Boolean)
    .join(" · ");
  return <>{shown}</>;
}

/**
 * "See all words": the lake's words grouped by pathway, each with its
 * meaning. Meanings already in memory (a lesson just studied) show at once;
 * the rest are read only when the list is opened, a few chunks at a time,
 * each row keeping its meaning's place until it lands. Leaving the moment
 * stops the reading.
 */
function WordsDisclosure({ screen, lang, state, leaving }: { screen: LakeMomentScreen; lang: LanguageCode; state: CourseGatingState; leaving: boolean }) {
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);
  const { view } = screen;

  const groups = useMemo<LakeWordGroup[]>(() => {
    const gating = state.gating;
    if (!gating) return [{ pathwayId: null, label: "Your words", words: view.words.map((card) => ({ card, lessonId: null })) }];
    const lakes = state.lakes;
    const openBefore = lakes ? pathwaysOpenBefore(lakes, view.lakes[0].event.lake_index) : new Set<string>();
    const order = (lakes?.schedule?.ladder ?? [])
      .filter((unlock) => unlock.startsWith("pathway:"))
      .map((unlock) => unlock.slice("pathway:".length));
    return groupLakeWords({ words: view.words, pathways: gating.pathways, lessonCards: lessonCardsOf(state.index), open: openBefore, order });
  }, [state, view]);
  const allWords = useMemo(() => groups.flatMap((group) => group.words), [groups]);
  const lemmas = useMemo(() => wordLemmas(state.index, allWords), [state.index, allWords]);
  const { meanings, hidden, pending } = useWordMeanings(lang, state.index, allWords, wanted, leaving);

  const listId = `lake-words-${view.lakeIndex}`;
  return (
    <>
      <button
        type="button"
        className={styles.row}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          setOpen((value) => !value);
          setWanted(true);
        }}
      >
        {open ? "Hide the words" : "See all words"}
        <Chevron />
      </button>
      <section id={listId} hidden={!open} aria-labelledby={`${listId}-title`} aria-busy={open && pending.size > 0 ? true : undefined}>
        <h2 id={`${listId}-title`} className="sr-only">
          Your words
        </h2>
        {open &&
          groups.map((group) => {
            const rows = group.words.filter((word) => !hidden.has(word.card));
            if (rows.length === 0) return null;
            return (
              <div key={group.pathwayId ?? "other"} data-word-group={group.pathwayId ?? "other"}>
                <h3 className={styles.groupTitle}>
                  {group.label} · {formatCount(rows.length)}
                </h3>
                <ul className={styles.wordList}>
                  {rows.map((word) => {
                    const meaning = meanings.get(word.card);
                    const target = meaning?.target ?? lemmas.get(word.card) ?? null;
                    if (!target) return null;
                    return (
                      <li key={word.card} className={styles.wordRow}>
                        <span lang={lang} className={styles.word}>
                          {shownQuestion(target, { language: lang, id: word.card, bare: meaning?.target ?? target })}
                        </span>
                        <span aria-hidden="true" className={styles.leader} />
                        <span className={styles.meaning}>
                          {meaning ? <WordMeaningText meaning={meaning} lang={lang} id={word.card} /> : pending.has(word.card) && <span aria-hidden="true" className={styles.pending} data-meaning-pending="" />}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
      </section>
    </>
  );
}

interface UnlockCard {
  readonly key: string;
  readonly kind: UnlockEmblemKind | null;
  readonly title: string;
  readonly text: string;
  /** Null when there is nothing to open yet (Grammar before its first topic). */
  readonly action: string | null;
  readonly href: string | null;
  /** The action's full name where several cards have the same words. */
  readonly label?: string;
}

const GRAMMAR_LEAD = "Short lessons on grammar patterns.";

/**
 * What this language has to open, for the "Next lake" line: the
 * grammar catalogue as the Grammar card read it (none published: nothing to
 * promise; unread or late: nothing promised either), and the product flags.
 * Swedish promises Grammar before a topic is published.
 */
function momentContent(props: Pick<LakeMomentProps, "lang" | "grammar" | "grammarEnabled">, readerEnabled: boolean): LakeContent {
  const { grammar } = props;
  const grammarTopics = grammar?.state === "ready" ? 1 : grammar?.state === "unavailable" ? 0 : null;
  return lakeContent({ lang: props.lang, grammarEnabled: props.grammarEnabled, readerEnabled, grammarTopics });
}

/** One card per unlock on the screen, each with one action (§4), or none while it has nothing to open. */
function unlockCards(props: LakeMomentProps, labels: ReadonlyMap<string, string>, readerEnabled: boolean): UnlockCard[] {
  const { screen, lang, state, grammar, progress } = props;
  const cards: UnlockCard[] = [];
  for (const unlock of screen.view.unlocks) {
    const name = unlockTitle(unlock, labels);
    if (!name) continue;
    // A revisit's own heading says that these opened here.
    const title = screen.revisit ? name : openTitle(unlock, name);
    const kind = emblemKindForUnlock(unlock);
    if (unlock === "feature:grammar") {
      // Guided plays the Patterns in its lessons, and a course that does not offer Grammar has no way in from here.
      if (!props.grammarEnabled || guidedGrammar(lang) || !offersGrammar(lang, null)) continue;
      // No topic published for this language yet (sv today): Home keeps its
      // Grammar row hidden until then, so the card has no way in.
      if (grammar?.state === "unavailable") {
        cards.push({ key: unlock, kind, title: name, text: `${GRAMMAR_LEAD} Opens once its first topic is published.`, action: null, href: null });
        continue;
      }
      const ready = grammar?.state === "ready" ? grammarReadyCopy(grammar.ready) : null;
      const next = grammar?.state === "ready" ? grammar.next : null;
      cards.push({
        key: unlock, kind, title,
        text: [GRAMMAR_LEAD, ready].filter(Boolean).join(" "),
        action: next ? startLessonCopy(next.title) : "Open grammar",
        href: next ? `/grammar/lessons/${encodeURIComponent(next.lessonId)}` : "/grammar",
      });
    } else if (unlock === "feature:sentences") {
      cards.push({
        key: unlock, kind, title,
        text: `Fill gaps in ${LANGUAGE_NAMES[lang]} sentences.`,
        action: "Practise sentences",
        href: "/cloze",
      });
    } else if (unlock === "feature:reader") {
      if (!readerEnabled) continue;
      cards.push({ key: unlock, kind, title, text: "Tap a word for its meaning.", action: "Read", href: "/reader/library" });
    } else {
      const id = unlock.slice("pathway:".length);
      const walk = state.gating?.pathways.find((pathway) => pathway.id === id)?.walk ?? [];
      const href = `/pathways/${encodeURIComponent(id)}`;
      const revisited = screen.revisit ? progress?.get(id) : undefined;
      if (revisited) {
        const copy = pathwayProgressCopy(revisited.done, revisited.total, revisited.next?.position ?? null);
        cards.push({
          key: unlock, kind, title,
          text: copy.text,
          action: copy.action ?? `Open ${name}`,
          href: revisited.next ? buildPathwaysReturnTo(id, revisited.next.lessonId) : href,
        });
      } else {
        cards.push({ key: unlock, kind, title, text: pathwayOpenCopy(walk.length).replace(/\.$/, ""), action: "Look at the lessons", label: `Look at the lessons, ${name}`, href });
      }
    }
  }
  return cards;
}
