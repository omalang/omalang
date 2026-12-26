package com.omalang.app;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.zip.CRC32;
import java.util.zip.DataFormatException;
import java.util.zip.Inflater;

/** Streaming gzip and USTAR reader for one course part. No tar library. */
final class CourseUnpack {
    static final long PACKED_CAP = 512L * 1024L * 1024L;
    static final long DECODED_CAP = 1024L * 1024L * 1024L;
    static final int FILE_CAP = 50_000;
    static final long FILE_BYTES = 128L * 1024L * 1024L;
    private static final int BLOCK = 512;
    private static final int RECORD = 10_240;
    static long lastDecodedBytes;
    static String lastDecodedSha256;
    static boolean decoderEntered;
    static Runnable afterPackedCheck;
    static Runnable afterRootCreated;

    static final class Limits {
        final long packed;
        final long decoded;
        final int files;
        final long fileBytes;
        Limits(long packed, long decoded, int files, long fileBytes) {
            this.packed = packed;
            this.decoded = decoded;
            this.files = files;
            this.fileBytes = fileBytes;
        }
        static Limits standard() {
            return new Limits(PACKED_CAP, DECODED_CAP, FILE_CAP, FILE_BYTES);
        }
    }

    static final class Fault extends Exception {
        Fault(String message) { super(message); }
    }

    static final class Member {
        final String path;
        final long size;
        final String sha256;
        Member(String path, long size, String sha256) {
            this.path = path;
            this.size = size;
            this.sha256 = sha256;
        }
    }

    private CourseUnpack() {}

    /** Split helper used by the reader and by the direct refusal checks. */
    static String[] split(String path) throws Fault {
        byte[] utf8 = path.getBytes(StandardCharsets.UTF_8);
        if (utf8.length == 0 || utf8.length > 256) throw new Fault("name");
        if (utf8.length <= 100) return new String[] { path, "" };
        for (int slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) {
            String prefix = path.substring(0, slash);
            String name = path.substring(slash + 1);
            int prefixBytes = prefix.getBytes(StandardCharsets.UTF_8).length;
            int nameBytes = name.getBytes(StandardCharsets.UTF_8).length;
            if (prefixBytes >= 1 && prefixBytes <= 155 && nameBytes >= 1 && nameBytes <= 100) {
                return new String[] { name, prefix };
            }
        }
        throw new Fault("name");
    }

    static List<Member> verify(Path packed, long expectedBytes, String expectedSha, Path staging, Limits limits) throws Fault, IOException {
        return verify(packed, expectedBytes, expectedSha, staging, limits, 4096);
    }

    static List<Member> verify(Path packed, long expectedBytes, String expectedSha, Path staging, Limits limits, int chunk) throws Fault, IOException {
        if (chunk <= 0) chunk = 4096;
        decoderEntered = false;
        try (FileChannel channel = FileChannel.open(packed, StandardOpenOption.READ);
                FileLock lock = channel.lock(0L, Long.MAX_VALUE, true)) {
            long size = channel.size();
            if (size != expectedBytes || size <= 0 || size > limits.packed) throw new Fault("packed");
            String digest = sha256(channel);
            if (!digest.equals(expectedSha)) throw new Fault("packed");
            if (afterPackedCheck != null) afterPackedCheck.run();
            channel.position(0L);
            Files.createDirectories(staging);
            Path root = staging.resolve("root");
            try (InputStream in = new Chunked(new ChannelStream(channel), chunk)) {
                decoderEntered = true;
                Gunzip gzip = new Gunzip(in, limits, chunk);
                List<Member> members = readTar(gzip, root, limits);
                gzip.finish();
                lastDecodedBytes = gzip.decoded;
                lastDecodedSha256 = gzip.decodedSha256();
                return members;
            } catch (Fault fault) {
                deleteTree(staging);
                throw fault;
            } catch (IOException error) {
                deleteTree(staging);
                throw error;
            }
        }
    }

    static byte[] headerBytes(String path, long size) throws Fault {
        String[] split = split(path);
        byte[] header = new byte[512];
        put(header, 0, split[0]);
        put(header, 100, "0000644\0");
        put(header, 108, "0000000\0");
        put(header, 116, "0000000\0");
        put(header, 124, String.format("%011o", size) + "\0");
        put(header, 136, "00000000000\0");
        header[156] = '0';
        put(header, 257, "ustar\0");
        header[263] = '0';
        header[264] = '0';
        put(header, 345, split[1]);
        for (int i = 148; i < 156; i++) header[i] = 32;
        int sum = 0;
        for (int i = 0; i < 512; i++) sum += header[i] & 0xff;
        put(header, 148, String.format("%06o", sum) + "\0 ");
        return header;
    }

