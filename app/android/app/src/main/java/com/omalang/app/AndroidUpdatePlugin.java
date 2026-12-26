package com.omalang.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AndroidUpdate")
public final class AndroidUpdatePlugin extends Plugin {
    private static final String PACKAGE = "com.omalang.app";
    private static final String DOWNLOAD_PAGE = "https://github.com/omalang/omalang/releases";

    private final Object lock = new Object();
    private boolean foreground = true;
    private boolean busy;
    private int generation;
    private Answer pending;
    private UpdateRequest active;
    private Thread deadline;
    private long admitted;
    CourseTransfer.Opener opener = CourseTransfer.SYSTEM;
    UpdateRequest.Link link = UpdateRequest::liveInterface;
    UpdateRequest.Clock clock = UpdateRequest::monotonicMillis;

    @Override
    public void load() {
        foreground = true;
    }

    @Override
    protected void handleOnResume() {
        foreground = true;
    }

    @Override
    protected void handleOnPause() {
        foreground = false;
        cancelOutstanding();
    }

    @Override
    protected void handleOnDestroy() {
        foreground = false;
        cancelOutstanding();
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        Answer once = new Answer(call);
        getBridge().executeOnMainThread(() -> {
            if (!allowed()) {
                once.resolve(unavailable());
                return;
            }
            once.resolve(info());
        });
    }

    @PluginMethod
    public void fetchLatest(PluginCall call) {
        Answer once = new Answer(call);
        Boolean cancel = call.getBoolean("cancel");
        getBridge().executeOnMainThread(() -> admit(once, Boolean.TRUE.equals(cancel)));
    }

    @PluginMethod
    public void openDownloadPage(PluginCall call) {
        Answer once = new Answer(call);
        getBridge().executeOnMainThread(() -> {
            JSObject result = new JSObject();
            result.put("ok", allowed() && openFixedPage());
            once.resolve(result);
        });
    }

    private void admit(Answer once, boolean cancel) {
        synchronized (lock) {
            if (!allowed()) {
                once.resolve(status("failed", 0));
                return;
            }
            if (cancel) {
                cancelLocked();
                once.resolve(status("failed", 0));
                return;
            }
            if (busy) {
                once.reject("overlap");
                return;
            }
            if (!configured()) {
                once.resolve(status("failed", 0));
                return;
            }
            busy = true;
            pending = once;
            int ticket = ++generation;
            admitted = clock.millis();
            String url = resource("omalang_android_version_url");
            UpdateRequest request = new UpdateRequest(opener, clock, link, url);
            active = request;
            deadline = new Thread(() -> watch(ticket, admitted), "AndroidUpdateDeadline");
            deadline.setDaemon(true);
            deadline.start();
            Thread worker = new Thread(() -> runFetch(ticket, once, request), "AndroidUpdate");
            worker.start();
        }
    }

    private void watch(int ticket, long admitted) {
        while (!Thread.currentThread().isInterrupted()) {
            if (clock.millis() - admitted >= UpdateRequest.LIMIT_MS) {
                UpdateRequest request;
                synchronized (lock) {
                    if (ticket != generation) return;
                    request = markSettledLocked(status("failed", 0));
                }
                if (request != null) request.cancel();
                return;
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException error) {
                return;
            }
        }
    }

    private void runFetch(int ticket, Answer once, UpdateRequest request) {
        UpdateRequest.Result result = request.fetch();
        synchronized (lock) {
            if (ticket != generation || pending != once) return;
            boolean late = clock.millis() - admitted >= UpdateRequest.LIMIT_MS;
            stopDeadline();
            pending = null;
            active = null;
            busy = false;
            once.resolve(late ? status("failed", 0) : status(result.status, result.code));
        }
    }

    private void cancelOutstanding() {
        UpdateRequest request;
        synchronized (lock) {
            request = markSettledLocked(status("failed", 0));
        }
        if (request != null) request.cancel();
    }

    private void cancelLocked() {
        UpdateRequest request = markSettledLocked(status("failed", 0));
        if (request != null) request.cancel();
    }

