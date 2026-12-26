import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const root = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/", import.meta.url));
const probe = fileURLToPath(new URL("./UpdateProbe.java", import.meta.url));
const mainActivity = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/MainActivity.java", import.meta.url));
const plugin = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/AndroidUpdatePlugin.java", import.meta.url));
const gradle = fileURLToPath(new URL("../app/build.gradle", import.meta.url));
let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-update-classes-"));
  execFileSync(javac, [
    "-d", classes,
    join(root, "CourseContract.java"),
    join(root, "CourseStore.java"),
    join(root, "CourseUnpack.java"),
    join(root, "CourseTransfer.java"),
    join(root, "UpdateRequest.java"),
    probe,
  ]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

function run(which) {
  return execFileSync(java, ["-cp", classes, "com.omalang.app.UpdateProbe", which], { encoding: "utf8" }).trim();
}

function compact(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/\s+/g, "");
}

function loadBody(source) {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const start = stripped.indexOf("protected void load()");
  assert.ok(start >= 0, "load");
  const open = stripped.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < stripped.length; i++) {
    if (stripped[i] === "{") depth++;
    if (stripped[i] === "}") {
      depth--;
      if (depth === 0) return stripped.slice(open + 1, i);
    }
  }
  throw new Error("load body");
}

function cookieClearFollowsLoad(source) {
  const text = compact(source);
  const body = compact(loadBody(source));
  const clears = text.split("CookieHandler.setDefault(null);").length - 1;
  return clears === 1 && body.includes("super.load();CookieHandler.setDefault(null);");
}

const cases = [
  ["checked", "Update accepts the exact version body"],
  ["cookie-before", "Update fails when a cookie handler is already installed"],
  ["cookie-after-open", "Update fails when the opener installs a cookie handler"],
  ["headers", "Update sends one anonymous GET to the compiled address"],
  ["status-401", "Update fails 401 without retry"],
  ["status-407", "Update fails 407 without retry"],
  ["status-302", "Update fails 302 without retry"],
  ["cancel", "Update disconnects and fails after cancellation"],
  ["deadline", "Update fails when the five-second deadline passes"],
  ["offline", "Update reports offline when no usable interface is known"],
  ["tls", "Update fails a TLS error"],
  ["invalid-code", "Update refuses invalid version codes"],
  ["duplicates", "Update refuses duplicate or extra keys"],
  ["partial", "Update refuses a partial body"],
  ["oversized", "Update stops at byte 65"],
  ["parse", "Update parses only the exact ASCII body"],
  ["close", "Update closes the answer stream"],
  ["bad-length", "Update refuses a malformed Content-Length"],
  ["late-eof", "Update fails when the clock passes five seconds at the end of the stream"],
  ["late-open", "Update disconnects once without connecting when the opener returns after cancel"],
];

for (const [which, name] of cases) {
  test(name, () => {
    assert.equal(run(which), `ok ${which}`);
  });
}

test("Transfer clears the process cookie handler after plugins load", () => {
  const transfer = fileURLToPath(new URL("./TransferProbe.java", import.meta.url));
  const transferClasses = mkdtempSync(join(tmpdir(), "android-update-transfer-"));
  try {
    execFileSync(javac, [
      "-d", transferClasses,
      join(root, "CourseContract.java"),
      join(root, "CourseStore.java"),
      join(root, "CourseUnpack.java"),
      join(root, "CourseTransfer.java"),
      transfer,
    ]);
    const out = execFileSync(java, [
      `-Dtransfer.main=${mainActivity}`,
      "-cp", transferClasses,
      "com.omalang.app.TransferProbe",
      "main-cookies",
    ], { encoding: "utf8" }).trim();
    assert.equal(out, "ok main-cookies");
  } finally {
    rmSync(transferClasses, { recursive: true, force: true });
  }
});

