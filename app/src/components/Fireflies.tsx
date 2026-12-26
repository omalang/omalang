import styles from "./Fireflies.module.css";

/**
 * A few fireflies drifting in the dark: fixed positions and timings (no
 * randomness, so server and client agree), transform and opacity only, still
 * under reduced motion. Decorative. The drift paths are fixed keyframes, not
 * CSS variables, so the compositor runs them off the main thread.
 */
const FLIES = [
  { x: "12%", y: "28%", t: "7s", d: "0s" },
  { x: "78%", y: "18%", t: "9s", d: "1.2s" },
  { x: "64%", y: "52%", t: "8s", d: "2.4s" },
  { x: "30%", y: "66%", t: "10s", d: "0.6s" },
  { x: "88%", y: "72%", t: "8.5s", d: "3.1s" },
  { x: "46%", y: "34%", t: "11s", d: "1.8s" },
];

export function Fireflies({ count = FLIES.length }: { count?: number }) {
  return (
    <span className={styles.fireflies} aria-hidden="true">
      {FLIES.slice(0, count).map((fly, i) => (
        <span
          key={i}
          className={styles.firefly}
          style={{ ["--x" as string]: fly.x, ["--y" as string]: fly.y, ["--t" as string]: fly.t, ["--d" as string]: fly.d }}
        />
      ))}
    </span>
  );
}
