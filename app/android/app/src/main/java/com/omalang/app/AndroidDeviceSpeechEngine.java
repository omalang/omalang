package com.omalang.app;

import android.content.Context;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

// The controller and plugin invoke all engine operations on the speech worker.
final class AndroidDeviceSpeechEngine implements DeviceSpeechSession.Engine {
    private final Context context;
    private final Executor worker;
    private volatile DeviceSpeechSession.Callbacks callbacks;
    private TextToSpeech engine;
    private boolean ready;
    private int generation;

    AndroidDeviceSpeechEngine(Context applicationContext, Executor worker) {
        this.context = applicationContext;
        this.worker = worker;
    }

    @Override public void attach(DeviceSpeechSession.Callbacks callbacks) {
        this.callbacks = callbacks;
    }

    @Override public void detach() {
        callbacks = null;
    }

    @Override public void start() {
        if (callbacks == null) return;
        int attempt = ++generation;
        try {
            engine = new TextToSpeech(context, status -> worker.execute(() -> onInit(attempt, status)));
        } catch (RuntimeException ignored) {
            reportInit(false);
        }
    }

    private void onInit(int attempt, int status) {
        if (attempt != generation || callbacks == null) return;
        try {
            ready = status == TextToSpeech.SUCCESS && engine != null
                    && engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {}
                        @Override public void onDone(String id) { reportUtterance(id, null); }
                        @Override public void onError(String id) { reportUtterance(id, "Speech failed"); }
                        @Override public void onStop(String id, boolean interrupted) { reportUtterance(id, "interrupted"); }
                    }) == TextToSpeech.SUCCESS;
        } catch (RuntimeException ignored) {
            ready = false;
        }
        reportInit(ready);
    }

    private void reportInit(boolean success) {
        DeviceSpeechSession.Callbacks current = callbacks;
        if (current != null) current.initialized(success);
    }

    private void reportUtterance(String id, String error) {
        DeviceSpeechSession.Callbacks current = callbacks;
        if (current != null) current.finished(id, error);
    }

    @Override public List<DeviceSpeechVoices.Candidate> voices() {
        List<DeviceSpeechVoices.Candidate> snapshot = new ArrayList<>();
        Set<Voice> voices = ready ? engine.getVoices() : null;
        if (voices != null) for (Voice voice : voices) snapshot.add(describe(voice));
        return snapshot;
    }

    @Override public String speak(String id, String text, String lang, String name, AtomicBoolean settled) {
        if (!ready || text == null || text.trim().isEmpty()) return "Offline voice unavailable";
        Voice voice = DeviceSpeechVoices.byName(engine.getVoices(), AndroidDeviceSpeechEngine::describe, lang, name);
        if (settled.get()) return "interrupted";
        if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) return "Offline voice unavailable";
        if (settled.get()) return "interrupted";
        Voice selected = engine.getVoice();
        if (selected == null || !name.equals(selected.getName()) || !DeviceSpeechVoices.usable(describe(selected), lang)) {
            return "Offline voice unavailable";
        }
        Bundle params = new Bundle();
        params.putString(TextToSpeech.Engine.KEY_FEATURE_NETWORK_SYNTHESIS, "false");
        params.putString(TextToSpeech.Engine.KEY_FEATURE_EMBEDDED_SYNTHESIS, "true");
        if (settled.get()) return "interrupted";
        return engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, id) == TextToSpeech.SUCCESS ? null : "Speech failed";
    }

    private static DeviceSpeechVoices.Candidate describe(Voice voice) {
        Set<String> features = voice.getFeatures();
        return new DeviceSpeechVoices.Candidate(voice.getName(), voice.getLocale().toLanguageTag(),
                voice.isNetworkConnectionRequired(), features == null || features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED));
    }

    @Override public boolean stop() {
        return !ready || engine.stop() == TextToSpeech.SUCCESS;
    }

    @Override public void recreate() {
        reportRestart();
        shutdown();
        start();
    }

    private void reportRestart() {
        DeviceSpeechSession.Callbacks current = callbacks;
        if (current != null) current.restarting();
    }

    @Override public void shutdown() {
        generation++;
        ready = false;
        TextToSpeech previous = engine;
        engine = null;
        try {
            if (previous != null) previous.shutdown();
        } catch (RuntimeException ignored) {
            // The engine may already have disconnected.
        }
    }
}
