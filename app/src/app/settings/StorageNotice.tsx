import styles from "@/components/ForestSettings.module.css";
import lk from "@/components/LakelandSettings.module.css";

/** notice. Wording. */
export const STORAGE_NOTICE =
  "Some settings may not be saved. Temporary changes last until you reload or close this page.";

/** Shown on Settings while storage falls back to memory; renders nothing otherwise. */
export function StorageNotice({ shown, lakeland = false }: { shown: boolean; lakeland?: boolean }) {
  if (!shown) return null;
  return (
    <p className={lakeland ? lk.note : styles.description} data-storage-notice="">
      {STORAGE_NOTICE}
    </p>
  );
}