    private static List<Member> readTar(Gunzip gzip, Path root, Limits limits) throws Fault, IOException {
        if (Files.exists(root, LinkOption.NOFOLLOW_LINKS)) throw new Fault("path");
        Files.createDirectory(root);
        Path rootReal = realFolder(root);
        Object rootKey = fileKey(root);
        if (afterRootCreated != null) afterRootCreated.run();
        confine(root, rootReal, rootKey, root);
        List<Member> members = new ArrayList<>();
        Set<String> exact = new HashSet<>();
        Set<String> folded = new HashSet<>();
        long decoded = 0;
        while (true) {
            byte[] header = readBlock(gzip);
            if (header == null) throw new Fault("end");
            decoded += BLOCK;
            if (zero(header)) {
                byte[] second = readBlock(gzip);
                if (second == null || !zero(second)) throw new Fault("end");
                decoded += BLOCK;
                while (decoded % RECORD != 0) {
                    byte[] extra = readBlock(gzip);
                    if (extra == null || !zero(extra)) throw new Fault("end");
                    decoded += BLOCK;
                }
                if (gzip.read(new byte[1], 0, 1) >= 0) throw new Fault("end");
                return members;
            }
            if (members.size() >= limits.files) throw new Fault("cap");
            if (decoded > limits.decoded) throw new Fault("cap");
            members.add(readMember(gzip, header, root, rootReal, rootKey, limits, exact, folded, decoded));
            long size = members.get(members.size() - 1).size;
            decoded += ((size + 511) / 512) * 512;
            if (decoded > limits.decoded) throw new Fault("cap");
        }
    }

    private static Member readMember(Gunzip gzip, byte[] header, Path root, Path rootReal, Object rootKey, Limits limits, Set<String> exact, Set<String> folded, long decodedBefore) throws Fault, IOException {
        if (!checksumOk(header)) throw new Fault("header");
        if (!field(header, 100, "0000644\0") || !field(header, 108, "0000000\0") || !field(header, 116, "0000000\0")) throw new Fault("header");
        if (!field(header, 136, "00000000000\0")) throw new Fault("header");
        if (header[156] != '0') throw new Fault("header");
        for (int i = 157; i < 257; i++) if (header[i] != 0) throw new Fault("header");
        if (!field(header, 257, "ustar\0") || header[263] != '0' || header[264] != '0') throw new Fault("header");
        for (int i = 265; i < 345; i++) if (header[i] != 0) throw new Fault("header");
        for (int i = 500; i < 512; i++) if (header[i] != 0) throw new Fault("header");
        long size = octal(header, 124);
        if (size < 0 || size > limits.fileBytes || size > Integer.MAX_VALUE) throw new Fault("size");
        String name = text(header, 0, 100);
        String prefix = text(header, 345, 155);
        String path = prefix.isEmpty() ? name : prefix + "/" + name;
        checkPath(path);
        String[] split = split(path);
        if (!split[0].equals(name) || !split[1].equals(prefix)) throw new Fault("name");
        byte[] rebuilt = headerBytes(path, size);
        for (int i = 0; i < BLOCK; i++) if (rebuilt[i] != header[i]) throw new Fault("header");
        String foldedPath = path.toLowerCase(Locale.ROOT);
        if (!exact.add(path) || !folded.add(foldedPath)) throw new Fault("path");
        for (String seen : folded) {
            if (!seen.equals(foldedPath) && (foldedPath.startsWith(seen + "/") || seen.startsWith(foldedPath + "/"))) throw new Fault("path");
        }
        long padded = ((size + 511) / 512) * 512;
        if (decodedBefore + padded > limits.decoded) throw new Fault("cap");
        Path target = root.resolve(path).normalize();
        if (!target.startsWith(root) || target.equals(root)) throw new Fault("path");
        Path parent = target.getParent();
        confineExisting(root, rootReal, rootKey, parent);
        createParents(root, parent);
        confine(root, rootReal, rootKey, parent);
        if (Files.exists(target, LinkOption.NOFOLLOW_LINKS)) throw new Fault("path");
        MessageDigest digest = sha256Digest();
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
        ByteBuffer pending = ByteBuffer.allocate(8);
        pending.flip();
        byte[] buf = new byte[4096];
        long left = size;
        try (OutputStream out = Files.newOutputStream(target, StandardOpenOption.CREATE_NEW, LinkOption.NOFOLLOW_LINKS)) {
            while (left > 0) {
                int want = (int) Math.min(buf.length, left);
                int n = gzip.read(buf, 0, want);
                if (n < 0) throw new Fault("body");
                for (int i = 0; i < n; i++) if (buf[i] == 0) throw new Fault("body");
                digest.update(buf, 0, n);
                feedUtf8(decoder, pending, buf, n, false);
                out.write(buf, 0, n);
                left -= n;
            }
            feedUtf8(decoder, pending, buf, 0, true);
        } catch (FileAlreadyExistsException exists) {
            throw new Fault("path");
        }
        if (Files.isSymbolicLink(target)) throw new Fault("path");
        int pad = (int) ((BLOCK - (size % BLOCK)) % BLOCK);
        if (pad > 0) {
            byte[] padding = readExactDecoded(gzip, pad);
            for (byte value : padding) if (value != 0) throw new Fault("padding");
        }
        return new Member(path, size, hex(digest.digest()));
    }

