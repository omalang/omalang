import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const listener = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/WebViewInsetsListener.java", import.meta.url));
const probe = fileURLToPath(new URL("./WebViewInsetsProbe.java", import.meta.url));

// Model only the Android and AndroidX APIs used by the production listener.
const stubs = {
  "Build.java": `
    package android.os;
    public class Build {
        public static class VERSION { public static int SDK_INT; }
        public static class VERSION_CODES { public static final int VANILLA_ICE_CREAM = 35; }
    }`,
  "View.java": `
    package android.view;
    public class View {
        private ViewGroup.MarginLayoutParams margins = new ViewGroup.MarginLayoutParams();
        private View parent;
        public View() { this(new View(null)); }
        private View(View parent) { this.parent = parent; }
        public View getParent() { return parent; }
        public ViewGroup.MarginLayoutParams getLayoutParams() { return margins; }
        public void setLayoutParams(ViewGroup.MarginLayoutParams value) { margins = value; }
    }`,
  "ViewGroup.java": `
    package android.view;
    public class ViewGroup {
        public static class MarginLayoutParams {
            public int leftMargin, topMargin, rightMargin, bottomMargin;
            public void setMargins(int left, int top, int right, int bottom) {
                leftMargin = left;
                topMargin = top;
                rightMargin = right;
                bottomMargin = bottom;
            }
        }
    }`,
  "WebView.java": `
    package android.webkit;
    import android.view.View;
    public class WebView extends View {
        public String script;
        public void evaluateJavascript(String script, Object callback) { this.script = script; }
    }`,
  "Insets.java": `
    package androidx.core.graphics;
    public class Insets {
        public final int left, top, right, bottom;
        public static final Insets NONE = new Insets(0, 0, 0, 0);
        public Insets(int left, int top, int right, int bottom) {
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
        }
        @Override public boolean equals(Object other) {
            return other instanceof Insets insets && left == insets.left && top == insets.top &&
                    right == insets.right && bottom == insets.bottom;
        }
        public static Insets max(Insets a, Insets b) {
            return new Insets(Math.max(a.left, b.left), Math.max(a.top, b.top),
                    Math.max(a.right, b.right), Math.max(a.bottom, b.bottom));
        }
    }`,
  "WindowInsetsCompat.java": `
    package androidx.core.view;
    import androidx.core.graphics.Insets;
    import java.util.HashMap;
    import java.util.Map;
    public class WindowInsetsCompat {
        private final Map<Integer, Insets> values = new HashMap<>();
        public static class Type {
            public static int systemBars() { return 1; }
            public static int displayCutout() { return 2; }
            public static int ime() { return 4; }
        }
        public Insets getInsets(int mask) {
            Insets result = Insets.NONE;
            for (var entry : values.entrySet()) {
                if ((entry.getKey() & mask) != 0) result = Insets.max(result, entry.getValue());
            }
            return result;
        }
        public static class Builder {
            private final WindowInsetsCompat result = new WindowInsetsCompat();
            public Builder(WindowInsetsCompat insets) { result.values.putAll(insets.values); }
            public Builder setInsets(int mask, Insets value) {
                for (int type : new int[] {Type.systemBars(), Type.displayCutout(), Type.ime()}) {
                    if ((type & mask) != 0) result.values.put(type, value);
                }
                return this;
            }
            public WindowInsetsCompat build() { return result; }
        }
    }`,
  "OnApplyWindowInsetsListener.java": `
    package androidx.core.view;
    import android.view.View;
    public interface OnApplyWindowInsetsListener {
        WindowInsetsCompat onApplyWindowInsets(View view, WindowInsetsCompat insets);
    }`,
  "ViewCompat.java": `
    package androidx.core.view;
    import android.view.View;
    public class ViewCompat {
        private static OnApplyWindowInsetsListener listener;
        private static View listeningView;
        public static WindowInsetsCompat received;
        public static void setOnApplyWindowInsetsListener(View view, OnApplyWindowInsetsListener value) {
            listeningView = view;
            listener = value;
        }
        public static boolean hasInsetListener(View view) {
            return listeningView == view;
        }
        public static WindowInsetsCompat dispatchApplyWindowInsets(View view, WindowInsetsCompat insets) {
            View parent = view.getParent();
            received = hasInsetListener(parent) ? listener.onApplyWindowInsets(parent, insets) : insets;
            return received;
        }
    }`,
};
let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-webview-insets-"));
  const stubFiles = Object.entries(stubs).map(([name, source]) => {
    const file = join(classes, name);
    writeFileSync(file, source);
    return file;
  });
  execFileSync(javac, ["-d", classes, ...stubFiles, listener, probe]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

for (const sdk of [34, 35, 36]) {
  test(`WebView inset forwarding and margins on API ${sdk}`, () => {
    execFileSync(java, ["-cp", classes, "com.omalang.app.WebViewInsetsProbe", String(sdk)], { timeout: 10_000 });
  });
}
