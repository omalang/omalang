package com.omalang.app;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/** Test-only caller. Not packaged in the app. */
public final class ContractProbe {
    public static void main(String[] args) throws Exception {
        Path dir = Path.of(args[0]);
        byte[] list = Files.readAllBytes(Path.of(args[1]));
        String pin = args[2];
        boolean downloads = args.length < 4 || !args[3].equals("bundled");
        long[] free = { 1L << 40 };
        boolean[] online = { true };
        CourseStore store;
        try {
            store = open(dir, list, pin, downloads, free, online);
        } catch (CourseContract.Fault fault) {
            System.out.println("{\"ok\":false,\"error\":\"update\"}");
            return;
        }
        String request = args.length > 4 ? args[4] : "";
        if (request.equals("race")) {
            race(store, list, pin);
            return;
        }
        if (request.startsWith("scenario:")) {
            scenario(request.substring("scenario:".length()), dir, list, pin, free, online);
            return;
        }
        System.out.println(store.call(request.getBytes(StandardCharsets.UTF_8)));
    }

    private static CourseStore open(Path dir, byte[] list, String pin, boolean downloads, long[] free, boolean[] online) throws Exception {
        return new CourseStore(dir, list, pin, downloads, () -> free[0], () -> online[0]);
    }

    private static void race(CourseStore store, byte[] list, String pin) throws Exception {
        CourseContract.Catalog catalog = CourseContract.readList(list, pin);
        String target = catalog.offers.get("fi");
        String start = "{\"v\":1,\"op\":\"start\",\"lang\":\"fi\",\"target\":\"" + target + "\",\"revision\":0}";
        Thread first = new Thread(() -> System.out.println(store.call(start.getBytes(StandardCharsets.UTF_8))));
        Thread second = new Thread(() -> System.out.println(store.call(start.getBytes(StandardCharsets.UTF_8))));
        first.start();
        second.start();
        first.join();
        second.join();
    }

    private static void scenario(String name, Path dir, byte[] list, String pin, long[] free, boolean[] online) throws Exception {
        CourseContract.Catalog catalog = CourseContract.readList(list, pin);
        CourseStore store = open(dir, list, pin, true, free, online);
        switch (name) {
            case "sequence": sequence(store, catalog, dir, list, pin, free, online); break;
            case "replace-lessons": replaceLessons(store, catalog, dir, list, pin, free, online); break;
            case "revisions": revisions(store, catalog); break;
            case "offer-change": offerChange(dir, list, pin, free, online); break;
            case "released": released(store, catalog, dir, list, pin, free, online); break;
            case "totals": totals(store, catalog, free); break;
            case "offline": offline(dir, list, pin, free, online); break;
            case "unicode": unicode(store, catalog); break;
            case "paused-publish": pausedPublish(store, catalog); break;
            case "independent": independent(dir, list, pin, free, online); break;
            case "reuse-counters": reuseCounters(dir, list, pin, free, online); break;
            case "reuse-release": reuseRelease(dir, list, pin, free, online); break;
            case "update-reserve": updateReserve(dir, list, pin, free, online); break;
            default: throw new AssertionError(name);
        }
        System.out.println(name + "-ok");
    }

    private static void sequence(CourseStore store, CourseContract.Catalog catalog, Path dir, byte[] list, String pin, long[] free, boolean[] online) throws Exception {
        for (String lang : catalog.order) {
            String target = catalog.offers.get(lang);
            Map<String, Object> status = state(store, status(lang));
            check(status.get("phase").equals("idle") && status.get("ready").equals("none"), lang + " fresh");
            long revision = (Long) status.get("revision");
            Map<String, Object> started = state(store, start(lang, target, revision));
            String stale = store.call(start(lang, target, revision).getBytes(StandardCharsets.UTF_8));
            check(stale.contains("\"changed\""), lang + " stale start");
            check(started.get("phase").equals("fetching"), lang + " fetching");
            store.publishVerified(lang, "lessons");
            Map<String, Object> lessons = state(store, status(lang));
            check(lessons.get("ready").equals("lessons") && lessons.get("part").equals("sentences"), lang + " lessons ready");
            long rev = (Long) lessons.get("revision");
            state(store, activate(lang, target, rev, "lessons", "[]"));
            store.interrupt(lang);
            store = open(dir, list, pin, true, free, online);
            Map<String, Object> paused = state(store, status(lang));
            check(paused.get("phase").equals("paused") && paused.get("error").equals("offline"), lang + " relaunch paused");
            rev = (Long) paused.get("revision");
            Map<String, Object> retried = state(store, retry(lang, target, rev));
            check(retried.get("phase").equals("fetching"), lang + " retry");
            store.publishVerified(lang, "sentences");
            Map<String, Object> both = state(store, status(lang));
            check(both.get("ready").equals("both"), lang + " both ready");
            rev = (Long) both.get("revision");
            state(store, activate(lang, target, rev, "both", "[]"));
            Map<String, Object> active = state(store, status(lang));
            rev = (Long) active.get("revision");
            state(store, remove(lang, target, rev, "[]"));
            Map<String, Object> idle = state(store, status(lang));
            check(idle.get("phase").equals("idle") && idle.get("ready").equals("none") && idle.get("active") == null, lang + " removed");
        }
    }

