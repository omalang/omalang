import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const callback = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/WebViewBackCallback.java", import.meta.url));
const probe = fileURLToPath(new URL("./WebViewBackCallbackProbe.java", import.meta.url));

// Test the production callback on the JVM with just the Android APIs it uses.
const stubs = {
  "WebView.java": `
    package android.webkit;
    import java.util.ArrayDeque;
    public class WebView {
        // The page's side of the Back protocol (androidShell.ts).
        static final String HAS_MODAL = "window.__omalangHasModal ? window.__omalangHasModal() : false";
        static final String CLOSE_MODAL = "window.__omalangBack ? window.__omalangBack() : false";
        public record Script(String source, ValueCallback<String> callback) {}
        public boolean hasHistory;
        public boolean modalOpen;
        public int backCount;
        public int closeCount;
        public final ArrayDeque<Script> pending = new ArrayDeque<>();
        public Runnable timeout;
        public long timeoutDelayMs;
        public boolean canGoBack() { return hasHistory; }
        public void goBack() { backCount++; }
        public void evaluateJavascript(String script, ValueCallback<String> callback) {
            if (!script.equals(HAS_MODAL) && !script.equals(CLOSE_MODAL)) throw new AssertionError(script);
            pending.addLast(new Script(script, callback));
        }
        public boolean postDelayed(Runnable action, long delayMs) {
            if (timeout != null) throw new AssertionError("Overlapping timeouts");
            timeout = action;
            timeoutDelayMs = delayMs;
            return true;
        }
        public boolean removeCallbacks(Runnable action) {
            if (timeout != action) return false;
            timeout = null;
            return true;
        }
        public void expireTimeout() {
            timeout.run();
        }
        // The page runs the oldest queued script now: the close script's side
        // effect happens at this moment, then the reply is delivered.
        public void runScript() {
            Script script = pending.removeFirst();
            String value = Boolean.toString(modalOpen);
            if (script.source().equals(CLOSE_MODAL) && modalOpen) {
                modalOpen = false;
                closeCount++;
            }
            if (script.callback() != null) script.callback().onReceiveValue(value);
        }
        public void runScripts() {
            while (!pending.isEmpty()) runScript();
        }
    }`,
  "ValueCallback.java": `
    package android.webkit;
    public interface ValueCallback<T> { void onReceiveValue(T value); }`,
  "OnBackPressedCallback.java": `
    package androidx.activity;
    public abstract class OnBackPressedCallback {
        private boolean enabled;
        public OnBackPressedCallback(boolean enabled) { this.enabled = enabled; }
        public boolean isEnabled() { return enabled; }
        public void setEnabled(boolean enabled) { this.enabled = enabled; }
        public abstract void handleOnBackPressed();
    }`,
  "OnBackPressedDispatcher.java": `
    package androidx.activity;
    public class OnBackPressedDispatcher {
        public OnBackPressedCallback callback;
        public int fallbackCount;
        public void onBackPressed() {
            if (callback.isEnabled()) callback.handleOnBackPressed();
            else fallbackCount++;
        }
    }`,
};
let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-webview-back-"));
  const stubFiles = Object.entries(stubs).map(([name, source]) => {
    const file = join(classes, name);
    writeFileSync(file, source);
    return file;
  });
  execFileSync(javac, ["-d", classes, ...stubFiles, callback, probe]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

for (const [modalOpen, hasHistory, reply, label] of [
  [true, true, "fast", "Android Back gives the open web modal priority over history"],
  [true, false, "fast", "Android Back stays at the root when the web modal handles it"],
  [false, true, "fast", "Android Back uses WebView history when there is a previous page"],
  [false, false, "fast", "Android Back redispatches to the system at the root"],
  [false, true, "never", "Android Back uses WebView history when the web never replies"],
  [false, false, "never", "Android Back redispatches at the root when the web never replies"],
  [true, true, "never", "a stale modal reply during the next Back does not close the modal; the timely one does"],
  [true, false, "never", "the same at the root"],
  [true, true, "late", "a late web reply does not also close the modal after WebView history Back"],
  [true, false, "late", "a late web reply does not also close the modal after system Back at the root"],
]) {
  test(label, () => {
    execFileSync(java, ["-cp", classes, "com.omalang.app.WebViewBackCallbackProbe",
      String(modalOpen), String(hasHistory), reply], { timeout: 10_000 });
  });
}