test("MainActivity clears cookies immediately after plugins load", () => {
  const source = readFileSync(mainActivity, "utf8");
  assert.equal(cookieClearFollowsLoad(source), true);
  const missing = source.replace("CookieHandler.setDefault(null);", "");
  assert.equal(cookieClearFollowsLoad(missing), false);
  const moved = source
    .replace("        super.load();\n        // Capacitor's cookie plugin sets a default for the whole app, and our downloads must store and send no cookies.\n        CookieHandler.setDefault(null);\n", "        super.load();\n")
    .replace("    private boolean updateResourcesPresent()", "    private void moved() {\n        super.load();\n        CookieHandler.setDefault(null);\n    }\n\n    private boolean updateResourcesPresent()");
  assert.equal(cookieClearFollowsLoad(moved), false);
});

test("Android update plugin uses standard annotated dispatch", () => {
  const source = readFileSync(plugin, "utf8");
  assert.match(source, /@CapacitorPlugin\(name = "AndroidUpdate"\)/);
  assert.match(source, /@PluginMethod\s+public void getInfo/);
  assert.match(source, /@PluginMethod\s+public void fetchLatest/);
  assert.match(source, /@PluginMethod\s+public void openDownloadPage/);
  assert.match(source, /executeOnMainThread/);
  assert.match(source, /ActivityNotFoundException \| SecurityException/);
  assert.doesNotMatch(source, /\bexecute\s*\(/);
  const main = readFileSync(mainActivity, "utf8");
  const bars = main.indexOf("registerPlugin(SystemBarsPlugin.class)");
  const update = main.indexOf("registerPlugin(AndroidUpdatePlugin.class)");
  const load = main.indexOf("super.load()");
  assert.ok(bars >= 0 && update > bars && load > update);
});

test("Android update Gradle text names the exact address and refusal", () => {
  const source = readFileSync(gradle, "utf8");
  assert.match(source, /Invalid Android update address/);
  assert.match(source, /https:\/\/raw\.githubusercontent\.com\/omalang\/omalang\/main\/android-version\.json/);
  assert.match(source, /omalang_android_version_url/);
  assert.match(source, /omalang_android_download_url/);
  assert.match(source, /https:\/\/github\.com\/omalang\/omalang\/releases/);
  assert.match(source, /taskGraph\.whenReady/);
  assert.match(source, /debugPackagingTasks/);
  assert.match(source, /suppliedAndroidUpdateUrl != null &&\s+appTasks\.any \{ debugPackagingTasks\.contains\(it\) \}/);
});

test("Android update plugin checks the main thread, local port and browser refusal", () => {
  const stubDir = mkdtempSync(join(tmpdir(), "android-update-plugin-"));
  try {
    const stubs = pluginStubs();
    const files = Object.entries(stubs).map(([name, source]) => {
      const file = join(stubDir, name);
      writeFileSync(file, source);
      return file;
    });
    const check = join(stubDir, "PluginCheck.java");
    writeFileSync(check, pluginCheckSource());
    execFileSync(javac, [
      "-d", stubDir,
      ...files,
      join(root, "CourseContract.java"),
      join(root, "CourseStore.java"),
      join(root, "CourseUnpack.java"),
      join(root, "CourseTransfer.java"),
      join(root, "UpdateRequest.java"),
      join(root, "AndroidUpdatePlugin.java"),
      check,
    ]);
    const out = execFileSync(java, ["-cp", stubDir, "com.omalang.app.PluginCheck"], { encoding: "utf8" }).trim();
    assert.equal(out, "ok plugin");
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }
});

function pluginStubs() {
  return {
    "Plugin.java": `
      package com.getcapacitor;
      import android.app.Activity;
      import android.content.Context;
      public class Plugin {
        public Context getContext() { return new Context(); }
        public Activity getActivity() { return com.omalang.app.ProbeState.activity; }
        public Bridge getBridge() { return com.omalang.app.ProbeState.bridge; }
        public void load() {}
        protected void handleOnResume() {}
        protected void handleOnPause() {}
        protected void handleOnDestroy() {}
      }`,
    "Bridge.java": `
      package com.getcapacitor;
      import android.webkit.WebView;
      public class Bridge {
        public WebView getWebView() { return com.omalang.app.ProbeState.view; }
        public String getLocalUrl() { return com.omalang.app.ProbeState.localUrl; }
        public void executeOnMainThread(Runnable action) { com.omalang.app.ProbeState.main(action); }
      }`,
    "PluginCall.java": `
      package com.getcapacitor;
      public class PluginCall {
        public Boolean cancel;
        public JSObject resolved;
        public String rejected;
        public int answers;
        public Boolean getBoolean(String key) { return "cancel".equals(key) ? cancel : null; }
        public void reject(String message) { answers++; rejected = message; }
        public void resolve(JSObject data) { answers++; resolved = data; }
      }`,
    "JSObject.java": `
      package com.getcapacitor;
      import java.util.LinkedHashMap;
      import java.util.Map;
      public class JSObject {
        public final Map<String, Object> values = new LinkedHashMap<>();
        public JSObject put(String key, Object value) { values.put(key, value); return this; }
      }`,
    "PluginMethod.java": `
      package com.getcapacitor;
      import java.lang.annotation.Retention;
      import java.lang.annotation.RetentionPolicy;
      @Retention(RetentionPolicy.RUNTIME)
      public @interface PluginMethod {}`,
    "CapacitorPlugin.java": `
      package com.getcapacitor.annotation;
      import java.lang.annotation.Retention;
      import java.lang.annotation.RetentionPolicy;
      @Retention(RetentionPolicy.RUNTIME)
      public @interface CapacitorPlugin { String name(); }`,
    "Context.java": `
      package android.content;
      import android.content.pm.PackageManager;
      import android.content.res.Resources;
      public class Context {
        public PackageManager getPackageManager() { return new PackageManager(); }
        public Resources getResources() { return new Resources(); }
        public String getPackageName() { return "com.omalang.app"; }
        public String getString(int id) {
          return id == 1 ? "https://raw.githubusercontent.com/omalang/omalang/main/android-version.json"
              : "https://github.com/omalang/omalang/releases";
        }
      }`,
    "Intent.java": `
      package android.content;
      import android.net.Uri;
      public class Intent {
        public static final String ACTION_VIEW = "android.intent.action.VIEW";
        public static final String ACTION_MAIN = "android.intent.action.MAIN";
        public static final String CATEGORY_BROWSABLE = "android.intent.category.BROWSABLE";
        public static final String CATEGORY_APP_BROWSER = "android.intent.category.APP_BROWSER";
        public Intent(String action) {}
        public Intent(String action, Uri uri) {}
        public Intent addCategory(String category) { return this; }
        public void setSelector(Intent selector) {}
      }`,
    "ActivityNotFoundException.java": `
      package android.content;
      public class ActivityNotFoundException extends RuntimeException {}`,
    "PackageManager.java": `
      package android.content.pm;
      public class PackageManager {
        public static class NameNotFoundException extends Exception {}
        public PackageInfo getPackageInfo(String name, int flags) throws NameNotFoundException { return new PackageInfo(); }
      }`,
    "PackageInfo.java": `
      package android.content.pm;
      public class PackageInfo {
        public int versionCode = 100200;
        public long getLongVersionCode() { return versionCode; }
      }`,
    "Uri.java": `
      package android.net;
      public class Uri {
        private final String raw;
        private Uri(String raw) { this.raw = raw; }
        public static Uri parse(String raw) { return new Uri(raw); }
        public Uri normalizeScheme() { return this; }
        public String getScheme() {
          int at = raw.indexOf(':');
          return at < 0 ? null : raw.substring(0, at);
        }
        public String getHost() {
          String rest = raw.substring(raw.indexOf("://") + 3);
          int slash = rest.indexOf('/');
          String authority = slash < 0 ? rest : rest.substring(0, slash);
          int colon = authority.indexOf(':');
          return colon < 0 ? authority : authority.substring(0, colon);
        }
        public String getEncodedAuthority() {
          String rest = raw.substring(raw.indexOf("://") + 3);
          int slash = rest.indexOf('/');
          return slash < 0 ? rest : rest.substring(0, slash);
        }
        public int getPort() {
          String authority = getEncodedAuthority();
          int colon = authority.indexOf(':');
          return colon < 0 ? -1 : Integer.parseInt(authority.substring(colon + 1));
        }
        public String getUserInfo() { return null; }
      }`,
    "Build.java": `
      package android.os;
      public class Build {
        public static class VERSION { public static int SDK_INT = 23; }
      }`,
    "Activity.java": `
      package android.app;
      import android.content.ActivityNotFoundException;
      import android.content.Intent;
      public class Activity {
        public void startActivity(Intent intent) {
          if ("missing".equals(com.omalang.app.ProbeState.browser)) throw new ActivityNotFoundException();
          if ("denied".equals(com.omalang.app.ProbeState.browser)) throw new SecurityException("denied");
        }
      }`,
    "WebView.java": `
      package android.webkit;
      public class WebView {
        public String getUrl() {
          if (Thread.currentThread() != com.omalang.app.ProbeState.mainThread) {
            throw new IllegalStateException("WebView");
          }
          return com.omalang.app.ProbeState.pageUrl;
        }
      }`,
    "Resources.java": `
      package android.content.res;
      public class Resources {
        public int getIdentifier(String name, String type, String packageName) {
          return "omalang_android_version_url".equals(name) ? 1 : 2;
        }
      }`,
    "ProbeState.java": `
      package com.omalang.app;
      import android.app.Activity;
      import android.webkit.WebView;
      import com.getcapacitor.Bridge;
      import java.io.ByteArrayInputStream;
      import java.io.InputStream;
      import java.net.URL;
      import java.security.cert.Certificate;
      import java.util.Map;
      import java.util.concurrent.LinkedBlockingQueue;
      import java.util.concurrent.atomic.AtomicLong;
      import javax.net.ssl.HttpsURLConnection;
      public final class ProbeState {
        public static Thread mainThread;
        public static Activity activity;
        public static Bridge bridge;
        public static WebView view;
        public static String localUrl = "https://localhost";
        public static String pageUrl = "https://localhost/";
        public static String browser = "ok";
        public static boolean blockDisconnect;
        public static final AtomicLong now = new AtomicLong();
        public static final UpdateRequest.Clock clock = now::get;
        private static final Object gate = new Object();
        private static boolean opened;
        private static boolean released;
        private static final LinkedBlockingQueue<Runnable> queue = new LinkedBlockingQueue<>();
        public static void start() {
          mainThread = new Thread(() -> {
            while (true) {
              try { queue.take().run(); } catch (InterruptedException error) { return; }
            }
          }, "main");
          mainThread.start();
          activity = new Activity();
          bridge = new Bridge();
          view = new WebView();
        }
        public static void main(Runnable action) { queue.add(action); }
        public static void stop() { mainThread.interrupt(); }
        public static CourseTransfer.Opener hangingOpener() {
          synchronized (gate) { opened = false; released = false; blockDisconnect = false; }
          return url -> new HangConnection(url);
        }
        public static void awaitOpen() throws InterruptedException {
          long end = System.nanoTime() + 5_000_000_000L;
          synchronized (gate) {
            while (!opened) {
              long left = end - System.nanoTime();
              if (left <= 0) throw new AssertionError("open");
              gate.wait(Math.max(1, left / 1_000_000L));
            }
          }
        }
        public static void releaseDisconnect() {
          synchronized (gate) { released = true; blockDisconnect = false; gate.notifyAll(); }
        }
        static class HangConnection extends HttpsURLConnection {
          HangConnection(URL url) { super(url); }
          public void connect() {
            synchronized (gate) { opened = true; gate.notifyAll(); }
          }
          public int getResponseCode() {
            connect();
            synchronized (gate) {
              long end = System.nanoTime() + 20_000_000_000L;
              while (!released) {
                long left = end - System.nanoTime();
                if (left <= 0) break;
                try { gate.wait(Math.max(1, left / 1_000_000L)); } catch (InterruptedException error) { break; }
              }
            }
            return 200;
          }
          public InputStream getInputStream() { return new ByteArrayInputStream(new byte[0]); }
          public void disconnect() {
            synchronized (gate) {
              long end = System.nanoTime() + 20_000_000_000L;
              while (blockDisconnect && !released) {
                long left = end - System.nanoTime();
                if (left <= 0) break;
                try { gate.wait(Math.max(1, left / 1_000_000L)); } catch (InterruptedException error) { break; }
              }
            }
          }
          public boolean usingProxy() { return false; }
          public String getCipherSuite() { return "TLS_FAKE"; }
          public Certificate[] getLocalCertificates() { return null; }
          public Certificate[] getServerCertificates() { return new Certificate[0]; }
          public String getHeaderField(String name) { return null; }
        }
      }`,
  };
}

function pluginCheckSource() {
  return `
    package com.omalang.app;
    import com.getcapacitor.PluginCall;
    import java.util.concurrent.CountDownLatch;
    import java.util.concurrent.TimeUnit;
    import java.util.concurrent.atomic.AtomicInteger;
    public final class PluginCheck {
      public static void main(String[] args) throws Exception {
        ProbeState.start();
        try {
          AndroidUpdatePlugin plugin = new AndroidUpdatePlugin();
          plugin.load();
          PluginCall info = new PluginCall();
          plugin.getInfo(info);
          wait(info);
          check(info.answers == 1 && Boolean.TRUE.equals(info.resolved.values.get("configured")), "info");
          ProbeState.pageUrl = "https://localhost:444/";
          PluginCall port = new PluginCall();
          plugin.getInfo(port);
          wait(port);
          check(port.answers == 1 && Boolean.FALSE.equals(port.resolved.values.get("configured")), "port");
          ProbeState.pageUrl = "https://localhost/";
          plugin.link = () -> true;
          cancelDuringOpen(plugin);
          plugin.opener = ProbeState.hangingOpener();
          PluginCall work = new PluginCall();
          plugin.fetchLatest(work);
          ProbeState.awaitOpen();
          ProbeState.pageUrl = "https://localhost:444/";
          PluginCall wrong = new PluginCall();
          wrong.cancel = true;
          plugin.fetchLatest(wrong);
          wait(wrong);
          check(wrong.answers == 1 && "failed".equals(wrong.resolved.values.get("status")), "wrong cancel");
          check(work.answers == 0, "work continues");
          ProbeState.pageUrl = "https://localhost/";
          PluginCall cancel = new PluginCall();
          cancel.cancel = true;
          plugin.fetchLatest(cancel);
          wait(cancel);
          wait(work);
          check(cancel.answers == 1 && work.answers == 1, "both once");
          check("failed".equals(cancel.resolved.values.get("status")), "cancel");
          check("failed".equals(work.resolved.values.get("status")), "work");
          ProbeState.releaseDisconnect();
          plugin.opener = ProbeState.hangingOpener();
          PluginCall pauseWork = new PluginCall();
          plugin.fetchLatest(pauseWork);
          ProbeState.awaitOpen();
          ProbeState.blockDisconnect = true;
          long pauseAt = System.nanoTime();
          plugin.handleOnPause();
          check(System.nanoTime() - pauseAt < 200_000_000L, "pause returns");
          wait(pauseWork);
          check(pauseWork.answers == 1, "pause once");
          plugin.handleOnResume();
          ProbeState.releaseDisconnect();
          plugin.opener = ProbeState.hangingOpener();
          PluginCall next = new PluginCall();
          plugin.fetchLatest(next);
          ProbeState.awaitOpen();
          check(next.answers == 0, "next admitted");
          PluginCall stop = new PluginCall();
          stop.cancel = true;
          long cancelAt = System.nanoTime();
          plugin.fetchLatest(stop);
          check(System.nanoTime() - cancelAt < 200_000_000L, "cancel returns");
          wait(stop);
          wait(next);
          ProbeState.releaseDisconnect();
          plugin.clock = ProbeState.clock;
          ProbeState.now.set(0);
          plugin.opener = ProbeState.hangingOpener();
          PluginCall timed = new PluginCall();
          plugin.fetchLatest(timed);
          ProbeState.awaitOpen();
          ProbeState.blockDisconnect = true;
          ProbeState.now.set(5000);
          long deadlineAt = System.nanoTime();
          wait(timed);
          check(System.nanoTime() - deadlineAt < 1_000_000_000L, "deadline returns");
          check(timed.answers == 1 && "failed".equals(timed.resolved.values.get("status")), "deadline");
          ProbeState.releaseDisconnect();
          plugin.clock = UpdateRequest::monotonicMillis;
          ProbeState.browser = "missing";
          PluginCall missing = new PluginCall();
          plugin.openDownloadPage(missing);
          wait(missing);
          check(missing.answers == 1 && Boolean.FALSE.equals(missing.resolved.values.get("ok")), "missing");
          ProbeState.browser = "denied";
          PluginCall denied = new PluginCall();
          plugin.openDownloadPage(denied);
          wait(denied);
          check(denied.answers == 1 && Boolean.FALSE.equals(denied.resolved.values.get("ok")), "denied");
          ProbeState.browser = "ok";
          PluginCall open = new PluginCall();
          plugin.openDownloadPage(open);
          wait(open);
          check(open.answers == 1 && Boolean.TRUE.equals(open.resolved.values.get("ok")), "open");
          System.out.println("ok plugin");
        } finally {
          ProbeState.stop();
        }
      }
      private static void cancelDuringOpen(AndroidUpdatePlugin plugin) throws Exception {
        CountDownLatch opening = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch disconnected = new CountDownLatch(1);
        AtomicInteger connects = new AtomicInteger();
        plugin.opener = url -> {
          opening.countDown();
          try {
            check(release.await(5, TimeUnit.SECONDS), "release opener");
          } catch (InterruptedException error) {
            throw new java.io.IOException(error);
          }
          return new ProbeState.HangConnection(url) {
            public void connect() { connects.incrementAndGet(); }
            public int getResponseCode() { return 503; }
            public void disconnect() { disconnected.countDown(); }
          };
        };
        PluginCall work = new PluginCall();
        plugin.fetchLatest(work);
        check(opening.await(5, TimeUnit.SECONDS), "opening");
        PluginCall cancel = new PluginCall();
        cancel.cancel = true;
        plugin.fetchLatest(cancel);
        ProbeState.main(release::countDown);
        check(disconnected.await(5, TimeUnit.SECONDS), "late disconnect");
        wait(cancel);
        wait(work);
        check(connects.get() == 0, "connect after cancel");
        check("failed".equals(work.resolved.values.get("status")), "cancelled open");
        check("failed".equals(cancel.resolved.values.get("status")), "cancel open");
      }
      private static void wait(PluginCall call) throws InterruptedException {
        long end = System.nanoTime() + 5_000_000_000L;
        while (call.answers == 0) {
          if (System.nanoTime() > end) throw new AssertionError("answer");
          Thread.sleep(10);
        }
        Thread.sleep(30);
        check(call.answers == 1, "once");
      }
      private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
      }
    }
  `;
}