    private static void replaceLessons(CourseStore store, CourseContract.Catalog ignored, Path dir, byte[] listB, String pinB, long[] free, boolean[] online) throws Exception {
        byte[] listA = Files.readAllBytes(dir.resolve("list-a.json"));
        String pinA = new String(Files.readAllBytes(dir.resolve("pin-a.txt")), StandardCharsets.UTF_8).trim();
        CourseContract.Catalog a = CourseContract.readList(listA, pinA);
        store = open(dir, listA, pinA, true, free, online);
        CourseContract.Catalog b = CourseContract.readList(listB, pinB);
        for (String lang : a.order) {
            String idA = a.offers.get(lang);
            installBoth(store, lang, idA);
        }
        store = open(dir, listB, pinB, true, free, online);
        for (String lang : b.order) {
            String idA = a.offers.get(lang);
            String idB = b.offers.get(lang);
            check(!idA.equals(idB), lang + " offer changed");
            Map<String, Object> before = state(store, status(lang));
            long rev = (Long) before.get("revision");
            state(store, start(lang, idB, rev));
            store.publishVerified(lang, "lessons");
            store.publishVerified(lang, "sentences");
            Map<String, Object> ready = state(store, status(lang));
            rev = (Long) ready.get("revision");
            String rejected = store.call(activate(lang, idB, rev, "lessons", "[]").getBytes(StandardCharsets.UTF_8));
            check(rejected.equals("{\"ok\":false,\"error\":\"invalid\"}"), lang + " replace lessons rejected: " + rejected);
            Map<String, Object> after = state(store, status(lang));
            check(after.get("revision").equals(rev), lang + " revision unchanged");
            @SuppressWarnings("unchecked")
            Map<String, Object> active = (Map<String, Object>) after.get("active");
            check(active != null && idA.equals(active.get("id")) && "both".equals(active.get("through")), lang + " A stays active");
        }
    }

    private static void revisions(CourseStore store, CourseContract.Catalog catalog) throws Exception {
        String lang = "fi";
        String target = catalog.offers.get(lang);
        installBoth(store, lang, target);
        Map<String, Object> active = state(store, status(lang));
        long rev = (Long) active.get("revision");
        Map<String, Object> again = state(store, activate(lang, target, rev, "both", "[]"));
        check(again.get("revision").equals(rev), "identical activation is a no-op");
        Map<String, Object> kept = state(store, view(lang, target, rev, "[\"" + target + "\"]", "\"" + target + "\""));
        check(((Long) kept.get("revision")) > rev, "keeping active advances");
        rev = (Long) kept.get("revision");
        Map<String, Object> released = state(store, view(lang, target, rev, "[]", "null"));
        check(((Long) released.get("revision")) > rev, "releasing retained advances");
        check(((List<?>) released.get("retained")).isEmpty(), "released");
        String stale = store.call(remove(lang, target, rev, "[]").getBytes(StandardCharsets.UTF_8));
        check(stale.contains("\"changed\""), "stale after retention");
        rev = (Long) released.get("revision");
        state(store, remove(lang, target, rev, "[]"));
        Map<String, Object> empty = state(store, status(lang));
        rev = (Long) empty.get("revision");
        Map<String, Object> removedAgain = state(store, remove(lang, target, rev, "[]"));
        check(removedAgain.get("revision").equals(rev), "repeated removal is a no-op");
        state(store, start(lang, target, rev));
        store.publishVerified(lang, "lessons");
        store.publishVerified(lang, "sentences");
        Map<String, Object> ready = state(store, status(lang));
        rev = (Long) ready.get("revision");
        Map<String, Object> startAgain = state(store, start(lang, target, rev));
        check(startAgain.get("revision").equals(rev), "start while awaiting activation is a no-op");
    }

