package com.omalang.app;

import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.OnApplyWindowInsetsListener;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

final class WebViewInsetsListener implements OnApplyWindowInsetsListener {
    private static final int MARGIN_TYPES = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
    private final WebView webView;
    private int reportedImeOverlap;

    private WebViewInsetsListener(WebView webView) {
        this.webView = webView;
    }

    static void install(WebView webView) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            // WebView can register its own inset listener for the visual viewport.
            ViewCompat.setOnApplyWindowInsetsListener((View) webView.getParent(), new WebViewInsetsListener(webView));
        }
    }

    @Override
    public WindowInsetsCompat onApplyWindowInsets(View view, WindowInsetsCompat insets) {
        Insets bars = insets.getInsets(MARGIN_TYPES);
        ViewGroup.MarginLayoutParams margins = (ViewGroup.MarginLayoutParams) webView.getLayoutParams();
        if (margins.leftMargin != bars.left || margins.topMargin != bars.top ||
                margins.rightMargin != bars.right || margins.bottomMargin != bars.bottom) {
            margins.setMargins(bars.left, bars.top, bars.right, bars.bottom);
            webView.setLayoutParams(margins);
        }

        // Some WebView versions leave visualViewport unchanged in edge-to-edge windows.
        int imeOverlap = Math.max(0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom - bars.bottom);
        if (imeOverlap != reportedImeOverlap) {
            reportedImeOverlap = imeOverlap;
            webView.evaluateJavascript("window.__omalangImeInset = " + imeOverlap
                    + " / window.devicePixelRatio; window.dispatchEvent(new Event('omalang:ime-inset'));", null);
        }

        // The WebView still needs IME insets to resize its visual viewport.
        return new WindowInsetsCompat.Builder(insets)
                .setInsets(MARGIN_TYPES, Insets.NONE)
                .build();
    }
}
