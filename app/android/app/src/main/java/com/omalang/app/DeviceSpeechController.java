package com.omalang.app;

import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

final class DeviceSpeechController {
    static final long TIMEOUT_MS = 10_000;

    interface Engine {
        String speak(String id, String text, String lang, String voice, AtomicBoolean settled);
        boolean stop();
        void recreate();
    }

    interface Reply {
        void finish(String error);
    }

    interface Watchdog {
        Runnable schedule(Runnable expiration);
    }

    private static final class Request {
        final String id = UUID.randomUUID().toString();
        Reply reply;
        Runnable cancelTimeout;
        final AtomicBoolean settled = new AtomicBoolean();
        boolean speaking;
        boolean stoppingBeforeSpeak;

        Request(Reply reply) {
            this.reply = reply;
        }
    }

    private final Engine engine;
    private final Executor worker;
    private final Watchdog watchdog;
    private Request pending;
    private int work;
    private boolean needsReset;
    private boolean resumed;
    private boolean closed;

    DeviceSpeechController(Engine engine, Executor worker, Watchdog watchdog) {
        this.engine = engine;
        this.worker = worker;
        this.watchdog = watchdog;
    }

    synchronized void speak(String text, String lang, String voice, Reply reply) {
        Request request = new Request(reply);
        if (closed || work > 0 || needsReset) {
            settle(request, "busy");
            return;
        }
        boolean replacing = pending != null;
        if (replacing) settle(pending, "interrupted");
        request.stoppingBeforeSpeak = replacing;
        begin(request, true);
        enqueue(() -> {
            String error;
            try {
                if (replacing && !stopEngine()) {
                    settle(request, "Could not stop speech");
                    return;
                }
                if (!beginSpeaking(request)) return;
                error = engine.speak(request.id, text, lang, voice, request.settled);
            } catch (RuntimeException ignored) {
                error = "Speech failed";
            }
            if (error != null) settle(request, error);
        });
    }

    synchronized void stop(Reply reply) {
        Request request = new Request(reply);
        if (pending == null || !pending.speaking) {
            settle(request, null);
            return;
        }
        settle(pending, "interrupted");
        begin(request, false);
        enqueue(() -> settle(request, stopEngine() ? null : "Could not stop speech"));
    }

    private void begin(Request request, boolean speaking) {
        request.speaking = speaking;
        pending = request;
        request.cancelTimeout = watchdog.schedule(() -> timedOut(request, speaking));
    }

    private synchronized void timedOut(Request request, boolean speaking) {
        if (request.settled.get()) return;
        needsReset = true;
        settle(request, "Speech timed out");
        if (speaking && !request.stoppingBeforeSpeak) enqueue(this::stopEngine);
    }

    private boolean stopEngine() {
        try {
            if (engine.stop()) return true;
        } catch (RuntimeException ignored) {
            // Recover on resume after this engine call releases the worker.
        }
        synchronized (this) {
            needsReset = true;
        }
        return false;
    }

    synchronized void finished(String id, String error) {
        if (pending != null && pending.id.equals(id)) settle(pending, error);
    }

    private synchronized boolean beginSpeaking(Request request) {
        request.stoppingBeforeSpeak = false;
        return !request.settled.get();
    }

    private synchronized void settle(Request request, String error) {
        if (request.settled.get()) return;
        request.settled.set(true);
        if (pending == request) pending = null;
        if (request.cancelTimeout != null) request.cancelTimeout.run();
        Reply reply = request.reply;
        request.reply = null;
        reply.finish(error);
    }

    private void enqueue(Runnable action) {
        work++;
        worker.execute(() -> {
            try {
                action.run();
            } finally {
                synchronized (this) {
                    work--;
                    recoverIfIdle();
                }
            }
        });
    }

    synchronized void resume() {
        resumed = true;
        recoverIfIdle();
    }

    private void recoverIfIdle() {
        if (work != 0 || !resumed || closed) return;
        resumed = false;
        if (!needsReset) return;
        needsReset = false;
        enqueue(engine::recreate);
    }

    synchronized void initFailed() {
        needsReset = true;
    }

    synchronized void inspect(Runnable action) {
        if (!closed) enqueue(action);
    }

    synchronized void close() {
        closed = true;
        if (pending != null) settle(pending, "interrupted");
    }
}