    private static void offerChange(Path dir, byte[] listB, String pinB, long[] free, boolean[] online) throws Exception {
        byte[] listA = Files.readAllBytes(dir.resolve("list-a.json"));
        String pinA = new String(Files.readAllBytes(dir.resolve("pin-a.txt")), StandardCharsets.UTF_8).trim();
        CourseContract.Catalog a = CourseContract.readList(listA, pinA);
        CourseStore store = open(dir, listA, pinA, true, free, online);
        CourseContract.Catalog b = CourseContract.readList(listB, pinB);
        Map<String, Long> before = new java.util.LinkedHashMap<>();
        for (String lang : a.order) {
            installBoth(store, lang, a.offers.get(lang));
            before.put(lang, (Long) state(store, status(lang)).get("revision"));
        }
        store = open(dir, listB, pinB, true, free, online);
        for (String lang : b.order) {
            Map<String, Object> changed = state(store, status(lang));
            check(((Long) changed.get("revision")) > before.get(lang), lang + " offer change advances revision");
            CourseContract.Record offer = b.offer(lang);
            check(changed.get("total").equals(offer.lessons.bytes), lang + " B needs only lessons: " + changed.get("total"));
            check(changed.get("ready").equals("none"), lang + " reused sentences alone stay none");
            long rev = (Long) changed.get("revision");
            String denied = store.call(activate(lang, offer.id, rev, "both", "[]").getBytes(StandardCharsets.UTF_8));
            check(denied.contains("\"invalid\""), lang + " no activation without consent");
            state(store, start(lang, offer.id, rev));
            store.publishVerified(lang, "lessons");
            Map<String, Object> both = state(store, status(lang));
            check(both.get("ready").equals("both"), lang + " lessons verify straight to both");
        }
    }

    private static void released(CourseStore store, CourseContract.Catalog catalog, Path dir, byte[] list, String pin, long[] free, boolean[] online) throws Exception {
        byte[] listB = Files.readAllBytes(dir.resolve("list-b.json"));
        String pinB = new String(Files.readAllBytes(dir.resolve("pin-b.txt")), StandardCharsets.UTF_8).trim();
        byte[] listC = Files.readAllBytes(dir.resolve("list-c.json"));
        String pinC = new String(Files.readAllBytes(dir.resolve("pin-c.txt")), StandardCharsets.UTF_8).trim();
        CourseContract.Catalog b = CourseContract.readList(listB, pinB);
        CourseContract.Catalog c = CourseContract.readList(listC, pinC);
        for (String lang : catalog.order) {
            installBoth(store, lang, catalog.offers.get(lang));
        }
        store = open(dir, listB, pinB, true, free, online);
        for (String lang : b.order) {
            String idA = catalog.offers.get(lang);
            String idB = b.offers.get(lang);
            Map<String, Object> status = state(store, status(lang));
            long rev = (Long) status.get("revision");
            state(store, start(lang, idB, rev));
            store.publishVerified(lang, "lessons");
            store.publishVerified(lang, "sentences");
            status = state(store, status(lang));
            rev = (Long) status.get("revision");
            String keepA = "[\"" + idA + "\"]";
            Map<String, Object> activated = state(store, activate(lang, idB, rev, "both", keepA));
            check(idB.equals(activeId(activated)), lang + " B active");
            check(retainedHas(activated, idA), lang + " A retained");
            rev = (Long) activated.get("revision");
            state(store, view(lang, idB, rev, keepA, "\"" + idA + "\""));
            status = state(store, status(lang));
            rev = (Long) status.get("revision");
            Map<String, Object> released = state(store, view(lang, idB, rev, "[]", "null"));
            check(((List<?>) released.get("retained")).isEmpty(), lang + " A released");
        }
        store = open(dir, listC, pinC, true, free, online);
        for (String lang : c.order) {
            CourseContract.Record offer = c.offer(lang);
            Map<String, Object> status = state(store, status(lang));
            check(status.get("total").equals(offer.lessons.bytes + offer.sentences.bytes), lang + " released parts not reused");
            check(status.get("ready").equals("none"), lang + " released ready none");
        }
    }

