"use client";
import { createContext, useContext } from "react";
/** True when the Settings row around the caller is open (or there is no row). */
export const SettingsRowOpen = createContext(true);
export const useSettingsRowOpen = () => useContext(SettingsRowOpen);