    private static void createParents(Path root, Path parent) throws Fault, IOException {
        if (parent == null) throw new Fault("path");
        if (!parent.startsWith(root)) throw new Fault("path");
        Path cursor = root;
        if (parent.equals(root)) return;
        for (Path part : root.relativize(parent)) {
            cursor = cursor.resolve(part.toString());
            if (Files.isSymbolicLink(cursor)) throw new Fault("path");
            if (!Files.exists(cursor, LinkOption.NOFOLLOW_LINKS)) Files.createDirectory(cursor);
            else if (!Files.isDirectory(cursor, LinkOption.NOFOLLOW_LINKS)) throw new Fault("path");
        }
    }

    private static void confineExisting(Path root, Path rootReal, Object rootKey, Path parent) throws Fault, IOException {
        confineRoot(root, rootReal, rootKey);
        if (parent == null) throw new Fault("path");
        if (!parent.equals(root) && !parent.startsWith(root)) throw new Fault("path");
        Path cursor = root;
        if (!parent.equals(root)) {
            for (Path part : root.relativize(parent)) {
                cursor = cursor.resolve(part.toString());
                if (!Files.exists(cursor, LinkOption.NOFOLLOW_LINKS)) return;
                confineFolder(cursor, rootReal);
            }
        }
    }

    private static void confine(Path root, Path rootReal, Object rootKey, Path parent) throws Fault, IOException {
        confineRoot(root, rootReal, rootKey);
        if (parent == null) throw new Fault("path");
        Path cursor = root;
        if (!parent.equals(root)) {
            for (Path part : root.relativize(parent)) {
                cursor = cursor.resolve(part.toString());
                confineFolder(cursor, rootReal);
            }
        }
    }

    private static void confineRoot(Path root, Path rootReal, Object rootKey) throws Fault, IOException {
        if (Files.isSymbolicLink(root) || !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) throw new Fault("path");
        if (!realFolder(root).equals(rootReal)) throw new Fault("path");
        Object key = fileKey(root);
        if (rootKey != null && key != null && !rootKey.equals(key)) throw new Fault("path");
    }