    private static void totals(CourseStore store, CourseContract.Catalog catalog, long[] free) throws Exception {
        String target = catalog.offers.get("fi");
        Map<String, Object> fresh = state(store, status("fi"));
        check(fresh.get("total").equals(3000L) && fresh.get("received").equals(0L), "fresh totals");
        long needFresh = (Long) fresh.get("need");
        state(store, start("fi", target, (Long) fresh.get("revision")));
        store.noteBytes("fi", "lessons", 400);
        Map<String, Object> partial = state(store, status("fi"));
        check(partial.get("received").equals(400L) && partial.get("total").equals(3000L), "partial received");
        check(((Long) partial.get("need")) == needFresh - 400, "partial reduces need");
        store.publishVerified("fi", "lessons");
        Map<String, Object> lessons = state(store, status("fi"));
        check(lessons.get("total").equals(3000L) && lessons.get("received").equals(1000L), "lessons keep total");
        long fiNeed = (Long) lessons.get("need");
        Map<String, Object> svIdle = state(store, status("sv"));
        long svNeed = (Long) svIdle.get("need");
        free[0] = fiNeed + 1000;
        Map<String, Object> reserved = state(store, status("sv"));
        check(((Long) reserved.get("short")) == Math.max(0, svNeed - 1000), "other language reservation");
        free[0] = 1L << 40;
        store.publishVerified("fi", "sentences");
        Map<String, Object> both = state(store, status("fi"));
        check(both.get("total").equals(3000L) && both.get("received").equals(3000L), "both keep total");
        long rev = (Long) both.get("revision");
        Map<String, Object> active = state(store, activate("fi", target, rev, "both", "[]"));
        check(active.get("total").equals(3000L) && active.get("received").equals(3000L), "activation keeps totals");
        check(((Long) state(store, status("fi")).get("need")) == 0L, "complete fi need");
    }

    private static void offline(Path dir, byte[] list, String pin, long[] free, boolean[] online) throws Exception {
        online[0] = false;
        CourseStore store = open(dir, list, pin, true, free, online);
        CourseContract.Catalog catalog = CourseContract.readList(list, pin);
        String target = catalog.offers.get("fi");
        String started = store.call(start("fi", target, 0).getBytes(StandardCharsets.UTF_8));
        check(started.contains("\"ok\":true") && started.contains("\"phase\":\"paused\"") && started.contains("\"error\":\"offline\""), "start offline: " + started);
        check(started.contains("\"revision\":1"), "start revision");
        check(started.contains("\"short\":0"), "start shortfall");
        online[0] = true;
        Map<String, Object> paused = state(store, status("fi"));
        online[0] = false;
        String retried = store.call(retry("fi", target, (Long) paused.get("revision")).getBytes(StandardCharsets.UTF_8));
        check(retried.contains("\"ok\":true") && retried.contains("\"phase\":\"paused\"") && retried.contains("\"error\":\"offline\""), "retry offline: " + retried);
        check(retried.contains("\"revision\":" + (((Long) paused.get("revision")) + 1)), "retry revision");
    }

    private static void unicode(CourseStore store, CourseContract.Catalog catalog) throws Exception {
        Map<String, Object> before = state(store, status("fi"));
        String bad = store.call("{\"v\":1,\"op\":\"status\",\"lang\":\"fi\",\"x\":\"\\uZZZZ\"}".getBytes(StandardCharsets.UTF_8));
        check(bad.equals("{\"ok\":false,\"error\":\"invalid\"}"), "unicode: " + bad);
        Map<String, Object> after = state(store, status("fi"));
        check(before.get("revision").equals(after.get("revision")), "state unchanged");
    }

    private static void pausedPublish(CourseStore store, CourseContract.Catalog catalog) throws Exception {
        String target = catalog.offers.get("fi");
        state(store, start("fi", target, 0));
        store.interrupt("fi");
        store.publishVerified("fi", "lessons");
        Map<String, Object> paused = state(store, status("fi"));
        check(paused.get("phase").equals("paused") && paused.get("ready").equals("none"), "paused job cannot publish");
        long rev = (Long) paused.get("revision");
        state(store, retry("fi", target, rev));
        store.publishVerified("fi", "lessons");
        Map<String, Object> lessons = state(store, status("fi"));
        rev = (Long) lessons.get("revision");
        state(store, remove("fi", target, rev, "[]"));
        store.publishVerified("fi", "sentences");
        Map<String, Object> cancelled = state(store, status("fi"));
        check(cancelled.get("phase").equals("idle") && cancelled.get("ready").equals("none") && cancelled.get("active") == null, "cancelled job cannot publish");
    }

