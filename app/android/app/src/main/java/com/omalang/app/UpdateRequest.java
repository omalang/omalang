package com.omalang.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.CookieHandler;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

/**
 * One bounded anonymous GET for the compiled Android update address.
 * Tests inject the opener, clock and interface check. No cookies or retries.
 */
final class UpdateRequest {
    static final String VERSION_URL = "https://raw.githubusercontent.com/omalang/omalang/main/android-version.json";
    static final int LIMIT_MS = 5000;
    static final int MAX_BODY = 64;
    private static final int MAX_CODE = 2_100_000_000;
    private static final long MISSING_LENGTH = -1;
    private static final long INVALID_LENGTH = -2;

    interface Clock {
        long millis();
    }

    interface Link {
        boolean online();
    }

    static final class Result {
        final String status;
        final int code;

        Result(String status, int code) {
            this.status = status;
            this.code = code;
        }

        static Result checked(int code) {
            return new Result("checked", code);
        }

        static Result offline() {
            return new Result("offline", 0);
        }

        static Result failed() {
            return new Result("failed", 0);
        }
    }

    private final CourseTransfer.Opener opener;
    private final Clock clock;
    private final Link link;
    private final String url;
    private final Object gate = new Object();
    private HttpsURLConnection current;
    private boolean cancelled;
    private boolean settled;
    private boolean disconnectArranged;
    private long started;
    private Result published = Result.failed();

    UpdateRequest(CourseTransfer.Opener opener, Clock clock, Link link, String url) {
        this.opener = opener;
        this.clock = clock;
        this.link = link;
        this.url = url;
    }

    static long monotonicMillis() {
        return System.nanoTime() / 1_000_000L;
    }

