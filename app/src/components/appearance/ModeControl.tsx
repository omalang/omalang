"use client";

import { useModeChoice } from "@/hooks/useAppearance";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import { APPEARANCE_POLICY } from "@/lib/appearance/policy";
import { clearStoredMode, storeMode, type ModeChoice } from "@/lib/appearance/runtime";
import controls from "../LakelandControls.module.css";
import { ChoiceGroup, type Choice } from "./ChoiceGroup";

const LIGHT: Choice<ModeChoice> = { value: "light", label: APPEARANCE_COPY.mode.light };
const DARK: Choice<ModeChoice> = { value: "dark", label: APPEARANCE_COPY.mode.dark };
const DEVICE: Choice<ModeChoice> = { value: "device", label: APPEARANCE_COPY.mode.device };

/**
 * Light, Dark, and (where the product follows the device) "Follow the
 * device". The product's policy decides whether the third choice exists; the
 * control is built once. "Follow the device" stores nothing: it removes the
 * stored mode.
 */
export function ModeControl() {
  const choice = useModeChoice();
  const followsDevice = APPEARANCE_POLICY.followDevice;
  const choices = followsDevice ? [LIGHT, DARK, DEVICE] : [LIGHT, DARK];
  // Where the product never follows the device, "nothing stored" shows as its default mode.
  const value = choice === "device" && !followsDevice ? APPEARANCE_POLICY.defaultMode : choice;

  return (
    <ChoiceGroup
      label={APPEARANCE_COPY.mode.label}
      choices={choices}
      value={value}
      onChange={(next) => (next === "device" ? clearStoredMode() : storeMode(next))}
      className={controls.segmented}
      optionClassName={`${controls.segment} ${controls.segmentWide}`}
    />
  );
}