    private static void independent(Path dir, byte[] list, String pin, long[] free, boolean[] online) throws Exception {
        CourseContract.Catalog catalog = CourseContract.readList(list, pin);
        CourseStore store = open(dir, list, pin, true, free, online);
        Map<String, Object> fiFresh = state(store, status("fi"));
        Map<String, Object> svFresh = state(store, status("sv"));
        check(((Long) fiFresh.get("need")) > 0 && fiFresh.get("need").equals(svFresh.get("need")), "simultaneous estimates");
        for (String lang : catalog.order) {
            String target = catalog.offers.get(lang);
            state(store, start(lang, target, (Long) state(store, status(lang)).get("revision")));
            store.failJob(lang, "damaged");
            Map<String, Object> damaged = state(store, status(lang));
            check(damaged.get("phase").equals("failed") && damaged.get("error").equals("damaged"), lang + " damaged");
            String forged = store.call(activate(lang, "0".repeat(64), (Long) damaged.get("revision"), "both", "[]").getBytes(StandardCharsets.UTF_8));
            check(forged.contains("\"changed\"") || forged.contains("\"invalid\""), lang + " forged");
            state(store, retry(lang, target, (Long) damaged.get("revision")));
            store.publishVerified(lang, "lessons");
            Map<String, Object> lessons = state(store, status(lang));
            String premature = store.call(activate(lang, target, (Long) lessons.get("revision"), "both", "[]").getBytes(StandardCharsets.UTF_8));
            check(premature.contains("\"invalid\""), lang + " premature");
            store.publishVerified(lang, "sentences");
            Map<String, Object> both = state(store, status(lang));
            state(store, activate(lang, target, (Long) both.get("revision"), "both", "[]"));
            Map<String, Object> active = state(store, status(lang));
            String down = store.call(activate(lang, target, (Long) active.get("revision"), "lessons", "[]").getBytes(StandardCharsets.UTF_8));
            check(down.contains("\"invalid\""), lang + " downgrade");
            active = state(store, status(lang));
            @SuppressWarnings("unchecked")
            Map<String, Object> selection = (Map<String, Object>) active.get("active");
            check(selection != null && "both".equals(selection.get("through")), lang + " stays both");
        }
        String fi = catalog.offers.get("fi");
        Map<String, Object> status = state(store, status("fi"));
        long rev = (Long) status.get("revision");
        state(store, view("fi", fi, rev, "[\"" + fi + "\"]", "\"" + fi + "\""));
        status = state(store, status("fi"));
        check(fi.equals(status.get("view")), "offline view A");
        rev = (Long) status.get("revision");
        state(store, view("fi", fi, rev, "[\"" + fi + "\"]", "null"));
        store = open(dir, list, pin, true, free, online);
        status = state(store, status("fi"));
        check(status.get("view") == null, "view resets on reopen");
        check(!((List<?>) status.get("retained")).isEmpty(), "retention survives reopen");
        rev = (Long) status.get("revision");
        state(store, view("fi", fi, rev, "[]", "null"));
        status = state(store, status("fi"));
        check(((List<?>) status.get("retained")).isEmpty(), "release A");

        byte[] listB = Files.readAllBytes(dir.resolve("list-b.json"));
        String pinB = new String(Files.readAllBytes(dir.resolve("pin-b.txt")), StandardCharsets.UTF_8).trim();
        CourseContract.Catalog update = CourseContract.readList(listB, pinB);
        Path updateDir = dir.resolve("update");
        store = open(updateDir, list, pin, true, free, online);
        for (String lang : catalog.order) {
            installBoth(store, lang, catalog.offers.get(lang));
        }
        store = open(updateDir, listB, pinB, true, free, online);
        for (String lang : update.order) {
            String idA = catalog.offers.get(lang);
            String idB = update.offers.get(lang);
            Map<String, Object> offered = state(store, status(lang));
            check(idA.equals(activeId(offered)), lang + " A kept on update");
            check(offered.get("ready").equals("none"), lang + " reused sentences stay none");
            long updateRev = (Long) offered.get("revision");
            state(store, start(lang, idB, updateRev));
            store.publishVerified(lang, "lessons");
            Map<String, Object> ready = state(store, status(lang));
            check(ready.get("ready").equals("both") && idA.equals(activeId(ready)), lang + " B ready A still active");
            check(ready.get("received").equals(1000L) && ready.get("total").equals(1000L), lang + " ready counters");
            store = open(updateDir, listB, pinB, true, free, online);
            Map<String, Object> restarted = state(store, status(lang));
            check(idA.equals(activeId(restarted)) && restarted.get("ready").equals("both"), lang + " A kept through restart");
            check(restarted.get("received").equals(1000L) && restarted.get("total").equals(1000L), lang + " reopen counters");
            updateRev = (Long) restarted.get("revision");
            String keepA = "[\"" + idA + "\"]";
            Map<String, Object> activated = state(store, activate(lang, idB, updateRev, "both", keepA));
            check(idB.equals(activeId(activated)) && retainedHas(activated, idA), lang + " B activated keeping A");
            check(activated.get("received").equals(1000L) && activated.get("total").equals(1000L), lang + " activate counters");
            store = open(updateDir, listB, pinB, true, free, online);
            Map<String, Object> kept = state(store, status(lang));
            check(idB.equals(activeId(kept)) && retainedHas(kept, idA), lang + " retained A across restart");
            updateRev = (Long) kept.get("revision");
            Map<String, Object> removedKeep = state(store, remove(lang, idB, updateRev, keepA));
            check(removedKeep.get("active") == null && retainedHas(removedKeep, idA), lang + " removal retaining A");
            check(removedKeep.get("received").equals(0L) && removedKeep.get("total").equals(3000L), lang + " remove counters");
            online[0] = false;
            updateRev = (Long) removedKeep.get("revision");
            Map<String, Object> viewed = state(store, view(lang, idB, updateRev, keepA, "\"" + idA + "\""));
            check(idA.equals(viewed.get("view")) && viewed.get("active") == null, lang + " offline view A");
            check(viewed.get("received").equals(0L) && viewed.get("total").equals(3000L), lang + " view counters");
            updateRev = (Long) viewed.get("revision");
            Map<String, Object> ordinary = state(store, view(lang, idB, updateRev, keepA, "null"));
            check(ordinary.get("view") == null && retainedHas(ordinary, idA), lang + " ordinary view");
            check(ordinary.get("received").equals(0L) && ordinary.get("total").equals(3000L), lang + " ordinary counters");
            updateRev = (Long) ordinary.get("revision");
            Map<String, Object> released = state(store, view(lang, idB, updateRev, "[]", "null"));
            check(released.get("view") == null && ((List<?>) released.get("retained")).isEmpty(), lang + " release A");
            online[0] = true;
            updateRev = (Long) released.get("revision");
            Map<String, Object> removed = state(store, remove(lang, idB, updateRev, "[]"));
            check(removed.get("active") == null && removed.get("ready").equals("none"), lang + " remove after retain");
        }
    }

