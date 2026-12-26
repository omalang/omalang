package com.omalang.app;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * List and command decoder for course downloads. Pure Java: no Android APIs,
 * no network. The packaged list is trusted only when its exact bytes match
 * the pin.
 */
final class CourseContract {
    static final int BASE_LIMIT = 1024;
    static final int RECORD_LIMIT = 68;
    static final long MAX_SAFE = 9007199254740991L;
    private static final Pattern HEX64 = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern VERSION = Pattern.compile("[0-9a-f]{8}");
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{1,96}");
    private static final Pattern SENTENCE = Pattern.compile("[A-Za-z0-9._-]{1,96}");

    private CourseContract() {}

    static final class Fault extends Exception {
        final String code;
        Fault(String code) {
            this.code = code;
        }
    }

    static final class Part {
        final String tag;
        final String asset;
        final long bytes;
        final long expanded;
        final long files;
        final String sha256;
        final String sums;

        Part(String tag, String asset, long bytes, long expanded, long files, String sha256, String sums) {
            this.tag = tag;
            this.asset = asset;
            this.bytes = bytes;
            this.expanded = expanded;
            this.files = files;
            this.sha256 = sha256;
            this.sums = sums;
        }
    }

    static final class Record {
        final String id;
        final String lang;
        final String version;
        final String sentenceVersion;
        final String context;
        final String starter;
        final Part lessons;
        final Part sentences;

        Record(String id, String lang, String version, String sentenceVersion, String context, String starter, Part lessons, Part sentences) {
            this.id = id;
            this.lang = lang;
            this.version = version;
            this.sentenceVersion = sentenceVersion;
            this.context = context;
            this.starter = starter;
            this.lessons = lessons;
            this.sentences = sentences;
        }
    }

    static final class Catalog {
        final String digest;
        final List<String> order;
        final Map<String, String> offers;
        final Map<String, Record> records;

        Catalog(String digest, List<String> order, Map<String, String> offers, Map<String, Record> records) {
            this.digest = digest;
            this.order = order;
            this.offers = offers;
            this.records = records;
        }

        Record offer(String lang) {
            String id = offers.get(lang);
            return id == null ? null : records.get(id);
        }
    }

    static final class Request {
        final String op;
        final String lang;
        final String target;
        final Long revision;
        final List<String> keep;
        final String through;
        final String id;
        final boolean idPresent;

        Request(String op, String lang, String target, Long revision, List<String> keep, String through, String id, boolean idPresent) {
            this.op = op;
            this.lang = lang;
            this.target = target;
            this.revision = revision;
            this.keep = keep;
            this.through = through;
            this.id = id;
            this.idPresent = idPresent;
        }
    }

