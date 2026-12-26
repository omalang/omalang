import { sv955Prerequisite, type SvBlock } from "@/lib/sv955Gate";
import Link from "next/link";
import { fi964Prerequisite, type Fi964Block } from "@/lib/guidedCheckedCard";
import type { GuidedPack } from "@/lib/guidedPack";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { useLakelandSteps } from "./LakelandSessionViews";
import { SessionExitControl } from "./SessionExitControl";
import { StateLink } from "./SessionStateAction";

export const nextStep = (pack: GuidedPack, block: Fi964Block | SvBlock) =>
  block === "G0006" || block === "G0007" || block === "unavailable"
    ? sv955Prerequisite(pack, block) : fi964Prerequisite(pack, block);

export function Fi964Unavailable({ pack, block }: { pack: GuidedPack; block: Fi964Block | SvBlock }) {
  const next = nextStep(pack, block);
  return (
    <div data-pattern-closed="" className="flex flex-col gap-2 text-sm text-(--color-text-dim)">
      <p>This Pattern is not open yet.</p>
      {next && <Link className="inline-flex min-h-[44px] items-center underline" href={next.href}>{next.label}</Link>}
    </div>
  );
}

/** The same refusal where it fills a page of its own: the named next step, then the way back (alone, it is the main action). */
export function Fi964UnavailablePage({ pack, block, target }: { pack: GuidedPack; block: Fi964Block | SvBlock; target: SessionReturnTarget }) {
  const { views } = useLakelandSteps();
  if (!views) return <><Fi964Unavailable pack={pack} block={block} /><SessionExitControl target={target} /></>;
  return <PatternClosedState views={views} next={nextStep(pack, block)} target={target} />;
}

/** A closed Pattern as the app's state screen, once the views are here. */
export function PatternClosedState({ views, next, target }: {
  views: NonNullable<ReturnType<typeof useLakelandSteps>["views"]>;
  next: ReturnType<typeof nextStep>;
  target: SessionReturnTarget;
}) {
  return (
    <div className="contents" data-pattern-closed="">
      <views.SessionStateView
        page="pattern-closed"
        exit={<SessionExitControl target={target} variant="lakeland" />}
        title="This Pattern is not open yet."
        actions={
          <>
            {next && <StateLink tone="primary" href={next.href}>{next.label}</StateLink>}
            <StateLink tone={next ? "secondary" : "primary"} href={target.href}>{target.label}</StateLink>
          </>
        }
      />
    </div>
  );
}