    private static String activeId(Map<String, Object> state) {
        @SuppressWarnings("unchecked")
        Map<String, Object> active = (Map<String, Object>) state.get("active");
        return active == null ? null : (String) active.get("id");
    }

    private static boolean retainedHas(Map<String, Object> state, String id) {
        @SuppressWarnings("unchecked")
        List<Object> retained = (List<Object>) state.get("retained");
        if (retained == null) return false;
        for (Object item : retained) {
            @SuppressWarnings("unchecked")
            Map<String, Object> row = (Map<String, Object>) item;
            if (id.equals(row.get("id"))) return true;
        }
        return false;
    }

    private static void reuseCounters(Path dir, byte[] listB, String pinB, long[] free, boolean[] online) throws Exception {
        for (String keep : new String[] { "[]", "keep-a" }) {
            Path one = dir.resolve(keep.equals("[]") ? "empty" : "kept");
            Files.createDirectories(one);
            Files.write(one.resolve("list-a.json"), Files.readAllBytes(dir.resolve("list-a.json")));
            Files.write(one.resolve("pin-a.txt"), Files.readAllBytes(dir.resolve("pin-a.txt")));
            byte[] listA = Files.readAllBytes(one.resolve("list-a.json"));
            String pinA = Files.readString(one.resolve("pin-a.txt")).trim();
            CourseContract.Catalog a = CourseContract.readList(listA, pinA);
            CourseStore store = open(one, listA, pinA, true, free, online);
            CourseContract.Catalog b = CourseContract.readList(listB, pinB);
            for (String lang : a.order) {
            String idA = a.offers.get(lang);
            installBoth(store, lang, idA);
            }
            store = open(one, listB, pinB, true, free, online);
            for (String lang : a.order) {
            String idA = a.offers.get(lang);
            String idB = b.offers.get(lang);
            Map<String, Object> offered = state(store, status(lang));
            state(store, start(lang, idB, (Long) offered.get("revision")));
            store.publishVerified(lang, "lessons");
            Map<String, Object> ready = state(store, status(lang));
            check(ready.get("received").equals(1000L) && ready.get("total").equals(1000L), lang + " before activation " + ready.get("received") + "/" + ready.get("total"));
            String keepJson = keep.equals("[]") ? "[]" : "[\"" + idA + "\"]";
            Map<String, Object> active = state(store, activate(lang, idB, (Long) ready.get("revision"), "both", keepJson));
            check(active.get("received").equals(1000L) && active.get("total").equals(1000L), lang + " after activation " + active.get("received") + "/" + active.get("total"));
            store = open(one, listB, pinB, true, free, online);
            Map<String, Object> reopened = state(store, status(lang));
            check(reopened.get("received").equals(1000L) && reopened.get("total").equals(1000L), lang + " reopened " + reopened.get("received") + "/" + reopened.get("total"));
            if (!keep.equals("[]")) {
                long rev = (Long) reopened.get("revision");
                Map<String, Object> released = state(store, view(lang, idB, rev, "[]", "null"));
                check(released.get("received").equals(1000L) && released.get("total").equals(1000L), lang + " after release " + released.get("received") + "/" + released.get("total"));
                store = open(one, listB, pinB, true, free, online);
                Map<String, Object> again = state(store, status(lang));
                check(again.get("received").equals(1000L) && again.get("total").equals(1000L), lang + " release reopened " + again.get("received"));
            }
            }
        }
    }

