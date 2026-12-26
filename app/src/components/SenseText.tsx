import { Fragment, type ReactNode } from "react";
import styles from "./SenseText.module.css";

/** A word with a slash inside it ("he/she", "km/h"). */
const SLASH_WORD = /(\S*[^\s/]\/[^\s/]\S*)/;

/** The words with a slash inside are each kept on one line; a browser would break after the slash. */
function keepSlashWords(sense: string): ReactNode {
  const parts = sense.split(SLASH_WORD);
  if (parts.length < 2) return sense;
  return parts.map((part, index) =>
    index % 2 ? (
      <span key={index} className={styles.word}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}

/**
 * Several meanings, as displayGloss gives them ("a · b · c"), with a dot only between two meanings on
 * the same line. The dot is drawn on the space between them: a browser drops that space where
 * the line breaks, and the dot with it. A line breaks between two meanings; only a meaning wider than
 * the line breaks between its words. The text of the page stays "a · b · c".
 */
export function SenseText({ text }: { text: string }) {
  const senses = text.split(" · ");
  if (senses.length < 2) return <>{keepSlashWords(text)}</>;
  return (
    <>
      {senses.map((sense, index) => (
        <Fragment key={index}>
          {index > 0 && <span className={styles.dot}> </span>}
          <span className={styles.unit}>
            {index > 0 && <span className={styles.hidden}>· </span>}
            {keepSlashWords(sense)}
          </span>
        </Fragment>
      ))}
    </>
  );
}