    static boolean liveInterface() {
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            if (interfaces == null) return false;
            while (interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (nif == null || !nif.isUp() || nif.isLoopback()) continue;
                Enumeration<InetAddress> addresses = nif.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (usable(address)) return true;
                }
            }
            return false;
        } catch (SocketException | RuntimeException error) {
            return false;
        }
    }

    private static boolean usable(InetAddress address) {
        return address != null
                && !address.isAnyLocalAddress()
                && !address.isLoopbackAddress()
                && !address.isLinkLocalAddress()
                && !address.isMulticastAddress();
    }

    void cancel() {
        HttpsURLConnection connection;
        synchronized (gate) {
            cancelled = true;
            connection = current;
            settleLocked(Result.failed());
        }
        arrangeDisconnect(connection);
    }

    Result fetch() {
        long start = clock.millis();
        synchronized (gate) {
            started = start;
        }
        Thread watch = new Thread(() -> watchDeadline(start), "AndroidUpdateDeadline");
        watch.setDaemon(true);
        watch.start();
        Thread io = new Thread(() -> runIo(start), "AndroidUpdateIo");
        io.setDaemon(true);
        io.start();
        HttpsURLConnection timedOut = null;
        synchronized (gate) {
            while (!settled) {
                if (cancelled || clock.millis() - start >= LIMIT_MS) {
                    cancelled = true;
                    settleLocked(Result.failed());
                    timedOut = current;
                    break;
                }
                try {
                    gate.wait(20);
                } catch (InterruptedException error) {
                    cancelled = true;
                    settleLocked(Result.failed());
                    timedOut = current;
                    break;
                }
            }
        }
        if (timedOut != null || cancelledNow()) arrangeDisconnect(timedOut != null ? timedOut : currentConnection());
        watch.interrupt();
        synchronized (gate) {
            return published;
        }
    }

    private boolean cancelledNow() {
        synchronized (gate) {
            return cancelled;
        }
    }

    private HttpsURLConnection currentConnection() {
        synchronized (gate) {
            return current;
        }
    }

    private void runIo(long start) {
        HttpsURLConnection connection = null;
        try {
            if (stopped(start)) {
                finish(Result.failed());
                return;
            }
            if (!VERSION_URL.equals(url) || !exactUrl(url)) {
                finish(Result.failed());
                return;
            }
            if (!online()) {
                finish(Result.offline());
                return;
            }
            if (CookieHandler.getDefault() != null) {
                finish(Result.failed());
                return;
            }
            if (stopped(start)) {
                finish(Result.failed());
                return;
            }
            connection = opener.open(URI.create(url).toURL());
            hold(connection);
            if (stopped(start)) {
                finish(Result.failed());
                return;
            }
            if (CookieHandler.getDefault() != null) {
                finish(Result.failed());
                return;
            }
            configure(connection, start);
            if (stopped(start) || CookieHandler.getDefault() != null) {
                finish(Result.failed());
                return;
            }
            connection.connect();
            if (stopped(start)) {
                finish(Result.failed());
                return;
            }
            finish(read(connection, start));
        } catch (SSLException error) {
            finish(Result.failed());
        } catch (IOException error) {
            finish(Result.failed());
        } catch (RuntimeException error) {
            finish(Result.failed());
        } finally {
            arrangeDisconnect(connection);
            synchronized (gate) {
                if (current == connection) current = null;
            }
        }
    }

    private void watchDeadline(long start) {
        while (!Thread.currentThread().isInterrupted()) {
            if (clock.millis() - start >= LIMIT_MS) {
                cancel();
                return;
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException error) {
                return;
            }
        }
    }

    private boolean online() {
        try {
            return link.online();
        } catch (RuntimeException error) {
            return false;
        }
    }

    private boolean stopped(long start) {
        synchronized (gate) {
            return cancelled || clock.millis() - start >= LIMIT_MS;
        }
    }

    private void hold(HttpsURLConnection connection) {
        boolean drop;
        synchronized (gate) {
            current = connection;
            drop = cancelled;
        }
        if (drop) arrangeDisconnect(connection);
    }

    private Result finish(Result result) {
        synchronized (gate) {
            boolean late = cancelled || clock.millis() - started >= LIMIT_MS;
            settleLocked(late ? Result.failed() : result);
            return published;
        }
    }

    private void settleLocked(Result result) {
        if (settled) return;
        settled = true;
        published = result;
        gate.notifyAll();
    }

    private void configure(HttpsURLConnection connection, long start) throws IOException {
        int remain = remaining(start);
        connection.setRequestMethod("GET");
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setDoInput(true);
        connection.setDoOutput(false);
        connection.setConnectTimeout(remain);
        connection.setReadTimeout(remain);
        connection.setRequestProperty("User-Agent", "UpdateCheck");
        connection.setRequestProperty("Accept-Encoding", "identity");
        connection.setRequestProperty("Connection", "close");
    }

    private int remaining(long start) {
        long left = LIMIT_MS - (clock.millis() - start);
        if (left < 1) return 1;
        if (left > LIMIT_MS) return LIMIT_MS;
        return (int) left;
    }

    private Result read(HttpsURLConnection connection, long start) throws IOException {
        int status = connection.getResponseCode();
        if (status != 200) return Result.failed();
        String encoding = connection.getHeaderField("Content-Encoding");
        if (encoding != null && !encoding.equalsIgnoreCase("identity")) return Result.failed();
        long declared = declaredLength(connection);
        if (declared == INVALID_LENGTH || declared > MAX_BODY) return Result.failed();
        Result parsed;
        try (InputStream body = connection.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(MAX_BODY);
            byte[] buf = new byte[MAX_BODY + 1];
            while (true) {
                if (stopped(start)) return Result.failed();
                int n = body.read(buf, 0, Math.min(buf.length, MAX_BODY + 1 - out.size()));
                if (n < 0) break;
                if (n == 0) continue;
                out.write(buf, 0, n);
                if (out.size() > MAX_BODY) return Result.failed();
            }
            byte[] bytes = out.toByteArray();
            if (declared >= 0 && bytes.length != declared) return Result.failed();
            Integer code = parse(bytes);
            parsed = code == null ? Result.failed() : Result.checked(code);
        }
        if (stopped(start)) return Result.failed();
        return parsed;
    }

    private static long declaredLength(HttpsURLConnection connection) {
        String length = connection.getHeaderField("Content-Length");
        if (length == null) return MISSING_LENGTH;
        String digits = length.trim();
        if (digits.isEmpty()) return INVALID_LENGTH;
        for (int i = 0; i < digits.length(); i++) {
            char ch = digits.charAt(i);
            if (ch < '0' || ch > '9') return INVALID_LENGTH;
        }
        try {
            return Long.parseLong(digits);
        } catch (NumberFormatException error) {
            return INVALID_LENGTH;
        }
    }

    static Integer parse(byte[] bytes) {
        if (bytes == null || bytes.length == 0 || bytes.length > MAX_BODY) return null;
        for (byte value : bytes) {
            int ch = value & 0xff;
            if (ch > 0x7f) return null;
        }
        String text = new String(bytes, StandardCharsets.US_ASCII);
        if (!text.endsWith("\n") || text.indexOf('\n') != text.length() - 1) return null;
        String body = text.substring(0, text.length() - 1);
        String prefix = "{\"versionCode\":";
        String suffix = "}";
        if (!body.startsWith(prefix) || !body.endsWith(suffix)) return null;
        String digits = body.substring(prefix.length(), body.length() - suffix.length());
        if (digits.isEmpty() || digits.charAt(0) == '0') return null;
        for (int i = 0; i < digits.length(); i++) {
            char ch = digits.charAt(i);
            if (ch < '0' || ch > '9') return null;
        }
        try {
            int code = Integer.parseInt(digits);
            if (code < 1 || code > MAX_CODE) return null;
            String exact = prefix + code + suffix + "\n";
            return exact.equals(text) ? code : null;
        } catch (NumberFormatException error) {
            return null;
        }
    }

    private static boolean exactUrl(String raw) {
        try {
            URI uri = URI.create(raw);
            URL parsed = uri.toURL();
            return "https".equals(parsed.getProtocol())
                    && parsed.getQuery() == null
                    && parsed.getRef() == null
                    && parsed.getUserInfo() == null
                    && VERSION_URL.equals(parsed.toString());
        } catch (Exception error) {
            return false;
        }
    }

    private void arrangeDisconnect(HttpsURLConnection connection) {
        if (connection == null) return;
        synchronized (gate) {
            if (disconnectArranged) return;
            disconnectArranged = true;
        }
        Thread cleanup = new Thread(() -> disconnect(connection), "AndroidUpdateDisconnect");
        cleanup.setDaemon(true);
        cleanup.start();
    }

    private static void disconnect(HttpsURLConnection connection) {
        if (connection == null) return;
        try {
            connection.disconnect();
        } catch (RuntimeException ignored) {
        }
    }
}
