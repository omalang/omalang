package com.omalang.app;

import java.util.IllformedLocaleException;
import java.util.Locale;

final class DeviceSpeechVoices {
    record Candidate(String name, String lang, boolean networkRequired, boolean notInstalled) {}

    interface Description<T> {
        Candidate describe(T voice);
    }

    static int swedishPriority(Candidate voice) {
        if ("sv-FI".equalsIgnoreCase(voice.lang())) return 0;
        if ("sv-SE".equalsIgnoreCase(voice.lang())) return 1;
        return "sv".equalsIgnoreCase(voice.lang()) ? 2 : 3;
    }

    static boolean usable(Candidate voice, String lang) {
        if (lang == null || voice.lang() == null || voice.name() == null || voice.name().isEmpty()
                || voice.networkRequired() || voice.notInstalled()) return false;
        String language = languageOf(lang);
        return !language.isEmpty() && language.equals(languageOf(voice.lang()));
    }

    static String languageOf(String tag) {
        try {
            return new Locale.Builder().setLanguageTag(tag).build().getLanguage();
        } catch (IllformedLocaleException ignored) {
            return "";
        }
    }

    static <T> T byName(Iterable<T> voices, Description<T> description, String lang, String name) {
        if (name == null || voices == null) return null;
        for (T voice : voices) {
            Candidate candidate = description.describe(voice);
            if (name.equals(candidate.name())) return usable(candidate, lang) ? voice : null;
        }
        return null;
    }
}
