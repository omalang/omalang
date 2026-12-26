package com.omalang.app;

import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.Window;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SystemBars")
public final class SystemBarsPlugin extends Plugin {
    @Override
    public void load() {
        int mode = getContext().getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        applyStyle(mode == Configuration.UI_MODE_NIGHT_YES);
    }

    @PluginMethod
    public void setStyle(PluginCall call) {
        Boolean dark = call.getBoolean("dark");
        if (dark == null) {
            call.reject("dark must be a boolean");
            return;
        }
        String color = call.getString("color");
        getBridge().executeOnMainThread(() -> {
            applyStyle(dark, color);
            call.resolve();
        });
    }

    @SuppressWarnings("deprecation")
    private void applyStyle(boolean dark) {
        applyStyle(dark, null);
    }

    @SuppressWarnings("deprecation")
    private void applyStyle(boolean dark, String color) {
        Window window = getActivity().getWindow();
        // Use the page ground behind the transparent bars. Before the page has
        // spoken, and when the color is missing or malformed, keep Storybook.
        int background = barColor(color, dark);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.setBackgroundDrawable(new ColorDrawable(background));
            window.setNavigationBarContrastEnforced(false);
        } else {
            window.setStatusBarColor(background);
            // API 23–25 always draw light navigation icons.
            window.setNavigationBarColor(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O || dark
                    ? background : 0xFF0E1A14);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
    }

    /** Accept #rrggbb. Anything else falls back to Storybook for this mode. */
    static int barColor(String color, boolean dark) {
        int fallback = dark ? 0xFF0E1A14 : 0xFFF3F6EC;
        if (color == null || color.length() != 7 || color.charAt(0) != '#') return fallback;
        for (int i = 1; i < 7; i++) {
            char digit = color.charAt(i);
            boolean hex = (digit >= '0' && digit <= '9')
                    || (digit >= 'a' && digit <= 'f')
                    || (digit >= 'A' && digit <= 'F');
            if (!hex) return fallback;
        }
        return 0xFF000000 | Integer.parseInt(color.substring(1), 16);
    }
}