    private static void reuseRelease(Path dir, byte[] listB, String pinB, long[] free, boolean[] online) throws Exception {
        byte[] listA = Files.readAllBytes(dir.resolve("list-a.json"));
        String pinA = Files.readString(dir.resolve("pin-a.txt")).trim();
        CourseContract.Catalog a = CourseContract.readList(listA, pinA);
        CourseStore store = open(dir, listA, pinA, true, free, online);
        CourseContract.Catalog b = CourseContract.readList(listB, pinB);
        for (String lang : a.order) {
        String idA = a.offers.get(lang);
        installBoth(store, lang, idA);
        Map<String, Object> installed = state(store, status(lang));
        state(store, remove(lang, idA, (Long) installed.get("revision"), "[\"" + idA + "\"]"));
        }
        store = open(dir, listB, pinB, true, free, online);
        for (String lang : a.order) {
        String idA = a.offers.get(lang);
        String idB = b.offers.get(lang);
        Map<String, Object> offered = state(store, status(lang));
        Map<String, Object> started = state(store, start(lang, idB, (Long) offered.get("revision")));
        check(started.get("phase").equals("fetching") && started.get("part").equals("lessons"), lang + " B fetching lessons");
        check(started.get("total").equals(1000L), lang + " B needs lessons alone");
        long rev = (Long) started.get("revision");
        state(store, view(lang, idB, rev, "[]", "null"));
        store.interrupt(lang);
        store = open(dir, listB, pinB, true, free, online);
        Map<String, Object> paused = state(store, status(lang));
        Map<String, Object> retried = state(store, retry(lang, idB, (Long) paused.get("revision")));
        check(retried.get("part").equals("lessons") && retried.get("total").equals(1000L), lang + " retry still lessons alone: " + retried.get("part") + " " + retried.get("total"));
        check(retried.get("ready").equals("none"), lang + " reused sentences alone stay none");
        }
    }

    private static void updateReserve(Path dir, byte[] listB, String pinB, long[] free, boolean[] online) throws Exception {
        for (String lang : CourseContract.readList(listB, pinB).order) {
            Path one = dir.resolve(lang);
            Files.createDirectories(one);
            Files.write(one.resolve("list-a.json"), Files.readAllBytes(dir.resolve("list-a.json")));
            Files.write(one.resolve("pin-a.txt"), Files.readAllBytes(dir.resolve("pin-a.txt")));
            byte[] listA = Files.readAllBytes(one.resolve("list-a.json"));
            String pinA = Files.readString(one.resolve("pin-a.txt")).trim();
            String idA = CourseContract.readList(listA, pinA).offers.get(lang);
            CourseStore store = open(one, listA, pinA, true, free, online);
            installBoth(store, lang, idA);
            store = open(one, listB, pinB, true, free, online);
            String idB = CourseContract.readList(listB, pinB).offers.get(lang);
            Map<String, Object> offered = state(store, status(lang));
            check(idA.equals(((Map<?, ?>) offered.get("active")).get("id")), lang + " A stays active");
            state(store, start(lang, idB, (Long) offered.get("revision")));
            store.publishVerified(lang, "lessons");
            store.publishVerified(lang, "sentences");
            Map<String, Object> readyNow = state(store, status(lang));
            check(readyNow.get("received").equals(1000L) && readyNow.get("total").equals(1000L), lang + " ready counters");
            store = open(one, listB, pinB, true, free, online);
            Map<String, Object> ready = state(store, status(lang));
            check(ready.get("ready").equals("both") && idA.equals(((Map<?, ?>) ready.get("active")).get("id")), lang + " B ready, A active");
            check(ready.get("received").equals(1000L) && ready.get("total").equals(1000L), lang + " reopen counters");
            Map<String, Object> activated = state(store, activate(lang, idB, (Long) ready.get("revision"), "both", "[\"" + idA + "\"]"));
            check(idB.equals(((Map<?, ?>) activated.get("active")).get("id")), lang + " B activated");
            check(((List<?>) activated.get("retained")).size() == 1, lang + " A retained");
            check(activated.get("received").equals(1000L) && activated.get("total").equals(1000L), lang + " activate counters");
            Map<String, Object> removed = state(store, remove(lang, idB, (Long) activated.get("revision"), "[\"" + idA + "\"]"));
            check(removed.get("active") == null && ((List<?>) removed.get("retained")).size() == 1, lang + " removal retains A");
            check(removed.get("received").equals(0L) && removed.get("total").equals(3000L), lang + " remove counters");
            online[0] = false;
            Map<String, Object> viewed = state(store, view(lang, idB, (Long) removed.get("revision"), "[\"" + idA + "\"]", "\"" + idA + "\""));
            check(idA.equals(viewed.get("view")) && viewed.get("active") == null, lang + " offline view A");
            check(viewed.get("received").equals(0L) && viewed.get("total").equals(3000L), lang + " view counters");
            Map<String, Object> ordinary = state(store, view(lang, idB, (Long) viewed.get("revision"), "[\"" + idA + "\"]", "null"));
            check(ordinary.get("view") == null && ((List<?>) ordinary.get("retained")).size() == 1, lang + " ordinary view");
            check(ordinary.get("received").equals(0L) && ordinary.get("total").equals(3000L), lang + " ordinary counters");
            Map<String, Object> released = state(store, view(lang, idB, (Long) ordinary.get("revision"), "[]", "null"));
            check(((List<?>) released.get("retained")).isEmpty(), lang + " A released");
            online[0] = true;
        }
        Path space = dir.resolve("space");
        Files.createDirectories(space);
        CourseStore store = open(space, listB, pinB, true, free, online);
        CourseContract.Catalog catalog = CourseContract.readList(listB, pinB);
        Map<String, Object> fi = state(store, status("fi"));
        Map<String, Object> sv = state(store, status("sv"));
        state(store, start("fi", catalog.offers.get("fi"), (Long) fi.get("revision")));
        state(store, start("sv", catalog.offers.get("sv"), (Long) sv.get("revision")));
        fi = state(store, status("fi"));
        sv = state(store, status("sv"));
        free[0] = (Long) fi.get("need") + (Long) sv.get("need") - 1;
        fi = state(store, status("fi"));
        check(((Long) fi.get("short")) == 1L, "reservation leaves one byte short: " + fi.get("short"));
    }

