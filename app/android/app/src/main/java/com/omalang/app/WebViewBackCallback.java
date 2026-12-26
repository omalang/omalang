package com.omalang.app;

import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.OnBackPressedDispatcher;

final class WebViewBackCallback extends OnBackPressedCallback {
    private static final long WEB_REPLY_TIMEOUT_MS = 300L;
    // Asks the page whether a modal is open. It changes nothing, so a reply that
    // arrives after the timeout can be ignored safely.
    static final String HAS_MODAL_SCRIPT = "window.__omalangHasModal ? window.__omalangHasModal() : false";
    // Sent only after a timely "true": closing the modal is this press's one action.
    static final String CLOSE_MODAL_SCRIPT = "window.__omalangBack ? window.__omalangBack() : false";
    private final WebView webView;
    private final OnBackPressedDispatcher dispatcher;
    private int pendingRequest;
    private Runnable timeout;

    WebViewBackCallback(WebView webView, OnBackPressedDispatcher dispatcher) {
        super(true);
        this.webView = webView;
        this.dispatcher = dispatcher;
    }

    @Override
    public void handleOnBackPressed() {
        if (timeout != null) return;
        int request = ++pendingRequest;
        Runnable fallback = () -> finishPending(request, false);
        timeout = fallback;
        webView.postDelayed(fallback, WEB_REPLY_TIMEOUT_MS);
        webView.evaluateJavascript(HAS_MODAL_SCRIPT,
            hasModal -> finishPending(request, "true".equals(hasModal)));
    }

    private void finishPending(int request, boolean hasModal) {
        if (timeout == null || request != pendingRequest) return;
        webView.removeCallbacks(timeout);
        timeout = null;
        if (hasModal) webView.evaluateJavascript(CLOSE_MODAL_SCRIPT, null);
        else handleNativeBack();
    }

    private void handleNativeBack() {
        if (webView.canGoBack()) {
            webView.goBack();
            return;
        }

        setEnabled(false);
        try {
            dispatcher.onBackPressed();
        } finally {
            // Android can move the root task to the background and reuse this activity.
            setEnabled(true);
        }
    }
}
