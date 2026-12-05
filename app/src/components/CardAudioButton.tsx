"use client";

import { useEffect, type ReactElement } from "react";
import type { LessonMember } from "@/lib/content";
import {
  cardAudioView,
  mountCard,
  useCardAudioState,
  type CardAudioState,
} from "@/lib/audio/armed";
import { speechBuildEnabled } from "@/lib/audio/browserSpeech";

export interface CardAudioButtonProps {
  member: LessonMember;
  step: string;
  targetFirst: boolean;
  answered?: boolean;
  lang: string;
  /** The display form supplied by the view, including any hero override. */
  text: string;
  className?: string;
  restored?: boolean;
}

/** The lazy view's voice observer; before it has loaded no button can show. */
export function observeCardAudioVoice(
  lang: string,
  onVoice: (voice: SpeechSynthesisVoice | null) => void,
): (() => void) | undefined {
  return cardAudioView()?.observeCardAudioVoice(lang, onVoice);
}

/** The lazy view's render and click path, exposed for the node markup tests. */
export function renderAudioControl(
  props: CardAudioButtonProps,
  state: CardAudioState,
  voice: SpeechSynthesisVoice | null,
): ReactElement<{ onClick: () => void }> | null {
  return cardAudioView()?.renderAudioControl(props, state, voice) ?? null;
}

/** The hidden marker at once; the button only once the lazy registry and view have loaded. */
export function CardAudioButton(props: CardAudioButtonProps) {
  const { member } = props;
  const state = useCardAudioState(member);

  useEffect(() => mountCard(member), [member]);

  if (!speechBuildEnabled()) return null;
  const View = cardAudioView()?.CardAudioButtonView;
  return (
    <>
      <span
        hidden
        data-polku-audio-card={member.nid}
        data-polku-audio-step={props.step}
      />
      {View !== undefined && <View {...props} state={state} />}
    </>
  );
}
