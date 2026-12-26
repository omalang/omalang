package com.omalang.app;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.URI;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import javax.net.ssl.HttpsURLConnection;

/**
 * Fetches one course part over HTTPS. Tests inject every response.
 * The client does not use the process cookie handler or authenticator.
 */
final class CourseTransfer {
    private static final int BUFFER = 8192;

    interface Opener {
        HttpsURLConnection open(URL url) throws IOException;
    }

    static final Opener SYSTEM = url -> (HttpsURLConnection) url.openConnection();

    static final class Config {
        final String mode;
        final String base;
        final String owner;
        final String repo;

        Config(String mode, String base, String owner, String repo) {
            this.mode = mode;
            this.base = base;
            this.owner = owner;
            this.repo = repo;
        }
    }

    private static final class Policy extends IOException {}
    private static final class Cancelled extends IOException {}
    private static final class LocalWrite extends IOException {
        final boolean space;
        LocalWrite(boolean space, IOException cause) {
            super(cause);
            this.space = space;
        }
    }

    private static final Set<String> RUNNING = new HashSet<>();

    private CourseTransfer() {}

    static String run(CourseStore store, String lang, Config config, Opener opener) {
        synchronized (RUNNING) {
            if (!RUNNING.add(lang)) return "busy";
        }
        try {
            if (!store.online()) {
                store.interrupt(lang);
                return "offline";
            }
            if (store.shortage(lang) > 0) {
                store.failJob(lang, "space");
                return "space";
            }
            while (store.jobOpen(lang)) {
                String part = store.jobPart(lang);
                if (part == null) break;
                String outcome = fetchPart(store, lang, part, config, opener);
                if (!outcome.equals("ok")) return outcome;
            }
            return "ok";
        } catch (LocalWrite error) {
            try { store.failJob(lang, error.space ? "space" : "unavailable"); } catch (IOException ignored) {}
            return error.space ? "space" : "unavailable";
        } catch (IOException error) {
            try { store.interrupt(lang); } catch (IOException ignored) {}
            return "offline";
        } finally {
            synchronized (RUNNING) {
                RUNNING.remove(lang);
            }
        }
    }

    private static String fetchPart(CourseStore store, String lang, String part, Config config, Opener opener) throws IOException {
        CourseContract.Record offer = store.offerOf(lang);
        if (offer == null) return "invalid";
        CourseContract.Part spec = part.equals("lessons") ? offer.lessons : offer.sentences;
        Path packed = store.folder().resolve("parts").resolve(spec.sha256);
        try {
            Files.createDirectories(packed.getParent());
        } catch (IOException error) {
            throw writeFault(store, lang, error);
        }
        boolean restarted = false;
        while (true) {
            if (!store.stillCurrent(lang, part)) return cancel(store, packed);
            if (store.shortage(lang) > 0) {
                store.failJob(lang, "space");
                return "space";
            }
            long have = Files.isRegularFile(packed) ? Files.size(packed) : 0;
            if (have > spec.bytes) {
                Files.deleteIfExists(packed);
                have = 0;
            }
            if (have == spec.bytes) break;
            String range = have > 0 ? "bytes=" + have + "-" : null;
            HttpsURLConnection connection = null;
            try {
                connection = follow(config, opener, urlOf(config, spec), range);
                if (!store.stillCurrent(lang, part)) return cancel(store, packed);
                String encoding = connection.getHeaderField("Content-Encoding");
                if (encoding != null && !encoding.equalsIgnoreCase("identity")) {
                    store.failJob(lang, "damaged");
                    return "damaged";
                }
                int status = connection.getResponseCode();
                if (status == 416 || (have > 0 && status == 206 && !rangeOk(connection.getHeaderField("Content-Range"), have, spec.bytes))) {
                    if (restarted) {
                        store.failJob(lang, "unavailable");
                        return "unavailable";
                    }
                    Files.deleteIfExists(packed);
                    restarted = true;
                    continue;
                }
                long declared = declaredLength(connection);
                if (status == 200) {
                    copy(store, lang, part, packed, connection.getInputStream(), false, spec.bytes, declared);
                } else if (status == 206 && have > 0 && rangeOk(connection.getHeaderField("Content-Range"), have, spec.bytes)) {
                    copy(store, lang, part, packed, connection.getInputStream(), true, spec.bytes, declared);
                } else {
                    store.failJob(lang, "unavailable");
                    return "unavailable";
                }
            } catch (Policy error) {
                store.failJob(lang, "unavailable");
                return "unavailable";
            } catch (Cancelled error) {
                return cancel(store, packed);
            } catch (LocalWrite error) {
                throw error;
            } catch (IOException error) {
                keepProgress(store, lang, part, packed);
                store.interrupt(lang);
                return "offline";
            } finally {
                if (connection != null) connection.disconnect();
            }
            if (!store.stillCurrent(lang, part)) return cancel(store, packed);
            long size = Files.isRegularFile(packed) ? Files.size(packed) : 0;
            store.noteBytes(lang, part, size);
            if (size < spec.bytes) {
                store.interrupt(lang);
                return "offline";
            }
            if (size != spec.bytes) {
                store.failJob(lang, "damaged");
                return "damaged";
            }
            break;
        }
        if (!store.stillCurrent(lang, part)) return cancel(store, packed);
        if (!Files.isRegularFile(packed) || Files.size(packed) != spec.bytes || !sha256(packed).equals(spec.sha256)) {
            Files.deleteIfExists(packed);
            store.noteBytes(lang, part, 0);
            store.failJob(lang, "damaged");
            return "damaged";
        }
        store.markChecking(lang);
        if (!store.stillCurrent(lang, part)) return cancel(store, packed);
        String installed = store.install(lang, part, packed, CourseUnpack.Limits.standard());
        return installed.equals("ok") ? "ok" : installed;
    }

