package com.omalang.app;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;

final class DeviceSpeechDiscovery {
    static final long DEADLINE_MS = 4_000;

    interface Lookup {
        List<DeviceSpeechVoices.Candidate> voices();
    }

    interface Reply {
        void finish(List<DeviceSpeechVoices.Candidate> voices);
    }

    private enum State { INITIALIZING, READY, FAILED, CLOSED }

    private static final class Query {
        final String lang;
        Reply reply;
        Runnable cancelDeadline;

        Query(String lang, Reply reply) {
            this.lang = lang;
            this.reply = reply;
        }
    }

    private final Executor worker;
    private final DeviceSpeechController.Watchdog watchdog;
    private final Lookup lookup;
    private final Set<Query> active = new HashSet<>();
    private final List<Query> waiting = new ArrayList<>();
    private final Map<String, List<DeviceSpeechVoices.Candidate>> lateVoices = new HashMap<>();
    private Runnable ready;
    private State state = State.INITIALIZING;
    private boolean recovering;

    DeviceSpeechDiscovery(Executor worker, DeviceSpeechController.Watchdog watchdog,
            Lookup lookup, Runnable ready) {
        this.worker = worker;
        this.watchdog = watchdog;
        this.lookup = lookup;
        this.ready = ready;
    }

    synchronized void voices(String lang, Reply reply) {
        if (state == State.FAILED || state == State.CLOSED) {
            reply.finish(Collections.emptyList());
            return;
        }
        String language = lang == null ? "" : DeviceSpeechVoices.languageOf(lang);
        var cached = lateVoices.get(language);
        if (cached != null) {
            reply.finish(cached);
            return;
        }
        Query query = new Query(language, reply);
        active.add(query);
        query.cancelDeadline = watchdog.schedule(() -> expire(query));
        if (state == State.INITIALIZING) waiting.add(query);
        else worker.execute(() -> discover(Collections.singletonList(query), false));
    }

    synchronized void restarting() {
        if (state == State.CLOSED) return;
        clearCache();
        state = State.INITIALIZING;
        recovering = true;
    }

    synchronized void initialized(boolean success) {
        if (state == State.CLOSED) return;
        state = success ? State.READY : State.FAILED;
        List<Query> batch = new ArrayList<>(waiting);
        waiting.clear();
        if (success) {
            boolean notify = recovering;
            if (notify || !batch.isEmpty()) worker.execute(() -> discover(batch, notify));
        } else {
            fail(batch);
        }
        recovering = false;
    }

    private synchronized void expire(Query query) {
        // Keep the query active so a result can still refresh the observers.
        settle(query, Collections.emptyList());
    }

    private void discover(List<Query> batch, boolean notify) {
        synchronized (this) {
            if (state == State.INITIALIZING) waiting.addAll(batch);
            if (state == State.FAILED) fail(batch);
            if (state != State.READY) return;
        }
        List<DeviceSpeechVoices.Candidate> snapshot = batch.isEmpty() ? Collections.emptyList() : lookupSafely();
        Map<String, List<DeviceSpeechVoices.Candidate>> results = new HashMap<>();
        for (Query query : batch) {
            synchronized (this) {
                if (state == State.CLOSED) return;
            }
            var result = results.get(query.lang);
            if (result == null) {
                result = new ArrayList<>();
                for (var candidate : snapshot) {
                    if (DeviceSpeechVoices.usable(candidate, query.lang)) result.add(candidate);
                }
                if ("sv".equals(query.lang)) result.sort(Comparator.comparingInt(DeviceSpeechVoices::swedishPriority));
                results.put(query.lang, result);
            }
            synchronized (this) {
                if (!active.remove(query)) continue;
                if (query.reply == null && !result.isEmpty()) {
                    lateVoices.put(query.lang, result);
                    notify = true;
                }
                settle(query, result);
            }
        }
        synchronized (this) {
            if (ready != null && notify) ready.run();
        }
    }

    private List<DeviceSpeechVoices.Candidate> lookupSafely() {
        try {
            return lookup.voices();
        } catch (RuntimeException ignored) {
            return Collections.emptyList();
        }
    }

    private void fail(List<Query> batch) {
        for (Query query : batch) {
            active.remove(query);
            settle(query, Collections.emptyList());
        }
    }

    private void settle(Query query, List<DeviceSpeechVoices.Candidate> result) {
        var reply = query.reply;
        if (reply == null) return;
        query.reply = null;
        query.cancelDeadline.run();
        reply.finish(result);
    }

    synchronized void clearCache() {
        lateVoices.clear();
    }

    synchronized void close() {
        state = State.CLOSED;
        ready = null;
        for (Query query : active) settle(query, Collections.emptyList());
        active.clear();
        waiting.clear();
        clearCache();
    }
}
