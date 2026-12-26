package com.omalang.app;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.CookieHandler;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLHandshakeException;

/** Invented update-request checks. No network. */
public final class UpdateProbe {
    private static final String URL = UpdateRequest.VERSION_URL;
    private static final byte[] OK = "{\"versionCode\":100200}\n".getBytes(StandardCharsets.US_ASCII);
    private static final long WAIT_MS = 5000;
    private static final long HOLD_MS = 20000;

    public static void main(String[] args) throws Exception {
        String which = args[0];
        switch (which) {
            case "checked" -> checked();
            case "cookie-before" -> cookieBefore();
            case "cookie-after-open" -> cookieAfterOpen();
            case "headers" -> headers();
            case "status-401" -> status(401);
            case "status-407" -> status(407);
            case "status-302" -> status(302);
            case "cancel" -> cancel();
            case "deadline" -> deadline();
            case "offline" -> offline();
            case "tls" -> tls();
            case "invalid-code" -> invalidCode();
            case "duplicates" -> duplicates();
            case "partial" -> partial();
            case "oversized" -> oversized();
            case "parse" -> parse();
            case "close" -> close();
            case "bad-length" -> badLength();
            case "late-eof" -> lateEof();
            case "late-open" -> cancelDuringOpen();
            default -> throw new AssertionError(which);
        }
        System.out.println("ok " + which);
    }

    private static void checked() throws Exception {
        Fake fake = new Fake();
        fake.answer(200, Map.of("Content-Length", String.valueOf(OK.length)), OK);
        UpdateRequest.Result result = request(fake, () -> true, UpdateRequest::monotonicMillis).fetch();
        check(result.status.equals("checked") && result.code == 100200, "checked");
        check(fake.opens == 1 && fake.connects == 1 && fake.sends == 1, "once");
        check(fake.asked.equals(List.of(URL)), "url");
        fake.awaitDisconnect();
        fake.awaitClose();
        check(fake.disconnects == 1, "disconnect");
        check(fake.closes >= 1, "close");
        check(fake.followRedirects.equals(List.of(false)), "redirects");
        check(fake.caches.equals(List.of(false)), "caches");
        check(fake.methods.equals(List.of("GET")), "get");
    }

    private static void cookieBefore() throws Exception {
        CookieHandler original = CookieHandler.getDefault();
        Fake fake = new Fake();
        fake.answer(200, Map.of(), OK);
        try {
            CookieHandler.setDefault(new InventedCookies());
            UpdateRequest.Result result = request(fake, () -> true, UpdateRequest::monotonicMillis).fetch();
            check(result.status.equals("failed"), "failed");
            check(fake.opens == 0 && fake.sends == 0, "no open");
        } finally {
            CookieHandler.setDefault(original);
        }
    }

    private static void cookieAfterOpen() throws Exception {
        CookieHandler original = CookieHandler.getDefault();
        Fake fake = new Fake();
        fake.answer(200, Map.of(), OK);
        fake.installCookiesOnOpen = true;
        try {
            CookieHandler.setDefault(null);
            UpdateRequest.Result result = request(fake, () -> true, UpdateRequest::monotonicMillis).fetch();
            check(result.status.equals("failed"), "failed");
            check(fake.opens == 1, "opened");
            check(fake.connects == 0 && fake.reads == 0 && fake.sends == 0, "no connect");
        } finally {
            CookieHandler.setDefault(original);
        }
    }

    private static void headers() throws Exception {
        CookieHandler original = CookieHandler.getDefault();
        Fake fake = new Fake();
        fake.answer(200, Map.of(), OK);
        try {
            CookieHandler.setDefault(null);
            UpdateRequest.Result result = request(fake, () -> true, UpdateRequest::monotonicMillis).fetch();
            check(result.status.equals("checked"), "checked");
            check(fake.asked.equals(List.of(URL)), "exact url");
            check(fake.headers.equals(Map.of(
                    "User-Agent", "UpdateCheck",
                    "Accept-Encoding", "identity",
                    "Connection", "close")), "headers");
            check(fake.connectTimeouts.size() == 1, "connect timeout");
            check(fake.readTimeouts.size() == 1, "read timeout");
            check(fake.connectTimeouts.get(0) > 0 && fake.connectTimeouts.get(0) <= 5000, "connect limit");
            check(fake.readTimeouts.get(0) > 0 && fake.readTimeouts.get(0) <= 5000, "read limit");
        } finally {
            CookieHandler.setDefault(original);
        }
    }