    private static void confineFolder(Path folder, Path rootReal) throws Fault, IOException {
        if (Files.isSymbolicLink(folder) || !Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)) throw new Fault("path");
        Path real = realFolder(folder);
        if (!real.equals(rootReal) && !real.startsWith(rootReal)) throw new Fault("path");
    }

    private static Path realFolder(Path path) throws Fault, IOException {
        try {
            return path.toRealPath(LinkOption.NOFOLLOW_LINKS);
        } catch (IOException error) {
            throw new Fault("path");
        }
    }

    private static Object fileKey(Path path) throws IOException {
        return Files.readAttributes(path, java.nio.file.attribute.BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).fileKey();
    }

    private static void feedUtf8(CharsetDecoder decoder, ByteBuffer pending, byte[] buf, int n, boolean end) throws Fault {
        ByteBuffer in = ByteBuffer.allocate(pending.remaining() + n);
        in.put(pending);
        if (n > 0) in.put(buf, 0, n);
        in.flip();
        CharBuffer out = CharBuffer.allocate(Math.max(16, in.remaining() * 2));
        var result = decoder.decode(in, out, end);
        if (result.isError()) throw new Fault("body");
        if (end) {
            var flushed = decoder.flush(out);
            if (flushed.isError() || in.hasRemaining()) throw new Fault("body");
        }
        pending.clear();
        if (in.hasRemaining()) pending.put(in);
        pending.flip();
        if (end && pending.hasRemaining()) throw new Fault("body");
    }

    private static void checkPath(String path) throws Fault {
        if (path.isEmpty() || path.startsWith("/") || path.endsWith("/") || path.contains("\\") || path.contains(":")) throw new Fault("path");
        strictUtf8(path.getBytes(StandardCharsets.UTF_8), "path");
        for (String part : path.split("/", -1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..") || part.startsWith(".") || part.endsWith(".")) throw new Fault("path");
            if (part.length() >= 2 && part.charAt(1) == ':') throw new Fault("path");
            for (int i = 0; i < part.length(); i++) {
                char ch = part.charAt(i);
                if (ch < 0x20 || ch == 0x7f) throw new Fault("path");
            }
            String stem = part;
            int dot = part.indexOf('.');
            if (dot >= 0) stem = part.substring(0, dot);
            String upper = stem.toUpperCase(Locale.ROOT);
            if (upper.equals("CON") || upper.equals("PRN") || upper.equals("AUX") || upper.equals("NUL")
                    || upper.matches("COM[0-9]") || upper.matches("LPT[0-9]")) throw new Fault("path");
        }
    }

    private static void checkBody(byte[] body) throws Fault {
        for (byte value : body) if (value == 0) throw new Fault("body");
        strictUtf8(body, "body");
    }

    private static void strictUtf8(byte[] raw, String code) throws Fault {
        try {
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(raw));
        } catch (CharacterCodingException error) {
            throw new Fault(code);
        }
    }

    private static boolean checksumOk(byte[] header) {
        int sum = 0;
        for (int i = 0; i < BLOCK; i++) {
            int value = header[i] & 0xff;
            if (i >= 148 && i < 156) value = 32;
            sum += value;
        }
        return field(header, 148, String.format("%06o", sum) + "\0 ");
    }

    private static long octal(byte[] header, int at) throws Fault {
        if (header[at + 11] != 0) throw new Fault("size");
        long value = 0;
        for (int i = 0; i < 11; i++) {
            int digit = header[at + i] & 0xff;
            if (digit < '0' || digit > '7') throw new Fault("size");
            value = (value << 3) + (digit - '0');
        }
        return value;
    }

    private static String text(byte[] header, int at, int length) throws Fault {
        int end = at;
        while (end < at + length && header[end] != 0) end++;
        for (int i = end; i < at + length; i++) if (header[i] != 0) throw new Fault("header");
        byte[] slice = Arrays.copyOfRange(header, at, end);
        strictUtf8(slice, "path");
        return new String(slice, StandardCharsets.UTF_8);
    }

    private static boolean field(byte[] header, int at, String expect) {
        byte[] want = expect.getBytes(StandardCharsets.ISO_8859_1);
        for (int i = 0; i < want.length; i++) if (header[at + i] != want[i]) return false;
        return true;
    }

    private static void put(byte[] header, int at, String text) {
        byte[] raw = text.getBytes(StandardCharsets.UTF_8);
        System.arraycopy(raw, 0, header, at, raw.length);
    }

    private static boolean zero(byte[] block) {
        for (byte value : block) if (value != 0) return false;
        return true;
    }

    private static byte[] readBlock(Gunzip gzip) throws Fault, IOException {
        byte[] block = new byte[BLOCK];
        int at = 0;
        while (at < BLOCK) {
            int n = gzip.read(block, at, BLOCK - at);
            if (n < 0) {
                if (at == 0) return null;
                throw new Fault("end");
            }
            at += n;
        }
        return block;
    }

    private static byte[] readExactDecoded(Gunzip gzip, int length) throws Fault, IOException {
        byte[] out = new byte[length];
        int at = 0;
        while (at < length) {
            int n = gzip.read(out, at, length - at);
            if (n < 0) throw new Fault("body");
            at += n;
        }
        return out;
    }

    static void deleteTree(Path root) {
        if (root == null || !Files.exists(root, LinkOption.NOFOLLOW_LINKS)) return;
        try (var walk = Files.walk(root)) {
            walk.sorted((a, b) -> b.compareTo(a)).forEach(path -> {
                try { Files.deleteIfExists(path); } catch (IOException ignored) {}
            });
        } catch (IOException ignored) {}
    }

    static String sha256(Path file) throws IOException {
        try (FileChannel channel = FileChannel.open(file, StandardOpenOption.READ)) {
            return sha256(channel);
        }
    }

    private static String sha256(FileChannel channel) throws IOException {
        MessageDigest digest = sha256Digest();
        ByteBuffer buf = ByteBuffer.allocate(8192);
        channel.position(0L);
        while (channel.read(buf) >= 0) {
            buf.flip();
            digest.update(buf);
            buf.clear();
        }
        return hex(digest.digest());
    }

    static String sha256(byte[] body) {
        return hex(sha256Digest().digest(body));
    }

    private static MessageDigest sha256Digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (java.security.NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static String hex(byte[] digest) {
        StringBuilder out = new StringBuilder(64);
        for (byte value : digest) out.append(String.format("%02x", value));
        return out.toString();
    }

    private static final class ChannelStream extends InputStream {
        private final FileChannel channel;
        ChannelStream(FileChannel channel) { this.channel = channel; }
        @Override public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xff;
        }
        @Override public int read(byte[] buffer, int off, int len) throws IOException {
            ByteBuffer buf = ByteBuffer.wrap(buffer, off, len);
            int n = channel.read(buf);
            return n;
        }
    }

    private static final class Chunked extends InputStream {
        private final InputStream in;
        private final int chunk;
        Chunked(InputStream in, int chunk) {
            this.in = in;
            this.chunk = chunk;
        }
        @Override public int read() throws IOException { return in.read(); }
        @Override public int read(byte[] buffer, int off, int len) throws IOException {
            return in.read(buffer, off, Math.min(len, chunk));
        }
        @Override public void close() throws IOException { in.close(); }
    }

    private static final class Gunzip {
        private final InputStream in;
        private final Limits limits;
        private final Inflater inflater = new Inflater(true);
        private final CRC32 crc = new CRC32();
        private final MessageDigest decodedDigest = sha256Digest();
        private final byte[] input;
        private int heldAt;
        private boolean eof;
        long decoded;

        Gunzip(InputStream in, Limits limits, int chunk) throws Fault, IOException {
            this.in = in;
            this.limits = limits;
            this.input = new byte[Math.max(1, chunk)];
            byte[] header = new byte[10];
            int filled = 0;
            while (filled < 10) {
                int n = in.read(header, filled, 10 - filled);
                if (n < 0) throw new Fault("gzip");
                filled += n;
            }
            if (header[0] != 0x1f || header[1] != (byte) 0x8b || header[2] != 8 || header[3] != 0) throw new Fault("gzip");
        }

        int read(byte[] out, int off, int len) throws Fault, IOException {
            if (len == 0) return 0;
            while (true) {
                if (inflater.finished()) return -1;
                if (inflater.needsInput()) fill();
                try {
                    int n = inflater.inflate(out, off, len);
                    if (n > 0) {
                        decoded += n;
                        if (decoded > limits.decoded) throw new Fault("cap");
                        crc.update(out, off, n);
                        decodedDigest.update(out, off, n);
                        return n;
                    }
                } catch (DataFormatException error) {
                    throw new Fault("gzip");
                }
                if (inflater.finished()) return -1;
                if (eof && inflater.needsInput()) throw new Fault("gzip");
            }
        }

        void finish() throws Fault, IOException {
            if (!inflater.finished()) {
                byte[] skip = new byte[512];
                while (read(skip, 0, skip.length) >= 0) {}
            }
            if (!inflater.finished()) throw new Fault("gzip");
            int unused = inflater.getRemaining();
            if (unused > 8) throw new Fault("gzip");
            byte[] trailer = new byte[8];
            int filled = 0;
            if (unused > 0) {
                System.arraycopy(input, heldAt - unused, trailer, 0, unused);
                filled = unused;
            }
            while (filled < 8) {
                int n = in.read(trailer, filled, 8 - filled);
                if (n < 0) throw new Fault("gzip");
                filled += n;
            }
            if (crc.getValue() != u32(trailer, 0) || (decoded & 0xffffffffL) != u32(trailer, 4)) throw new Fault("gzip");
            if (in.read() != -1) throw new Fault("gzip");
            inflater.end();
        }

        String decodedSha256() {
            return hex(decodedDigest.digest());
        }

        private void fill() throws IOException {
            if (eof) return;
            int n = in.read(input);
            if (n < 0) {
                eof = true;
                heldAt = 0;
                return;
            }
            heldAt = n;
            inflater.setInput(input, 0, n);
        }

        private static long u32(byte[] raw, int at) {
            return (raw[at] & 0xffL) | ((raw[at + 1] & 0xffL) << 8) | ((raw[at + 2] & 0xffL) << 16) | ((raw[at + 3] & 0xffL) << 24);
        }
    }
}