    private static void copy(CourseStore store, String lang, String part, Path packed, InputStream body, boolean append, long cap, long declared) throws IOException {
        long total = append && Files.isRegularFile(packed) ? Files.size(packed) : 0;
        long got = 0;
        OutputStream out;
        try {
            out = Files.newOutputStream(packed,
                    StandardOpenOption.CREATE,
                    append ? StandardOpenOption.APPEND : StandardOpenOption.TRUNCATE_EXISTING,
                    StandardOpenOption.WRITE);
        } catch (IOException error) {
            throw writeFault(store, lang, error);
        }
        try (out) {
            byte[] buf = new byte[BUFFER];
            while (true) {
                int n;
                try {
                    n = body.read(buf);
                } catch (IOException error) {
                    throw error;
                }
                if (n < 0) break;
                if (!store.stillCurrent(lang, part)) throw new Cancelled();
                if (total + n > cap) throw new IOException("body");
                try {
                    out.write(buf, 0, n);
                } catch (IOException error) {
                    throw writeFault(store, lang, error);
                }
                total += n;
                got += n;
            }
            if (declared >= 0 && got != declared) throw new IOException("short");
        } catch (Cancelled | LocalWrite error) {
            throw error;
        } catch (IOException error) {
            throw error;
        }
        try (java.nio.channels.FileChannel channel = java.nio.channels.FileChannel.open(packed, StandardOpenOption.READ)) {
            channel.force(true);
        } catch (IOException error) {
            throw writeFault(store, lang, error);
        }
    }

    private static LocalWrite writeFault(CourseStore store, String lang, IOException error) {
        boolean space = false;
        try { space = store.shortage(lang) > 0; } catch (IOException ignored) {}
        String text = String.valueOf(error.getMessage()).toLowerCase(Locale.ROOT);
        if (text.contains("space") || text.contains("no space")) space = true;
        return new LocalWrite(space, error);
    }

    private static void keepProgress(CourseStore store, String lang, String part, Path packed) {
        try {
            if (store.stillCurrent(lang, part) && Files.isRegularFile(packed)) {
                store.noteBytes(lang, part, Files.size(packed));
            }
        } catch (IOException ignored) {}
    }

    private static String cancel(CourseStore store, Path packed) throws IOException {
        Files.deleteIfExists(packed);
        return "cancelled";
    }

