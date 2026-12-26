package com.omalang.app;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.CookieManager;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.CRC32;
import java.util.zip.Deflater;

/** Invented transfer checks with injected HTTP answers. No network. */
public final class TransferProbe {
    private static final Path WORK = Path.of(System.getProperty("transfer.work", "/tmp/transfer-work"));

    public static void main(String[] args) throws Exception {
        Files.createDirectories(WORK);
        String which = args[0];
        switch (which) {
            case "ok-200" -> ok200();
            case "ok-206" -> ok206();
            case "bad-206" -> bad206();
            case "range-416" -> range416();
            case "expired-hop" -> expiredHop();
            case "foreign-host" -> foreignHost();
            case "wrong-digest" -> wrongDigest();
            case "full-volume" -> fullVolume();
            case "lost-network" -> lostNetwork();
            case "halt-death" -> haltDeath();
            case "recover-death" -> recoverDeath();
            case "repeat-foreground" -> repeatForeground();
            case "cancel" -> cancel();
            case "reuse" -> reuse();
            case "stream-interrupt" -> streamInterrupt();
            case "recover-stream" -> recoverStream();
            case "connection-flags" -> connectionFlags();
            case "timeout" -> timeout();
            case "main-cookies" -> mainCookies();
            case "download-cookies" -> downloadCookies();
            case "numeric-hosts" -> numericHosts();
            case "allowed-hop" -> allowedHop();
            case "continue-200" -> continue200();
            case "write-fail" -> writeFail();
            case "remove-partial" -> removePartial();
            case "release-base" -> releaseBase();
            case "cancel-rename" -> cancelRename();
            case "short-answer" -> shortAnswer();
            case "halt-remove-before" -> haltRemove("before-remove-save");
            case "halt-remove-after" -> haltRemove("after-remove-save");
            case "recover-remove-before" -> recoverRemove(false);
            case "recover-remove-after" -> recoverRemove(true);
            default -> throw new AssertionError(which);
        }
        System.out.println("ok " + which);
    }