    private static void status(int code) throws Exception {
        Fake fake = new Fake();
        fake.answer(code, Map.of("Location", "https://example.invalid/next"), OK);
        UpdateRequest.Result result = request(fake, () -> true, UpdateRequest::monotonicMillis).fetch();
        check(result.status.equals("failed"), "failed " + code);
        check(fake.opens == 1 && fake.sends == 1, "no retry");
    }

    private static void cancel() throws Exception {
        Fake fake = new Fake();
        fake.hold = true;
        fake.answer(200, Map.of(), OK);
        UpdateRequest request = request(fake, () -> true, UpdateRequest::monotonicMillis);
        Thread worker = new Thread(() -> fake.publish(request.fetch().status), "probe-cancel");
        worker.start();
        fake.awaitHold();
        request.cancel();
        fake.awaitResult();
        check(fake.results.equals(List.of("failed")), "failed");
        check(worker.isAlive() || fake.held(), "still hanging");
        fake.awaitDisconnect();
        check(fake.held(), "disconnect before release");
        fake.release();
        join(worker);
        join(fake.io);
        check(fake.results.equals(List.of("failed")), "one answer");
        fake.awaitClose();
        check(fake.closes >= 1, "close");
        check(fake.disconnects == 1, "disconnect");
    }

    private static void cancelDuringOpen() throws Exception {
        Fake fake = new Fake();
        fake.answer(200, Map.of(), OK);
        UpdateRequest request = new UpdateRequest(url -> {
            fake.awaitBody();
            return fake.open(url);
        }, UpdateRequest::monotonicMillis, () -> true, URL);
        Thread worker = new Thread(() -> fake.publish(request.fetch().status), "probe-open");
        worker.start();
        fake.awaitHold();
        request.cancel();
        fake.awaitResult();
        fake.release();
        join(worker);
        fake.awaitDisconnect();
        join(fake.io);
        check(fake.results.equals(List.of("failed")), "one failure");
        check(fake.opens == 1 && fake.connects == 0 && fake.sends == 0, "no connect");
        check(fake.disconnects == 1, "one disconnect");
    }

    private static void deadline() throws Exception {
        Fake fake = new Fake();
        fake.hold = true;
        fake.answer(200, Map.of(), OK);
        AtomicLong now = new AtomicLong(0);
        UpdateRequest request = request(fake, () -> true, now::get);
        Thread worker = new Thread(() -> fake.publish(request.fetch().status), "probe-deadline");
        worker.start();
        fake.awaitHold();
        now.set(5000);
        fake.awaitResult();
        check(fake.results.equals(List.of("failed")), "failed");
        check(worker.isAlive() || fake.held(), "still hanging");
        fake.awaitDisconnect();
        check(fake.held(), "disconnect before release");
        fake.release();
        join(worker);
        join(fake.io);
        check(fake.results.equals(List.of("failed")), "one answer");
        fake.awaitClose();
        check(fake.closes >= 1, "close");
        check(fake.disconnects == 1, "disconnect");
    }

    private static void offline() throws Exception {
        Fake fake = new Fake();
        fake.answer(200, Map.of(), OK);
        UpdateRequest.Result missing = request(fake, () -> false, UpdateRequest::monotonicMillis).fetch();
        check(missing.status.equals("offline"), "offline");
        check(fake.opens == 0 && fake.sends == 0, "no open");
        UpdateRequest.Result denied = request(fake, () -> { throw new RuntimeException("denied"); }, UpdateRequest::monotonicMillis).fetch();
        check(denied.status.equals("offline"), "denied");
    }

    private static void tls() throws Exception {
        Fake fake = new Fake();
        fake.tls = true;
        UpdateRequest.Result result = request(fake, () -> true, UpdateRequest::monotonicMillis).fetch();
        check(result.status.equals("failed"), "failed");
        check(fake.opens == 1, "opened");
    }

