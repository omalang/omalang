import { useEffect, useState } from "react";
import Link from "next/link";
import type { LearnCount } from "@/lib/content";
import type { StoredDailyLessonSelection } from "@/lib/dailyLessonSelection";
import type { HomeUpcoming } from "@/lib/upcomingLessons";
import { LearnCountSelector } from "./LearnCountSelector";
import { Fireflies } from "./Fireflies";
import { daypartAt, type Daypart } from "@/lib/daypart";
import styles from "@/app/Home.module.css";

interface HomeFlashcardsCardProps {
  selection: StoredDailyLessonSelection | null;
  upcoming?: HomeUpcoming | null;
  totalDue: number;
  totalNew: number;
  learnCount: LearnCount;
  onLearnNew: () => void;
  onLearnCountChange: (next: LearnCount) => void;
}

/**
 * The main Home action: the next lesson to learn. Reviews have their own
 * card; Home mixes no review into a learn launch. The totals are supplied by the real daily loader.
 */
export function HomeFlashcardsCard({
  selection,
  upcoming,
  totalDue,
  totalNew,
  learnCount,
  onLearnNew,
  onLearnCountChange,
}: HomeFlashcardsCardProps) {
  const learnSize = Math.min(learnCount, totalNew);
  const name = selection?.lessonTitle.trim() ?? "";
  const title = name && name !== selection?.lessonId.trim() ? name : null;
  const visibleNext = upcoming && upcoming.next.trim() !== (title?.trim() ?? "")
    ? upcoming.next
    : null;
  // The lantern's light follows the learner's time of day (elevate).
  const [daypart, setDaypart] = useState<Daypart | null>(null);
  useEffect(() => { setDaypart(daypartAt(new Date().getHours())); }, []);

  return (
    <section
      aria-labelledby="home-flashcards-title"
      className={`nature-card ${styles.card} ${styles.heroCard}`}
      data-daypart={daypart ?? undefined}
    >
      <span aria-hidden className={styles.heroOrb} />
      {daypart === "night" && <Fireflies count={4} />}
      <span aria-hidden className={styles.heroTrees} />

      <div className={styles.heroContent}>
        <p id="home-flashcards-title" className={`${styles.eyebrow} ${styles.heroEyebrow}`}>
          Next learning session
        </p>

        {selection && (
          <p className={styles.pathway}>
            {selection.pathwayLabel} pathway
          </p>
        )}

        {title && <h2 className={styles.heroTitle}>{title}</h2>}
        {totalDue === 0 && totalNew > 0 && upcoming && (visibleNext !== null || upcoming.then.length > 0) && (
          <div className={styles.heroUpcoming} data-home-upcoming="">
            {visibleNext !== null && (
              <p data-home-upcoming-next="" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                Next: {visibleNext}
              </p>
            )}
            {upcoming.then.length > 0 && (
              <p data-home-upcoming-then="" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                Then: {upcoming.then.join(", ")}
              </p>
            )}
          </div>
        )}

        <div className={styles.heroActions}>
          <button
            type="button"
            onClick={onLearnNew}
            disabled={totalNew === 0 || selection === null}
          >
            Learn {learnSize} new
          </button>
          <Link href="/pathways">Choose session &#8599;</Link>
        </div>

        <div className={styles.learnSelector}>
          <LearnCountSelector
            value={learnCount}
            onChange={onLearnCountChange}
          />
        </div>
      </div>
    </section>
  );
}
