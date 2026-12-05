"use client";

/**
 * The lake moment: one calm
 * summary screen on the threshold canvas. The arrival plays once (the trail
 * draws to the laituri, smoke rises, the words count up, the unlock cards
 * arrive in turn); reduced motion shows the settled screen at once, and a
 * revisit or another device's lake is still. Nothing advances on its own:
 * Continue is the one primary action, and focus starts on the heading.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ToastDock } from "@/components/ToastDock";
import { LakeScene } from "@/components/lakeland/LakeScene";
import { LakeVignette } from "@/components/lakeland/LakeVignette";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import { emblemKindForUnlock, emblemKindsForLake, type UnlockEmblemKind } from "@/components/lakeland/emblemKinds";
import { LANGUAGE_NAMES, type LanguageCode } from "@/lib/content";
import { gatingPathwayLabels, type CourseGatingState } from "@/lib/courseGatingState";
import {
  eyebrowCopy,
  formatCount,
  groupLakeWords,
  headingCopy,
  milestoneCopy,
  nextLakeCopy,
  pathwayOpenCopy,
  pathwayProgressCopy,
  pathwaysOpenBefore,
  startLessonCopy,
  grammarReadyCopy,
  unlockTitle,
  wordsLine,
  type LakeMomentScreen,
  type LakeWordGroup,
} from "@/lib/lakeMomentScreen";
import { lakeContent, promisedLake, type LakeContent } from "@/lib/lakePromises";
import { buildPathwaysReturnTo } from "@/lib/sessionNavigation";
import {
  lessonCardsOf,
  useWordMeanings,
  wordLemmas,
  type GrammarCardData,
  type PathwayProgress,
} from "./lakeMomentData";
import styles from "./LakeMoment.module.css";

/** §7.4: the word count-up (--lk-dur-count), from the first frame. */
const COUNT_MS = 450;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export interface LakeMomentProps {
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
  readonly readerEnabled: boolean;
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
  const cards = unlockCards(props, labels);
  const content = momentContent(props);
  const next = !screen.revisit && !props.more ? nextLakeCopy(state.lakes?.next ?? null, labels, content) : null;
  const promised = next && state.lakes?.next ? promisedLake(state.lakes.next.lake, content) : null;
  const nextKind: UnlockEmblemKind | null = promised ? emblemKindsForLake(promised)[0] ?? "reward" : null;

  return (
    <main className={styles.stage} data-lake-moment={screen.revisit ? "revisit" : view.otherDevice ? "device" : "arrival"} onClickCapture={leaveByLink}>
      <div className={`${styles.column} ${!screen.revisit && !reduced ? styles.animate : ""}`}>
        {view.otherDevice && !screen.revisit ? (
          <div className={styles.vignette}>
            <LakeVignette state="reached" width={240} />
          </div>
        ) : (
          <div className={styles.scene}>
            <LakeScene variant="arrival" arrive={arrival} />
          </div>
        )}

        <div className={`${styles.content} ${view.otherDevice && !screen.revisit ? styles.contentCompact : ""}`}>
          <p className={styles.eyebrow}>{eyebrowCopy(screen)}</p>
          {heading.kind === "great" ? (
            <h1 ref={headingRef} tabIndex={-1} className={styles.heading} lang={heading.native ? lang : undefined}>
              {heading.native ?? heading.english}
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
          <WordsSummary screen={screen} countUp={arrival && !reduced} />

          {view.words.length > 0 && <WordsDisclosure screen={screen} lang={lang} state={state} leaving={leaving} />}

          {cards.length > 0 ? (
            <>
              <h2 className={styles.sectionTitle}>{screen.revisit ? "What opened here" : "What opened"}</h2>
              <ul className={styles.cards}>
                {cards.map((card, i) => (
                  <li key={card.key} className={styles.card} style={{ ["--i" as string]: i }} data-unlock={card.key}>
                    <span className={styles.cardEmblem}>
                      {card.kind && <UnlockEmblem kind={card.kind} silhouette={false} size={44} />}
                    </span>
                    <div className={styles.cardBody}>
                      <h3 className={styles.cardTitle}>{card.title}</h3>
                      <p className={styles.cardText}>{card.text}</p>
                      {card.action && card.href && (
                        <Link href={card.href} className={styles.cardAction}>
                          <ActionLabel text={card.action} />
                        </Link>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className={styles.milestone} data-milestone="">
              <UnlockEmblem kind="reward" silhouette={false} size={26} />
              <span>{milestoneCopy(view.wordsTotal)}</span>
            </p>
          )}

          {next && (
            <p className={styles.next}>
              {nextKind && <UnlockEmblem kind={nextKind} silhouette size={30} />}
              <span>
                <b>{next.lead}</b>
                {next.unlocks && ` ${next.unlocks}`}
              </span>
            </p>
          )}
        </div>

        <div ref={dock} className={styles.dock}>
          {screen.revisit ? (
            <Link ref={setPrimary} href="/pathways" className={styles.primary}>
              Back to the trail
            </Link>
          ) : (
            <button
              ref={setPrimary}
              type="button"
              className={styles.primary}
              onClick={() => {
                setLeaving(true);
                props.onContinue();
              }}
            >
              Continue
            </button>
          )}
        </div>
      </div>
      <ToastDock dock={dock} actions={primary} />
    </main>
  );
}

/** An action's words, its chevron kept with the last one when they wrap. */
function ActionLabel({ text }: { text: string }) {
  const cut = text.lastIndexOf(" ");
  return (
    <span className={styles.label}>
      {cut > 0 ? text.slice(0, cut + 1) : ""}
      <span className={styles.nowrap}>
        {cut > 0 ? text.slice(cut + 1) : text}
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.chevron}>
          <path d="M9.5 6l6 6-6 6" />
        </svg>
      </span>
    </span>
  );
}

/** A count set in bold that counts up once, read out whole. */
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

function WordsSummary({ screen, countUp }: { screen: LakeMomentScreen; countUp: boolean }) {
  const line = wordsLine(screen);
  return (
    <p className={styles.summary} data-words-line="">
      {line.lead}
      {line.words !== null && <Count value={line.words} animate={countUp} />}
      {line.tail}
      {line.total && (
        <>
          {" · "}
          <span className={styles.nowrap}>
            <Count value={line.total.value} animate={countUp} />
            {line.total.tail}
          </span>
        </>
      )}
    </p>
  );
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
        className={styles.textButton}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          setOpen((value) => !value);
          setWanted(true);
        }}
      >
        {open ? "Hide the words" : "See all words"}
      </button>
      <section id={listId} hidden={!open} className={styles.words} aria-labelledby={`${listId}-title`} aria-busy={open && pending.size > 0 ? true : undefined}>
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
                          {target}
                        </span>
                        <span aria-hidden="true" className={styles.leader} />
                        <span className={styles.meaning}>
                          {meaning ? meaning.gloss : pending.has(word.card) && <span aria-hidden="true" className={styles.pending} data-meaning-pending="" />}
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
}

const GRAMMAR_LEAD = "Short lessons on grammar patterns.";

/**
 * What this language has to open, for the "Next lake" line (Paja 521): the
 * grammar catalogue as the Grammar card read it (none published: nothing to
 * promise; unread or late: nothing promised either), and the product flags.
 * Swedish promises Grammar before a topic is published.
 */
function momentContent(props: Pick<LakeMomentProps, "lang" | "grammar" | "grammarEnabled" | "readerEnabled">): LakeContent {
  const { grammar } = props;
  const grammarTopics = grammar?.state === "ready" ? 1 : grammar?.state === "unavailable" ? 0 : null;
  return lakeContent({ lang: props.lang, grammarEnabled: props.grammarEnabled, readerEnabled: props.readerEnabled, grammarTopics });
}

/** One card per unlock on the screen, each with one action (§4), or none while it has nothing to open. */
function unlockCards(props: LakeMomentProps, labels: ReadonlyMap<string, string>): UnlockCard[] {
  const { screen, lang, state, grammar, progress } = props;
  const cards: UnlockCard[] = [];
  for (const unlock of screen.view.unlocks) {
    const title = unlockTitle(unlock, labels);
    if (!title) continue;
    const kind = emblemKindForUnlock(unlock);
    if (unlock === "feature:grammar") {
      if (!props.grammarEnabled) continue;
      // No topic published for this language yet (sv today): Home keeps its
      // Grammar row hidden until then, so the card has no way in.
      if (grammar?.state === "unavailable") {
        cards.push({ key: unlock, kind, title, text: `${GRAMMAR_LEAD} Opens once its first topic is published.`, action: null, href: null });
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
      if (!props.readerEnabled) continue;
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
          action: copy.action ?? `Open ${title}`,
          href: revisited.next ? buildPathwaysReturnTo(id, revisited.next.lessonId) : href,
        });
      } else {
        cards.push({ key: unlock, kind, title, text: pathwayOpenCopy(walk.length), action: `Open ${title}`, href });
      }
    }
  }
  return cards;
}