    private static void invalidCode() throws Exception {
        for (String body : List.of(
                "{\"versionCode\":0}\n",
                "{\"versionCode\":01}\n",
                "{\"versionCode\":2100000001}\n",
                "{\"versionCode\":-1}\n",
                "{\"versionCode\":\"100200\"}\n")) {
            Fake fake = new Fake();
            byte[] bytes = body.getBytes(StandardCharsets.US_ASCII);
            fake.answer(200, Map.of(), bytes);
            check(request(fake, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), body);
        }
    }

    private static void duplicates() throws Exception {
        Fake fake = new Fake();
        byte[] bytes = "{\"versionCode\":100200,\"versionCode\":100201}\n".getBytes(StandardCharsets.US_ASCII);
        fake.answer(200, Map.of(), bytes);
        check(request(fake, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "duplicate");
        Fake extra = new Fake();
        extra.answer(200, Map.of(), "{\"versionCode\":100200,\"extra\":1}\n".getBytes(StandardCharsets.US_ASCII));
        check(request(extra, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "extra");
    }

    private static void partial() throws Exception {
        Fake fake = new Fake();
        fake.answer(200, Map.of("Content-Length", "24"), "{\"versionCode\":100".getBytes(StandardCharsets.US_ASCII));
        check(request(fake, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "partial");
        Fake cut = new Fake();
        cut.answer(200, Map.of(), "{\"versionCode\":100200}".getBytes(StandardCharsets.US_ASCII));
        check(request(cut, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "no lf");
    }

    private static void oversized() throws Exception {
        Fake fake = new Fake();
        byte[] bytes = new byte[4096];
        java.util.Arrays.fill(bytes, (byte) 'a');
        fake.answer(200, Map.of(), bytes);
        check(request(fake, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "65");
        check(fake.readBytes == 65, "stop");
        fake.awaitClose();
        check(fake.closes >= 1, "close");
        Fake declared = new Fake();
        declared.answer(200, Map.of("Content-Length", "65"), OK);
        check(request(declared, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "declared");
    }

    private static void parse() {
        check(UpdateRequest.parse(OK) == 100200, "ok");
        check(UpdateRequest.parse("{\"versionCode\":1}\n".getBytes(StandardCharsets.US_ASCII)) == 1, "one");
        check(UpdateRequest.parse("{\"versionCode\":2100000000}\n".getBytes(StandardCharsets.US_ASCII)) == 2100000000, "max");
        check(UpdateRequest.parse("{\"versionCode\":100200} \n".getBytes(StandardCharsets.US_ASCII)) == null, "space");
        check(UpdateRequest.parse("{\"versionCode\":100200}\n\n".getBytes(StandardCharsets.US_ASCII)) == null, "trail");
    }

    private static void close() throws Exception {
        Fake ok = new Fake();
        ok.answer(200, Map.of(), OK);
        check(request(ok, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("checked"), "ok");
        ok.awaitClose();
        check(ok.closes >= 1, "success close");
        Fake over = new Fake();
        byte[] bytes = new byte[4096];
        java.util.Arrays.fill(bytes, (byte) 'a');
        over.answer(200, Map.of(), bytes);
        check(request(over, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "over");
        over.awaitClose();
        check(over.closes >= 1, "oversize close");
        Fake error = new Fake();
        error.failRead = true;
        error.answer(200, Map.of(), OK);
        check(request(error, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "read");
        error.awaitClose();
        check(error.closes >= 1, "error close");
    }

    private static void badLength() throws Exception {
        Fake negative = new Fake();
        negative.answer(200, Map.of("Content-Length", "-1"), OK);
        check(request(negative, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "negative");
        Fake text = new Fake();
        text.answer(200, Map.of("Content-Length", "nope"), OK);
        check(request(text, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "text");
        Fake empty = new Fake();
        empty.answer(200, Map.of("Content-Length", ""), OK);
        check(request(empty, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "empty");
        Fake plus = new Fake();
        plus.answer(200, Map.of("Content-Length", "+23"), OK);
        check(OK.length == 23, "23");
        check(request(plus, () -> true, UpdateRequest::monotonicMillis).fetch().status.equals("failed"), "plus");
    }

    private static void lateEof() throws Exception {
        Fake fake = new Fake();
        AtomicLong now = new AtomicLong(0);
        fake.lateEof = now;
        fake.answer(200, Map.of("Content-Length", "23"), OK);
        UpdateRequest.Result result = request(fake, () -> true, () ->
                now.get() >= 5100 && Thread.currentThread().getName().contains("Io") ? 5100 : 0).fetch();
        check(result.status.equals("failed"), "failed");
        fake.awaitDisconnect();
        check(fake.disconnects == 1, "disconnect");
    }

    private static UpdateRequest request(Fake fake, UpdateRequest.Link link, UpdateRequest.Clock clock) {
        return new UpdateRequest(fake, clock, link, URL);
    }

    private static void join(Thread worker) throws InterruptedException {
        worker.join(WAIT_MS);
        check(!worker.isAlive(), "joined");
    }

    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }

    private static final class InventedCookies extends CookieHandler {
        @Override
        public Map<String, List<String>> get(URI uri, Map<String, List<String>> requestHeaders) {
            return Map.of("Cookie", List.of("invented=1"));
        }

        @Override
        public void put(URI uri, Map<String, List<String>> responseHeaders) {}
    }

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
        final List<String> asked = new ArrayList<>();
        final List<Boolean> followRedirects = new ArrayList<>();
        final List<Boolean> caches = new ArrayList<>();
        final List<Integer> connectTimeouts = new ArrayList<>();
        final List<Integer> readTimeouts = new ArrayList<>();
        final List<String> methods = new ArrayList<>();
        final List<String> results = new ArrayList<>();
        final Map<String, String> headers = new LinkedHashMap<>();
        Answer reply;
        boolean tls;
        boolean hold;
        boolean failRead;
        boolean installCookiesOnOpen;
        AtomicLong lateEof;
        int opens;
        int connects;
        int sends;
        int reads;
        int readBytes;
        Thread io;
        int disconnects;
        int closes;
        private final Object gate = new Object();
        private boolean entered;
        private boolean released;

        void publish(String status) {
            synchronized (gate) {
                results.add(status);
                gate.notifyAll();
            }
        }

        void answer(int status, Map<String, String> headers, byte[] body) {
            InputStream stream = failRead ? new FailStream() : new ByteArrayInputStream(body);
            if (lateEof != null) stream = new LateEofStream(stream, lateEof);
            reply = new Answer(status, headers, stream);
        }

        void awaitHold() throws InterruptedException {
            await(() -> entered, "hold");
        }

        void awaitResult() throws InterruptedException {
            await(() -> !results.isEmpty(), "settle");
        }

        void awaitClose() throws InterruptedException {
            await(() -> closes > 0, "close");
        }

        void awaitDisconnect() throws InterruptedException {
            await(() -> disconnects > 0, "disconnect");
        }

        boolean held() {
            synchronized (gate) {
                return entered && !released;
            }
        }

        void release() {
            synchronized (gate) {
                released = true;
                gate.notifyAll();
            }
        }

        void awaitBody() throws IOException {
            synchronized (gate) {
                entered = true;
                gate.notifyAll();
                long end = System.nanoTime() + HOLD_MS * 1_000_000L;
                while (!released) {
                    long left = end - System.nanoTime();
                    if (left <= 0) throw new IOException("hold");
                    try {
                        gate.wait(Math.max(1, left / 1_000_000L));
                    } catch (InterruptedException error) {
                        throw new IOException(error);
                    }
                }
            }
        }

        private void await(Check check, String label) throws InterruptedException {
            long end = System.nanoTime() + WAIT_MS * 1_000_000L;
            synchronized (gate) {
                while (!check.ok()) {
                    long left = end - System.nanoTime();
                    if (left <= 0) throw new AssertionError(label);
                    gate.wait(Math.max(1, left / 1_000_000L));
                }
            }
        }

        @Override
        public HttpsURLConnection open(java.net.URL url) throws IOException {
            io = Thread.currentThread();
            opens++;
            asked.add(url.toString());
            if (installCookiesOnOpen) CookieHandler.setDefault(new InventedCookies());
            if (tls) throw new SSLHandshakeException("tls");
            if (reply == null) throw new IOException("missing");
            InputStream body = hold ? new HoldStream(reply.body, this) : reply.body;
            return new FakeConnection(url, reply.status, reply.headers, body, this);
        }

        private interface Check {
            boolean ok();
        }
    }

    private static final class HoldStream extends InputStream {
        private final InputStream in;
        private final Fake owner;
        private boolean waited;
        HoldStream(InputStream in, Fake owner) {
            this.in = in;
            this.owner = owner;
        }
        @Override public int read(byte[] buf, int off, int len) throws IOException {
            if (!waited) {
                waited = true;
                owner.awaitBody();
            }
            return in.read(buf, off, len);
        }
        @Override public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xff;
        }
        @Override public void close() throws IOException {
            owner.release();
            in.close();
        }
    }

    private static final class LateEofStream extends InputStream {
        private final InputStream in;
        private final AtomicLong now;
        LateEofStream(InputStream in, AtomicLong now) {
            this.in = in;
            this.now = now;
        }
        @Override public int read(byte[] buf, int off, int len) throws IOException {
            int n = in.read(buf, off, len);
            if (n < 0) now.set(5100);
            return n;
        }
        @Override public int read() throws IOException {
            int n = in.read();
            if (n < 0) now.set(5100);
            return n;
        }
    }

    private static final class FailStream extends InputStream {
        @Override public int read() throws IOException {
            throw new IOException("read");
        }
    }

    private static final class FakeConnection extends HttpsURLConnection {
        private final int status;
        private final Map<String, String> headers;
        private final InputStream body;
        private final Fake owner;
        FakeConnection(java.net.URL url, int status, Map<String, String> headers, InputStream body, Fake owner) {
            super(url);
            this.status = status;
            this.headers = headers;
            this.body = body;
            this.owner = owner;
        }
        @Override public void setInstanceFollowRedirects(boolean follow) { owner.followRedirects.add(follow); }
        @Override public void setUseCaches(boolean cache) { owner.caches.add(cache); }
        @Override public void setConnectTimeout(int timeout) { owner.connectTimeouts.add(timeout); }
        @Override public void setReadTimeout(int timeout) { owner.readTimeouts.add(timeout); }
        @Override public void setRequestMethod(String method) { owner.methods.add(method); }
        @Override public void setRequestProperty(String key, String value) { owner.headers.put(key, value); }
        @Override public void connect() { owner.connects++; }
        @Override public int getResponseCode() {
            owner.sends++;
            return status;
        }
        @Override public String getHeaderField(String name) {
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if (entry.getKey().equalsIgnoreCase(name)) return entry.getValue();
            }
            return null;
        }
        @Override public InputStream getInputStream() {
            owner.reads++;
            return new CountingStream(body, owner);
        }
        @Override public void disconnect() {
            synchronized (owner.gate) {
                owner.disconnects++;
                owner.gate.notifyAll();
            }
        }
        @Override public boolean usingProxy() { return false; }
        @Override public String getCipherSuite() { return "TLS_FAKE"; }
        @Override public java.security.cert.Certificate[] getLocalCertificates() { return null; }
        @Override public java.security.cert.Certificate[] getServerCertificates() { return new java.security.cert.Certificate[0]; }
    }

    private static final class CountingStream extends InputStream {
        private final InputStream in;
        private final Fake owner;
        CountingStream(InputStream in, Fake owner) {
            this.in = in;
            this.owner = owner;
        }
        @Override public int read(byte[] buf, int off, int len) throws IOException {
            int n = in.read(buf, off, len);
            if (n > 0) owner.readBytes += n;
            return n;
        }
        @Override public int read() throws IOException {
            int n = in.read();
            if (n >= 0) owner.readBytes++;
            return n;
        }
        @Override public void close() throws IOException {
            owner.closes++;
            in.close();
            synchronized (owner.gate) {
                owner.gate.notifyAll();
            }
        }
    }
}
