package com.omalang.app;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.CRC32;
import java.util.zip.Deflater;

/** Invented archive checks for the course reader. */
public final class InstallProbe {
    private static final Path WORK = Path.of(System.getProperty("install.work", "/tmp/install-work"));
    private static final String FIXTURE =
        "H4sIAAAAAAAC/+3TsQ2DMBCFYdeZggmCMQ7MA4hIQcIgcAqE2IZNWCxW0lg0NIAS5f+aO7nwXXEvzw91rfrGSCfRWsiPdXVir3fvqUrVTQRSnODZ26xz4/f+t2iMLY0N749wmduv4q85TheB/+WdaVm3dngHducZ2/lf9ZGSsf7x/AMAAAAAAAAAAAAAAAAneAERbtiFACgAAA==";

    public static void main(String[] args) throws Exception {
        Files.createDirectories(WORK);
        String which = args[0];
        switch (which) {
            case "fixture" -> fixture(false);
            case "fixture-short" -> fixture(true);
            case "decoded-hash" -> decodedHash();
            case "wrong-size" -> wrongSize();
            case "wrong-hash" -> wrongHash();
            case "gzip-magic" -> gzipByte(0, (byte) 0);
            case "gzip-method" -> gzipByte(2, (byte) 9);
            case "gzip-flags" -> gzipByte(3, (byte) 1);
            case "gzip-truncated" -> refuseBytes(Arrays.copyOf(sample(), sample().length - 12));
            case "gzip-crc" -> { byte[] raw = sample(); raw[raw.length - 8] ^= 1; refuseBytes(raw); }
            case "gzip-isize" -> { byte[] raw = sample(); raw[raw.length - 1] ^= 1; refuseBytes(raw); }
            case "gzip-second" -> refuseBytes(concat(sample(), sample()));
            case "gzip-trailing" -> refuseBytes(concat(sample(), new byte[] { 0 }));
            case "header-magic" -> refuseTar(edit(tar("a.json", "x"), h -> h[257] = 'U'));
            case "header-mode" -> refuseTar(edit(tar("a.json", "x"), h -> h[103] = '5'));
            case "header-device" -> refuseTar(edit(tar("a.json", "x"), h -> h[329] = '0'));
            case "header-type-nul" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = 0));
            case "header-link" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = '1'));
            case "header-symlink" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = '2'));
            case "header-folder" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = '5'));
            case "header-x" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = 'x'));
            case "header-g" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = 'g'));
            case "header-L" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = 'L'));
            case "header-K" -> refuseTar(edit(tar("a.json", "x"), h -> h[156] = 'K'));
            case "header-checksum" -> refuseTar(edit(tar("a.json", "x"), h -> { h[148] = '7'; h[149] = '7'; }));
            case "size-base256" -> refuseTar(edit(tar("a.json", "x"), h -> h[124] = (byte) 0x80));
            case "size-terminator" -> refuseTar(edit(tar("a.json", "x"), h -> h[135] = '0'));
            case "size-octal" -> refuseTar(edit(tar("a.json", "x"), h -> h[124] = '8'));
            case "size-limit" -> refuseTar(edit(tar("a.json", "x"), h -> System.arraycopy("00400000001".getBytes(StandardCharsets.US_ASCII), 0, h, 124, 11)));
            case "size-short" -> refuseTar(Arrays.copyOf(tar("a.json", "hello"), 512));
            case "split" -> {
                refuse(() -> CourseUnpack.split("a".repeat(101)));
                refuse(() -> CourseUnpack.split("a".repeat(257)));
            }
            case "name-prefix" -> refuseTar(edit(tar("dir/a.json", "x"), h -> {
                Arrays.fill(h, 0, 100, (byte) 0);
                Arrays.fill(h, 345, 500, (byte) 0);
                System.arraycopy("a.json".getBytes(StandardCharsets.UTF_8), 0, h, 0, 6);
                System.arraycopy("dir".getBytes(StandardCharsets.UTF_8), 0, h, 345, 3);
            }));
            case "name-later" -> {
                String path = "a".repeat(40) + "/" + "c".repeat(40) + "/" + "d".repeat(40);
                refuseTar(edit(tar(path, "x"), h -> {
                    Arrays.fill(h, 0, 100, (byte) 0);
                    Arrays.fill(h, 345, 500, (byte) 0);
                    System.arraycopy("d".repeat(40).getBytes(StandardCharsets.UTF_8), 0, h, 0, 40);
                    System.arraycopy(("a".repeat(40) + "/" + "c".repeat(40)).getBytes(StandardCharsets.UTF_8), 0, h, 345, 81);
                }));
            }
            case "name-fill" -> refuseTar(edit(tar("a.json", "x"), h -> h[20] = 'z'));
            case "name-utf8" -> refuseTar(edit(tar("a.json", "x"), h -> h[0] = (byte) 0xff));
            case "name-control" -> refuseTar(edit(tar("a.json", "x"), h -> h[1] = 1));
            case "name-dot" -> refuseTar(tar(".hidden", "x"));
            case "name-device" -> refuseTar(tar("CON.txt", "x"));
            case "path-duplicate" -> refuseTar(concat(tar("a.json", "x"), tar("a.json", "y")));
            case "path-case" -> refuseTar(concat(tar("A.json", "x"), tar("a.json", "y")));
            case "path-parent" -> refuseTar(concat(tar("dir", "x"), tar("dir/a.json", "y")));
            case "path-absolute" -> refuseTar(tar("/abs.json", "x"));
            case "path-dotdot" -> refuseTar(tar("../x", "x"));
            case "path-drive" -> refuseTar(tar("C:/x", "x"));
            case "path-case-parent-file-first" -> refuseTar(concat(tar("A", "x"), tar("a/b", "y")));
            case "path-case-parent-dir-first" -> refuseTar(concat(tar("a/b", "y"), tar("A", "x")));
            case "parent-link" -> parentLink();
            case "root-swap" -> rootSwap();
            case "staging-swap" -> stagingSwap();
            case "unreadable-state" -> unreadableState();
            case "swedish-only-offer" -> swedishOnlyOffer();
            case "replace-during-verify" -> replaceDuringVerify();
            case "huge-short" -> hugeShort();
            case "end-half-block" -> endHalfBlock();
            case "end-header-after-blocks" -> endHeaderAfterBlocks();
            case "end-one-byte" -> endOneByte();
            case "allow-lessons-js" -> allowRefuse("lessons");
            case "allow-sentences-js" -> allowRefuse("sentences");
            case "sums-blank" -> sumsBlank();
            case "sums-utf8-order" -> sumsUtf8Order();
            case "reuse-same-digest" -> reuseSameDigest();
            case "halt-reuse-before" -> haltReuse("before-rename");
            case "halt-reuse-after" -> haltReuse("after-rename");
            case "halt-recover-reuse-before" -> haltRecoverReuse("before");
            case "halt-recover-reuse-after" -> haltRecoverReuse("after");
            case "halt-journal-before" -> haltPoint("before-journal-rename", "journal-before");
            case "halt-journal-after" -> haltPoint("after-journal-rename", "journal-after");
            case "halt-state-before" -> haltPoint("before-state-rename", "state-before");
            case "halt-state-after" -> haltPoint("after-state-rename", "state-after");
            case "halt-recover-journal-before" -> haltRecoverPoint("journal-before");
            case "halt-recover-journal-after" -> haltRecoverPoint("journal-after");
            case "halt-recover-state-before" -> haltRecoverPoint("state-before");
            case "halt-recover-state-after" -> haltRecoverPoint("state-after");
            case "body-nul" -> refuseTar(tar("a.json", "a\0b"));
            case "body-utf8" -> refuseBytes(gzip(pad(tarRaw("a.json", new byte[] { (byte) 0xff }))));
            case "pad-nonzero" -> { byte[] raw = tar("a.json", "hi"); raw[514] = 1; refuseTar(raw); }
            case "end-missing" -> refuseBytes(gzip(Arrays.copyOf(pad(tar("a.json", "hi")), 1024)));
            case "end-partial" -> refuseBytes(gzip(Arrays.copyOf(pad(tar("a.json", "hi")), 10000)));
            case "end-dirty" -> { byte[] raw = pad(tar("a.json", "hi")); raw[raw.length - 1] = 1; refuseBytes(gzip(raw)); }
            case "end-extra" -> refuseBytes(gzip(concat(pad(tar("a.json", "hi")), new byte[512])));
            case "end-header" -> {
                byte[] raw = pad(tar("a.json", "hi"));
                System.arraycopy(CourseUnpack.headerBytes("b.json", 0), 0, raw, 1536, 512);
                refuseBytes(gzip(raw));
            }
            case "cap-packed" -> cap(true, false, false, false);
            case "cap-decoded" -> cap(false, true, false, false);
            case "cap-files" -> cap(false, false, true, false);
            case "cap-file" -> cap(false, false, false, true);
            case "sums-file" -> sums(false);
            case "sums-list" -> sums(true);
            case "store" -> store();
            case "halt-before" -> halt("before-rename");
            case "halt-after" -> halt("after-rename");
            case "halt-recover-before" -> haltRecover("before");
            case "halt-recover-after" -> haltRecover("after");
            default -> throw new AssertionError(which);
        }
        System.out.println("ok " + which);
    }

    private static void fixture(boolean shortChunks) throws Exception {
        byte[] packed = Base64.getDecoder().decode(FIXTURE);
        check(packed.length == 154, "packed length");
        check(CourseUnpack.sha256(packed).equals("0e6d2cb06a6c08e07165c784c073388a79816157f874e3e389ce204ae450d267"), "packed hash");
        Path file = write(packed);
        Path stage = WORK.resolve(shortChunks ? "fixture-short" : "fixture");
        CourseUnpack.deleteTree(stage);
        var members = CourseUnpack.verify(file, 154, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard(), shortChunks ? 1 : 4096);
        check(members.size() == 2, "members");
        String first = "content/fi/\u00e4" + "p".repeat(142) + "/" + "b".repeat(95) + ".json";
        check(members.get(0).path.equals(first) && members.get(0).size == 3, "first");
        check(members.get(1).path.equals("content/fi/empty.json") && members.get(1).size == 0, "second");
        check(Files.isRegularFile(stage.resolve("root").resolve(first)), "extracted");
        byte[] decoded = gunzip(packed);
        check(new String(decoded, 148, 6, StandardCharsets.US_ASCII).equals("072725"), "first header sum");
        check(new String(decoded, 1024 + 148, 6, StandardCharsets.US_ASCII).equals("012034"), "second header sum");
    }

    private static void decodedHash() throws Exception {
        byte[] packed = Base64.getDecoder().decode(FIXTURE);
        Path file = write(packed);
        Path stage = fresh("decoded-hash");
        var members = CourseUnpack.verify(file, 154, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard(), 1);
        check(members.size() == 2, "members");
        check(CourseUnpack.lastDecodedBytes == 10240, "decoded length");
        check(CourseUnpack.lastDecodedSha256.equals("234800cdf1165fa3bf68b4666aea16139cd57c82145cbd7571d6b2a96ffa622c"), "decoded hash");
        byte[] decoded = gunzip(packed);
        check(new String(decoded, 148, 6, StandardCharsets.US_ASCII).equals("072725"), "first checksum");
        check(new String(decoded, 1024 + 148, 6, StandardCharsets.US_ASCII).equals("012034"), "second checksum");
    }

    private static void wrongSize() throws Exception {
        byte[] packed = sample();
        Path file = write(packed);
        Path stage = WORK.resolve("wrong-size");
        CourseUnpack.deleteTree(stage);
        Set<String> before = listing(stage);
        CourseUnpack.decoderEntered = false;
        refuse(() -> CourseUnpack.verify(file, packed.length + 1, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard()));
        check(!CourseUnpack.decoderEntered, "decoded");
        check(!Files.exists(stage.resolve("root")), "no root");
        checkOutside(stage, before);
    }

    private static void wrongHash() throws Exception {
        byte[] packed = sample();
        Path file = write(packed);
        Path stage = WORK.resolve("wrong-hash");
        CourseUnpack.deleteTree(stage);
        Set<String> beforeHash = listing(stage);
        CourseUnpack.decoderEntered = false;
        refuse(() -> CourseUnpack.verify(file, packed.length, "0".repeat(64), stage, CourseUnpack.Limits.standard()));
        check(!CourseUnpack.decoderEntered, "decoded");
        check(!Files.exists(stage.resolve("root")), "no root");
        checkOutside(stage, beforeHash);
    }

    private static void gzipByte(int at, byte value) throws Exception {
        byte[] raw = sample();
        raw[at] = value;
        refuseBytes(raw);
    }

    private static void cap(boolean packedCap, boolean decodedCap, boolean fileCap, boolean bytesCap) throws Exception {
        byte[] packed = sample();
        Path file = write(packed);
        var members = CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), fresh("cap-measure"), CourseUnpack.Limits.standard());
        long decoded = CourseUnpack.lastDecodedBytes;
        int files = members.size();
        long fileBytes = 0;
        for (var member : members) fileBytes = Math.max(fileBytes, member.size);
        CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), fresh("cap-ok"),
                new CourseUnpack.Limits(packed.length, decoded, files, fileBytes));
        CourseUnpack.Limits limits = new CourseUnpack.Limits(
            packedCap ? packed.length - 1 : packed.length,
            decodedCap ? decoded - 1 : decoded,
            fileCap ? files - 1 : files,
            bytesCap ? fileBytes - 1 : fileBytes
        );
        Path stage = fresh("cap-bad");
        refuse(() -> CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), stage, limits));
        check(!Files.exists(stage.resolve("root")), "cap left root");
    }

    private static void sums(boolean changeList) throws Exception {
        Built part = lessons("fi");
        Map<String, byte[]> files = new LinkedHashMap<>(part.files);
        files.put("LICENCES.md", "changed licence\n".getBytes(StandardCharsets.UTF_8));
        if (changeList) files.put("SHA256SUMS", sumsOf(without(files)));
        Built changed = packFiles(files);
        installMustRefuse(changed, changeList ? part.sums : changed.sums);
    }

    private static void installMustRefuse(Built packed, String pinnedSums) throws Exception {
        Built lessons = packed.withSums(pinnedSums);
        Built sentences = sentences("fi");
        Built svL = lessons("sv");
        Built svS = sentences("sv");
        String context = CourseUnpack.sha256("{\"ok\":true}\n".getBytes(StandardCharsets.UTF_8));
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
        Path dir = freshDir("sums-store-" + pinnedSums.substring(0, 6));
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        call(store, start(id, 0));
        String result = store.install("fi", "lessons", write(packed.packed), CourseUnpack.Limits.standard());
        check(result.contains("damaged"), "sums install");
        check(!Files.exists(dir.resolve("roots").resolve(packed.sha)), "sums published");
    }

    private static void checkSums(Path root, Built pinned) throws Exception {
        if (!CourseUnpack.sha256(root.resolve("SHA256SUMS")).equals(pinned.sums)) throw new CourseUnpack.Fault("sums");
        String text = Files.readString(root.resolve("SHA256SUMS"));
        for (String row : text.split("\n")) {
            if (row.isEmpty()) continue;
            String path = row.substring(66);
            if (!CourseUnpack.sha256(root.resolve(path)).equals(row.substring(0, 64))) throw new CourseUnpack.Fault("sums");
        }
    }

    private static void store() throws Exception {
        Built lessons = lessons("fi");
        Built sentences = sentences("fi");
        Built svL = lessons("sv");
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
        String pin = CourseUnpack.sha256(listBytes);
        long[] free = { 1L << 40 };

        Path dir = freshDir("store");
        CourseStore store = new CourseStore(dir, listBytes, pin, true, () -> free[0]);
        call(store, status());
        check(call(store, start(id, 0)).contains("\"ok\":true"), "start");
        Path lessonPack = write(lessons.packed);
        List<String> order = new ArrayList<>();
        CourseStore.events = order::add;
        check(store.install("fi", "lessons", lessonPack, CourseUnpack.Limits.standard()).equals("ok"), "install lessons");
        CourseStore.events = null;
        check(order.indexOf("sync") >= 0 && order.indexOf("publish") >= 0 && order.indexOf("sync") < order.indexOf("publish"), "sync then publish");
        String ready = call(store, status());
        check(ready.contains("\"ready\":\"lessons\""), "lessons ready");
        long revision = revision(ready);
        check(call(store, activate(id, revision, "lessons")).contains("\"ok\":true"), "activate lessons");
        Path activeRoot = dir.resolve("roots").resolve(lessons.sha);
        check(Files.readString(activeRoot.resolve("LICENCES.md")).equals("licence\n"), "active readable");

        free[0] = 0;
        store.install("fi", "sentences", write(sentences.packed), CourseUnpack.Limits.standard());
        String spaced = call(store, status());
        check(spaced.contains("\"error\":\"space\"") && spaced.contains("\"active\":{\"id\":\"" + id + "\""), "space keeps active");
        check(Files.isRegularFile(activeRoot.resolve("LICENCES.md")), "space readable");
        check(!Files.exists(dir.resolve("roots").resolve(sentences.sha)), "space wrote nothing");

        free[0] = 1L << 40;
        long rev = revision(call(store, status()));
        check(call(store, retry(id, rev)).contains("\"ok\":true"), "retry");
        byte[] broken = sentences.packed.clone();
        broken[broken.length - 1] ^= 1;
        store.install("fi", "sentences", write(broken), CourseUnpack.Limits.standard());
        String damaged = call(store, status());
        check(damaged.contains("\"error\":\"damaged\""), "damaged");
        check(Files.readString(activeRoot.resolve("LICENCES.md")).equals("licence\n"), "damaged readable");

        Map<String, byte[]> changedFiles = new LinkedHashMap<>(sentences.files);
        changedFiles.put("content/fi/sentences/a.json", "{\"n\":1}\n".getBytes(StandardCharsets.UTF_8));
        changedFiles.put("SHA256SUMS", sumsOf(without(changedFiles)));
        Built changed = packFiles(changedFiles);
        rev = revision(call(store, status()));
        call(store, retry(id, rev));
        store.install("fi", "sentences", write(changed.packed), CourseUnpack.Limits.standard());
        check(call(store, status()).contains("\"error\":\"damaged\""), "fresh sums refused");
        check(Files.isRegularFile(activeRoot.resolve("LICENCES.md")), "fresh sums readable");

        Path staging = dir.resolve("staging-fi-sentences");
        Files.createDirectories(staging.resolve("root"));
        Files.writeString(staging.resolve("root").resolve("half.txt"), "half");
        CourseStore reopened = new CourseStore(dir, listBytes, pin, true, () -> free[0]);
        check(call(reopened, status()).contains("\"active\":{\"id\":\"" + id + "\""), "before rename active");
        check(Files.isRegularFile(activeRoot.resolve("LICENCES.md")), "before rename readable");
        check(!Files.exists(staging), "before rename cleaned");

        Path stray = dir.resolve("roots").resolve("ab".repeat(32));
        Files.createDirectories(stray);
        Files.writeString(stray.resolve("half.txt"), "half");
        CourseStore again = new CourseStore(dir, listBytes, pin, true, () -> free[0]);
        check(call(again, status()).contains("\"active\":{\"id\":\"" + id + "\""), "after rename active");
        check(Files.readString(activeRoot.resolve("LICENCES.md")).equals("licence\n"), "after rename readable");
        rev = revision(call(again, status()));
        call(again, retry(id, rev));
        check(!Files.exists(stray), "after rename cleaned");
    }

    private static void halt(String point) throws Exception {
        Path dir = freshDir("halt-" + point);
        Prepared ready = prepareActive(dir);
        CourseStore.haltAt = point;
        ready.store.install("fi", "sentences", write(ready.sentences.packed), CourseUnpack.Limits.standard());
        throw new AssertionError("halt missed");
    }

    private static void haltRecover(String which) throws Exception {
        Path dir = WORK.resolve("halt-" + (which.equals("before") ? "before-rename" : "after-rename"));
        byte[] listBytes = Files.readAllBytes(dir.resolve("list.json"));
        String pin = CourseUnpack.sha256(listBytes);
        String id = Files.readString(dir.resolve("id.txt")).trim();
        String lessonSha = Files.readString(dir.resolve("lesson-sha.txt")).trim();
        CourseStore store = new CourseStore(dir, listBytes, pin, true, () -> 1L << 40);
        check(call(store, status()).contains("\"active\":{\"id\":\"" + id + "\""), "active");
        Path activeRoot = dir.resolve("roots").resolve(lessonSha);
        check(Files.readString(activeRoot.resolve("LICENCES.md")).equals("licence\n"), "readable");
        check(!Files.exists(dir.resolve("staging-fi-sentences")), "staging cleaned");
    }

    private static Prepared prepareActive(Path dir) throws Exception {
        Built lessons = lessons("fi");
        Built sentences = sentences("fi");
        Built svL = lessons("sv");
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
        Files.writeString(dir.resolve("id.txt"), id);
        Files.writeString(dir.resolve("lesson-sha.txt"), lessons.sha);
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        check(call(store, start(id, 0)).contains("\"ok\":true"), "start");
        check(store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard()).equals("ok"), "install lessons");
        long revision = revision(call(store, status()));
        check(call(store, activate(id, revision, "lessons")).contains("\"ok\":true"), "activate");
        return new Prepared(store, sentences);
    }

    private record Prepared(CourseStore store, Built sentences) {}

    private static String status() { return "{\"v\":1,\"op\":\"status\",\"lang\":\"fi\"}"; }
    private static String start(String id, long rev) { return "{\"v\":1,\"op\":\"start\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + "}"; }
    private static String retry(String id, long rev) { return "{\"v\":1,\"op\":\"retry\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + "}"; }
    private static String activate(String id, long rev, String through) {
        return "{\"v\":1,\"op\":\"activate\",\"lang\":\"fi\",\"target\":\"" + id + "\",\"revision\":" + rev + ",\"keep\":[],\"through\":\"" + through + "\"}";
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

    private static Built lessons(String lang) {
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("LICENCES.md", "licence\n".getBytes(StandardCharsets.UTF_8));
        files.put("TATOEBA-" + lang + ".tsv", "credit\n".getBytes(StandardCharsets.UTF_8));
        files.put("content/" + lang + "/context.json", "{\"ok\":true}\n".getBytes(StandardCharsets.UTF_8));
        return packFiles(files);
    }

    private static Built sentences(String lang) {
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("LICENCES.md", "licence\n".getBytes(StandardCharsets.UTF_8));
        files.put("TATOEBA-" + lang + ".tsv", "credit\n".getBytes(StandardCharsets.UTF_8));
        files.put("content/" + lang + "/sentences/a.json", "{}\n".getBytes(StandardCharsets.UTF_8));
        return packFiles(files);
    }

    private static Built packFiles(Map<String, byte[]> input) {
        Map<String, byte[]> files = new LinkedHashMap<>(input);
        if (!files.containsKey("SHA256SUMS")) files.put("SHA256SUMS", sumsOf(files));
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
        return new Built(files, packed, CourseUnpack.sha256(packed), CourseUnpack.sha256(sums), expanded, files.size());
    }

    private static Map<String, byte[]> without(Map<String, byte[]> files) {
        Map<String, byte[]> copy = new LinkedHashMap<>(files);
        copy.remove("SHA256SUMS");
        return copy;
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
        return "{\"context\":\"" + context + "\",\"lang\":\"" + lang + "\",\"lessons\":" + part(lang + "-l", lessons)
            + ",\"sentenceVersion\":\"s1\",\"sentences\":" + part(lang + "-s", sentences)
            + ",\"starter\":null,\"version\":\"abcd1234\"}";
    }

    private static String part(String tag, Built built) {
        return "{\"asset\":\"" + tag + ".tar.gz\",\"bytes\":" + built.packed.length + ",\"expanded\":" + built.expanded
            + ",\"files\":" + built.count + ",\"sha256\":\"" + built.sha + "\",\"sums\":\"" + built.sums + "\",\"tag\":\"" + tag + "\"}";
    }

    private static byte[] sample() throws Exception {
        return gzip(pad(tar("a.json", "abcd")));
    }

    private static void parentLink() throws Exception {
        Path stage = fresh("parent-link");
        Path outside = WORK.resolve("outside-parent");
        CourseUnpack.deleteTree(outside);
        Files.createDirectories(outside);
        byte[] packed = gzip(pad(tar("content/fi/a.json", "x")));
        Path file = write(packed);
        Set<String> before = listing(stage);
        CourseUnpack.afterRootCreated = () -> {
            try {
                Files.createSymbolicLink(stage.resolve("root").resolve("content"), outside);
            } catch (Exception error) {
                throw new RuntimeException(error);
            }
        };
        try {
            refuse(() -> CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard()));
        } finally {
            CourseUnpack.afterRootCreated = null;
        }
        check(!Files.exists(outside.resolve("fi/a.json")), "followed");
        checkOutside(stage, before);
    }

    private static void rootSwap() throws Exception {
        Path stage = fresh("root-swap");
        Path sibling = WORK.resolve("sibling-root");
        CourseUnpack.deleteTree(sibling);
        Files.createDirectories(sibling);
        byte[] packed = gzip(pad(tar("a.json", "x")));
        Path file = write(packed);
        Set<String> before = listing(stage);
        CourseUnpack.afterRootCreated = () -> {
            try {
                Path root = stage.resolve("root");
                Files.delete(root);
                Files.createSymbolicLink(root, sibling);
            } catch (Exception error) {
                throw new RuntimeException(error);
            }
        };
        boolean refused = false;
        try {
            CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard());
        } catch (CourseUnpack.Fault expected) {
            refused = true;
        } finally {
            CourseUnpack.afterRootCreated = null;
        }
        checkOutside(stage, before);
        check(refused, "accepted");
        check(!Files.exists(sibling.resolve("a.json")), "sibling");
    }

    private static void stagingSwap() throws Exception {
        Path stage = fresh("staging-swap");
        Path sibling = WORK.resolve("sibling-stage");
        CourseUnpack.deleteTree(sibling);
        Files.createDirectories(sibling.resolve("root"));
        byte[] packed = gzip(pad(tar("a.json", "x")));
        Path file = write(packed);
        Set<String> siblingBefore = listingOf(sibling);
        CourseUnpack.afterRootCreated = () -> {
            try {
                Path held = WORK.resolve("staging-swap-held");
                CourseUnpack.deleteTree(held);
                Files.move(stage, held);
                Files.createSymbolicLink(stage, sibling);
            } catch (Exception error) {
                throw new RuntimeException(error);
            }
        };
        boolean refused = false;
        try {
            CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard());
        } catch (CourseUnpack.Fault expected) {
            refused = true;
        } finally {
            CourseUnpack.afterRootCreated = null;
        }
        check(refused, "accepted");
        check(listingOf(sibling).equals(siblingBefore), "sibling listing");
        check(!Files.exists(sibling.resolve("root").resolve("a.json")), "sibling");
    }

    private static void unreadableState() throws Exception {
        Built lessons = lessons("fi");
        Built sentences = sentences("fi");
        Built svL = lessons("sv");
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
        String list = "{\"offers\":{\"fi\":\"" + id + "\",\"sv\":\"" + svId + "\"},\"order\":[\"sv\",\"fi\"],\"records\":{" + records + "},\"v\":1}";
        byte[] listBytes = list.getBytes(StandardCharsets.UTF_8);
        String pin = CourseUnpack.sha256(listBytes);
        Path dir = freshDir("unreadable");
        CourseStore store = new CourseStore(dir, listBytes, pin, true, () -> 1L << 40);
        check(call(store, start(id, 0)).contains("\"ok\":true"), "start");
        check(store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard()).equals("ok"), "install");
        long revision = revision(call(store, status()));
        check(call(store, activate(id, revision, "lessons")).contains("\"ok\":true"), "activate");
        Files.deleteIfExists(dir.resolve("journal"));
        Path state = dir.resolve("fi.json");
        Files.setPosixFilePermissions(state, java.util.Set.of());
        try {
            CourseStore blocked = new CourseStore(dir, listBytes, pin, true, () -> 1L << 40);
            check(call(blocked, "{\"v\":1,\"op\":\"status\",\"lang\":\"sv\"}").contains("\"ok\":true"), "swedish opens");
        } finally {
            Files.setPosixFilePermissions(state, java.util.Set.of(
                java.nio.file.attribute.PosixFilePermission.OWNER_READ,
                java.nio.file.attribute.PosixFilePermission.OWNER_WRITE));
        }
        check(Files.isRegularFile(dir.resolve("roots").resolve(lessons.sha).resolve("LICENCES.md")), "root kept");
        CourseStore again = new CourseStore(dir, listBytes, pin, true, () -> 1L << 40);
        check(call(again, status()).contains("\"active\":{\"id\":\"" + id + "\""), "finnish active");
        check(Files.readString(dir.resolve("roots").resolve(lessons.sha).resolve("LICENCES.md")).equals("licence\n"), "finnish read");
    }

    private static void swedishOnlyOffer() throws Exception {
        Built lessons = lessons("fi");
        Built sentences = sentences("fi");
        Built svL = lessons("sv");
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
        String both = "{\"offers\":{\"fi\":\"" + id + "\",\"sv\":\"" + svId + "\"},\"order\":[\"fi\",\"sv\"],\"records\":{" + records + "},\"v\":1}";
        String swedish = "{\"offers\":{\"sv\":\"" + svId + "\"},\"order\":[\"sv\"],\"records\":{" + records + "},\"v\":1}";
        byte[] bothBytes = both.getBytes(StandardCharsets.UTF_8);
        byte[] swedishBytes = swedish.getBytes(StandardCharsets.UTF_8);
        String bothPin = CourseUnpack.sha256(bothBytes);
        String swedishPin = CourseUnpack.sha256(swedishBytes);
        keepThroughSwedishOnly(bothBytes, bothPin, swedishBytes, swedishPin, id, lessons, false);
        keepThroughSwedishOnly(bothBytes, bothPin, swedishBytes, swedishPin, id, lessons, true);
    }

    private static void keepThroughSwedishOnly(byte[] bothBytes, String bothPin, byte[] swedishBytes, String swedishPin, String id, Built lessons, boolean hide) throws Exception {
        Path dir = freshDir(hide ? "swedish-only-hidden" : "swedish-only");
        CourseStore store = new CourseStore(dir, bothBytes, bothPin, true, () -> 1L << 40);
        check(call(store, start(id, 0)).contains("\"ok\":true"), "start");
        check(store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard()).equals("ok"), "install");
        long revision = revision(call(store, status()));
        check(call(store, activate(id, revision, "lessons")).contains("\"ok\":true"), "activate");
        Path rootFile = dir.resolve("roots").resolve(lessons.sha).resolve("LICENCES.md");
        Path state = dir.resolve("fi.json");
        check(Files.isRegularFile(rootFile), "finnish root before");
        String saved = Files.readString(state);
        if (hide) {
            Files.deleteIfExists(dir.resolve("journal"));
            Files.setPosixFilePermissions(state, java.util.Set.of());
        }
        try {
            CourseStore narrowed = new CourseStore(dir, swedishBytes, swedishPin, true, () -> 1L << 40);
            check(call(narrowed, "{\"v\":1,\"op\":\"status\",\"lang\":\"sv\"}").contains("\"ok\":true"), "swedish opens");
        } finally {
            if (hide) {
                Files.setPosixFilePermissions(state, java.util.Set.of(
                    java.nio.file.attribute.PosixFilePermission.OWNER_READ,
                    java.nio.file.attribute.PosixFilePermission.OWNER_WRITE));
            }
        }
        check(Files.isRegularFile(rootFile), "finnish root");
        check(Files.isRegularFile(state), "finnish state");
        if (!hide) check(Files.readString(state).equals(saved), "finnish state kept");
        CourseStore again = new CourseStore(dir, bothBytes, bothPin, true, () -> 1L << 40);
        check(call(again, status()).contains("\"active\":{\"id\":\"" + id + "\""), "finnish active");
        check(Files.readString(rootFile).equals("licence\n"), "finnish read");
    }

    private static void replaceDuringVerify() throws Exception {
        byte[] packed = sample();
        Path file = write(packed);
        Path stage = fresh("replace");
        CourseUnpack.afterPackedCheck = () -> {
            try {
                Path replacement = file.resolveSibling(file.getFileName() + ".new");
                Files.write(replacement, new byte[] { 1, 2, 3, 4 });
                Files.move(replacement, file, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            } catch (Exception error) {
                throw new RuntimeException(error);
            }
        };
        try {
            var members = CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard());
            check(members.size() == 1, "kept locked bytes");
        } finally {
            CourseUnpack.afterPackedCheck = null;
        }
    }

    private static void hugeShort() throws Exception {
        byte[] header = CourseUnpack.headerBytes("big.json", 128L * 1024L * 1024L);
        byte[] tar = pad(header);
        refuseBytes(gzip(tar));
    }

    private static void endHalfBlock() throws Exception {
        byte[] full = pad(tar("a.json", "hi"));
        byte[] half = Arrays.copyOf(full, 1024 + 512 + 256);
        refuseBytes(gzip(half));
    }

    private static void endHeaderAfterBlocks() throws Exception {
        byte[] raw = pad(tar("a.json", "hi"));
        System.arraycopy(CourseUnpack.headerBytes("b.json", 0), 0, raw, 2048, 512);
        refuseBytes(gzip(raw));
    }

    private static void endOneByte() throws Exception {
        byte[] raw = concat(pad(tar("a.json", "hi")), new byte[] { 0 });
        refuseBytes(gzip(raw));
    }

    private static void allowRefuse(String part) throws Exception {
        Built lessons = lessons("fi");
        Built sentences = sentences("fi");
        if (part.equals("lessons")) {
            Map<String, byte[]> files = new LinkedHashMap<>(without(lessons.files));
            files.put("sections/run.js", "run\n".getBytes(StandardCharsets.UTF_8));
            lessons = packFiles(files);
        } else {
            Map<String, byte[]> files = new LinkedHashMap<>(without(sentences.files));
            files.put("sections/run.js", "run\n".getBytes(StandardCharsets.UTF_8));
            sentences = packFiles(files);
        }
        Built svL = lessons("sv");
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
        Path dir = freshDir("allow-" + part);
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        call(store, start(id, 0));
        if (part.equals("sentences")) {
            check(store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard()).equals("ok"), "lessons");
        }
        Built packed = part.equals("lessons") ? lessons : sentences;
        String result = store.install("fi", part, write(packed.packed), CourseUnpack.Limits.standard());
        check(result.contains("damaged"), "allow");
        check(!Files.exists(dir.resolve("roots").resolve(packed.sha)), "published");
    }

    private static void sumsBlank() throws Exception {
        Built part = lessons("fi");
        Map<String, byte[]> files = new LinkedHashMap<>(without(part.files));
        byte[] sums = sumsOf(files);
        byte[] blank = concat(sums, "\n".getBytes(StandardCharsets.UTF_8));
        files.put("SHA256SUMS", blank);
        Built changed = packFiles(files);
        installMustRefuse(changed, changed.sums);
    }

    private static void sumsUtf8Order() throws Exception {
        String first = "content/fi/\uE000.json";
        String second = "content/fi/\uD800\uDC00.json";
        check(first.compareTo(second) > 0, "utf16");
        check(compare(first, second) < 0, "utf8");
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("LICENCES.md", "licence\n".getBytes(StandardCharsets.UTF_8));
        files.put("TATOEBA-fi.tsv", "credit\n".getBytes(StandardCharsets.UTF_8));
        files.put("content/fi/context.json", "{\"ok\":true}\n".getBytes(StandardCharsets.UTF_8));
        files.put(first, "{}\n".getBytes(StandardCharsets.UTF_8));
        files.put(second, "{}\n".getBytes(StandardCharsets.UTF_8));
        List<String> paths = new ArrayList<>(files.keySet());
        paths.sort(String::compareTo);
        StringBuilder text = new StringBuilder();
        for (String path : paths) text.append(CourseUnpack.sha256(files.get(path))).append("  ").append(path).append('\n');
        files.put("SHA256SUMS", text.toString().getBytes(StandardCharsets.UTF_8));
        Built reversed = packFiles(files);
        installMustRefuse(reversed, reversed.sums);
        List<String> right = new ArrayList<>(without(files).keySet());
        right.sort(InstallProbe::compare);
        StringBuilder ordered = new StringBuilder();
        Map<String, byte[]> plain = without(files);
        for (String path : right) ordered.append(CourseUnpack.sha256(plain.get(path))).append("  ").append(path).append('\n');
        files.put("SHA256SUMS", ordered.toString().getBytes(StandardCharsets.UTF_8));
        Built accepted = packFiles(files);
        installMustAccept(accepted);
    }

    private static void installMustAccept(Built lessons) throws Exception {
        Built sentences = sentences("fi");
        Built svL = lessons("sv");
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
        Path dir = freshDir("sums-order-ok");
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        call(store, start(id, 0));
        String result = store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard());
        check(result.equals("ok"), "utf8 order accepted");
    }

    private static void reuseSameDigest() throws Exception {
        haltReuse("none");
    }

    private static void haltReuse(String point) throws Exception {
        Path dir = freshDir("reuse-" + point);
        Built lessons = lessons("fi");
        Built sentences = sentences("fi");
        String idA = writeOffer(dir, "abcd1234", lessons, sentences);
        CourseStore store = new CourseStore(dir, Files.readAllBytes(dir.resolve("list.json")), CourseUnpack.sha256(Files.readAllBytes(dir.resolve("list.json"))), true, () -> 1L << 40);
        check(call(store, start(idA, 0)).contains("\"ok\":true"), "start a");
        check(store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard()).equals("ok"), "install a");
        long revision = revision(call(store, status()));
        check(call(store, activate(idA, revision, "lessons")).contains("\"ok\":true"), "activate a");
        String idB = writeOffer(dir, "abcd1235", lessons, sentences);
        store = new CourseStore(dir, Files.readAllBytes(dir.resolve("list.json")), CourseUnpack.sha256(Files.readAllBytes(dir.resolve("list.json"))), true, () -> 1L << 40);
        check(call(store, start(idB, revision(call(store, status())))).contains("\"ok\":true"), "start b");
        if (!point.equals("none")) CourseStore.haltAt = point;
        String result = store.install("fi", "lessons", write(lessons.packed), CourseUnpack.Limits.standard());
        if (!point.equals("none")) throw new AssertionError("halt missed");
        check(result.equals("ok"), "reuse");
        check(Files.readString(dir.resolve("roots").resolve(lessons.sha).resolve("LICENCES.md")).equals("licence\n"), "a readable");
        check(call(store, status()).contains("\"active\":{\"id\":\"" + idA + "\""), "a active");
    }

    private static void haltRecoverReuse(String which) throws Exception {
        Path dir = WORK.resolve("reuse-" + (which.equals("before") ? "before-rename" : "after-rename"));
        byte[] listBytes = Files.readAllBytes(dir.resolve("list.json"));
        String idA = Files.readString(dir.resolve("id-a.txt")).trim();
        String lessonSha = Files.readString(dir.resolve("lesson-sha.txt")).trim();
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        check(call(store, status()).contains("\"active\":{\"id\":\"" + idA + "\""), "active");
        check(Files.readString(dir.resolve("roots").resolve(lessonSha).resolve("LICENCES.md")).equals("licence\n"), "readable");
    }

    private static String writeOffer(Path dir, String version, Built lessons, Built sentences) throws Exception {
        Built svL = lessons("sv");
        Built svS = sentences("sv");
        String context = CourseUnpack.sha256(lessons.files.get("content/fi/context.json"));
        String record = recordVersion("fi", version, context, lessons, sentences);
        String id = CourseUnpack.sha256(record.getBytes(StandardCharsets.UTF_8));
        String svContext = CourseUnpack.sha256(svL.files.get("content/sv/context.json"));
        String svRecord = record("sv", svContext, svL, svS);
        String svId = CourseUnpack.sha256(svRecord.getBytes(StandardCharsets.UTF_8));
        String records = id.compareTo(svId) < 0
            ? "\"" + id + "\":" + record + ",\"" + svId + "\":" + svRecord
            : "\"" + svId + "\":" + svRecord + ",\"" + id + "\":" + record;
        String list = "{\"offers\":{\"fi\":\"" + id + "\",\"sv\":\"" + svId + "\"},\"order\":[\"fi\",\"sv\"],\"records\":{" + records + "},\"v\":1}";
        Files.write(dir.resolve("list.json"), list.getBytes(StandardCharsets.UTF_8));
        if (version.equals("abcd1234")) Files.writeString(dir.resolve("id-a.txt"), id);
        Files.writeString(dir.resolve("lesson-sha.txt"), lessons.sha);
        return id;
    }

    private static String recordVersion(String lang, String version, String context, Built lessons, Built sentences) {
        return "{\"context\":\"" + context + "\",\"lang\":\"" + lang + "\",\"lessons\":" + part(lang + "-l", lessons)
            + ",\"sentenceVersion\":\"s1\",\"sentences\":" + part(lang + "-s", sentences)
            + ",\"starter\":null,\"version\":\"" + version + "\"}";
    }

    private static void haltPoint(String point, String dirName) throws Exception {
        Path dir = freshDir(dirName);
        Prepared ready = prepareActive(dir);
        CourseStore.haltAt = point;
        ready.store.install("fi", "sentences", write(ready.sentences.packed), CourseUnpack.Limits.standard());
        throw new AssertionError("halt missed");
    }

    private static void haltRecoverPoint(String dirName) throws Exception {
        Path dir = WORK.resolve(dirName);
        byte[] listBytes = Files.readAllBytes(dir.resolve("list.json"));
        String id = Files.readString(dir.resolve("id.txt")).trim();
        String lessonSha = Files.readString(dir.resolve("lesson-sha.txt")).trim();
        CourseStore store = new CourseStore(dir, listBytes, CourseUnpack.sha256(listBytes), true, () -> 1L << 40);
        check(call(store, status()).contains("\"active\":{\"id\":\"" + id + "\""), "active");
        check(Files.readString(dir.resolve("roots").resolve(lessonSha).resolve("LICENCES.md")).equals("licence\n"), "readable");
    }

    private static void refuseBytes(byte[] packed) throws Exception {
        Path file = write(packed);
        Path stage = fresh("refuse");
        Set<String> before = listing(stage);
        refuse(() -> CourseUnpack.verify(file, packed.length, CourseUnpack.sha256(packed), stage, CourseUnpack.Limits.standard()));
        check(!Files.exists(stage.resolve("root")), "published");
        checkOutside(stage, before);
    }

    private static Set<String> listingOf(Path folder) throws Exception {
        Set<String> names = new java.util.TreeSet<>();
        if (!Files.isDirectory(folder)) return names;
        try (var walk = Files.walk(folder)) {
            for (Path path : (Iterable<Path>) walk::iterator) {
                names.add(folder.relativize(path).toString());
            }
        }
        return names;
    }

    private static Set<String> listing(Path stage) throws Exception {
        Set<String> names = new java.util.TreeSet<>();
        Path work = WORK.toAbsolutePath();
        Path skip = stage.toAbsolutePath();
        if (!Files.isDirectory(work)) return names;
        try (var walk = Files.walk(work)) {
            for (Path path : (Iterable<Path>) walk::iterator) {
                Path abs = path.toAbsolutePath();
                if (abs.equals(skip) || abs.startsWith(skip)) continue;
                names.add(work.relativize(abs).toString());
            }
        }
        return names;
    }

    private static void checkOutside(Path stage, Set<String> before) throws Exception {
        check(listing(stage).equals(before), "escaped");
    }

    private static void refuseTar(byte[] tar) throws Exception {
        refuseBytes(gzip(pad(tar)));
    }

    private static void refuse(Check call) throws Exception {
        try {
            call.run();
            throw new AssertionError("accepted");
        } catch (CourseUnpack.Fault expected) {
        }
    }

    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }

    private static Path write(byte[] bytes) throws Exception {
        Path file = Files.createTempFile(WORK, "part-", ".tar.gz");
        Files.write(file, bytes);
        return file;
    }

    private static Path fresh(String name) {
        Path stage = WORK.resolve(name);
        CourseUnpack.deleteTree(stage);
        return stage;
    }

    private static Path freshDir(String name) throws Exception {
        Path dir = WORK.resolve(name);
        CourseUnpack.deleteTree(dir);
        Files.createDirectories(dir);
        return dir;
    }

    private static byte[] tar(String path, String body) throws Exception {
        return tarRaw(path, body.getBytes(StandardCharsets.UTF_8));
    }

    private static byte[] tarRaw(String path, byte[] body) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] header;
        try {
            header = CourseUnpack.headerBytes(path, body.length);
        } catch (CourseUnpack.Fault fault) {
            header = CourseUnpack.headerBytes("placeholder.json", body.length);
            Arrays.fill(header, 0, 100, (byte) 0);
            byte[] raw = path.getBytes(StandardCharsets.UTF_8);
            System.arraycopy(raw, 0, header, 0, Math.min(100, raw.length));
            resign(header);
        }
        out.write(header);
        out.write(body);
        out.write(new byte[(512 - (body.length % 512)) % 512]);
        return out.toByteArray();
    }

    private static byte[] edit(byte[] tar, Editor editor) {
        byte[] copy = tar.clone();
        byte[] header = Arrays.copyOf(copy, 512);
        byte[] before = header.clone();
        editor.edit(header);
        boolean touched = false;
        for (int i = 148; i < 156; i++) if (header[i] != before[i]) touched = true;
        if (!touched) resign(header);
        System.arraycopy(header, 0, copy, 0, 512);
        return copy;
    }

    private static void resign(byte[] header) {
        for (int i = 148; i < 156; i++) header[i] = 32;
        int sum = 0;
        for (byte value : header) sum += value & 0xff;
        byte[] chk = String.format("%06o", sum).getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(chk, 0, header, 148, 6);
        header[154] = 0;
        header[155] = 32;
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

    private static byte[] gunzip(byte[] packed) throws Exception {
        var in = new java.util.zip.InflaterInputStream(new java.io.ByteArrayInputStream(packed, 10, packed.length - 18), new java.util.zip.Inflater(true));
        return in.readAllBytes();
    }

    private static byte[] concat(byte[] left, byte[] right) {
        byte[] out = Arrays.copyOf(left, left.length + right.length);
        System.arraycopy(right, 0, out, left.length, right.length);
        return out;
    }

    private record Built(Map<String, byte[]> files, byte[] packed, String sha, String sums, long expanded, int count) {
        Built withSums(String sums) { return new Built(files, packed, sha, sums, expanded, count); }
    }

    private interface Editor { void edit(byte[] header); }
    private interface Check { void run() throws Exception; }
}
