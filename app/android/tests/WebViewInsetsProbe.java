package com.omalang.app;

import android.os.Build;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

public final class WebViewInsetsProbe {
    public static void main(String[] args) {
        int sdk = Integer.parseInt(args[0]);
        Build.VERSION.SDK_INT = sdk;
        int bars = WindowInsetsCompat.Type.systemBars();
        int cutout = WindowInsetsCompat.Type.displayCutout();
        int ime = WindowInsetsCompat.Type.ime();
        Insets keyboard = new Insets(0, 0, 0, 300);
        WindowInsetsCompat incoming = new WindowInsetsCompat.Builder(new WindowInsetsCompat())
                .setInsets(bars, new Insets(0, 24, 0, 18))
                .setInsets(cutout, new Insets(9, 48, 12, 0))
                .setInsets(ime, keyboard)
                .build();
        WebView webView = new WebView();
        WebViewInsetsListener.install(webView);
        check(!ViewCompat.hasInsetListener(webView), "Preserve the WebView's own listener");
        WindowInsetsCompat forwarded = ViewCompat.dispatchApplyWindowInsets(webView, incoming);

        var margins = webView.getLayoutParams();
        check(forwarded.getInsets(ime).equals(keyboard), "Keyboard inset must reach WebView");
        check(ViewCompat.received == forwarded, "WebView's own inset handler must run");
        if (sdk >= 35) {
            check(margins.leftMargin == 9 && margins.topMargin == 48 &&
                    margins.rightMargin == 12 && margins.bottomMargin == 18, "Bar and cutout margins");
            check(forwarded.getInsets(bars | cutout).equals(Insets.NONE), "Clear bar and cutout insets");
            check(webView.script.contains("282 / window.devicePixelRatio"), "Report the overlap inside the WebView");
            ViewCompat.dispatchApplyWindowInsets(webView, new WindowInsetsCompat.Builder(incoming)
                    .setInsets(ime, Insets.NONE).build());
            check(webView.script.contains("0 / window.devicePixelRatio"), "Clear the overlap when the keyboard closes");
        } else {
            check(margins.leftMargin == 0 && margins.topMargin == 0 &&
                    margins.rightMargin == 0 && margins.bottomMargin == 0, "Keep legacy margins");
            check(forwarded == incoming, "Keep all legacy insets");
            check(webView.script == null, "No overlap callback on older Android versions");
        }
    }

    private static void check(boolean passed, String label) {
        if (!passed) throw new AssertionError(label);
    }
}
