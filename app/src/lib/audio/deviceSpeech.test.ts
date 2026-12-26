import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderAudioControl } from "@/components/CardAudioButtonView";
import type { CardAudioButtonProps } from "@/components/CardAudioButton";
import { canSpeak, installVoice, observeAndroidVoice, observeVoice, speak, stop, stopOnLeaving } from "./deviceSpeech";
import { resetWordSoundForTests, wordSoundPlaying } from "./playing";

const { capacitor, tts } = vi.hoisted(() => ({
  capacitor: { isNativePlatform: vi.fn(), getPlatform: vi.fn() },
  tts: { voices: vi.fn(), speak: vi.fn(), stop: vi.fn(), addListener: vi.fn(), installVoice: vi.fn() },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: capacitor,
  registerPlugin: (name: string) => {
    if (name !== "DeviceSpeech") throw new Error(`Unexpected native plugin: ${name}`);
    return tts;
  },
}));

function voice(lang: string, name = lang): SpeechSynthesisVoice {
  return { lang, localService: true, default: false, name, voiceURI: name };
}

const card: CardAudioButtonProps = {
  member: { nid: "word-1", en: "house", target: "talo", pos: "noun", syns: [], extras: {} },
  step: "seeit", targetFirst: true, lang: "fi", text: "talo",
};
const noClip = { key: null, armed: false, answered: false };

