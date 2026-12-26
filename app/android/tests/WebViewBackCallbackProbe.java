package com.omalang.app;

import android.webkit.WebView;
import androidx.activity.OnBackPressedDispatcher;

public final class WebViewBackCallbackProbe {
    public static void main(String[] args) {
        boolean modalOpen = Boolean.parseBoolean(args[0]);
        boolean hasHistory = Boolean.parseBoolean(args[1]);
        String reply = args[2];
        WebView webView = new WebView();
        webView.hasHistory = hasHistory;
        webView.modalOpen = modalOpen;
        OnBackPressedDispatcher dispatcher = new OnBackPressedDispatcher();
        WebViewBackCallback callback = new WebViewBackCallback(webView, dispatcher);
        dispatcher.callback = callback;

        dispatcher.onBackPressed();
        check(webView.timeout != null && webView.timeoutDelayMs == 300L, "Back should arm a 300 ms timeout");
        dispatcher.onBackPressed();
        check(webView.pending.size() == 1, "Back should suppress overlapping web requests");
        check(actions(webView, dispatcher) == 0, "Back should wait for the web reply");
        switch (reply) {
            case "fast" -> {
                webView.runScripts();
                check(webView.timeout == null, "Web reply should clear the timeout");
                check(webView.closeCount == (modalOpen ? 1 : 0), "Modal close count");
                checkNativeBack(webView, dispatcher, hasHistory, modalOpen ? 0 : 1);
            }
            case "never" -> {
                webView.expireTimeout();
                check(webView.timeout == null, "Expired timeout should be cleared");
                checkNativeBack(webView, dispatcher, hasHistory, 1);
                check(callback.isEnabled(), "Timeout should leave Back enabled");

                dispatcher.onBackPressed();
                Runnable nextTimeout = webView.timeout;
                check(nextTimeout != null && webView.pending.size() == 2, "The next Back should start a new request");
                webView.runScript();
                check(webView.timeout == nextTimeout, "Late reply should leave the new timeout armed");
                check(webView.closeCount == 0 && webView.modalOpen == modalOpen, "A stale reply must not close the modal");
                checkNativeBack(webView, dispatcher, hasHistory, 1);

                webView.runScripts();
                check(webView.timeout == null, "Web reply should clear the timeout");
                check(webView.closeCount == (modalOpen ? 1 : 0), "The second, timely reply closes an open modal");
                checkNativeBack(webView, dispatcher, hasHistory, modalOpen ? 1 : 2);
            }
            case "late" -> {
                webView.expireTimeout();
                checkNativeBack(webView, dispatcher, hasHistory, 1);
                webView.runScripts();
                check(webView.closeCount == 0 && webView.modalOpen == modalOpen, "A late web reply must not close the modal too");
                check(actions(webView, dispatcher) == 1, "One Back press performs exactly one action");

                dispatcher.onBackPressed();
                webView.runScripts();
                check(webView.timeout == null, "The next timely Back should clear its timeout");
                check(webView.closeCount == 1 && !webView.modalOpen, "The next timely Back closes the modal");
                checkNativeBack(webView, dispatcher, hasHistory, 1);
            }
            default -> throw new IllegalArgumentException(reply);
        }
        check(callback.isEnabled(), "Callback should still handle Back when the activity is reused");
    }

    private static int actions(WebView webView, OnBackPressedDispatcher dispatcher) {
        return webView.backCount + dispatcher.fallbackCount + webView.closeCount;
    }

    private static void checkNativeBack(WebView webView, OnBackPressedDispatcher dispatcher, boolean hasHistory, int count) {
        check(webView.backCount == (hasHistory ? count : 0), "WebView Back count");
        check(dispatcher.fallbackCount == (hasHistory ? 0 : count), "System Back count");
    }

    private static void check(boolean passed, String label) {
        if (!passed) throw new AssertionError(label);
    }
}
