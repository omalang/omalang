"use client";
import { useState, type ReactNode } from "react";
import { RowChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";
import { SettingsRowOpen } from "@/hooks/useSettingsRowOpen";

/** A Settings row: a native disclosure whose summary shows the row's name and current value. */
export function SettingsRow({ id, title, value, children }: { id: string; title: string; value?: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details id={id} className={lk.row} data-settings-row={id} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className={lk.rowSummary}>
        <span className={lk.label}>{title}</span>
        <span className={lk.value} data-settings-value="">{value ?? ""}</span>
        <RowChevron className={lk.rowChevron} />
      </summary>
      <SettingsRowOpen.Provider value={open}>
        <div className={lk.rowBody}>{children}</div>
      </SettingsRowOpen.Provider>
    </details>
  );
}