    private UpdateRequest markSettledLocked(JSObject result) {
        generation++;
        stopDeadline();
        UpdateRequest request = active;
        active = null;
        if (pending != null) {
            pending.resolve(result);
            pending = null;
        }
        busy = false;
        return request;
    }

    private void stopDeadline() {
        if (deadline != null) {
            deadline.interrupt();
            deadline = null;
        }
    }

    private boolean allowed() {
        if (!foreground) return false;
        if (getActivity() == null || getBridge() == null) return false;
        WebView view = getBridge().getWebView();
        if (view == null) return false;
        return sameLocal(getBridge().getLocalUrl(), view.getUrl());
    }

    static boolean sameLocal(String local, String current) {
        Uri origin = parse(local);
        Uri page = parse(current);
        if (origin == null || page == null) return false;
        return origin.getScheme() != null
                && origin.getScheme().equalsIgnoreCase(page.getScheme())
                && origin.getHost() != null
                && origin.getHost().equalsIgnoreCase(page.getHost())
                && origin.getUserInfo() == null
                && page.getUserInfo() == null
                && effectivePort(origin) == effectivePort(page);
    }

    private static Uri parse(String raw) {
        if (raw == null || raw.isEmpty()) return null;
        try {
            return Uri.parse(raw);
        } catch (RuntimeException error) {
            return null;
        }
    }

    private static int effectivePort(Uri url) {
        int port = url.getPort();
        if (port == -1 && url.getHost() != null && url.getHost().equalsIgnoreCase(url.getEncodedAuthority())) {
            return "https".equalsIgnoreCase(url.getScheme()) ? 443 : 80;
        }
        return port;
    }

    private boolean configured() {
        return UpdateRequest.VERSION_URL.equals(resource("omalang_android_version_url"))
                && DOWNLOAD_PAGE.equals(resource("omalang_android_download_url"));
    }

    private JSObject info() {
        if (!configured()) return unavailable();
        try {
            PackageManager packages = getContext().getPackageManager();
            PackageInfo installed = packages.getPackageInfo(PACKAGE, 0);
            int code = installedCode(installed);
            if (code < 1) return unavailable();
            JSObject result = new JSObject();
            result.put("configured", true);
            result.put("installedCode", code);
            return result;
        } catch (PackageManager.NameNotFoundException | RuntimeException error) {
            return unavailable();
        }
    }

    @SuppressWarnings("deprecation")
    private static int installedCode(PackageInfo installed) {
        if (Build.VERSION.SDK_INT >= 28) {
            long wide = installed.getLongVersionCode();
            if (wide < 1 || wide > 2_100_000_000L) return 0;
            return (int) wide;
        }
        return installed.versionCode;
    }

    private boolean openFixedPage() {
        String page = resource("omalang_android_download_url");
        if (!DOWNLOAD_PAGE.equals(page)) return false;
        Uri url = Uri.parse(page).normalizeScheme();
        String scheme = url.getScheme();
        if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                || url.getHost() == null || url.getHost().isEmpty()
                || "localhost".equalsIgnoreCase(url.getHost()) || url.getUserInfo() != null) {
            return false;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, url);
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        intent.setSelector(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_BROWSER));
        try {
            getActivity().startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            return false;
        }
    }

    private String resource(String name) {
        int id = getContext().getResources().getIdentifier(name, "string", getContext().getPackageName());
        if (id == 0) return null;
        try {
            return getContext().getString(id);
        } catch (RuntimeException error) {
            return null;
        }
    }

    private static JSObject unavailable() {
        JSObject result = new JSObject();
        result.put("configured", false);
        result.put("installedCode", 0);
        return result;
    }

    private static JSObject status(String status, int code) {
        JSObject result = new JSObject();
        result.put("status", status);
        if ("checked".equals(status)) result.put("code", code);
        return result;
    }

    private static final class Answer {
        final PluginCall call;
        private boolean done;

        Answer(PluginCall call) {
            this.call = call;
        }

        void resolve(JSObject data) {
            synchronized (this) {
                if (done) return;
                done = true;
            }
            call.resolve(data);
        }

        void reject(String message) {
            synchronized (this) {
                if (done) return;
                done = true;
            }
            call.reject(message);
        }
    }
}