describe("device speech", () => {
  const nativeDocument = new EventTarget();
  const cleanups: (() => void)[] = [];
  let engineReady: () => void;

  function watch(lang: string, options?: { localOnly?: boolean }) {
    const observed = vi.fn<(selected: SpeechSynthesisVoice | null) => void>();
    const cleanup = observeVoice(lang, observed, options);
    if (cleanup) cleanups.push(cleanup);
    return observed;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", nativeDocument);
    nativeDocument.dispatchEvent(new Event("resume"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    capacitor.isNativePlatform.mockReturnValue(true);
    capacitor.getPlatform.mockReturnValue("android");
    tts.voices.mockResolvedValue({ voices: [voice("fi-FI")] });
    tts.addListener.mockImplementation(async (event, callback) => {
      expect(event).toBe("ready");
      engineReady = callback;
    });
  });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    resetWordSoundForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses the installed Finland Swedish voice for local-only observation", async () => {
    tts.voices.mockResolvedValue({ voices: [voice("sv-SE"), voice("sv-FI")] });
    const observed = watch("sv", { localOnly: true });
    await vi.waitFor(() => expect(observed).toHaveBeenCalledExactlyOnceWith(voice("sv-FI")));
    expect(tts.voices).toHaveBeenCalledExactlyOnceWith({ lang: "sv-FI" });
    expect(canSpeak(observed.mock.lastCall![0])).toBe(true);
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it("leaves no local action when the native engine is unavailable", async () => {
    tts.voices.mockRejectedValue(new Error("unavailable"));
    const observed = watch("sv", { localOnly: true });
    await vi.waitFor(() => expect(observed).toHaveBeenCalledExactlyOnceWith(null));
    expect(canSpeak(observed.mock.lastCall![0])).toBe(false);
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it("sends the selected Finnish voice by name after the engine reorders voices", async () => {
    const finnish = voice("fi-FI", "finnish-local");
    tts.voices.mockResolvedValueOnce({ voices: [finnish, voice("sv-SE")] });
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall?.[0] ?? null;
    expect(canSpeak(selected)).toBe(true);
    const reordered = [voice("sv-SE"), voice("fi-FI", "other-finnish"), finnish];
    tts.voices.mockResolvedValue({ voices: reordered });
    tts.speak.mockImplementation(async ({ voiceName }) => {
      expect(reordered.find((entry) => entry.name === voiceName)).toBe(finnish);
    });
    await speak("  Hyvää   iltaa. ", selected);
    expect(tts.voices).toHaveBeenCalledWith({ lang: "fi" });
    expect(tts.speak).toHaveBeenCalledExactlyOnceWith({ text: "Hyvää iltaa.", lang: "fi-FI", voiceName: "finnish-local" });
  });

  it("stays silent when the engine rejects voice discovery", async () => {
    tts.voices.mockRejectedValue(new Error("unavailable"));
    await expect(speak("Hei", "fi")).resolves.toBeUndefined();
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it("stays silent when the native list contains only another language", async () => {
    tts.voices.mockResolvedValue({ voices: [voice("sv-SE")] });
    await expect(speak("Hei", "fi-FI")).resolves.toBeUndefined();
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it.each([
    [["sv", "sv-SE", "sv-FI"], "sv-FI"],
    [["sv", "sv-SE"], "sv-SE"],
    [["sv-SE"], "sv-SE"],
    [["sv"], "sv"],
  ] as const)("requests Finland Swedish and speaks with %s", async (tags, selected) => {
    tts.voices.mockResolvedValue({ voices: tags.map((tag) => voice(tag)) });
    await speak("Hej", "sv");
    expect(tts.voices).toHaveBeenCalledExactlyOnceWith({ lang: "sv-FI" });
    expect(tts.speak).toHaveBeenCalledExactlyOnceWith({ text: "Hej", lang: selected, voiceName: selected });
  });

  it.each([["sv-FI", "sv-SE"], ["es-MX", "es-ES"]])("falls back from %s to %s", async (requested, fallback) => {
    tts.voices.mockResolvedValue({ voices: [voice("fi-FI"), voice(fallback)] });
    await speak("word", requested);
    expect(tts.voices).toHaveBeenCalledExactlyOnceWith({ lang: requested });
    expect(tts.speak).toHaveBeenCalledExactlyOnceWith({ text: "word", lang: fallback, voiceName: fallback });
  });

  it("hides Listen when Android has no installed offline voice", async () => {
    tts.voices.mockResolvedValue({ voices: [] });
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledExactlyOnceWith(null));
    expect(renderAudioControl(card, noClip, observed.mock.lastCall![0])).toBeNull();
    await speak("Hei", "fi");
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it("shows Listen on the current Finnish card when delayed native discovery completes", async () => {
    const finnish = voice("fi-FI", "installed-finnish");
    let finishDiscovery!: (result: { voices: SpeechSynthesisVoice[] }) => void;
    tts.voices.mockImplementationOnce(() => new Promise((resolve) => { finishDiscovery = resolve; }));
    const observed = watch("fi");

    await vi.waitFor(() => expect(tts.voices).toHaveBeenCalledOnce());
    expect(observed).not.toHaveBeenCalled();
    expect(renderAudioControl(card, noClip, null)).toBeNull();
    finishDiscovery({ voices: [finnish] });

    await vi.waitFor(() => expect(observed).toHaveBeenCalledExactlyOnceWith(finnish));
    expect(renderAudioControl(card, noClip, observed.mock.lastCall![0])).not.toBeNull();
  });

  it("shows Listen on the current card after the initial deadline and a native ready event", async () => {
    const tags = { fi: "fi-FI", "sv-FI": "sv-SE" };
    tts.voices.mockResolvedValue({ voices: [] });
    const finnish = watch("fi");
    const swedish = watch("sv");
    await vi.waitFor(() => expect(finnish).toHaveBeenCalledExactlyOnceWith(null));
    expect(swedish).toHaveBeenCalledExactlyOnceWith(null);
    expect(renderAudioControl(card, noClip, finnish.mock.lastCall![0])).toBeNull();

    tts.voices.mockImplementation(async ({ lang }: { lang: keyof typeof tags }) => ({ voices: [voice(tags[lang])] }));
    engineReady();

    await vi.waitFor(() => expect(finnish).toHaveBeenLastCalledWith(voice("fi-FI")));
    expect(swedish).toHaveBeenLastCalledWith(voice("sv-SE"));
    expect(renderAudioControl(card, noClip, finnish.mock.lastCall![0])).not.toBeNull();
  });

  it("rechecks the device voice for Settings on resume after opening the installer", async () => {
    tts.voices.mockResolvedValue({ voices: [] });
    tts.installVoice.mockResolvedValue({ opened: true });
    const availability = vi.fn();
    cleanups.push(observeAndroidVoice("fi", availability));
    await vi.waitFor(() => expect(availability).toHaveBeenLastCalledWith(null));

    expect(await installVoice()).toBe(true);
    expect(tts.installVoice).toHaveBeenCalledOnce();
    expect(availability).toHaveBeenLastCalledWith(null);

    tts.voices.mockResolvedValue({ voices: [voice("fi-FI")] });
    nativeDocument.dispatchEvent(new Event("resume"));
    await vi.waitFor(() => expect(availability).toHaveBeenLastCalledWith(voice("fi-FI")));
  });

  it("keeps an installed voice visible in Settings after a playback error", async () => {
    tts.voices.mockResolvedValue({ voices: [voice("de-DE")] });
    tts.speak.mockRejectedValueOnce(new Error("Speech failed"));
    const availability = vi.fn();
    cleanups.push(observeAndroidVoice("de", availability));
    const listen = watch("de");
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());

    await speak("Hallo", listen.mock.lastCall![0]);
    expect(listen).toHaveBeenLastCalledWith(null);
    expect(availability).toHaveBeenCalledExactlyOnceWith(voice("de-DE"));
  });

  it("keeps Listen visible after a transient native busy reply", async () => {
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    tts.speak.mockRejectedValueOnce(new Error("busy"));

    await speak("Hei", observed.mock.lastCall![0]);
    expect(observed).toHaveBeenCalledOnce();
    expect(canSpeak(observed.mock.lastCall![0])).toBe(true);
  });

  it("keeps Listen visible when the first tap fails after a second tap starts", async () => {
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall![0];
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    tts.speak.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const firstTap = speak("Hei", selected);
    const secondTap = speak("Terve", selected);
    expect(tts.speak).toHaveBeenCalledTimes(2);
    first.reject(new Error("Speech failed"));
    await firstTap;
    second.resolve();
    await secondTap;

    expect(observed).toHaveBeenCalledExactlyOnceWith(selected);
    expect(renderAudioControl(card, noClip, selected)).not.toBeNull();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("hides Listen after a rejection, blocks that language, and logs without card text or error details", async () => {
    tts.speak.mockRejectedValueOnce(new Error("private engine detail"));
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall?.[0] ?? null;
    expect(renderAudioControl(card, noClip, selected)).not.toBeNull();
    await expect(speak("private card text", selected)).resolves.toBeUndefined();
    expect(observed).toHaveBeenLastCalledWith(null);
    expect(renderAudioControl(card, noClip, selected)).toBeNull();
    await speak("Hei", "fi-FI");
    expect(tts.speak).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith("Android text-to-speech is temporarily unavailable.");
    tts.voices.mockResolvedValue({ voices: [voice("sv-SE")] });
    await speak("Hej", "sv");
    expect(tts.speak).toHaveBeenLastCalledWith({ text: "Hej", lang: "sv-SE", voiceName: "sv-SE" });
    await stop();
    expect(tts.stop).toHaveBeenCalledOnce();
  });

  it("rediscovers the voice and allows speech again when the Android app resumes", async () => {
    tts.speak.mockRejectedValueOnce(new Error("unavailable"));
    tts.voices.mockResolvedValue({ voices: [voice("sv-SE")] });
    const observed = watch("sv-FI");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledWith(expect.objectContaining({ lang: "sv-SE" })));
    const selected = observed.mock.lastCall?.[0] ?? null;
    await speak("Hej", selected);
    expect(observed).toHaveBeenLastCalledWith(null);
    nativeDocument.dispatchEvent(new Event("resume"));
    await vi.waitFor(() => expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ lang: "sv-SE" })));
    await speak("Hej igen", observed.mock.lastCall?.[0] ?? null);
    expect(tts.speak).toHaveBeenCalledTimes(2);
  });

  it("refreshes all active observers on resume, including one whose first discovery was null", async () => {
    tts.voices.mockImplementation(async ({ lang }) => ({ voices: lang === "sv-FI" ? [voice("sv-SE", "old-swedish")] : [] }));
    const finnish = watch("fi");
    const swedish = watch("sv");
    await vi.waitFor(() => expect(swedish).toHaveBeenLastCalledWith(expect.objectContaining({ name: "old-swedish" })));
    expect(finnish).toHaveBeenCalledExactlyOnceWith(null);
    expect(renderAudioControl(card, noClip, finnish.mock.lastCall![0])).toBeNull();
    tts.voices.mockImplementation(async ({ lang }) => ({ voices: lang === "fi" ? [voice("fi-FI")] : [voice("sv-SE", "new-swedish")] }));
    nativeDocument.dispatchEvent(new Event("resume"));
    await vi.waitFor(() => expect(finnish).toHaveBeenLastCalledWith(expect.objectContaining({ name: "fi-FI" })));
    expect(swedish).toHaveBeenLastCalledWith(expect.objectContaining({ name: "new-swedish" }));
    expect(renderAudioControl(card, noClip, finnish.mock.lastCall![0])).not.toBeNull();
  });

  it("hides Listen when speech has not completed after five seconds", async () => {
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall?.[0] ?? null;
    vi.useFakeTimers();
    tts.speak.mockImplementationOnce(() => new Promise(() => {}));
    const speaking = speak("Hei", selected);
    await vi.advanceTimersByTimeAsync(0);
    expect(tts.speak).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(canSpeak(selected)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await expect(speaking).resolves.toBeUndefined();
    expect(observed).toHaveBeenLastCalledWith(null);
    expect(renderAudioControl(card, noClip, selected)).toBeNull();
  });

  it("settles rapid taps with one native call in flight and keeps Listen available", async () => {
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall?.[0] ?? null;
    const engine = { inFlight: 0, peak: 0, finish: undefined as ((error?: Error) => void) | undefined };
    tts.speak.mockImplementation(() => new Promise<void>((resolve, reject) => {
      engine.finish?.(new Error("interrupted"));
      engine.inFlight++;
      engine.peak = Math.max(engine.peak, engine.inFlight);
      engine.finish = (error) => {
        engine.inFlight--;
        if (error) reject(error);
        else resolve();
      };
    }));
    const taps = [speak("Hei", selected), speak("Terve", selected), speak("Kiitos", selected)];
    expect(tts.speak).toHaveBeenCalledTimes(3);
    expect(engine.peak).toBe(1);
    expect(engine.inFlight).toBe(1);
    engine.finish?.();
    await expect(Promise.all(taps)).resolves.toEqual([undefined, undefined, undefined]);
    expect(engine.inFlight).toBe(0);
    expect(canSpeak(selected)).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("marks Android's own voice as playing until its promise ends, whatever the result", async () => {
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall![0];
    const playing = Promise.withResolvers<void>();
    tts.speak.mockReturnValueOnce(playing.promise);
    expect(wordSoundPlaying()).toBe(false);
    const tap = speak("Hei", selected);
    expect(tts.speak).toHaveBeenCalledOnce();
    expect(wordSoundPlaying()).toBe(true);
    playing.resolve();
    await tap;
    expect(wordSoundPlaying()).toBe(false);

    const failing = Promise.withResolvers<void>();
    tts.speak.mockReturnValueOnce(failing.promise);
    const failedTap = speak("Hei", selected);
    expect(wordSoundPlaying()).toBe(true);
    failing.reject(new Error("Speech failed"));
    await failedTap;
    expect(wordSoundPlaying()).toBe(false);
  });

  it("an older Android voice ending does not clear a newer one", async () => {
    const observed = watch("fi");
    await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
    const selected = observed.mock.lastCall![0];
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    tts.speak.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const firstTap = speak("Hei", selected);
    const secondTap = speak("Terve", selected);
    expect(tts.speak).toHaveBeenCalledTimes(2);
    expect(wordSoundPlaying()).toBe(true);
    first.resolve();
    await firstTap;
    expect(wordSoundPlaying()).toBe(true);
    second.resolve();
    await secondTap;
    expect(wordSoundPlaying()).toBe(false);
  });

  it("keeps web speech synchronous and uses the selected browser voice", () => {
    capacitor.isNativePlatform.mockReturnValue(false);
    const selected = voice("sv-FI");
    const synth = { getVoices: () => [voice("sv-SE"), selected], cancel: vi.fn(), speak: vi.fn() };
    class Utterance {}
    vi.stubGlobal("window", { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance });
    const observed = vi.fn();
    expect(observeVoice("sv", observed)).toBeUndefined();
    expect(observed).toHaveBeenCalledExactlyOnceWith(selected);
    expect(speak("  en   gång ", selected)).toBeUndefined();
    expect(synth.cancel).toHaveBeenCalledBefore(synth.speak);
    expect(synth.speak).toHaveBeenCalledExactlyOnceWith({ text: "en gång", lang: "sv-FI", rate: 1, voice: selected });
    expect(tts.voices).not.toHaveBeenCalled();
    expect(tts.speak).not.toHaveBeenCalled();
  });

  describe("in the iPhone app", () => {
    class Utterance { text = ""; lang = ""; rate = 0; voice: SpeechSynthesisVoice | null = null; }
    const others = [voice("en-US"), voice("de-DE")];
    let voices: SpeechSynthesisVoice[];
    let calls: string[];
    let synth: EventTarget;
    const listen = (observed: ReturnType<typeof watch>, lang: string) =>
      renderAudioControl({ ...card, lang }, noClip, observed.mock.lastCall![0]);
    const setVoices = (next: SpeechSynthesisVoice[]) => {
      voices = next;
      synth.dispatchEvent(new Event("voiceschanged"));
    };

    beforeEach(() => {
      capacitor.getPlatform.mockReturnValue("ios");
      calls = [];
      synth = Object.assign(new EventTarget(), {
        getVoices: () => voices,
        cancel: () => { calls.push("cancel"); },
        speak: ({ text, voice: chosen }: Utterance) => { calls.push(`${text} ${chosen?.lang}`); },
      });
      vi.stubGlobal("window", { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance });
    });
    afterEach(() => {
      for (const call of [tts.voices, tts.speak, tts.stop, tts.addListener]) expect(call).not.toHaveBeenCalled();
    });

    it.each([
      ["fi", ["sv-SE", "fi-FI"], "fi-FI"],
      ["sv", ["fi-FI", "sv-SE", "sv-FI"], "sv-FI"],
      ["sv", ["fi-FI", "sv-SE"], "sv-SE"],
    ])("speaks %s with the installed voice from %j", (lang, tags, chosen) => {
      voices = tags.map((tag) => voice(tag));
      listen(watch(lang), lang)!.props.onClick();
      expect(calls).toEqual(["cancel", `talo ${chosen}`]);
    });

    it.each([["fi", "fi-FI"], ["sv", "sv-SE"]])("shows Listen when the %s voice arrives late, also into a filled list", (lang, tag) => {
      voices = [];
      const observed = watch(lang);
      expect(listen(observed, lang)).toBeNull();
      setVoices(others);
      expect(listen(observed, lang)).toBeNull();
      setVoices([...others, voice(tag)]);
      expect(listen(observed, lang)).not.toBeNull();
    });

    it("shows Listen when a voice joins a list that was filled from the start", () => {
      voices = others;
      const observed = watch("fi");
      expect(listen(observed, "fi")).toBeNull();
      setVoices([...others, voice("fi-FI")]);
      expect(listen(observed, "fi")).not.toBeNull();
    });

    it.each([
      ["no voice", "fi", []],
      ["only other languages", "fi", [voice("sv-SE"), voice("en-US")]],
      ["only other languages", "sv", [voice("fi-FI"), voice("nb-NO")]],
      ["only a network voice", "fi", [{ ...voice("fi-FI"), localService: false }]],
    ])("has no sound button with %s for %s", (_, lang, installed) => {
      voices = installed;
      expect(listen(watch(lang), lang)).toBeNull();
      expect(calls).toEqual([]);
    });

    it("prefers an installed voice to a network voice", () => {
      voices = [{ ...voice("sv-FI"), localService: false }, voice("sv-SE")];
      listen(watch("sv"), "sv")!.props.onClick();
      expect(calls).toEqual(["cancel", "talo sv-SE"]);
    });

    it("starts again on a second press", () => {
      voices = [voice("fi-FI")];
      const button = listen(watch("fi"), "fi")!;
      button.props.onClick();
      button.props.onClick();
      expect(calls).toEqual(["cancel", "talo fi-FI", "cancel", "talo fi-FI"]);
    });

    it("speaks after the app was in the background", () => {
      voices = [voice("fi-FI")];
      const observed = watch("fi");
      listen(observed, "fi")!.props.onClick();
      setVoices([]);
      expect(listen(observed, "fi")).toBeNull();
      for (const event of ["pause", "visibilitychange", "resume"]) {
        nativeDocument.dispatchEvent(new Event(event));
      }
      setVoices([voice("fi-FI")]);
      expect(listen(observed, "fi")).not.toBeNull();
      listen(observed, "fi")!.props.onClick();
      expect(calls).toEqual(["cancel", "talo fi-FI", "cancel", "talo fi-FI"]);
    });

    it("stops at once on leaving", () => {
      voices = [voice("fi-FI")];
      listen(watch("fi"), "fi")!.props.onClick();
      stopOnLeaving();
      expect(calls).toEqual(["cancel", "talo fi-FI", "cancel"]);
    });
  });

  it.each([["android", true], ["web", false]])("lets the word finish on leaving on %s", (platform, native) => {
    capacitor.getPlatform.mockReturnValue(platform);
    capacitor.isNativePlatform.mockReturnValue(native);
    const cancel = vi.fn();
    vi.stubGlobal("window", { speechSynthesis: { cancel } });
    stopOnLeaving();
    expect(cancel).not.toHaveBeenCalled();
    expect(tts.stop).not.toHaveBeenCalled();
  });
});
