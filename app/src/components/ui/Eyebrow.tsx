import type { HTMLAttributes } from "react";
import styles from "./ui.module.css";

/** The small uppercase label above a title. */
export function Eyebrow({ className = "", ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p {...props} className={`${styles.eyebrow} ${className}`.trim()} />;
}
