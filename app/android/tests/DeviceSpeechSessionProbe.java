package com.omalang.app;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public final class DeviceSpeechSessionProbe {
    private static final DeviceSpeechVoices.Candidate FINNISH =
            new DeviceSpeechVoices.Candidate("installed-finnish", "fi-FI", false, false);

    private static final List<DeviceSpeechVoices.Candidate> SWEDISH = List.of(
            new DeviceSpeechVoices.Candidate("finland", "sv-FI", false, false),
            new DeviceSpeechVoices.Candidate("sweden", "sv-SE", false, false),
            new DeviceSpeechVoices.Candidate("generic", "sv", false, false));

    private static final class Worker implements DeviceSpeechWorker.Queue {
        private record Job(Object owner, Runnable run) {}

        final LinkedBlockingDeque<Job> jobs = new LinkedBlockingDeque<>();
        final Runnable quit = () -> {};
        final Thread thread = new Thread(() -> {
            try {
                for (Job job = jobs.take(); job.run() != quit; job = jobs.take()) job.run().run();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        });

        Worker() {
            thread.setDaemon(true);
            thread.start();
        }

        @Override public void post(Object owner, Runnable action) { jobs.add(new Job(owner, action)); }
        @Override public void remove(Object owner) { jobs.removeIf(job -> job.owner() == owner); }
        @Override public void quitSafely() { post(null, quit); }
        @Override public boolean isAlive() { return thread.isAlive(); }

        void drain() {
            var drained = new CountDownLatch(1);
            post(null, drained::countDown);
            await(drained);
        }
    }

    private static final class Engine implements DeviceSpeechSession.Engine {
        final CountDownLatch started = new CountDownLatch(1);
        final CountDownLatch speechEntered = new CountDownLatch(1);
        final CountDownLatch speechRelease = new CountDownLatch(1);
        final CountDownLatch lookupEntered = new CountDownLatch(1);
        final CountDownLatch lookupRelease = new CountDownLatch(1);
        final Queue<Boolean> retryResults = new ConcurrentLinkedQueue<>();
        final AtomicInteger lookups = new AtomicInteger();
        volatile DeviceSpeechSession.Callbacks callbacks;
        Executor worker;
        boolean blockLookup;
        boolean blockSpeech;
        boolean shutdown;

        @Override public void start() { started.countDown(); }
        @Override public void attach(DeviceSpeechSession.Callbacks callbacks) { this.callbacks = callbacks; }
        @Override public void detach() { callbacks = null; }
        @Override public void shutdown() { shutdown = true; }
        @Override public boolean stop() { return true; }

        void init(boolean success) { worker.execute(() -> callbacks.initialized(success)); }

        @Override public void recreate() {
            callbacks.restarting();
            callbacks.initialized(retryResults.remove());
        }

        @Override public List<DeviceSpeechVoices.Candidate> voices() {
            lookups.incrementAndGet();
            lookupEntered.countDown();
            if (blockLookup) await(lookupRelease);
            return List.of(FINNISH, SWEDISH.get(2), SWEDISH.get(1), SWEDISH.get(0),
                    new DeviceSpeechVoices.Candidate("network", "fi", true, false),
                    new DeviceSpeechVoices.Candidate("missing", "sv", false, true));
        }

        @Override public String speak(String id, String text, String lang, String name, AtomicBoolean settled) {
            speechEntered.countDown();
            if (blockSpeech) await(speechRelease);
            return "interrupted";
        }
    }

    private static final class Probe {
        final List<Worker> workers = new ArrayList<>();
        final LinkedBlockingQueue<Runnable> exitChecks = new LinkedBlockingQueue<>();
        final Queue<Runnable> voiceDeadlines = new ConcurrentLinkedQueue<>();
        final Queue<Runnable> speechDeadlines = new ConcurrentLinkedQueue<>();
        final DeviceSpeechWorker processWorker = new DeviceSpeechWorker(() -> {
            require(workers.stream().noneMatch(Worker::isAlive), "Two workers were alive at once");
            Worker worker = new Worker();
            workers.add(worker);
            return worker;
        }, exitChecks::add);

        DeviceSpeechSession open(Engine engine, Runnable ready) {
            return new DeviceSpeechSession(processWorker, worker -> {
                engine.worker = worker;
                return engine;
            }, deadline(speechDeadlines), deadline(voiceDeadlines), ready);
        }

        static DeviceSpeechController.Watchdog deadline(Queue<Runnable> deadlines) {
            return action -> {
                deadlines.add(action);
                return () -> deadlines.remove(action);
            };
        }

        void expireVoices() {
            require(!voiceDeadlines.isEmpty(), "Expected an armed voice deadline");
            List.copyOf(voiceDeadlines).forEach(Runnable::run);
        }
    }

    public static void main(String[] args) throws Exception {
        switch (args[0]) {
            case "two-languages", "swedish", "early-init", "late-init", "late-lookup", "failed-init" -> discovery(args[0]);
            case "resume-init" -> resumeAfterFailure();
            case "destroy-reopen" -> destroyAndReopen();
            default -> throw new AssertionError("Unknown probe " + args[0]);
        }
    }

    private static void discovery(String option) {
        var probe = new Probe();
        var engine = new Engine();
        engine.blockLookup = option.equals("late-lookup");
        var ready = new AtomicInteger();
        var refreshed = new CopyOnWriteArrayList<List<DeviceSpeechVoices.Candidate>>();
        DeviceSpeechSession[] session = new DeviceSpeechSession[1];
        session[0] = probe.open(engine, () -> {
            ready.incrementAndGet();
            session[0].voices("fi-FI", refreshed::add);
            require(refreshed.equals(List.of(List.of(FINNISH))), "Ready fired before the Finnish voice was cached");
        });
        Worker worker = probe.workers.get(0);
        List<List<DeviceSpeechVoices.Candidate>> first = new CopyOnWriteArrayList<>();
        List<List<DeviceSpeechVoices.Candidate>> second = new CopyOnWriteArrayList<>();
        boolean swedish = option.equals("swedish");
        boolean bilingual = option.equals("two-languages");
        session[0].voices(swedish ? "sv-FI" : "fi", first::add);
        session[0].voices(swedish || bilingual ? "sv" : "fi", second::add);
        require(first.isEmpty(), "Initial query must wait for initialization or deadline");

        if (option.equals("late-init")) {
            probe.expireVoices();
            require(first.equals(List.of(List.of())), "Late init must reply empty at the deadline");
        }
        engine.init(!option.equals("failed-init"));
        if (engine.blockLookup) {
            await(engine.lookupEntered);
            probe.expireVoices();
            require(first.equals(List.of(List.of())), "Blocked lookup must reply empty at the deadline");
            require(ready.get() == 0, "Ready fired while lookup was still running");
            engine.lookupRelease.countDown();
        }
        worker.drain();
        worker.drain();

        boolean late = option.startsWith("late");
        boolean failed = option.equals("failed-init");
        List<DeviceSpeechVoices.Candidate> expected = late || failed ? List.of() : swedish ? SWEDISH : List.of(FINNISH);
        require(first.equals(List.of(expected)) && second.equals(List.of(bilingual ? SWEDISH : expected)),
                "Each query must settle once with only its language's voices");
        require(ready.get() == (late ? 1 : 0), "Expected one ready for the late initial batch only");
        require(engine.lookups.get() == (failed ? 0 : 1), "Expected one lookup per successful batch, lookups == " + engine.lookups.get());
        require(probe.voiceDeadlines.isEmpty(), "Settled deadlines were retained");
        session[0].close();
    }

    private static void resumeAfterFailure() {
        var probe = new Probe();
        var engine = new Engine();
        engine.retryResults.addAll(List.of(false, true));
        var ready = new AtomicInteger();
        var session = probe.open(engine, ready::incrementAndGet);
        var worker = probe.workers.get(0);
        engine.init(false);
        worker.drain();

        session.resume();
        worker.drain();
        require(ready.get() == 0, "Failed recreation must stay silent");
        var voices = new CopyOnWriteArrayList<List<DeviceSpeechVoices.Candidate>>();
        session.voices("fi", voices::add);
        require(voices.equals(List.of(List.of())), "Failed generation must reply empty");

        session.resume();
        worker.drain();
        worker.drain();
        require(ready.get() == 1, "Successful recreation must emit ready once");
        require(engine.lookups.get() == 0, "Empty recovery batch must not fetch voices");
        session.voices("fi", voices::add);
        worker.drain();
        require(voices.equals(List.of(List.of(), List.of(FINNISH))), "Resume must expose the installed Finnish voice");
        session.close();
    }

    private static final class Bridge {
        final List<Object> replies;

        Bridge(List<Object> replies) { this.replies = replies; }
        void ready() { replies.add("ready"); }
        void speech(String error) { replies.add(error); }
        void voices(List<DeviceSpeechVoices.Candidate> voices) { replies.add(voices); }
    }

    private static WeakReference<Bridge> destroyBlockedBridge(Probe probe, Engine engine, List<Object> replies) {
        var bridge = new Bridge(replies);
        engine.blockSpeech = true;
        var old = probe.open(engine, bridge::ready);
        engine.init(true);
        var worker = probe.workers.get(0);
        worker.drain();
        old.speak("tekstiä", "fi", FINNISH.name(), bridge::speech);
        await(engine.speechEntered);
        old.voices("fi", bridge::voices);
        old.close();
        return new WeakReference<>(bridge);
    }

    private static void destroyAndReopen() throws Exception {
        var probe = new Probe();
        var engine = new Engine();
        List<Object> replies = new CopyOnWriteArrayList<>();
        WeakReference<Bridge> oldBridge = destroyBlockedBridge(probe, engine, replies);
        var replacement = new Engine();
        var next = probe.open(replacement, () -> {});
        require(probe.workers.size() == 1 && replacement.started.getCount() == 1, "Reopen started a second worker");
        require(replies.size() == 2 && replies.containsAll(List.of(List.of(), "interrupted")), "Destroy must settle both old calls");
        require(engine.callbacks == null, "Destroy retained engine callbacks");
        require(probe.voiceDeadlines.isEmpty() && probe.speechDeadlines.isEmpty(), "Destroy retained deadlines");
        for (int attempt = 0; oldBridge.get() != null && attempt < 30; attempt++) {
            System.gc();
            Thread.sleep(25);
        }
        require(oldBridge.get() == null, "Blocked worker retained the destroyed bridge");

        engine.speechRelease.countDown();
        Runnable retire = probe.exitChecks.poll(2, TimeUnit.SECONDS);
        require(retire != null, "Worker did not queue its exit check");
        probe.workers.get(0).thread.join(2_000);
        retire.run();
        await(replacement.started);
        require(engine.shutdown && engine.lookups.get() == 0, "Old shutdown must run without draining discarded work");
        require(replies.size() == 2, "Old engine replied again after shutdown");
        next.close();
    }

    private static void await(CountDownLatch latch) {
        try {
            require(latch.await(2, TimeUnit.SECONDS), "Worker did not reach the expected operation");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new AssertionError(interrupted);
        }
    }

    private static void require(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }
}
