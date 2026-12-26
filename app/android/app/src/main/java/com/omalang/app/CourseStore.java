package com.omalang.app;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Durable course-download state. Mutations are serialized. The directory is
 * injected; the app later passes getNoBackupFilesDir()/courses-v1/.
 * Transfer outcomes enter through guarded transitions. This step does not fetch.
 */
final class CourseStore {
    static final long HEADROOM = 16L * 1024L * 1024L;
    private static final Object LOCK = new Object();

    private final Path directory;
    private final CourseContract.Catalog catalog;
    private final Space space;
    private final Link link;
    private final boolean downloads;

    interface Space {
        long usableFreeBytes();
    }

    interface Link {
        boolean online();
    }

    CourseStore(Path directory, byte[] listBytes, String pin, boolean downloads, Space space) throws CourseContract.Fault, IOException {
        this(directory, listBytes, pin, downloads, space, () -> true);
    }

    CourseStore(Path directory, byte[] listBytes, String pin, boolean downloads, Space space, Link link) throws CourseContract.Fault, IOException {
        this.directory = directory;
        this.downloads = downloads;
        this.space = space;
        this.link = link;
        this.catalog = downloads ? CourseContract.readList(listBytes, pin) : null;
        Files.createDirectories(directory);
        if (downloads) {
            synchronized (LOCK) {
                recover();
            }
        }
    }

    String call(byte[] request) {
        synchronized (LOCK) {
            try {
                if (!downloads) return fail("unavailable");
                CourseContract.Request parsed = CourseContract.readRequest(request, catalog.records.size());
                if (catalog.offer(parsed.lang) == null) return fail("invalid");
                Lang state = load(parsed.lang);
                if (parsed.op.equals("status")) return ok(state);
                if (!parsed.target.equals(state.target) || parsed.revision != state.revision) return fail("changed");
                switch (parsed.op) {
                    case "start": return start(state);
                    case "retry": return retry(state);
                    case "remove": return remove(state, parsed.keep);
                    case "activate": return activate(state, parsed.keep, parsed.through);
                    case "view": return view(state, parsed.keep, parsed.id);
                    default: return fail("invalid");
                }
            } catch (CourseContract.Fault fault) {
                return fail(fault.code.equals("update") ? "update" : "invalid");
            } catch (IOException error) {
                return fail("unavailable");
            }
        }
    }

    Path folder() {
        return directory;
    }

    boolean online() {
        return link.online();
    }

    CourseContract.Record offerOf(String lang) {
        return catalog == null ? null : catalog.offer(lang);
    }

    boolean jobOpen(String lang) throws IOException {
        synchronized (LOCK) {
            return working(load(lang));
        }
    }

