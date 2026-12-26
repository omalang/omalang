package com.omalang.app;

import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicBoolean;

public final class DeviceSpeechControllerProbe {
    private static final class Reply implements DeviceSpeechController.Reply {
        final CompletableFuture<String> first = new CompletableFuture<>();
        final AtomicInteger count = new AtomicInteger();

        @Override public void finish(String error) {
            count.incrementAndGet();
            first.complete(error);
        }

        void expect(String error) throws Exception {
            if (!java.util.Objects.equals(error, first.get(2, TimeUnit.SECONDS)) || count.get() != 1) {
                throw new AssertionError("Expected one reply with " + error + ", got " + first + " x" + count);
            }
        }
    }

    private static final class Engine implements DeviceSpeechController.Engine {
        final CountDownLatch lookupEntered = new CountDownLatch(1);
        final CountDownLatch lookupRelease = new CountDownLatch(1);
        final CountDownLatch stopEntered = new CountDownLatch(1);
        final CountDownLatch stopRelease = new CountDownLatch(1);
        final CountDownLatch recreated = new CountDownLatch(1);
        final List<String> dispatches = new ArrayList<>();
        boolean stallLookup;
        boolean stallStop;
        boolean failStop;
        int stops;
        boolean speaking;

        @Override public String speak(String id, String text, String lang, String voice, AtomicBoolean settled) {
            lookupEntered.countDown();
            if (stallLookup) await(lookupRelease);
            if (settled.get()) return "interrupted";
            if (speaking) throw new AssertionError("Two utterances in flight");
            dispatches.add(id);
            speaking = true;
            return null;
        }

        @Override public boolean stop() {
            stops++;
            stopEntered.countDown();
            if (stallStop) await(stopRelease);
            speaking = false;
            return !failStop;
        }

        @Override public void recreate() {
            speaking = false;
            recreated.countDown();
        }
    }

    private static final class Probe implements AutoCloseable {
        final Engine engine = new Engine();
        final ExecutorService worker = Executors.newSingleThreadExecutor();
        final ExecutorService watchdog = Executors.newSingleThreadExecutor();
        final Queue<Runnable> deadlines = new ConcurrentLinkedQueue<>();
        final DeviceSpeechController controller = new DeviceSpeechController(engine, worker, due -> {
            deadlines.add(due);
            return () -> deadlines.remove(due);
        });

        Reply speak() {
            var reply = new Reply();
            controller.speak("tekstiä", "fi", "installed-finnish", reply);
            return reply;
        }

        Reply stop() {
            var reply = new Reply();
            controller.stop(reply);
            return reply;
        }

        void expire() throws Exception {
            Runnable due = deadlines.poll();
            if (due == null) throw new AssertionError("The watchdog must start before engine work");
            watchdog.submit(due).get(2, TimeUnit.SECONDS);
        }

        void drain() throws Exception {
            worker.submit(() -> {}).get(2, TimeUnit.SECONDS);
        }

        @Override public void close() {
            controller.close();
            engine.lookupRelease.countDown();
            engine.stopRelease.countDown();
            worker.shutdownNow();
            watchdog.shutdownNow();
        }
    }

    public static void main(String[] args) throws Exception {
        try (var probe = new Probe()) {
            switch (args[0]) {
                case "lookup" -> stalledLookup(probe);
                case "stop" -> stalledStop(probe, false);
                case "replace-stop" -> stalledStop(probe, true);
                case "failed-stop" -> failedStop(probe);
                case "late" -> lateCallback(probe);
                case "busy" -> busyWhileWedged(probe);
                case "rapid" -> rapidTaps(probe);
                default -> throw new AssertionError("Unknown probe");
            }
        }
    }

    private static void stalledLookup(Probe probe) throws Exception {
        probe.engine.stallLookup = true;
        Reply speaking = probe.speak();
        await(probe.engine.lookupEntered);
        probe.expire();
        speaking.expect("Speech timed out");
        probe.engine.lookupRelease.countDown();
        probe.drain();
        if (!probe.engine.dispatches.isEmpty()) throw new AssertionError("Dispatched after timeout");
        speaking.expect("Speech timed out");
    }

    private static void stalledStop(Probe probe, boolean replacing) throws Exception {
        probe.engine.stallStop = true;
        Reply speaking = probe.speak();
        probe.drain();
        Reply stopping = replacing ? probe.speak() : probe.stop();
        await(probe.engine.stopEntered);
        speaking.expect("interrupted");
        probe.expire();
        stopping.expect("Speech timed out");
        probe.speak().expect("busy");
        probe.controller.resume();
        if (probe.engine.recreated.getCount() != 1) throw new AssertionError("Recreated before release");
        probe.engine.stopRelease.countDown();
        await(probe.engine.recreated);
        probe.drain();
        if (probe.engine.stops != 1) throw new AssertionError("Retried the stalled stop");
        stopping.expect("Speech timed out");
    }

    private static void failedStop(Probe probe) throws Exception {
        probe.engine.failStop = true;
        Reply speaking = probe.speak();
        probe.drain();
        probe.stop().expect("Could not stop speech");
        speaking.expect("interrupted");
        probe.speak().expect("busy");
        probe.controller.resume();
        await(probe.engine.recreated);
        probe.drain();
        Reply next = probe.speak();
        probe.drain();
        probe.controller.finished(probe.engine.dispatches.get(probe.engine.dispatches.size() - 1), null);
        next.expect(null);
    }

    private static void lateCallback(Probe probe) throws Exception {
        Reply speaking = probe.speak();
        probe.drain();
        String id = probe.engine.dispatches.get(0);
        probe.expire();
        probe.controller.finished(id, null);
        probe.controller.finished(id, "Speech failed");
        speaking.expect("Speech timed out");
        probe.controller.resume();
        await(probe.engine.recreated);
        probe.drain();
        Reply next = probe.speak();
        probe.drain();
        probe.controller.finished(id, "Speech failed");
        if (next.first.isDone()) throw new AssertionError("An old callback settled the new utterance");
        probe.controller.finished(probe.engine.dispatches.get(probe.engine.dispatches.size() - 1), null);
        next.expect(null);
    }

    private static void busyWhileWedged(Probe probe) throws Exception {
        probe.engine.stallLookup = true;
        Reply speaking = probe.speak();
        await(probe.engine.lookupEntered);
        probe.speak().expect("busy");
        probe.expire();
        speaking.expect("Speech timed out");
        probe.speak().expect("busy");
        probe.engine.lookupRelease.countDown();
        probe.drain();
    }

    private static void rapidTaps(Probe probe) throws Exception {
        var replies = new ArrayList<Reply>();
        for (int tap = 0; tap < 20; tap++) {
            replies.add(probe.speak());
            probe.drain();
        }
        for (Reply reply : replies.subList(0, 19)) reply.expect("interrupted");
        probe.controller.finished(probe.engine.dispatches.get(probe.engine.dispatches.size() - 1), null);
        replies.get(19).expect(null);
        if (probe.engine.stops != 19) throw new AssertionError("Every replacement must stop the previous utterance");
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(5, TimeUnit.SECONDS)) throw new AssertionError("Worker never reached the probe latch");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new AssertionError(interrupted);
        }
    }
}
