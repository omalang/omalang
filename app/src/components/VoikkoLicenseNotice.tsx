"use client";

import { useNextBuild } from "@/hooks/useNextBuild";
import lk from "./LakelandSettings.module.css";

export function VoikkoLicenseNotice() {
  const nextBuild = useNextBuild();
  // The Lakeland look (next build): a section of the Lakeland Settings, the
  // licence notice word for word, its links in lake-blue text.
  if (nextBuild) {
    return (
      <section className={lk.section}>
        <h2 className={lk.sectionTitle}>About</h2>
        <div className={lk.group} data-look-list="">
          <div className={`${lk.setting} ${lk.stacked}`}>
            <p className={lk.aboutTitle}>Finnish word analysis</p>
            <p className={lk.aboutText}>
              Reader uses libvoikko 4.3.3 with the voikko-fi 2.6 dictionary.
              Both are distributed under the GNU General Public License,
              version 2 or later.
            </p>
            <div className={lk.links}>
              <a href="/voikko/LICENSE-NOTICE.txt">License notice</a>
              <a href="/voikko/SOURCE-BUNDLE.txt">Corresponding source</a>
              <a href="/attributions">Sources and credits</a>
            </div>
          </div>
        </div>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-extrabold uppercase tracking-wide text-(--color-text-faint)">
        About
      </h2>
      <div className="flex flex-col gap-3 rounded-2xl bg-(--color-surface) p-4 text-sm text-(--color-text-dim)">
        <div>
          <p className="font-extrabold text-(--color-text)">
            Finnish word analysis
          </p>
          <p className="mt-1 text-xs font-medium leading-relaxed">
            Reader uses libvoikko 4.3.3 with the voikko-fi 2.6 dictionary.
            Both are distributed under the GNU General Public License,
            version 2 or later.
          </p>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-extrabold">
          <a
            href="/voikko/LICENSE-NOTICE.txt"
            className="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline"
          >
            License notice
          </a>
          <a
            href="/voikko/SOURCE-BUNDLE.txt"
            className="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline"
          >
            Corresponding source
          </a>
          <a
            href="/attributions"
            className="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline"
          >
            Sources and credits
          </a>
        </div>
      </div>
    </section>
  );
}
