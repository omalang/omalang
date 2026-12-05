import styles from "@/components/ForestStudy.module.css";
import { MARKED_ALREADY_KNEW, markedAlreadyKnewLine } from "@/lib/sessionCopy";

export function SessionKnownSummary({
  known,
  variant,
}: {
  known: number;
  variant: "hero" | "line";
}) {
  if (variant === "line") {
    return (
      <p className="text-sm font-medium text-(--color-text-dim)">
        {markedAlreadyKnewLine(known)}
      </p>
    );
  }

  return (
    <div
      className={`${styles.summaryTile} stat-tile rounded-2xl px-4 py-5`}
      style={{ ["--i" as string]: 0 }}
    >
      <p className={styles.completionHero}>{known}</p>
      <p className="mt-2 text-xs font-bold text-(--color-text-dim)">{MARKED_ALREADY_KNEW}</p>
    </div>
  );
}