    private static void ok200() throws Exception {
        Ready ready = ready("ok-200");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "run");
        check(call(ready.store, status()).contains("\"ready\":\"both\""), "both");
        check(client.ranges.stream().allMatch(range -> range == null), "no range");
    }

    private static void ok206() throws Exception {
        Ready ready = ready("ok-206");
        Path partial = ready.dir.resolve("parts").resolve(ready.lessons.sha);
        Files.createDirectories(partial.getParent());
        byte[] prefix = java.util.Arrays.copyOf(ready.lessons.packed, 10);
        Files.write(partial, prefix);
        Fake client = new Fake();
        byte[] rest = java.util.Arrays.copyOfRange(ready.lessons.packed, 10, ready.lessons.packed.length);
        client.answer(ready.lessonUrl, 206, Map.of("Content-Range", "bytes 10-" + (ready.lessons.packed.length - 1) + "/" + ready.lessons.packed.length), rest);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "run");
        check(client.ranges.contains("bytes=10-"), "range");
        check(call(ready.store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void bad206() throws Exception {
        Ready ready = ready("bad-206");
        Path partial = ready.dir.resolve("parts").resolve(ready.lessons.sha);
        Files.createDirectories(partial.getParent());
        Files.write(partial, java.util.Arrays.copyOf(ready.lessons.packed, 10));
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 206, Map.of("Content-Range", "bytes 0-9/" + ready.lessons.packed.length), java.util.Arrays.copyOf(ready.lessons.packed, 10));
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "restart");
        check(client.ranges.contains("bytes=10-"), "asked");
        check(client.ranges.stream().filter(range -> range == null).count() >= 2, "clean restart");
        check(call(ready.store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void range416() throws Exception {
        Ready ready = ready("range-416");
        Path partial = ready.dir.resolve("parts").resolve(ready.lessons.sha);
        Files.createDirectories(partial.getParent());
        Files.write(partial, java.util.Arrays.copyOf(ready.lessons.packed, 10));
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 416, Map.of(), new byte[0]);
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "restart");
        check(call(ready.store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void expiredHop() throws Exception {
        Ready ready = ready("expired-hop");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 302, Map.of("Location", "https://release-assets.githubusercontent.com/gone"), new byte[0]);
        client.answer("https://release-assets.githubusercontent.com/gone", 404, Map.of(), new byte[0]);
        String result = CourseTransfer.run(ready.store, "fi", ready.config, client);
        check(!result.equals("ok"), "refused");
        check(!Files.exists(ready.dir.resolve("roots").resolve(ready.lessons.sha)), "unpublished");
    }

    private static void foreignHost() throws Exception {
        Ready ready = ready("foreign-host");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 302, Map.of("Location", "https://evil.example/asset"), new byte[0]);
        String result = CourseTransfer.run(ready.store, "fi", ready.config, client);
        check(result.equals("unavailable"), "refused");
        check(call(ready.store, status()).contains("\"error\":\"unavailable\""), "failed");
        check(client.asked.stream().noneMatch(url -> url.contains("evil.example")), "no foreign fetch");
        check(!Files.exists(ready.dir.resolve("roots").resolve(ready.lessons.sha)), "unpublished");
    }

    private static void wrongDigest() throws Exception {
        Ready ready = ready("wrong-digest");
        Fake client = new Fake();
        byte[] wrong = ready.lessons.packed.clone();
        wrong[wrong.length - 1] ^= 1;
        client.answer(ready.lessonUrl, 200, Map.of(), wrong);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("damaged"), "digest");
        check(call(ready.store, status()).contains("\"error\":\"damaged\""), "state");
        check(!Files.exists(ready.dir.resolve("roots").resolve(ready.lessons.sha)), "unpublished");
    }

    private static void fullVolume() throws Exception {
        Ready ready = ready("full-volume", 0);
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("space"), "space");
        check(client.asked.isEmpty(), "no write fetch");
        check(!Files.exists(ready.dir.resolve("parts").resolve(ready.lessons.sha)), "no bytes");
        check(call(ready.store, status()).contains("\"error\":\"space\""), "state");
    }

    private static void lostNetwork() throws Exception {
        Ready ready = ready("lost-network");
        Fake client = new Fake();
        client.fail = true;
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("offline"), "offline");
        check(call(ready.store, status()).contains("\"phase\":\"paused\"") && call(ready.store, status()).contains("\"error\":\"offline\""), "paused");
    }

    private static void haltDeath() throws Exception {
        Ready ready = ready("halt-death");
        Files.writeString(ready.dir.resolve("id.txt"), ready.id);
        Files.writeString(ready.dir.resolve("lesson-sha.txt"), ready.lessons.sha);
        Files.write(ready.dir.resolve("lesson.pack"), ready.lessons.packed);
        Files.write(ready.dir.resolve("sentence.pack"), ready.sentences.packed);
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.haltAfter = 10;
        CourseTransfer.run(ready.store, "fi", ready.config, client);
        throw new AssertionError("halt missed");
    }

    private static void recoverDeath() throws Exception {
        Path dir = WORK.resolve("halt-death");
        byte[] listBytes = Files.readAllBytes(dir.resolve("list.json"));
        String id = Files.readString(dir.resolve("id.txt")).trim();
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        String state = call(store, status());
        check(state.contains("\"phase\":\"paused\""), "paused");
        check(state.contains("\"target\":\"" + id + "\""), "target");
        String sha = Files.readString(dir.resolve("lesson-sha.txt")).trim();
        check(Files.size(dir.resolve("parts").resolve(sha)) == 10, "partial kept");
        long revision = revision(call(store, retry(id, revision(state))));
        check(revision > 0, "retry");
        byte[] packed = Files.readAllBytes(dir.resolve("lesson.pack"));
        byte[] sentences = Files.readAllBytes(dir.resolve("sentence.pack"));
        Fake client = new Fake();
        String lessonUrl = "https://github.com/sample-owner/sample-courses/releases/download/fi-l/fi-l.tar.gz";
        String sentenceUrl = "https://github.com/sample-owner/sample-courses/releases/download/fi-s/fi-s.tar.gz";
        client.answer(lessonUrl, 206, Map.of("Content-Range", "bytes 10-" + (packed.length - 1) + "/" + packed.length), java.util.Arrays.copyOfRange(packed, 10, packed.length));
        client.answer(sentenceUrl, 200, Map.of(), sentences);
        CourseTransfer.Config config = new CourseTransfer.Config("github", "https://github.com/sample-owner/sample-courses/releases/download/", "sample-owner", "sample-courses");
        check(CourseTransfer.run(store, "fi", config, client).equals("ok"), "resume");
        check(client.ranges.contains("bytes=10-"), "range");
        check(call(store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void repeatForeground() throws Exception {
        Ready ready = ready("repeat-foreground");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        client.hold = true;
        Thread first = new Thread(() -> CourseTransfer.run(ready.store, "fi", ready.config, client));
        first.start();
        client.awaitHold();
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("busy"), "second");
        client.release();
        first.join();
        check(client.asked.stream().filter(url -> url.equals(ready.lessonUrl)).count() == 1, "one lessons fetch");
    }

    private static void cancel() throws Exception {
        Ready ready = ready("cancel");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.hold = true;
        Thread first = new Thread(() -> CourseTransfer.run(ready.store, "fi", ready.config, client));
        first.start();
        client.awaitHold();
        long revision = revision(call(ready.store, status()));
        check(call(ready.store, remove(ready.id, revision)).contains("\"ok\":true"), "remove");
        client.release();
        first.join();
        check(client.disconnects > 0, "disconnected");
        check(!Files.exists(ready.dir.resolve("roots").resolve(ready.lessons.sha)), "late publish");
        check(call(ready.store, status()).contains("\"phase\":\"idle\""), "idle");
    }

    private static void streamInterrupt() throws Exception {
        Ready ready = ready("stream-interrupt");
        Files.writeString(ready.dir.resolve("id.txt"), ready.id);
        Files.writeString(ready.dir.resolve("lesson-sha.txt"), ready.lessons.sha);
        Files.write(ready.dir.resolve("lesson.pack"), ready.lessons.packed);
        Fake client = new Fake();
        client.answerStream(ready.lessonUrl, 200, Map.of(), new ChunkFail(ready.lessons.packed, 4, 6));
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("offline"), "interrupted");
        check(Files.size(ready.dir.resolve("parts").resolve(ready.lessons.sha)) == 24, "kept pieces");
    }

    private static void recoverStream() throws Exception {
        Path dir = WORK.resolve("stream-interrupt");
        byte[] listBytes = Files.readAllBytes(dir.resolve("list.json"));
        String id = Files.readString(dir.resolve("id.txt")).trim();
        String sha = Files.readString(dir.resolve("lesson-sha.txt")).trim();
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        check(call(store, status()).contains("\"phase\":\"paused\""), "paused");
        check(Files.size(dir.resolve("parts").resolve(sha)) == 24, "partial kept");
        call(store, retry(id, revision(call(store, status()))));
        byte[] packed = Files.readAllBytes(dir.resolve("lesson.pack"));
        Fake client = new Fake();
        String lessonUrl = "https://github.com/sample-owner/sample-courses/releases/download/fi-l/fi-l.tar.gz";
        client.answer(lessonUrl, 206, Map.of("Content-Range", "bytes 24-" + (packed.length - 1) + "/" + packed.length), java.util.Arrays.copyOfRange(packed, 24, packed.length));
        CourseTransfer.Config config = new CourseTransfer.Config("github", "https://github.com/sample-owner/sample-courses/releases/download/", "sample-owner", "sample-courses");
        CourseTransfer.run(store, "fi", config, client);
        check(client.ranges.contains("bytes=24-"), "range");
    }

    private static void connectionFlags() throws Exception {
        Ready ready = ready("connection-flags");
        Fake client = new Fake();
        String hop = "https://release-assets.githubusercontent.com/fi-l";
        client.answer(ready.lessonUrl, 302, Map.of("Location", hop), new byte[0]);
        client.answer(hop, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "run");
        check(client.followRedirects.size() >= 3 && client.followRedirects.stream().allMatch(flag -> !flag), "redirects off");
        check(client.caches.size() >= 3 && client.caches.stream().allMatch(flag -> !flag), "caches off");
        check(client.connectTimeouts.stream().allMatch(value -> value == 15000), "connect timeout");
        check(client.readTimeouts.stream().allMatch(value -> value == 30000), "read timeout");
        check(client.disconnects >= 3, "disconnected");
    }

    private static void allowedHop() throws Exception {
        Ready ready = ready("allowed-hop");
        Fake client = new Fake();
        String hop = "https://release-assets.githubusercontent.com/fi-l";
        client.answer(ready.lessonUrl, 302, Map.of("Location", hop), new byte[0]);
        client.answer(hop, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "run");
        check(client.asked.contains(hop), "followed");
        check(call(ready.store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void continue200() throws Exception {
        Ready ready = ready("continue-200");
        Path partial = ready.dir.resolve("parts").resolve(ready.lessons.sha);
        Files.createDirectories(partial.getParent());
        Files.write(partial, java.util.Arrays.copyOf(ready.lessons.packed, 8));
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "run");
        check(client.ranges.contains("bytes=8-"), "asked range");
        check(call(ready.store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void timeout() throws Exception {
        Ready ready = ready("timeout");
        Fake client = new Fake();
        client.timeout = true;
        check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("offline"), "offline");
        check(call(ready.store, status()).contains("\"error\":\"offline\""), "paused");
    }

    private static void mainCookies() throws Exception {
        String source = Files.readString(Path.of(System.getProperty("transfer.main", "MainActivity.java")));
        int load = source.indexOf("super.load()");
        int clear = source.indexOf("CookieHandler.setDefault(null)");
        check(load >= 0 && clear > load, "after plugins");
    }

    private static void downloadCookies() throws Exception {
        Ready ready = ready("download-cookies");
        Fake client = new Fake();
        String hop = "https://release-assets.githubusercontent.com/fi-l";
        client.answer(ready.lessonUrl, 302, Map.of("Location", hop, "Set-Cookie", "first=1"), new byte[0]);
        client.answer(hop, 200, Map.of("Set-Cookie", "second=2"), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of("Set-Cookie", "third=3"), ready.sentences.packed);
        CookieHandler previous = CookieHandler.getDefault();
        client.restoreCookies = new CookieManager();
        try {
            CookieHandler.setDefault(client.restoreCookies);
            check(CourseTransfer.run(ready.store, "fi", ready.config, client).equals("ok"), "download");
            check(client.asked.equals(List.of(ready.lessonUrl, hop, ready.sentenceUrl)), "all connections");
            check(client.restoreCookies.getCookieStore().getCookies().isEmpty(), "stored Set-Cookie");
        } finally {
            CookieHandler.setDefault(previous);
        }
    }

    private static void numericHosts() throws Exception {
        for (String host : List.of("192.0.2.1", "12345", "[2001:db8::1]", "courses.example", "cdn2.example")) {
            String base = "https://" + host + "/";
            CourseTransfer.Config config = new CourseTransfer.Config("private", base, null, null);
            boolean accepted = true;
            try {
                CourseTransfer.checkUrl(config, base + "test/part.tar.gz", false);
            } catch (java.io.IOException refused) {
                accepted = false;
            }
            check(accepted == host.endsWith(".example"), "host " + host);
        }
    }

    private static void shortAnswer() throws Exception {
        Ready ready = ready("short-answer");
        int cut = 12;
        Fake stopped = new Fake();
        stopped.answer(ready.lessonUrl, 200, Map.of(), java.util.Arrays.copyOf(ready.lessons.packed, cut));
        check(CourseTransfer.run(ready.store, "fi", ready.config, stopped).equals("offline"), "offline");
        check(call(ready.store, status()).contains("\"phase\":\"paused\""), "paused");
        check(Files.size(ready.dir.resolve("parts").resolve(ready.lessons.sha)) == cut, "kept");
        CourseStore again = new CourseStore(ready.dir, Files.readAllBytes(ready.dir.resolve("list.json")), CourseUnpack.sha256(Files.readAllBytes(ready.dir.resolve("list.json"))), true, () -> 1L << 40);
        check(call(again, retry(ready.id, revision(call(again, status())))).contains("\"ok\":true"), "retry");
        byte[] rest = java.util.Arrays.copyOfRange(ready.lessons.packed, cut, ready.lessons.packed.length);
        Fake wire = new Fake();
        wire.answer(ready.lessonUrl, 206, Map.of(
            "Content-Range", "bytes " + cut + "-" + (ready.lessons.packed.length - 1) + "/" + ready.lessons.packed.length,
            "Content-Length", String.valueOf(rest.length)
        ), rest);
        wire.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(again, "fi", ready.config, wire).equals("ok"), "resume");
        check(wire.ranges.contains("bytes=" + cut + "-"), "range");
        check(call(again, status()).contains("\"ready\":\"both\""), "both");
    }

    private static void haltRemove(String point) throws Exception {
        Ready ready = ready("remove-" + point);
        Path partial = ready.dir.resolve("parts").resolve(ready.lessons.sha);
        Files.createDirectories(partial.getParent());
        Files.write(partial, java.util.Arrays.copyOf(ready.lessons.packed, 10));
        Files.writeString(ready.dir.resolve("lesson-sha.txt"), ready.lessons.sha);
        Files.writeString(ready.dir.resolve("id.txt"), ready.id);
        CourseStore.haltAt = point;
        long revision = revision(call(ready.store, status()));
        call(ready.store, remove(ready.id, revision));
        throw new AssertionError("halt missed");
    }

    private static void recoverRemove(boolean saved) throws Exception {
        Path dir = WORK.resolve(saved ? "remove-after-remove-save" : "remove-before-remove-save");
        byte[] listBytes = Files.readAllBytes(dir.resolve("list.json"));
        String sha = Files.readString(dir.resolve("lesson-sha.txt")).trim();
        Path partial = dir.resolve("parts").resolve(sha);
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        String state = call(store, status());
        if (saved) {
            check(state.contains("\"phase\":\"idle\""), "cancelled");
            check(!state.contains("\"phase\":\"fetching\"") && !state.contains("\"phase\":\"paused\""), "not resumed");
            check(!Files.exists(partial), "partial gone");
        } else {
            check(Files.isRegularFile(partial), "partial kept until save");
            check(state.contains("\"phase\":\"paused\""), "save had not happened");
        }
    }

    private static void writeFail() throws Exception {
        Ready ready = ready("write-fail");
        Files.writeString(ready.dir.resolve("parts"), "not a directory");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        String result = CourseTransfer.run(ready.store, "fi", ready.config, client);
        check(result.equals("unavailable"), "local write");
        check(call(ready.store, status()).contains("\"error\":\"unavailable\""), "not offline");
        check(!call(ready.store, status()).contains("\"error\":\"offline\""), "offline");
    }

    private static void removePartial() throws Exception {
        Ready ready = ready("remove-partial");
        Path partial = ready.dir.resolve("parts").resolve(ready.lessons.sha);
        Files.createDirectories(partial.getParent());
        Files.write(partial, java.util.Arrays.copyOf(ready.lessons.packed, 10));
        long revision = revision(call(ready.store, status()));
        check(call(ready.store, remove(ready.id, revision)).contains("\"ok\":true"), "remove");
        check(!Files.exists(partial), "partial gone");
        CourseStore again = new CourseStore(ready.dir, Files.readAllBytes(ready.dir.resolve("list.json")), CourseUnpack.sha256(Files.readAllBytes(ready.dir.resolve("list.json"))), true, () -> 1L << 40);
        check(!Files.exists(partial), "still gone");
        check(call(again, status()).contains("\"phase\":\"idle\""), "idle");

        Ready live = ready("remove-partial-live");
        Fake client = new Fake();
        client.answer(live.lessonUrl, 200, Map.of(), live.lessons.packed);
        client.hold = true;
        Thread first = new Thread(() -> CourseTransfer.run(live.store, "fi", live.config, client));
        first.start();
        client.awaitHold();
        long rev = revision(call(live.store, status()));
        check(call(live.store, remove(live.id, rev)).contains("\"ok\":true"), "remove live");
        client.release();
        first.join();
        check(!Files.exists(live.dir.resolve("parts").resolve(live.lessons.sha)), "late partial");
    }

    private static void releaseBase() throws Exception {
        Ready ready = ready("release-base");
        Fake client = new Fake();
        CourseTransfer.Config wrong = new CourseTransfer.Config("github", "https://release-assets.githubusercontent.com/releases/download/", "sample-owner", "sample-courses");
        check(CourseTransfer.run(ready.store, "fi", wrong, client).equals("unavailable"), "base");
        check(client.asked.isEmpty(), "no request");

        Ready dots = ready("release-dots");
        Fake hop = new Fake();
        hop.answer(dots.lessonUrl, 302, Map.of("Location", "https://github.com/sample-owner/sample-courses/releases/download/../../../evil"), new byte[0]);
        check(CourseTransfer.run(dots.store, "fi", dots.config, hop).equals("unavailable"), "dots");
        check(hop.asked.equals(List.of(dots.lessonUrl)), "only first");
    }

    private static void cancelRename() throws Exception {
        Ready ready = ready("cancel-rename");
        Fake client = new Fake();
        client.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        client.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        CourseStore.events = event -> {
            if (!event.equals("sync")) return;
            try {
                long revision = revision(call(ready.store, status()));
                call(ready.store, remove(ready.id, revision));
            } catch (Exception error) {
                throw new RuntimeException(error);
            }
        };
        try {
            CourseTransfer.run(ready.store, "fi", ready.config, client);
        } finally {
            CourseStore.events = null;
        }
        check(!Files.exists(ready.dir.resolve("roots").resolve(ready.lessons.sha)), "late publish");
    }

    private static void reuse() throws Exception {
        Ready ready = ready("reuse");
        Fake first = new Fake();
        first.answer(ready.lessonUrl, 200, Map.of(), ready.lessons.packed);
        first.answer(ready.sentenceUrl, 200, Map.of(), ready.sentences.packed);
        check(CourseTransfer.run(ready.store, "fi", ready.config, first).equals("ok"), "first");
        long revision = revision(call(ready.store, status()));
        check(call(ready.store, activate(ready.id, revision, "both")).contains("\"ok\":true"), "activate");
        Built nextLessons = lessons("fi", "next");
        String context = CourseUnpack.sha256(nextLessons.files.get("content/fi/context.json"));
        String record = recordVersion("fi", "abcd1235", context, nextLessons, ready.sentences);
        String idB = CourseUnpack.sha256(record.getBytes(StandardCharsets.UTF_8));
        Built svL = lessons("sv", "sv");
        Built svS = sentences("sv");
        String svContext = CourseUnpack.sha256(svL.files.get("content/sv/context.json"));
        String svRecord = record("sv", svContext, svL, svS);
        String svId = CourseUnpack.sha256(svRecord.getBytes(StandardCharsets.UTF_8));
        String records = idB.compareTo(svId) < 0
            ? "\"" + idB + "\":" + record + ",\"" + svId + "\":" + svRecord
            : "\"" + svId + "\":" + svRecord + ",\"" + idB + "\":" + record;
        String list = "{\"offers\":{\"fi\":\"" + idB + "\",\"sv\":\"" + svId + "\"},\"order\":[\"fi\",\"sv\"],\"records\":{" + records + "},\"v\":1}";
        byte[] listBytes = list.getBytes(StandardCharsets.UTF_8);
        Files.write(ready.dir.resolve("list.json"), listBytes);
        CourseStore store = new CourseStore(ready.dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        check(call(store, start(idB, revision(call(store, status())))).contains("\"ok\":true"), "start b");
        Fake second = new Fake();
        String lessonUrl = ready.config.base + nextLessons.tag + "/" + nextLessons.tag + ".tar.gz";
        second.answer(lessonUrl, 200, Map.of(), nextLessons.packed);
        check(CourseTransfer.run(store, "fi", ready.config, second).equals("ok"), "reuse run");
        check(second.asked.stream().noneMatch(url -> url.contains("fi-s")), "sentences not fetched");
        check(call(store, status()).contains("\"ready\":\"both\""), "both");
    }

    private static Ready ready(String name) throws Exception {
        return ready(name, 1L << 40);
    }

    private static Ready ready(String name, long free) throws Exception {
        Path dir = WORK.resolve(name);
        CourseUnpack.deleteTree(dir);
        Files.createDirectories(dir);
        Built lessons = lessons("fi", "fi");
        Built sentences = sentences("fi");
        Built svL = lessons("sv", "sv");
        Built svS = sentences("sv");
        String context = CourseUnpack.sha256(lessons.files.get("content/fi/context.json"));
        String record = record("fi", context, lessons, sentences);
        String id = CourseUnpack.sha256(record.getBytes(StandardCharsets.UTF_8));
        String svContext = CourseUnpack.sha256(svL.files.get("content/sv/context.json"));
        String svRecord = record("sv", svContext, svL, svS);
        String svId = CourseUnpack.sha256(svRecord.getBytes(StandardCharsets.UTF_8));
        String records = id.compareTo(svId) < 0
            ? "\"" + id + "\":" + record + ",\"" + svId + "\":" + svRecord
            : "\"" + svId + "\":" + svRecord + ",\"" + id + "\":" + record;
        String list = "{\"offers\":{\"fi\":\"" + id + "\",\"sv\":\"" + svId + "\"},\"order\":[\"fi\",\"sv\"],\"records\":{" + records + "},\"v\":1}";
        byte[] listBytes = list.getBytes(StandardCharsets.UTF_8);
        Files.write(dir.resolve("list.json"), listBytes);
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> free);
        check(call(store, start(id, 0)).contains("\"ok\":true"), "start");
        CourseTransfer.Config config = new CourseTransfer.Config("github", "https://github.com/sample-owner/sample-courses/releases/download/", "sample-owner", "sample-courses");
        String lessonUrl = config.base + lessons.tag + "/" + lessons.tag + ".tar.gz";
        String sentenceUrl = config.base + sentences.tag + "/" + sentences.tag + ".tar.gz";
        return new Ready(dir, store, id, lessons, sentences, config, lessonUrl, sentenceUrl);
    }

    private record Ready(Path dir, CourseStore store, String id, Built lessons, Built sentences, CourseTransfer.Config config, String lessonUrl, String sentenceUrl) {}

    private static final class Answer {
        final int status;
        final Map<String, String> headers;
        final InputStream body;
        Answer(int status, Map<String, String> headers, InputStream body) {
            this.status = status;
            this.headers = headers;
            this.body = body;
        }
    }

    private static final class Fake implements CourseTransfer.Opener {
        final Map<String, List<Answer>> answers = new LinkedHashMap<>();
        final List<String> asked = new ArrayList<>();
        final List<String> ranges = new ArrayList<>();
        final List<Boolean> followRedirects = new ArrayList<>();
        final List<Boolean> caches = new ArrayList<>();
        final List<Integer> connectTimeouts = new ArrayList<>();
        final List<Integer> readTimeouts = new ArrayList<>();
        boolean fail;
        boolean timeout;
        boolean hold;
        int disconnects;
        CookieManager restoreCookies;
        private final Object gate = new Object();
        private boolean entered;
        private boolean released;

        int haltAfter = -1;

        void answer(String url, int status, Map<String, String> headers, byte[] body) {
            answers.computeIfAbsent(url, key -> new ArrayList<>()).add(new Answer(status, headers, new java.io.ByteArrayInputStream(body)));
        }

        void answerStream(String url, int status, Map<String, String> headers, java.io.InputStream body) {
            answers.computeIfAbsent(url, key -> new ArrayList<>()).add(new Answer(status, headers, body));
        }

        void awaitHold() throws InterruptedException {
            synchronized (gate) {
                while (!entered) gate.wait(5000);
            }
        }

        void release() {
            synchronized (gate) {
                released = true;
                gate.notifyAll();
            }
        }

        void awaitBody() throws java.io.IOException {
            synchronized (gate) {
                entered = true;
                gate.notifyAll();
                while (!released) {
                    try { gate.wait(5000); } catch (InterruptedException error) { throw new java.io.IOException(error); }
                }
            }
        }

        @Override
        public javax.net.ssl.HttpsURLConnection open(java.net.URL url) throws java.io.IOException {
            if (restoreCookies != null) check(CookieHandler.getDefault() == null, "handler at open");
            String key = url.toString();
            asked.add(key);
            if (timeout) throw new java.net.SocketTimeoutException("timeout");
            if (fail) throw new java.io.IOException("lost");
            List<Answer> list = answers.get(key);
            if (list == null || list.isEmpty()) throw new java.io.IOException("missing " + key);
            Answer reply = list.remove(0);
            InputStream body = haltAfter >= 0 ? new HaltStream(reply.body, haltAfter) : reply.body;
            if (hold) {
                HoldStream held = new HoldStream(body);
                held.gateOwner = this;
                body = held;
            }
            return new FakeConnection(url, reply.status, reply.headers, body, this);
        }
    }

    private static final class HoldStream extends InputStream {
        private final InputStream in;
        private boolean waited;
        HoldStream(InputStream in) { this.in = in; }
        Fake gateOwner;
        @Override public int read(byte[] buf, int off, int len) throws java.io.IOException {
            if (!waited && gateOwner != null) {
                waited = true;
                gateOwner.awaitBody();
            }
            return in.read(buf, off, len);
        }
        @Override public int read() throws java.io.IOException { return in.read(); }
    }

    private static final class FakeConnection extends javax.net.ssl.HttpsURLConnection {
        private final int status;
        private final Map<String, String> headers;
        private final InputStream body;
        private final Fake owner;
        private boolean follow = true;
        private boolean cache = true;
        FakeConnection(java.net.URL url, int status, Map<String, String> headers, InputStream body, Fake owner) {
            super(url);
            this.status = status;
            this.headers = headers;
            this.body = body;
            this.owner = owner;
        }
        @Override public void setInstanceFollowRedirects(boolean follow) { this.follow = follow; owner.followRedirects.add(follow); }
        @Override public void setUseCaches(boolean cache) { this.cache = cache; owner.caches.add(cache); }
        @Override public void setConnectTimeout(int timeout) { owner.connectTimeouts.add(timeout); }
        @Override public void setReadTimeout(int timeout) { owner.readTimeouts.add(timeout); }
        private boolean ranged;
        @Override public void setRequestProperty(String key, String value) {
            super.setRequestProperty(key, value);
            if ("Range".equals(key)) {
                ranged = true;
                owner.ranges.add(value);
            }
        }
        @Override public int getResponseCode() throws java.io.IOException {
            if (owner.restoreCookies != null) {
                check(getRequestProperty("Cookie") == null, "outgoing Cookie");
                CookieHandler handler = CookieHandler.getDefault();
                if (handler != null) {
                    handler.put(java.net.URI.create(url.toString()), Map.of("Set-Cookie", List.of(headers.get("Set-Cookie"))));
                }
            }
            if (!ranged) owner.ranges.add(null);
            return status;
        }
        @Override public String getHeaderField(String name) {
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if (entry.getKey().equalsIgnoreCase(name)) return entry.getValue();
            }
            return null;
        }
        @Override public InputStream getInputStream() { return body; }
        @Override public void disconnect() {
            owner.disconnects++;
            if (owner.restoreCookies != null) CookieHandler.setDefault(owner.restoreCookies);
        }
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() {}
        @Override public String getCipherSuite() { return "TLS_FAKE"; }
        @Override public java.security.cert.Certificate[] getLocalCertificates() { return null; }
        @Override public java.security.cert.Certificate[] getServerCertificates() { return new java.security.cert.Certificate[0]; }
    }

    private static final class ChunkFail extends java.io.InputStream {
        private final byte[] data;
        private final int chunk;
        private final int chunks;
        private int given;
        private int at;
        ChunkFail(byte[] data, int chunk, int chunks) {
            this.data = data;
            this.chunk = chunk;
            this.chunks = chunks;
        }
        @Override public int read(byte[] buf, int off, int len) throws java.io.IOException {
            if (given >= chunks) throw new java.io.IOException("cut");
            int n = Math.min(chunk, Math.min(len, data.length - at));
            System.arraycopy(data, at, buf, off, n);
            at += n;
            given++;
            return n;
        }
        @Override public int read() throws java.io.IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xff;
        }
    }

    private static final class HaltStream extends java.io.InputStream {
        private final java.io.InputStream in;
        private final int haltAfter;
        private int seen;
        HaltStream(java.io.InputStream in, int haltAfter) {
            this.in = in;
            this.haltAfter = haltAfter;
        }
        @Override public int read(byte[] buf, int off, int len) throws java.io.IOException {
            if (seen >= haltAfter) Runtime.getRuntime().halt(99);
            int n = in.read(buf, off, Math.min(len, haltAfter - seen));
            if (n > 0) seen += n;
            return n;
        }
        @Override public int read() throws java.io.IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xff;
        }
    }

    private static String status() { return "{\"v\":1,\"op\":\"status\",\"lang\":\"fi\"}"; }
    private static String start(String id, long rev) { return "{\"v\":1,\"op\":\"start\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + "}"; }
    private static String retry(String id, long rev) { return "{\"v\":1,\"op\":\"retry\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + "}"; }
    private static String activate(String id, long rev, String through) {
        return "{\"v\":1,\"op\":\"activate\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + ",\"keep\":[],\"through\":\"" + through + "\"}";
    }
    private static String remove(String id, long rev) {
        return "{\"v\":1,\"op\":\"remove\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + ",\"keep\":[]}";
    }
    private static String call(CourseStore store, String request) {
        return store.call(request.getBytes(StandardCharsets.UTF_8));
    }
    private static long revision(String json) {
        int at = json.indexOf("\"revision\":") + 11;
        int end = at;
        while (end < json.length() && Character.isDigit(json.charAt(end))) end++;
        return Long.parseLong(json.substring(at, end));
    }
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }

    private static Built lessons(String lang, String mark) {
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("LICENCES.md", "licence\n".getBytes(StandardCharsets.UTF_8));
        files.put("TATOEBA-" + lang + ".tsv", "credit\n".getBytes(StandardCharsets.UTF_8));
        files.put("content/" + lang + "/context.json", ("{\"ok\":\"" + mark + "\"}\n").getBytes(StandardCharsets.UTF_8));
        return packFiles(files, lang + "-l" + (mark.equals(lang) ? "" : "-" + mark));
    }

    private static Built sentences(String lang) {
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("LICENCES.md", "licence\n".getBytes(StandardCharsets.UTF_8));
        files.put("TATOEBA-" + lang + ".tsv", "credit\n".getBytes(StandardCharsets.UTF_8));
        files.put("content/" + lang + "/sentences/a.json", "{}\n".getBytes(StandardCharsets.UTF_8));
        return packFiles(files, lang + "-s");
    }

    private static Built packFiles(Map<String, byte[]> input, String tag) {
        Map<String, byte[]> files = new LinkedHashMap<>(input);
        files.put("SHA256SUMS", sumsOf(files));
        byte[] sums = files.get("SHA256SUMS");
        ByteArrayOutputStream tar = new ByteArrayOutputStream();
        long expanded = 0;
        try {
            for (Map.Entry<String, byte[]> file : files.entrySet()) {
                tar.write(CourseUnpack.headerBytes(file.getKey(), file.getValue().length));
                tar.write(file.getValue());
                tar.write(new byte[(512 - (file.getValue().length % 512)) % 512]);
                expanded += file.getValue().length;
            }
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
        byte[] packed = gzip(pad(tar.toByteArray()));
        return new Built(files, packed, CourseUnpack.sha256(packed), CourseUnpack.sha256(sums), expanded, files.size(), tag);
    }

    private static byte[] sumsOf(Map<String, byte[]> files) {
        List<String> paths = new ArrayList<>(files.keySet());
        paths.remove("SHA256SUMS");
        paths.sort((a, b) -> compare(a, b));
        StringBuilder text = new StringBuilder();
        for (String path : paths) text.append(CourseUnpack.sha256(files.get(path))).append("  ").append(path).append('\n');
        return text.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static int compare(String left, String right) {
        byte[] a = left.getBytes(StandardCharsets.UTF_8);
        byte[] b = right.getBytes(StandardCharsets.UTF_8);
        int n = Math.min(a.length, b.length);
        for (int i = 0; i < n; i++) {
            int d = (a[i] & 0xff) - (b[i] & 0xff);
            if (d != 0) return d;
        }
        return a.length - b.length;
    }

    private static String record(String lang, String context, Built lessons, Built sentences) {
        return recordVersion(lang, "abcd1234", context, lessons, sentences);
    }

    private static String recordVersion(String lang, String version, String context, Built lessons, Built sentences) {
        return "{\"context\":\"" + context + "\",\"lang\":\"" + lang + "\",\"lessons\":" + part(lessons)
            + ",\"sentenceVersion\":\"s1\",\"sentences\":" + part(sentences)
            + ",\"starter\":null,\"version\":\"" + version + "\"}";
    }

    private static String part(Built built) {
        return "{\"asset\":\"" + built.tag + ".tar.gz\",\"bytes\":" + built.packed.length + ",\"expanded\":" + built.expanded
            + ",\"files\":" + built.count + ",\"sha256\":\"" + built.sha + "\",\"sums\":\"" + built.sums + "\",\"tag\":\"" + built.tag + "\"}";
    }

    private static byte[] pad(byte[] tar) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes(tar);
        out.writeBytes(new byte[1024]);
        while (out.size() % 10240 != 0) out.write(0);
        return out.toByteArray();
    }

    private static byte[] gzip(byte[] decoded) {
        Deflater deflater = new Deflater(9, true);
        deflater.setInput(decoded);
        deflater.finish();
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        byte[] buffer = new byte[1024];
        while (!deflater.finished()) body.write(buffer, 0, deflater.deflate(buffer));
        deflater.end();
        CRC32 crc = new CRC32();
        crc.update(decoded);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes(new byte[] { 0x1f, (byte) 0x8b, 8, 0, 0, 0, 0, 0, 0, 0 });
        out.writeBytes(body.toByteArray());
        long value = crc.getValue();
        out.write((int) (value & 255));
        out.write((int) ((value >> 8) & 255));
        out.write((int) ((value >> 16) & 255));
        out.write((int) ((value >> 24) & 255));
        int size = decoded.length;
        out.write(size & 255);
        out.write((size >> 8) & 255);
        out.write((size >> 16) & 255);
        out.write((size >> 24) & 255);
        return out.toByteArray();
    }

    private record Built(Map<String, byte[]> files, byte[] packed, String sha, String sums, long expanded, int count, String tag) {}

}
