package com.omalang.app;

import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "DeviceSpeech")
public final class DeviceSpeechPlugin extends Plugin {
    private static final Handler WATCHDOG = new Handler(Looper.getMainLooper());
    private static final DeviceSpeechWorker WORKER = new DeviceSpeechWorker(AndroidQueue::new,
            check -> WATCHDOG.postDelayed(check, 10));

    private DeviceSpeechSession speech;

    private static final class AndroidQueue implements DeviceSpeechWorker.Queue {
        private final HandlerThread thread = new HandlerThread("DeviceSpeech");
        private final Handler handler;

        AndroidQueue() {
            thread.start();
            handler = new Handler(thread.getLooper());
        }

        @Override public void post(Object owner, Runnable action) {
            handler.postAtTime(action, owner, SystemClock.uptimeMillis());
        }

        @Override public void remove(Object owner) {
            handler.removeCallbacksAndMessages(owner);
        }

        @Override public void quitSafely() { thread.quitSafely(); }

        @Override public boolean isAlive() { return thread.isAlive(); }
    }

    @Override public void load() {
        Context application = getContext().getApplicationContext();
        speech = new DeviceSpeechSession(WORKER, worker -> new AndroidDeviceSpeechEngine(application, worker),
                deadline(DeviceSpeechController.TIMEOUT_MS), deadline(DeviceSpeechDiscovery.DEADLINE_MS),
                () -> notifyListeners("ready", new JSObject()));
    }

    private static DeviceSpeechController.Watchdog deadline(long millis) {
        return expiration -> {
            WATCHDOG.postDelayed(expiration, millis);
            return () -> WATCHDOG.removeCallbacks(expiration);
        };
    }

    @PluginMethod public void voices(PluginCall call) {
        speech.voices(call.getString("lang"), candidates -> {
            JSArray result = new JSArray();
            for (var candidate : candidates) {
                result.put(new JSObject().put("name", candidate.name()).put("lang", candidate.lang()));
            }
            call.resolve(new JSObject().put("voices", result));
        });
    }

    @PluginMethod public void speak(PluginCall call) {
        speech.speak(call.getString("text"), call.getString("lang"), call.getString("voiceName"),
                error -> settle(call, error));
    }

    @PluginMethod public void stop(PluginCall call) {
        speech.stop(error -> settle(call, error));
    }

    private static void settle(PluginCall call, String error) {
        if (error == null) call.resolve();
        else call.reject(error);
    }

    @PluginMethod public void installVoice(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (RuntimeException ignored) {
            // Voice installation may be unavailable on this device.
        }
        call.resolve(new JSObject().put("opened", opened));
    }

    @Override protected void handleOnResume() {
        speech.resume();
    }

    @Override protected void handleOnDestroy() {
        speech.close();
    }
}