    private static void installBoth(CourseStore store, String lang, String target) throws Exception {
        Map<String, Object> status = state(store, status(lang));
        state(store, start(lang, target, (Long) status.get("revision")));
        store.publishVerified(lang, "lessons");
        store.publishVerified(lang, "sentences");
        status = state(store, status(lang));
        state(store, activate(lang, target, (Long) status.get("revision"), "both", "[]"));
    }

    private static Map<String, Object> state(CourseStore store, String request) throws Exception {
        String raw = store.call(request.getBytes(StandardCharsets.UTF_8));
        @SuppressWarnings("unchecked")
        Map<String, Object> parsed = (Map<String, Object>) CourseContract.Json.parse(raw);
        if (!Boolean.TRUE.equals(parsed.get("ok"))) throw new AssertionError(raw);
        @SuppressWarnings("unchecked")
        Map<String, Object> state = (Map<String, Object>) parsed.get("state");
        return state;
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static String status(String lang) {
        return "{\"v\":1,\"op\":\"status\",\"lang\":\"" + lang + "\"}";
    }

    private static String start(String lang, String target, long revision) {
        return "{\"v\":1,\"op\":\"start\",\"lang\":\"" + lang + "\",\"target\":\"" + target + "\",\"revision\":" + revision + "}";
    }

    private static String retry(String lang, String target, long revision) {
        return "{\"v\":1,\"op\":\"retry\",\"lang\":\"" + lang + "\",\"target\":\"" + target + "\",\"revision\":" + revision + "}";
    }

    private static String activate(String lang, String target, long revision, String through, String keep) {
        return "{\"v\":1,\"op\":\"activate\",\"lang\":\"" + lang + "\",\"target\":\"" + target + "\",\"revision\":" + revision + ",\"keep\":" + keep + ",\"through\":\"" + through + "\"}";
    }

    private static String remove(String lang, String target, long revision, String keep) {
        return "{\"v\":1,\"op\":\"remove\",\"lang\":\"" + lang + "\",\"target\":\"" + target + "\",\"revision\":" + revision + ",\"keep\":" + keep + "}";
    }

    private static String view(String lang, String target, long revision, String keep, String id) {
        return "{\"v\":1,\"op\":\"view\",\"lang\":\"" + lang + "\",\"target\":\"" + target + "\",\"revision\":" + revision + ",\"keep\":" + keep + ",\"id\":" + id + "}";
    }
}