    static String sha256(byte[] bytes) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder hex = new StringBuilder(64);
            for (byte value : digest) hex.append(String.format("%02x", value));
            return hex.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    static Catalog readList(byte[] bytes, String pin) throws Fault {
        if (bytes == null || pin == null || !HEX64.matcher(pin).matches()) throw new Fault("update");
        String digest = sha256(bytes);
        if (!digest.equals(pin)) throw new Fault("update");
        Object parsed = Json.parse(new String(bytes, StandardCharsets.UTF_8));
        Map<String, Object> root = object(parsed);
        only(root, "v", "order", "offers", "records");
        if (!Long.valueOf(1).equals(root.get("v"))) throw new Fault("update");
        List<Object> orderRaw = array(root.get("order"));
        if (orderRaw.isEmpty()) throw new Fault("update");
        List<String> order = new ArrayList<>();
        for (Object item : orderRaw) {
            String lang = string(item);
            if (!lang.equals("fi") && !lang.equals("sv")) throw new Fault("update");
            if (order.contains(lang)) throw new Fault("update");
            order.add(lang);
        }
        Map<String, Object> offersRaw = object(root.get("offers"));
        Map<String, Object> recordsRaw = object(root.get("records"));
        if (offersRaw.size() != order.size()) throw new Fault("update");
        Map<String, String> offers = new LinkedHashMap<>();
        for (String lang : order) {
            if (!offersRaw.containsKey(lang)) throw new Fault("update");
            String id = string(offersRaw.get(lang));
            if (!HEX64.matcher(id).matches()) throw new Fault("update");
            offers.put(lang, id);
        }
        for (String lang : offersRaw.keySet()) {
            if (!order.contains(lang)) throw new Fault("update");
        }
        Map<String, Record> records = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : recordsRaw.entrySet()) {
            String id = entry.getKey();
            if (!HEX64.matcher(id).matches() || records.containsKey(id)) throw new Fault("update");
            Record record = readRecord(id, object(entry.getValue()));
            if (!id.equals(recordId(object(entry.getValue())))) throw new Fault("update");
            records.put(id, record);
        }
        for (Map.Entry<String, String> offer : offers.entrySet()) {
            Record record = records.get(offer.getValue());
            if (record == null || !record.lang.equals(offer.getKey())) throw new Fault("update");
        }
        return new Catalog(digest, Collections.unmodifiableList(order), Collections.unmodifiableMap(offers), Collections.unmodifiableMap(records));
    }

    private static Record readRecord(String id, Map<String, Object> raw) throws Fault {
        only(raw, "lang", "version", "sentenceVersion", "context", "starter", "lessons", "sentences");
        String lang = string(raw.get("lang"));
        if (!lang.equals("fi") && !lang.equals("sv")) throw new Fault("update");
        String version = string(raw.get("version"));
        if (!VERSION.matcher(version).matches()) throw new Fault("update");
        String sentenceVersion = string(raw.get("sentenceVersion"));
        if (!SENTENCE.matcher(sentenceVersion).matches()) throw new Fault("update");
        String context = string(raw.get("context"));
        if (!HEX64.matcher(context).matches()) throw new Fault("update");
        String starter = null;
        if (raw.get("starter") != null) {
            starter = string(raw.get("starter"));
            if (!HEX64.matcher(starter).matches()) throw new Fault("update");
        }
        return new Record(id, lang, version, sentenceVersion, context, starter, readPart(object(raw.get("lessons"))), readPart(object(raw.get("sentences"))));
    }

    private static Part readPart(Map<String, Object> raw) throws Fault {
        only(raw, "tag", "asset", "bytes", "expanded", "files", "sha256", "sums");
        String tag = string(raw.get("tag"));
        String asset = string(raw.get("asset"));
        if (!TOKEN.matcher(tag).matches() || !asset.equals(tag + ".tar.gz")) throw new Fault("update");
        long bytes = positive(raw.get("bytes"));
        long expanded = positive(raw.get("expanded"));
        long files = positive(raw.get("files"));
        String sha256 = string(raw.get("sha256"));
        String sums = string(raw.get("sums"));
        if (!HEX64.matcher(sha256).matches() || !HEX64.matcher(sums).matches()) throw new Fault("update");
        return new Part(tag, asset, bytes, expanded, files, sha256, sums);
    }

    static String recordId(Map<String, Object> record) {
        return sha256(Json.canonical(record).getBytes(StandardCharsets.UTF_8));
    }

    static Request readRequest(byte[] raw, int recordCount) throws Fault {
        if (raw == null) throw new Fault("invalid");
        int limit = BASE_LIMIT + RECORD_LIMIT * Math.max(0, recordCount);
        if (raw.length > limit) throw new Fault("invalid");
        Object parsed;
        try {
            parsed = Json.parse(new String(raw, StandardCharsets.UTF_8));
        } catch (Fault fault) {
            throw new Fault("invalid");
        }
        Map<String, Object> root;
        try {
            root = object(parsed);
        } catch (Fault fault) {
            throw new Fault("invalid");
        }
        String op = text(root.get("op"));
        if (op == null) throw new Fault("invalid");
        if (!root.containsKey("v") || !Long.valueOf(1).equals(root.get("v"))) throw new Fault("invalid");
        String lang = text(root.get("lang"));
        if (lang == null || (!lang.equals("fi") && !lang.equals("sv"))) throw new Fault("invalid");
        switch (op) {
            case "status":
                onlyInvalid(root, "v", "op", "lang");
                return new Request(op, lang, null, null, null, null, null, false);
            case "start":
            case "retry":
                onlyInvalid(root, "v", "op", "lang", "target", "revision");
                return new Request(op, lang, hexId(root.get("target")), revision(root.get("revision")), null, null, null, false);
            case "remove":
                onlyInvalid(root, "v", "op", "lang", "target", "revision", "keep");
                return new Request(op, lang, hexId(root.get("target")), revision(root.get("revision")), keep(root.get("keep")), null, null, false);
            case "activate":
                onlyInvalid(root, "v", "op", "lang", "target", "revision", "keep", "through");
                String through = text(root.get("through"));
                if (through == null || (!through.equals("lessons") && !through.equals("both"))) throw new Fault("invalid");
                return new Request(op, lang, hexId(root.get("target")), revision(root.get("revision")), keep(root.get("keep")), through, null, false);
            case "view":
                onlyInvalid(root, "v", "op", "lang", "target", "revision", "keep", "id");
                if (!root.containsKey("id")) throw new Fault("invalid");
                String id = null;
                if (root.get("id") != null) id = hexId(root.get("id"));
                return new Request(op, lang, hexId(root.get("target")), revision(root.get("revision")), keep(root.get("keep")), null, id, true);
            default:
                throw new Fault("invalid");
        }
    }

    private static String hexId(Object value) throws Fault {
        String id = text(value);
        if (id == null || !HEX64.matcher(id).matches()) throw new Fault("invalid");
        return id;
    }

    private static long revision(Object value) throws Fault {
        if (!(value instanceof Long)) throw new Fault("invalid");
        long revision = (Long) value;
        if (revision < 0 || revision > MAX_SAFE) throw new Fault("invalid");
        return revision;
    }

    private static List<String> keep(Object value) throws Fault {
        List<Object> raw = arrayInvalid(value);
        List<String> keep = new ArrayList<>();
        String previous = null;
        for (Object item : raw) {
            String id = hexId(item);
            if (previous != null && id.compareTo(previous) <= 0) throw new Fault("invalid");
            keep.add(id);
            previous = id;
        }
        return keep;
    }

    private static void only(Map<String, Object> object, String... keys) throws Fault {
        try {
            onlyInvalid(object, keys);
        } catch (Fault fault) {
            throw new Fault("update");
        }
    }

    private static void onlyInvalid(Map<String, Object> object, String... keys) throws Fault {
        if (object.size() != keys.length) throw new Fault("invalid");
        for (String key : keys) {
            if (!object.containsKey(key)) throw new Fault("invalid");
        }
    }

    private static Map<String, Object> object(Object value) throws Fault {
        if (!(value instanceof Map)) throw new Fault("invalid");
        @SuppressWarnings("unchecked")
        Map<String, Object> map = (Map<String, Object>) value;
        return map;
    }

    private static List<Object> array(Object value) throws Fault {
        if (!(value instanceof List)) throw new Fault("update");
        @SuppressWarnings("unchecked")
        List<Object> list = (List<Object>) value;
        return list;
    }

    private static List<Object> arrayInvalid(Object value) throws Fault {
        if (!(value instanceof List)) throw new Fault("invalid");
        @SuppressWarnings("unchecked")
        List<Object> list = (List<Object>) value;
        return list;
    }

    private static String string(Object value) throws Fault {
        if (!(value instanceof String) || ((String) value).isEmpty()) throw new Fault("update");
        return (String) value;
    }

    private static String text(Object value) {
        return value instanceof String ? (String) value : null;
    }

    private static long positive(Object value) throws Fault {
        if (!(value instanceof Long)) throw new Fault("update");
        long number = (Long) value;
        if (number <= 0 || number > MAX_SAFE) throw new Fault("update");
        return number;
    }

    /** Strict JSON for the contract: objects, arrays, strings, integers, null. */
    static final class Json {
        private final String text;
        private int at;

        private Json(String text) {
            this.text = text;
        }

        static Object parse(String text) throws Fault {
            Json json = new Json(text);
            Object value = json.value();
            json.space();
            if (json.at != text.length()) throw new Fault("invalid");
            return value;
        }

        static String canonical(Object value) {
            StringBuilder out = new StringBuilder();
            write(out, value);
            return out.toString();
        }

        private static void write(StringBuilder out, Object value) {
            if (value == null) {
                out.append("null");
            } else if (value instanceof String) {
                quote(out, (String) value);
            } else if (value instanceof Long || value instanceof Integer) {
                out.append(value.toString());
            } else if (value instanceof Boolean) {
                out.append(value.toString());
            } else if (value instanceof List) {
                out.append('[');
                List<?> list = (List<?>) value;
                for (int i = 0; i < list.size(); i++) {
                    if (i > 0) out.append(',');
                    write(out, list.get(i));
                }
                out.append(']');
            } else if (value instanceof Map) {
                @SuppressWarnings("unchecked")
                Map<String, Object> map = (Map<String, Object>) value;
                List<String> keys = new ArrayList<>(map.keySet());
                Collections.sort(keys);
                out.append('{');
                for (int i = 0; i < keys.size(); i++) {
                    if (i > 0) out.append(',');
                    quote(out, keys.get(i));
                    out.append(':');
                    write(out, map.get(keys.get(i)));
                }
                out.append('}');
            } else {
                throw new IllegalArgumentException("unsupported json");
            }
        }

        private static void quote(StringBuilder out, String value) {
            out.append('"');
            for (int i = 0; i < value.length(); i++) {
                char ch = value.charAt(i);
                switch (ch) {
                    case '"': out.append("\\\""); break;
                    case '\\': out.append("\\\\"); break;
                    case '\b': out.append("\\b"); break;
                    case '\f': out.append("\\f"); break;
                    case '\n': out.append("\\n"); break;
                    case '\r': out.append("\\r"); break;
                    case '\t': out.append("\\t"); break;
                    default:
                        if (ch < 0x20) out.append(String.format("\\u%04x", (int) ch));
                        else out.append(ch);
                }
            }
            out.append('"');
        }

        private Object value() throws Fault {
            space();
            if (at >= text.length()) throw new Fault("invalid");
            char ch = text.charAt(at);
            if (ch == '{') return object();
            if (ch == '[') return array();
            if (ch == '"') return string();
            if (ch == 'n') return literal("null", null);
            if (ch == 't') return literal("true", Boolean.TRUE);
            if (ch == 'f') return literal("false", Boolean.FALSE);
            if (ch == '-' || (ch >= '0' && ch <= '9')) return number();
            throw new Fault("invalid");
        }

        private Map<String, Object> object() throws Fault {
            at++;
            Map<String, Object> map = new LinkedHashMap<>();
            space();
            if (peek('}')) {
                at++;
                return map;
            }
            while (true) {
                space();
                if (at >= text.length() || text.charAt(at) != '"') throw new Fault("invalid");
                String key = string();
                if (map.containsKey(key)) throw new Fault("invalid");
                space();
                if (!peek(':')) throw new Fault("invalid");
                at++;
                map.put(key, value());
                space();
                if (peek('}')) {
                    at++;
                    return map;
                }
                if (!peek(',')) throw new Fault("invalid");
                at++;
            }
        }

        private List<Object> array() throws Fault {
            at++;
            List<Object> list = new ArrayList<>();
            space();
            if (peek(']')) {
                at++;
                return list;
            }
            while (true) {
                list.add(value());
                space();
                if (peek(']')) {
                    at++;
                    return list;
                }
                if (!peek(',')) throw new Fault("invalid");
                at++;
            }
        }

        private String string() throws Fault {
            at++;
            StringBuilder out = new StringBuilder();
            while (at < text.length()) {
                char ch = text.charAt(at++);
                if (ch == '"') return out.toString();
                if (ch == '\\') {
                    if (at >= text.length()) throw new Fault("invalid");
                    char esc = text.charAt(at++);
                    switch (esc) {
                        case '"':
                        case '\\':
                        case '/': out.append(esc); break;
                        case 'b': out.append('\b'); break;
                        case 'f': out.append('\f'); break;
                        case 'n': out.append('\n'); break;
                        case 'r': out.append('\r'); break;
                        case 't': out.append('\t'); break;
                        case 'u':
                            if (at + 4 > text.length()) throw new Fault("invalid");
                            int code = 0;
                            for (int i = 0; i < 4; i++) {
                                int digit = Character.digit(text.charAt(at + i), 16);
                                if (digit < 0) throw new Fault("invalid");
                                code = (code << 4) + digit;
                            }
                            out.append((char) code);
                            at += 4;
                            break;
                        default: throw new Fault("invalid");
                    }
                } else if (ch < 0x20) {
                    throw new Fault("invalid");
                } else {
                    out.append(ch);
                }
            }
            throw new Fault("invalid");
        }

        private Object number() throws Fault {
            int start = at;
            if (peek('-')) at++;
            if (at >= text.length() || text.charAt(at) < '0' || text.charAt(at) > '9') throw new Fault("invalid");
            if (text.charAt(at) == '0') at++;
            else while (at < text.length() && text.charAt(at) >= '0' && text.charAt(at) <= '9') at++;
            if (at < text.length() && (text.charAt(at) == '.' || text.charAt(at) == 'e' || text.charAt(at) == 'E')) throw new Fault("invalid");
            String raw = text.substring(start, at);
            try {
                long value = Long.parseLong(raw);
                if (value > MAX_SAFE || value < -MAX_SAFE) throw new Fault("invalid");
                return value;
            } catch (NumberFormatException error) {
                throw new Fault("invalid");
            }
        }

        private Object literal(String word, Object value) throws Fault {
            if (!text.startsWith(word, at)) throw new Fault("invalid");
            at += word.length();
            return value;
        }

        private void space() {
            while (at < text.length()) {
                char ch = text.charAt(at);
                if (ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t') at++;
                else break;
            }
        }

        private boolean peek(char ch) {
            return at < text.length() && text.charAt(at) == ch;
        }
    }
}
