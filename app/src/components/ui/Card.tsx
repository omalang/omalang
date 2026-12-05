import type { HTMLAttributes } from "react";
import styles from "./ui.module.css";

/** Surfaces in three elevation levels: 1 flat panel, 2 card, 3 the lifted
 *  object of a screen (one per screen). */
export function Card({ level = 2, className = "", ...props }: HTMLAttributes<HTMLDivElement> & { level?: 1 | 2 | 3 }) {
  return <div {...props} className={`${styles.card} ${styles[`level${level}`]} ${className}`.trim()} />;
}
