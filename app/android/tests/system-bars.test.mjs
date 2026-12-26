import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const plugin = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/SystemBarsPlugin.java", import.meta.url));
const probe = fileURLToPath(new URL("./SystemBarsProbe.java", import.meta.url));

// Model only the Android, AndroidX and Capacitor APIs used by the production plugin.
const stubs = {
  "Configuration.java": `
    package android.content.res;
    public class Configuration {
        public static final int UI_MODE_NIGHT_MASK = 0x30;
        public static final int UI_MODE_NIGHT_NO = 0x10;
        public static final int UI_MODE_NIGHT_YES = 0x20;
        public int uiMode;
    }`,
  "Resources.java": `
    package android.content.res;
    public class Resources {
        public Configuration getConfiguration() { return com.omalang.app.ProbeState.configuration; }
    }`,
  "Context.java": `
    package android.content;
    import android.content.res.Resources;
    public class Context {
        public Resources getResources() { return new Resources(); }
    }`,
  "ColorDrawable.java": `
    package android.graphics.drawable;
    public class ColorDrawable {
        public final int color;
        public ColorDrawable(int color) { this.color = color; }
    }`,
  "Build.java": `
    package android.os;
    public class Build {
        public static class VERSION { public static int SDK_INT; }
        public static class VERSION_CODES {
            public static final int O = 26;
            public static final int VANILLA_ICE_CREAM = 35;
        }
    }`,
  "View.java": `
    package android.view;
    public class View {}`,
  "Window.java": `
    package android.view;
    import android.graphics.drawable.ColorDrawable;
    public class Window {
        public int statusBar;
        public int navigationBar;
        public int background;
        public boolean contrastEnforced = true;
        private final View decor = new View();
        public View getDecorView() { return decor; }
        public void setStatusBarColor(int color) { statusBar = color; }
        public void setNavigationBarColor(int color) { navigationBar = color; }
        public void setBackgroundDrawable(ColorDrawable drawable) { background = drawable.color; }
        public void setNavigationBarContrastEnforced(boolean enforced) { contrastEnforced = enforced; }
    }`,
  "Activity.java": `
    package android.app;
    import android.view.Window;
    public class Activity {
        public Window getWindow() { return com.omalang.app.ProbeState.window; }
    }`,
  "WindowInsetsControllerCompat.java": `
    package androidx.core.view;
    public class WindowInsetsControllerCompat {
        public boolean lightStatus;
        public boolean lightNavigation;
        public void setAppearanceLightStatusBars(boolean light) { lightStatus = light; }
        public void setAppearanceLightNavigationBars(boolean light) { lightNavigation = light; }
    }`,
  "WindowCompat.java": `
    package androidx.core.view;
    import android.view.View;
    import android.view.Window;
    public class WindowCompat {
        public static WindowInsetsControllerCompat getInsetsController(Window window, View view) {
            return com.omalang.app.ProbeState.controller;
        }
    }`,
  "Plugin.java": `
    package com.getcapacitor;
    import android.app.Activity;
    import android.content.Context;
    public class Plugin {
        public Context getContext() { return new Context(); }
        public Activity getActivity() { return new Activity(); }
        public Bridge getBridge() { return new Bridge(); }
        public void load() {}
    }`,
  "Bridge.java": `
    package com.getcapacitor;
    public class Bridge {
        public void executeOnMainThread(Runnable action) { action.run(); }
    }`,
  "PluginCall.java": `
    package com.getcapacitor;
    public class PluginCall {
        public boolean darkPresent;
        public Boolean dark;
        public String color;
        public String rejected;
        public boolean resolved;
        public Boolean getBoolean(String key) {
            return "dark".equals(key) && darkPresent ? dark : null;
        }
        public String getString(String key) {
            return "color".equals(key) ? color : null;
        }
        public void reject(String message) { rejected = message; }
        public void resolve() { resolved = true; }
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
  "ProbeState.java": `
    package com.omalang.app;
    import android.content.res.Configuration;
    import android.view.Window;
    import androidx.core.view.WindowInsetsControllerCompat;
    public final class ProbeState {
        public static Configuration configuration;
        public static Window window;
        public static WindowInsetsControllerCompat controller;
        public static void reset(int sdk, boolean dark) {
            configuration = new Configuration();
            configuration.uiMode = dark ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO;
            window = new Window();
            controller = new WindowInsetsControllerCompat();
        }
    }`,
};

let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-system-bars-"));
  const stubFiles = Object.entries(stubs).map(([name, source]) => {
    const file = join(classes, name);
    writeFileSync(file, source);
    return file;
  });
  execFileSync(javac, ["-d", classes, ...stubFiles, plugin, probe]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

for (const sdk of [24, 30, 35]) {
  for (const dark of [false, true]) {
    const mode = dark ? "dark" : "light";
    test(`system bars keep Storybook colors on load, API ${sdk} ${mode}`, () => {
      execFileSync(java, ["-cp", classes, "com.omalang.app.SystemBarsProbe", "load", String(sdk), String(dark)], { timeout: 10_000 });
    });
    for (const scenario of ["valid", "missing-color", "malformed", "missing-dark"]) {
      test(`system bars ${scenario} color on API ${sdk} ${mode}`, () => {
        execFileSync(java, ["-cp", classes, "com.omalang.app.SystemBarsProbe", scenario, String(sdk), String(dark)], { timeout: 10_000 });
      });
    }
  }
}