    private static HttpsURLConnection follow(Config config, Opener opener, String start, String range) throws IOException {
        String url = start;
        for (int hop = 0; hop <= 5; hop++) {
            checkUrl(config, url, hop > 0);
            HttpsURLConnection connection = null;
            try {
                // The bridge can restore the process handler between requests.
                CookieHandler.setDefault(null);
                connection = opener.open(URI.create(url).toURL());
                connection.setRequestMethod("GET");
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(30000);
                connection.setRequestProperty("Accept-Encoding", "identity");
                if (range != null) connection.setRequestProperty("Range", range);
                int status = connection.getResponseCode();
                if (status < 300 || status > 399) return connection;
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                connection = null;
                if (config.mode.equals("private")) throw new Policy();
                if (hop == 5) throw new Policy();
                if (location == null || location.isEmpty()) throw new Policy();
                try {
                    url = URI.create(url).resolve(location).toString();
                } catch (RuntimeException error) {
                    throw new Policy();
                }
            } catch (IOException error) {
                if (connection != null) connection.disconnect();
                throw error;
            }
        }
        throw new Policy();
    }

    private static long declaredLength(HttpsURLConnection connection) {
        String length = connection.getHeaderField("Content-Length");
        if (length == null || length.isEmpty()) return -1;
        try {
            return Long.parseLong(length.trim());
        } catch (NumberFormatException error) {
            return -1;
        }
    }

    static String releaseBase(Config config) {
        return "https://github.com/" + config.owner + "/" + config.repo + "/releases/download/";
    }

    static String urlOf(Config config, CourseContract.Part spec) throws IOException {
        if (config.mode.equals("github") && !releaseBase(config).equals(config.base)) throw new Policy();
        if (config.base == null || !config.base.endsWith("/")) throw new Policy();
        return config.base + spec.tag + "/" + spec.asset;
    }

    static void checkUrl(Config config, String raw, boolean redirected) throws IOException {
        URI uri;
        try {
            uri = URI.create(raw).normalize();
        } catch (RuntimeException error) {
            throw new Policy();
        }
        if (!"https".equals(uri.getScheme())) throw new Policy();
        if (uri.getRawUserInfo() != null || uri.getRawFragment() != null) throw new Policy();
        if (uri.getPort() != -1 && uri.getPort() != 443) throw new Policy();
        String host = uri.getHost();
        if (host == null || host.isEmpty() || ipLiteral(host)) throw new Policy();
        String path = uri.getPath() == null ? "" : uri.getPath();
        if (path.contains("..")) throw new Policy();
        if (config.mode.equals("private")) {
            URI base = URI.create(config.base);
            if (!host.equalsIgnoreCase(base.getHost())) throw new Policy();
            if (uri.getRawQuery() != null) throw new Policy();
            return;
        }
        if (!config.mode.equals("github")) throw new Policy();
        if (!redirected && !raw.startsWith(releaseBase(config))) throw new Policy();
        boolean github = host.equalsIgnoreCase("github.com");
        boolean asset = host.toLowerCase(Locale.ROOT).endsWith(".githubusercontent.com") && host.indexOf('.') > 0;
        if (!github && !asset) throw new Policy();
        if (!redirected && !github) throw new Policy();
        if (github) {
            String want = "/" + config.owner + "/" + config.repo + "/releases/download/";
            if (!path.startsWith(want)) throw new Policy();
            if (uri.getRawQuery() != null) throw new Policy();
        } else if (!redirected && uri.getRawQuery() != null) {
            throw new Policy();
        }
    }

    private static boolean ipLiteral(String host) {
        if (host.indexOf(':') >= 0) return true;
        for (int i = 0; i < host.length(); i++) {
            char ch = host.charAt(i);
            if (ch != '.' && (ch < '0' || ch > '9')) return false;
        }
        return true;
    }

    private static boolean rangeOk(String header, long start, long size) {
        if (header == null) return false;
        return header.equals("bytes " + start + "-" + (size - 1) + "/" + size);
    }

    private static String sha256(Path file) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = Files.newInputStream(file)) {
                byte[] buf = new byte[BUFFER];
                int n;
                while ((n = in.read(buf)) >= 0) digest.update(buf, 0, n);
            }
            StringBuilder out = new StringBuilder(64);
            for (byte value : digest.digest()) out.append(String.format("%02x", value));
            return out.toString();
        } catch (java.security.NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

}
