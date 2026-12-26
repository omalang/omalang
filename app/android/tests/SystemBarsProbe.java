package com.omalang.app;

import android.content.res.Configuration;
import android.os.Build;
import com.getcapacitor.PluginCall;

public final class SystemBarsProbe {
    public static void main(String[] args) {
        String scenario = args[0];
        int sdk = Integer.parseInt(args[1]);
        boolean dark = Boolean.parseBoolean(args[2]);
        Build.VERSION.SDK_INT = sdk;
        ProbeState.reset(sdk, dark);

        SystemBarsPlugin plugin = new SystemBarsPlugin();
        plugin.load();
        checkLoad(dark);

        if ("load".equals(scenario)) return;

        PluginCall call = new PluginCall();
        if (!"missing-dark".equals(scenario)) {
            call.darkPresent = true;
            call.dark = dark;
        }
        if ("valid".equals(scenario)) call.color = dark ? "#282828" : "#fbf1c7";
        else if ("malformed".equals(scenario)) call.color = "fbf1c7";
        else if ("missing-color".equals(scenario) || "missing-dark".equals(scenario)) call.color = null;
        else throw new AssertionError("unknown scenario " + scenario);

        if ("missing-color".equals(scenario) || "malformed".equals(scenario)) {
            PluginCall retro = new PluginCall();
            retro.darkPresent = true;
            retro.dark = dark;
            retro.color = dark ? "#282828" : "#fbf1c7";
            plugin.setStyle(retro);
            check(retro.rejected == null && retro.resolved, "Retro color is accepted");
            checkBars(dark, dark ? 0xFF282828 : 0xFFFBF1C7);
        }

        plugin.setStyle(call);

        if ("missing-dark".equals(scenario)) {
            check(call.rejected != null, "missing dark is refused");
            check(!call.resolved, "missing dark is not resolved");
            checkLoad(dark);
            return;
        }

        check(call.rejected == null, "color problems are not errors");
        check(call.resolved, "setStyle resolves");
        int expected = "valid".equals(scenario)
                ? (dark ? 0xFF282828 : 0xFFFBF1C7)
                : (dark ? 0xFF0E1A14 : 0xFFF3F6EC);
        checkBars(dark, expected);
    }

    private static void checkLoad(boolean dark) {
        checkBars(dark, dark ? 0xFF0E1A14 : 0xFFF3F6EC);
    }

    private static void checkBars(boolean dark, int background) {
        if (Build.VERSION.SDK_INT >= 35) {
            check(ProbeState.window.background == background, "API 35 window background");
            check(!ProbeState.window.contrastEnforced, "API 35 contrast not enforced");
        } else {
            check(ProbeState.window.statusBar == background, "status bar color");
            int navigation = Build.VERSION.SDK_INT >= 26 || dark ? background : 0xFF0E1A14;
            check(ProbeState.window.navigationBar == navigation, "navigation bar color");
        }
        check(ProbeState.controller.lightStatus == !dark, "status icon color");
        check(ProbeState.controller.lightNavigation == !dark, "navigation icon color");
    }

    private static void check(boolean passed, String label) {
        if (!passed) throw new AssertionError(label);
    }
}