    String jobPart(String lang) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            return working(state) ? state.part : null;
        }
    }

    boolean stillCurrent(String lang, String part) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            return working(state) && part.equals(state.part);
        }
    }

    long shortage(String lang) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            recount(state);
            return state.shortBytes;
        }
    }

    void markChecking(String lang) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            if (!working(state)) return;
            state.phase = "checking";
            state.error = null;
            bump(state);
            save(state);
        }
    }

    /** Install one packed part. A failed install leaves the active selection unchanged. */
    String install(String lang, String part, Path packed, CourseUnpack.Limits limits) {
        synchronized (LOCK) {
            Path staging = directory.resolve("staging-" + lang + "-" + part);
            try {
                Lang state = load(lang);
                if (!working(state) || !part.equals(state.part)) return fail("invalid");
                CourseContract.Record offer = catalog.offer(lang);
                CourseContract.Part spec = part.equals("lessons") ? offer.lessons : offer.sentences;
                recount(state);
                if (state.shortBytes > 0) {
                    state.phase = "failed";
                    state.error = "space";
                    bump(state);
                    save(state);
                    return fail("space");
                }
                deleteTree(staging);
                CourseUnpack.verify(packed, spec.bytes, spec.sha256, staging, limits);
                Path root = staging.resolve("root");
                checkPart(root, lang, part, spec, offer);
                syncTree(root);
                maybeHalt("before-rename");
                Lang latest = load(lang);
                if (!working(latest) || !part.equals(latest.part)) {
                    deleteTree(staging);
                    return fail("invalid");
                }
                Path published = directory.resolve("roots").resolve(spec.sha256);
                Files.createDirectories(published.getParent());
                if (Files.exists(published)) {
                    try {
                        checkPart(published, lang, part, spec, offer);
                        deleteTree(root);
                    } catch (CourseUnpack.Fault fault) {
                        if (referenced(spec.sha256)) throw fault;
                        deleteTree(published);
                        publishRoot(root, published);
                    }
                } else {
                    publishRoot(root, published);
                }
                syncDir(published.getParent());
                maybeHalt("after-rename");
                journal(spec.sha256);
                deleteTree(staging);
                Files.deleteIfExists(packed);
                publishVerified(lang, part);
                return "ok";
            } catch (CourseUnpack.Fault fault) {
                try { deleteTree(staging); } catch (IOException ignored) {}
                try { failKeepActive(lang, "damaged"); } catch (IOException ignored) {}
                return fail("damaged");
            } catch (IOException error) {
                try { deleteTree(staging); } catch (IOException ignored) {}
                try { failKeepActive(lang, "unavailable"); } catch (IOException ignored) {}
                return fail("unavailable");
            }
        }
    }

    static String haltAt;
    static Consumer<String> events;
    static boolean skipSync;

    private void failKeepActive(String lang, String error) throws IOException {
        Lang state = load(lang);
        if (!state.consent || state.phase.equals("idle")) return;
        state.phase = "failed";
        state.error = error;
        if (state.part == null) state.part = state.lessonsVerified ? "sentences" : "lessons";
        bump(state);
        save(state);
    }

    void publishRoot(Path root, Path published) throws IOException {
        Files.move(root, published);
        note("publish");
    }

    private static String readUtf8(Path file) throws IOException {
        return StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(Files.readAllBytes(file))).toString();
    }

    private static void writeUtf8(Path file, String text) throws IOException {
        ByteBuffer encoded = StandardCharsets.UTF_8.newEncoder()
                .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                .encode(CharBuffer.wrap(text));
        byte[] bytes = new byte[encoded.remaining()];
        encoded.get(bytes);
        Files.write(file, bytes);
    }

    private void journal(String digest) throws IOException {
        Path file = directory.resolve("journal");
        String previous = Files.isRegularFile(file) ? readUtf8(file) : "";
        if (previous.contains(digest + "\n")) return;
        Path tmp = directory.resolve("journal.tmp");
        writeUtf8(tmp, previous + digest + "\n");
        syncFile(tmp);
        maybeHalt("before-journal-rename");
        Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        syncDir(directory);
        maybeHalt("after-journal-rename");
    }

    private static void note(String event) {
        if (events != null) events.accept(event);
    }

    private static void maybeHalt(String point) {
        if (point.equals(haltAt)) Runtime.getRuntime().halt(99);
    }

    private static void syncTree(Path root) throws IOException {
        if (skipSync) return;
        try (var walk = Files.walk(root)) {
            List<Path> paths = new ArrayList<>();
            walk.forEach(paths::add);
            paths.sort((a, b) -> b.compareTo(a));
            for (Path path : paths) syncFile(path);
        }
        syncDir(root.getParent());
        note("sync");
    }

    private static void syncFile(Path path) throws IOException {
        if (!Files.exists(path)) return;
        try (var channel = java.nio.channels.FileChannel.open(path, StandardOpenOption.READ)) {
            channel.force(true);
        }
    }

    private static void syncDir(Path dir) throws IOException {
        if (dir == null || !Files.isDirectory(dir)) return;
        try (var channel = java.nio.channels.FileChannel.open(dir, StandardOpenOption.READ)) {
            channel.force(true);
        }
    }

    private void checkPart(Path root, String lang, String part, CourseContract.Part spec, CourseContract.Record offer) throws CourseUnpack.Fault, IOException {
        Path sums = root.resolve("SHA256SUMS");
        if (!Files.isRegularFile(sums) || !CourseUnpack.sha256(sums).equals(spec.sums)) throw new CourseUnpack.Fault("sums");
        Path licences = root.resolve("LICENCES.md");
        Path credits = root.resolve("TATOEBA-" + lang + ".tsv");
        if (!Files.isRegularFile(licences) || blankFile(licences)) throw new CourseUnpack.Fault("root");
        if (!Files.isRegularFile(credits) || blankFile(credits)) throw new CourseUnpack.Fault("root");
        java.util.Map<String, String> listed = readSums(sums);
        long files = 0;
        long expanded = 0;
        try (var walk = Files.walk(root)) {
            for (Path file : (Iterable<Path>) walk.filter(Files::isRegularFile)::iterator) {
                files++;
                expanded += Files.size(file);
                String relative = root.relativize(file).toString().replace('\\', '/');
                if (relative.equals("SHA256SUMS")) continue;
                String expect = listed.get(relative);
                if (expect == null || !expect.equals(CourseUnpack.sha256(file))) throw new CourseUnpack.Fault("sums");
                if (!allowed(relative, lang, part)) throw new CourseUnpack.Fault("path");
            }
        }
        if (files != spec.files || expanded != spec.expanded || listed.size() != files - 1) throw new CourseUnpack.Fault("counts");
        if (part.equals("lessons")) {
            Path context = root.resolve("content/" + lang + "/context.json");
            if (!Files.isRegularFile(context) || !CourseUnpack.sha256(context).equals(offer.context)) throw new CourseUnpack.Fault("context");
        }
    }

    private static boolean allowed(String path, String lang, String part) {
        if (path.equals("SHA256SUMS") || path.equals("LICENCES.md") || path.equals("TATOEBA-" + lang + ".tsv")) return true;
        if (!path.endsWith(".json")) return false;
        if (part.equals("lessons")) {
            if (path.startsWith("content/" + lang + "/sentences/")) return false;
            return path.startsWith("content/" + lang + "/") || path.startsWith("sections/");
        }
        return part.equals("sentences") && path.startsWith("content/" + lang + "/sentences/");
    }

    private static Map<String, String> readSums(Path sums) throws CourseUnpack.Fault, IOException {
        byte[] raw = readBounded(sums, 16L * 1024L * 1024L);
        String text;
        try {
            text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(raw)).toString();
        } catch (CharacterCodingException error) {
            throw new CourseUnpack.Fault("sums");
        }
        if (text.isEmpty() || text.charAt(text.length() - 1) != '\n' || text.indexOf('\r') >= 0) throw new CourseUnpack.Fault("sums");
        String[] lines = text.split("\n", -1);
        Map<String, String> listed = new LinkedHashMap<>();
        String previous = null;
        for (int i = 0; i < lines.length - 1; i++) {
            String row = lines[i];
            if (row.isEmpty() || row.length() < 67 || row.charAt(64) != ' ' || row.charAt(65) != ' ') throw new CourseUnpack.Fault("sums");
            String hash = row.substring(0, 64);
            String path = row.substring(66);
            if (!hash.matches("[0-9a-f]{64}") || path.isEmpty() || path.equals("SHA256SUMS")) throw new CourseUnpack.Fault("sums");
            if (previous != null && compareUtf8(previous, path) >= 0) throw new CourseUnpack.Fault("sums");
            listed.put(path, hash);
            previous = path;
        }
        return listed;
    }

    private static int compareUtf8(String left, String right) {
        byte[] a = left.getBytes(StandardCharsets.UTF_8);
        byte[] b = right.getBytes(StandardCharsets.UTF_8);
        int n = Math.min(a.length, b.length);
        for (int i = 0; i < n; i++) {
            int d = (a[i] & 0xff) - (b[i] & 0xff);
            if (d != 0) return d;
        }
        return a.length - b.length;
    }

    private static byte[] readBounded(Path file, long cap) throws CourseUnpack.Fault, IOException {
        long size = Files.size(file);
        if (size > cap) throw new CourseUnpack.Fault("sums");
        byte[] raw = new byte[(int) size];
        try (var in = Files.newInputStream(file)) {
            int filled = 0;
            while (filled < raw.length) {
                int n = in.read(raw, filled, raw.length - filled);
                if (n < 0) break;
                filled += n;
            }
        }
        return raw;
    }

    private static boolean blankFile(Path file) throws IOException {
        try (var in = Files.newInputStream(file)) {
            byte[] buf = new byte[4096];
            int n;
            boolean any = false;
            while ((n = in.read(buf)) >= 0) {
                for (int i = 0; i < n; i++) {
                    byte value = buf[i];
                    if (value != ' ' && value != '\n' && value != '\r' && value != '\t') return false;
                    any = true;
                }
            }
            return true;
        }
    }

    private static void deleteTree(Path root) throws IOException {
        if (!Files.exists(root)) return;
        try (var walk = Files.walk(root)) {
            walk.sorted((a, b) -> b.compareTo(a)).forEach(path -> {
                try { Files.deleteIfExists(path); } catch (IOException error) { throw new RuntimeException(error); }
            });
        }
    }

    void noteBytes(String lang, String part, long received) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            CourseContract.Record offer = catalog.offer(lang);
            long limit = part.equals("lessons") ? offer.lessons.bytes : part.equals("sentences") ? offer.sentences.bytes : -1;
            if (!working(state) || !part.equals(state.part) || received < 0 || received > limit) return;
            if (part.equals("lessons")) state.gotLessons = received;
            else state.gotSentences = received;
            save(state);
        }
    }

    void publishVerified(String lang, String part) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            if (!working(state) || !part.equals(state.part)) return;
            CourseContract.Record offer = catalog.offer(lang);
            if (part.equals("lessons")) {
                state.lessonsVerified = true;
                state.gotLessons = offer.lessons.bytes;
            } else if (part.equals("sentences")) {
                state.sentencesVerified = true;
                state.gotSentences = offer.sentences.bytes;
            } else {
                return;
            }
            refreshReady(state);
            remember(state, offer);
            if (state.lessonsVerified && state.sentencesVerified) {
                state.phase = "idle";
                state.part = null;
                state.error = null;
            } else {
                state.phase = "fetching";
                state.part = state.lessonsVerified ? "sentences" : "lessons";
                state.error = null;
            }
            prune(state);
            bump(state);
            save(state);
        }
    }

    void interrupt(String lang) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            if (!working(state)) return;
            state.phase = "paused";
            state.error = "offline";
            bump(state);
            save(state);
        }
    }

    void failJob(String lang, String error) throws IOException {
        synchronized (LOCK) {
            Lang state = load(lang);
            if (!state.consent || state.phase.equals("idle")) return;
            if (!error.equals("damaged") && !error.equals("unavailable") && !error.equals("space")) return;
            state.phase = "failed";
            state.error = error;
            if (state.part == null) state.part = state.lessonsVerified ? "sentences" : "lessons";
            bump(state);
            save(state);
        }
    }

    private static boolean working(Lang state) {
        return state.consent && (state.phase.equals("fetching") || state.phase.equals("checking"));
    }

    private String start(Lang state) throws IOException {
        cleanHalfDone(state.lang);
        if (state.consent && state.target.equals(state.consentTarget)
                && (working(state) || state.phase.equals("paused") || state.phase.equals("failed")
                || (state.phase.equals("idle") && state.ready.equals("both")))) {
            return ok(state);
        }
        state.consent = true;
        state.consentTarget = state.target;
        reuse(state, true);
        refreshReady(state);
        remember(state, catalog.offer(state.lang));
        beginTransfer(state);
        bump(state);
        save(state);
        return ok(state);
    }

    private String retry(Lang state) throws IOException {
        cleanHalfDone(state.lang);
        if (!state.consent || !state.target.equals(state.consentTarget)) return fail("invalid");
        if (!state.phase.equals("paused") && !state.phase.equals("failed")) return fail("invalid");
        reuse(state, true);
        refreshReady(state);
        remember(state, catalog.offer(state.lang));
        beginTransfer(state);
        bump(state);
        save(state);
        return ok(state);
    }

    private void beginTransfer(Lang state) {
        recount(state);
        if (state.lessonsVerified && state.sentencesVerified) {
            state.phase = "idle";
            state.part = null;
            state.error = null;
            state.total = keptTotal(state);
            return;
        }
        state.part = state.lessonsVerified ? "sentences" : "lessons";
        if (!link.online()) {
            state.phase = "paused";
            state.error = "offline";
        } else if (state.shortBytes > 0) {
            state.phase = "failed";
            state.error = "space";
        } else {
            state.phase = "fetching";
            state.error = null;
        }
        state.total = keptTotal(state);
    }

    private String remove(Lang state, List<String> keep) throws IOException {
        if (!acceptKeep(state, keep)) return fail("invalid");
        if (state.view != null) return fail("invalid");
        boolean already = !state.consent && state.activeId == null && state.phase.equals("idle")
                && state.ready.equals("none") && receivedOf(state) == 0 && state.keep.equals(keep);
        if (already) return ok(state);
        state.consent = false;
        state.consentTarget = null;
        state.activeId = null;
        state.activeThrough = null;
        state.phase = "idle";
        state.part = null;
        state.error = null;
        state.ready = "none";
        state.gotLessons = 0;
        state.gotSentences = 0;
        state.lessonsVerified = false;
        state.sentencesVerified = false;
        state.reusedLessons = false;
        state.reusedSentences = false;
        state.keep = new ArrayList<>(keep);
        prune(state);
        applyRetained(state);
        state.total = fullTotal(state);
        bump(state);
        maybeHalt("before-remove-save");
        save(state);
        maybeHalt("after-remove-save");
        dropPartials(state.lang);
        return ok(state);
    }

    private void dropPartials(String lang) {
        CourseContract.Record offer = catalog.offer(lang);
        if (offer == null) return;
        try {
            Files.deleteIfExists(directory.resolve("parts").resolve(offer.lessons.sha256));
            Files.deleteIfExists(directory.resolve("parts").resolve(offer.sentences.sha256));
        } catch (IOException ignored) {}
    }

    private String activate(Lang state, List<String> keep, String through) throws IOException {
        if (!acceptKeep(state, keep)) return fail("invalid");
        if (state.view != null) return fail("invalid");
        if (!state.consent || !state.target.equals(state.consentTarget)) return fail("invalid");
        if (through.equals("lessons") && !state.ready.equals("lessons") && !state.ready.equals("both")) return fail("invalid");
        if (through.equals("both") && !state.ready.equals("both")) return fail("invalid");
        if (state.activeId != null && state.activeId.equals(state.target) && "both".equals(state.activeThrough) && through.equals("lessons")) {
            return fail("invalid");
        }
        if (state.activeId != null && !state.activeId.equals(state.target) && !through.equals("both")) return fail("invalid");
        if (state.activeId != null && !state.activeId.equals(state.target) && !state.ready.equals("both")) return fail("invalid");
        boolean same = state.target.equals(state.activeId) && through.equals(state.activeThrough) && state.keep.equals(keep);
        if (same) return ok(state);
        state.activeId = state.target;
        state.activeThrough = through;
        remember(state, catalog.offer(state.lang));
        state.keep = new ArrayList<>(keep);
        prune(state);
        applyRetained(state);
        bump(state);
        save(state);
        return ok(state);
    }

    private String view(Lang state, List<String> keep, String id) throws IOException {
        if (!acceptKeep(state, keep)) return fail("invalid");
        if (id != null && !keep.contains(id)) return fail("invalid");
        if (id != null && !known(state, id)) return fail("invalid");
        boolean same = ((id == null && state.view == null) || (id != null && id.equals(state.view))) && state.keep.equals(keep);
        if (same) return ok(state);
        state.keep = new ArrayList<>(keep);
        state.view = id;
        prune(state);
        applyRetained(state);
        bump(state);
        save(state);
        return ok(state);
    }

    private boolean known(Lang state, String id) {
        if (id.equals(state.activeId) || state.keep.contains(id)) return true;
        for (Held held : state.retained) if (held.id.equals(id)) return true;
        return state.held.containsKey(id);
    }

    private boolean acceptKeep(Lang state, List<String> keep) {
        for (String id : keep) {
            Held held = state.held.get(id);
            boolean active = id.equals(state.activeId);
            boolean retained = false;
            for (Held item : state.retained) if (item.id.equals(id)) retained = true;
            if (!active && !retained) return false;
            if (held != null && !held.lang.equals(state.lang)) return false;
            CourseContract.Record record = catalog.records.get(id);
            if (record != null && !record.lang.equals(state.lang)) return false;
        }
        return true;
    }

    private void applyRetained(Lang state) {
        state.retained.clear();
        for (String id : state.keep) {
            Held held = state.held.get(id);
            if (held != null) state.retained.add(held);
        }
    }

    private void prune(Lang state) {
        state.held.keySet().removeIf(id -> {
            if (id.equals(state.activeId) || state.keep.contains(id)) return false;
            return !(state.consent && id.equals(state.consentTarget));
        });
    }

    private void reuse(Lang state, boolean retainedToo) {
        CourseContract.Record offer = catalog.offer(state.lang);
        boolean priorLessons = state.reusedLessons;
        boolean priorSentences = state.reusedSentences;
        state.lessonsVerified = false;
        state.sentencesVerified = false;
        state.reusedLessons = false;
        state.reusedSentences = false;
        for (Held held : state.held.values()) {
            if (!retainedToo && !held.id.equals(state.activeId)) continue;
            if (held.lessons && held.lessonSha.equals(offer.lessons.sha256) && held.version.equals(offer.version)) {
                state.lessonsVerified = true;
                if (!held.id.equals(state.target)) state.reusedLessons = true;
            }
            if (held.sentences && held.sentenceSha.equals(offer.sentences.sha256) && held.sentenceVersion.equals(offer.sentenceVersion)) {
                state.sentencesVerified = true;
                if (!held.id.equals(state.target)) state.reusedSentences = true;
            }
        }
        if (priorLessons) state.reusedLessons = true;
        if (priorSentences) state.reusedSentences = true;
        if (state.reusedLessons) state.lessonsVerified = true;
        if (state.reusedSentences) state.sentencesVerified = true;
        if (state.lessonsVerified) state.gotLessons = offer.lessons.bytes;
        if (state.sentencesVerified) state.gotSentences = offer.sentences.bytes;
        if (!state.lessonsVerified) state.gotLessons = Math.min(state.gotLessons, offer.lessons.bytes);
        if (!state.sentencesVerified) state.gotSentences = Math.min(state.gotSentences, offer.sentences.bytes);
    }

    private void remember(Lang state, CourseContract.Record offer) {
        if (!state.lessonsVerified && !state.sentencesVerified) return;
        Held held = state.held.get(state.target);
        if (held == null) held = new Held(state.target, state.lang);
        held.through = state.sentencesVerified && state.lessonsVerified ? "both" : "lessons";
        held.lessons = state.lessonsVerified;
        held.sentences = state.sentencesVerified;
        held.version = offer.version;
        held.sentenceVersion = offer.sentenceVersion;
        held.lessonSha = offer.lessons.sha256;
        held.sentenceSha = offer.sentences.sha256;
        state.held.put(state.target, held);
    }

    private void refreshReady(Lang state) {
        if (state.lessonsVerified && state.sentencesVerified) state.ready = "both";
        else if (state.lessonsVerified) state.ready = "lessons";
        else state.ready = "none";
    }

    private long receivedOf(Lang state) {
        CourseContract.Record offer = catalog.offer(state.lang);
        long received = 0;
        if (!state.reusedLessons) received += state.gotLessons;
        if (!state.reusedSentences) received += state.gotSentences;
        return received;
    }

    private long fullTotal(Lang state) {
        CourseContract.Record offer = catalog.offer(state.lang);
        return offer.lessons.bytes + offer.sentences.bytes;
    }

    private long keptTotal(Lang state) {
        CourseContract.Record offer = catalog.offer(state.lang);
        long total = 0;
        if (!state.reusedLessons) total += offer.lessons.bytes;
        if (!state.reusedSentences) total += offer.sentences.bytes;
        return total;
    }

    private boolean reusedLessons(Lang state, CourseContract.Record offer) {
        return state.lessonsVerified && state.gotLessons == offer.lessons.bytes && fromHeld(state, offer, "lessons");
    }

    private boolean reusedSentences(Lang state, CourseContract.Record offer) {
        return state.sentencesVerified && fromHeld(state, offer, "sentences");
    }

    private boolean fromHeld(Lang state, CourseContract.Record offer, String part) {
        for (Held held : state.held.values()) {
            if (held.id.equals(state.target)) continue;
            if (part.equals("lessons") && held.lessons && held.lessonSha.equals(offer.lessons.sha256) && held.version.equals(offer.version)) return true;
            if (part.equals("sentences") && held.sentences && held.sentenceSha.equals(offer.sentences.sha256) && held.sentenceVersion.equals(offer.sentenceVersion)) return true;
        }
        return false;
    }

    private long needOf(Lang state) {
        CourseContract.Record offer = catalog.offer(state.lang);
        long need = 0;
        if (!state.lessonsVerified) {
            need += Math.max(0, offer.lessons.bytes - state.gotLessons) + offer.lessons.expanded + 8192L * offer.lessons.files;
        }
        if (!state.sentencesVerified) {
            need += Math.max(0, offer.sentences.bytes - state.gotSentences) + offer.sentences.expanded + 8192L * offer.sentences.files;
        }
        if (need > 0) need += HEADROOM;
        return need;
    }

    private void recount(Lang state) {
        if (state.total == 0 && !(state.lessonsVerified && state.sentencesVerified)) state.total = fullTotal(state);
        state.need = state.ready.equals("both") && state.phase.equals("idle") && !state.consent ? 0 : needOf(state);
        if (state.lessonsVerified && state.sentencesVerified) state.need = 0;
        long reserved = otherReservations(state.lang);
        long usable = Math.max(0, space.usableFreeBytes() - reserved);
        state.shortBytes = Math.max(0, state.need - usable);
    }

    private long otherReservations(String lang) {
        long reserved = 0;
        for (String other : catalog.order) {
            if (other.equals(lang)) continue;
            try {
                Lang state = load(other);
                if (state.consent && (state.phase.equals("fetching") || state.phase.equals("checking") || state.phase.equals("paused"))) {
                    reserved += needOf(state);
                }
            } catch (IOException ignored) {
                // A missing sibling language reserves nothing.
            }
        }
        return reserved;
    }

    private void recover() throws IOException {
        java.util.Set<String> named = new java.util.HashSet<>();
        boolean sure = savedRoots(named);
        for (String lang : catalog.order) {
            deleteTree(directory.resolve("staging-" + lang + "-lessons"));
            deleteTree(directory.resolve("staging-" + lang + "-sentences"));
        }
        Files.deleteIfExists(directory.resolve("journal.tmp"));
        if (sure) removeUnnamedRoots(named);
        for (String lang : catalog.order) {
            Path file = directory.resolve(lang + ".json");
            boolean existed = Files.isRegularFile(file);
            Lang state;
            try {
                state = load(lang);
            } catch (IOException error) {
                continue;
            }
            boolean changed = false;
            if (state.view != null) {
                state.view = null;
                changed = true;
            }
            if (state.phase.equals("fetching") || state.phase.equals("checking")) {
                state.phase = "paused";
                state.error = "offline";
                changed = true;
            }
            if (!state.consent) dropPartials(lang);
            else if (syncPartial(state)) changed = true;
            if (changed) bump(state);
            if (existed || changed) save(state);
        }
    }

    private boolean syncPartial(Lang state) {
        CourseContract.Record offer = catalog.offer(state.lang);
        if (offer == null || state.part == null) return false;
        CourseContract.Part spec = state.part.equals("sentences") ? offer.sentences : offer.lessons;
        Path packed = directory.resolve("parts").resolve(spec.sha256);
        long size = 0;
        try {
            if (Files.isRegularFile(packed)) size = Math.min(Files.size(packed), spec.bytes);
        } catch (IOException ignored) {
            return false;
        }
        if (state.part.equals("lessons") && state.gotLessons != size) {
            state.gotLessons = size;
            return true;
        }
        if (state.part.equals("sentences") && state.gotSentences != size) {
            state.gotSentences = size;
            return true;
        }
        return false;
    }

    private void cleanHalfDone(String lang) throws IOException {
        deleteTree(directory.resolve("staging-" + lang + "-lessons"));
        deleteTree(directory.resolve("staging-" + lang + "-sentences"));
        java.util.Set<String> named = new java.util.HashSet<>();
        if (savedRoots(named)) removeUnnamedRoots(named);
    }

    private boolean savedRoots(java.util.Set<String> named) {
        boolean sure = true;
        for (String lang : new String[] {"fi", "sv"}) {
            Path file = directory.resolve(lang + ".json");
            if (!Files.exists(file)) continue;
            try {
                if (!Files.isRegularFile(file)) throw new IOException("state");
                readHeldDigests(file, named);
            } catch (IOException error) {
                sure = false;
            }
        }
        try {
            Path journal = directory.resolve("journal");
            if (Files.exists(journal)) readUtf8(journal);
        } catch (IOException error) {
            sure = false;
        }
        return sure;
    }

    private void readHeldDigests(Path file, java.util.Set<String> named) throws IOException {
        try {
            Object parsed = CourseContract.Json.parse(readUtf8(file));
            @SuppressWarnings("unchecked")
            Map<String, Object> raw = (Map<String, Object>) parsed;
            Object heldRaw = raw.get("held");
            if (heldRaw == null) return;
            @SuppressWarnings("unchecked")
            List<Object> held = (List<Object>) heldRaw;
            for (Object item : held) {
                @SuppressWarnings("unchecked")
                Map<String, Object> row = (Map<String, Object>) item;
                String lesson = (String) row.get("lessonSha");
                String sentence = (String) row.get("sentenceSha");
                if (lesson != null && !lesson.isEmpty()) named.add(lesson);
                if (sentence != null && !sentence.isEmpty()) named.add(sentence);
            }
        } catch (CourseContract.Fault | RuntimeException error) {
            throw new IOException("state");
        }
    }

    private void removeUnnamedRoots(java.util.Set<String> named) throws IOException {
        Path roots = directory.resolve("roots");
        if (!Files.isDirectory(roots)) return;
        try (var list = Files.list(roots)) {
            for (Path root : (Iterable<Path>) list::iterator) {
                if (!named.contains(root.getFileName().toString())) deleteTree(root);
            }
        }
    }

    private boolean referenced(String sha) {
        if (catalog == null) return false;
        java.util.Set<String> named = new java.util.HashSet<>();
        boolean sure = savedRoots(named);
        return named.contains(sha) || !sure;
    }

    private void bump(Lang state) {
        state.revision += 1;
    }

    private String ok(Lang state) throws IOException {
        recount(state);
        return "{\"ok\":true,\"state\":" + render(state) + "}";
    }

    private static String fail(String error) {
        return "{\"ok\":false,\"error\":\"" + error + "\"}";
    }

    private String render(Lang state) {
        StringBuilder out = new StringBuilder();
        out.append("{\"lang\":\"").append(state.lang).append("\"");
        out.append(",\"list\":\"").append(catalog.digest).append("\"");
        out.append(",\"target\":\"").append(state.target).append("\"");
        out.append(",\"revision\":").append(state.revision);
        out.append(",\"active\":").append(activeJson(state.activeId, state.activeThrough));
        out.append(",\"retained\":[");
        List<Held> retained = new ArrayList<>(state.retained);
        retained.sort((a, b) -> a.id.compareTo(b.id));
        for (int i = 0; i < retained.size(); i++) {
            if (i > 0) out.append(',');
            out.append(activeJson(retained.get(i).id, retained.get(i).through));
        }
        out.append(']');
        out.append(",\"view\":").append(state.view == null ? "null" : "\"" + state.view + "\"");
        out.append(",\"ready\":\"").append(state.ready).append("\"");
        out.append(",\"phase\":\"").append(state.phase).append("\"");
        out.append(",\"part\":").append(state.part == null ? "null" : "\"" + state.part + "\"");
        out.append(",\"received\":").append(receivedOf(state));
        out.append(",\"total\":").append(state.total);
        out.append(",\"need\":").append(state.need);
        out.append(",\"short\":").append(state.shortBytes);
        out.append(",\"error\":").append(state.error == null ? "null" : "\"" + state.error + "\"");
        out.append('}');
        return out.toString();
    }

    private static String activeJson(String id, String through) {
        if (id == null) return "null";
        return "{\"id\":\"" + id + "\",\"through\":\"" + through + "\"}";
    }

    private Lang load(String lang) throws IOException {
        Path file = directory.resolve(lang + ".json");
        CourseContract.Record offer = catalog.offer(lang);
        Lang state = new Lang(lang, offer.id);
        state.total = fullTotal(state);
        if (!Files.isRegularFile(file)) return state;
        try {
            Object parsed = CourseContract.Json.parse(readUtf8(file));
            @SuppressWarnings("unchecked")
            Map<String, Object> raw = (Map<String, Object>) parsed;
            state.revision = (Long) raw.get("revision");
            state.consent = Boolean.TRUE.equals(raw.get("consent"));
            state.consentTarget = (String) raw.get("consentTarget");
            state.activeId = (String) raw.get("activeId");
            state.activeThrough = (String) raw.get("activeThrough");
            state.view = (String) raw.get("view");
            state.ready = (String) raw.get("ready");
            state.phase = (String) raw.get("phase");
            state.part = (String) raw.get("part");
            state.gotLessons = raw.get("gotLessons") instanceof Long ? (Long) raw.get("gotLessons") : 0;
            state.gotSentences = raw.get("gotSentences") instanceof Long ? (Long) raw.get("gotSentences") : 0;
            state.total = raw.get("total") instanceof Long ? (Long) raw.get("total") : fullTotal(state);
            state.error = (String) raw.get("error");
        state.lessonsVerified = Boolean.TRUE.equals(raw.get("lessonsVerified"));
        state.sentencesVerified = Boolean.TRUE.equals(raw.get("sentencesVerified"));
        state.reusedLessons = Boolean.TRUE.equals(raw.get("reusedLessons"));
        state.reusedSentences = Boolean.TRUE.equals(raw.get("reusedSentences"));
            state.target = offer.id;
            readHeld(state, raw);
            readKeep(state, raw);
            if (raw.get("offer") instanceof String && !state.target.equals(raw.get("offer"))) {
                state.consent = false;
                state.consentTarget = null;
                state.reusedLessons = false;
                state.reusedSentences = false;
                state.gotLessons = 0;
                state.gotSentences = 0;
                state.phase = "idle";
                state.part = null;
                state.error = null;
                reuse(state, false);
                refreshReady(state);
                remember(state, offer);
                state.total = keptTotal(state);
                prune(state);
                bump(state);
                save(state);
            }
            applyRetained(state);
            return state;
        } catch (CourseContract.Fault fault) {
            throw new IOException("state");
        }
    }

    private void readHeld(Lang state, Map<String, Object> raw) {
        @SuppressWarnings("unchecked")
        List<Object> held = (List<Object>) raw.get("held");
        if (held == null) return;
        for (Object item : held) {
            @SuppressWarnings("unchecked")
            Map<String, Object> row = (Map<String, Object>) item;
            Held entry = new Held((String) row.get("id"), (String) row.get("lang"));
            entry.through = (String) row.get("through");
            entry.lessons = Boolean.TRUE.equals(row.get("lessons"));
            entry.sentences = Boolean.TRUE.equals(row.get("sentences"));
            entry.version = (String) row.get("version");
            entry.sentenceVersion = (String) row.get("sentenceVersion");
            entry.lessonSha = (String) row.get("lessonSha");
            entry.sentenceSha = (String) row.get("sentenceSha");
            state.held.put(entry.id, entry);
        }
    }

    private void readKeep(Lang state, Map<String, Object> raw) {
        @SuppressWarnings("unchecked")
        List<Object> keep = (List<Object>) raw.get("keep");
        if (keep == null) return;
        for (Object item : keep) state.keep.add((String) item);
    }

    private void save(Lang state) throws IOException {
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("revision", state.revision);
        raw.put("offer", state.target);
        raw.put("consent", state.consent);
        raw.put("consentTarget", state.consentTarget);
        raw.put("activeId", state.activeId);
        raw.put("activeThrough", state.activeThrough);
        raw.put("view", state.view);
        raw.put("ready", state.ready);
        raw.put("phase", state.phase);
        raw.put("part", state.part);
        raw.put("gotLessons", state.gotLessons);
        raw.put("gotSentences", state.gotSentences);
        raw.put("total", state.total);
        raw.put("error", state.error);
        raw.put("lessonsVerified", state.lessonsVerified);
        raw.put("sentencesVerified", state.sentencesVerified);
        raw.put("reusedLessons", state.reusedLessons);
        raw.put("reusedSentences", state.reusedSentences);
        List<Object> held = new ArrayList<>();
        for (Held item : state.held.values()) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", item.id);
            row.put("lang", item.lang);
            row.put("through", item.through);
            row.put("lessons", item.lessons);
            row.put("sentences", item.sentences);
            row.put("version", item.version);
            row.put("sentenceVersion", item.sentenceVersion);
            row.put("lessonSha", item.lessonSha);
            row.put("sentenceSha", item.sentenceSha);
            held.add(row);
        }
        raw.put("held", held);
        raw.put("keep", new ArrayList<Object>(state.keep));
        Path file = directory.resolve(state.lang + ".json");
        Path tmp = directory.resolve(state.lang + ".json.tmp");
        writeUtf8(tmp, CourseContract.Json.canonical(raw));
        syncFile(tmp);
        maybeHalt("before-state-rename");
        Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        syncDir(directory);
        maybeHalt("after-state-rename");
    }

    private static final class Held {
        final String id;
        final String lang;
        String through = "lessons";
        boolean lessons;
        boolean sentences;
        String version = "";
        String sentenceVersion = "";
        String lessonSha = "";
        String sentenceSha = "";
        Held(String id, String lang) {
            this.id = id;
            this.lang = lang;
        }
    }

    private static final class Lang {
        final String lang;
        String target;
        long revision;
        boolean consent;
        String consentTarget;
        String activeId;
        String activeThrough;
        String view;
        String ready = "none";
        String phase = "idle";
        String part;
        long gotLessons;
        long gotSentences;
        long total;
        long need;
        long shortBytes;
        String error;
        boolean lessonsVerified;
        boolean sentencesVerified;
        boolean reusedLessons;
        boolean reusedSentences;
        final Map<String, Held> held = new LinkedHashMap<>();
        final List<Held> retained = new ArrayList<>();
        List<String> keep = new ArrayList<>();

        Lang(String lang, String target) {
            this.lang = lang;
            this.target = target;
        }

        long received() {
            long received = 0;
            if (gotLessons > 0) received += gotLessons;
            if (gotSentences > 0) received += gotSentences;
            return received;
        }
    }
}
