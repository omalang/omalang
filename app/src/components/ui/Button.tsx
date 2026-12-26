import type { ButtonHTMLAttributes } from "react";
import styles from "./ui.module.css";

export type ButtonTone = "primary" | "secondary" | "quiet";

/** The one button: 44 px target, token radius, three tones. */
export function Button({ tone = "secondary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: ButtonTone }) {
  return <button type="button" {...props} className={`${styles.button} ${styles[tone]} ${className}`.trim()} />;
}
