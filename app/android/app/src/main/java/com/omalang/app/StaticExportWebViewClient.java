package com.omalang.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.text.TextUtils;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;

final class StaticExportWebViewClient extends BridgeWebViewClient {
    private static final String WEB_ROOT = "public";
    private final Bridge bridge;
    private final Uri origin;
    private final AssetManager assets;
    private final StaticRoutes routes;

    StaticExportWebViewClient(Bridge bridge, AssetManager assets) throws IOException {
        super(bridge);
        this.bridge = bridge;
        this.origin = Uri.parse(bridge.getLocalUrl());
        this.assets = assets;
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(assets.open(WEB_ROOT + "/_redirects"), StandardCharsets.UTF_8))) {
            routes = StaticRoutes.parse(reader);
        }
    }

    private boolean isLocal(Uri url) {
        return origin.getScheme().equalsIgnoreCase(url.getScheme())
                && hasLocalHost(url)
                && url.getUserInfo() == null
                && effectivePort(origin) == effectivePort(url);
    }

    private boolean hasLocalHost(Uri url) {
        return origin.getHost().equalsIgnoreCase(url.getHost());
    }

    private static int effectivePort(Uri url) {
        int port = url.getPort();
        if (port == -1 && url.getHost() != null && url.getHost().equalsIgnoreCase(url.getEncodedAuthority())) {
            return "https".equalsIgnoreCase(url.getScheme()) ? 443 : 80;
        }
        return port;
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return overrideNavigation(view, request.getUrl(), request.isForMainFrame(),
                request.isForMainFrame() && request.hasGesture());
    }

    @Override
    @SuppressWarnings("deprecation")
    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        // This overload only supplies the URL, without frame or gesture metadata.
        return overrideNavigation(view, Uri.parse(url), true, true);
    }

    private boolean overrideNavigation(WebView view, Uri url, boolean mainFrame, boolean openExternal) {
        if (!isLocal(url)) {
            if (openExternal) {
                openInBrowser(url);
            }
            return true;
        }
        if (mainFrame && StaticRoutes.isLocalPath(url.getPath())) {
            StaticRoutes.Rule rule = routes.match(url.getPath());
            if (rule != null && rule.isRedirect()) {
                view.loadUrl(redirectUrl(url, rule).toString());
                return true;
            }
        }
        return false;
    }

    private void openInBrowser(Uri url) {
        String scheme = url.getScheme();
        if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                || url.getHost() == null || url.getHost().isEmpty()
                || hasLocalHost(url) || url.getUserInfo() != null) {
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, url.normalizeScheme());
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        intent.setSelector(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_BROWSER));
        try {
            bridge.getActivity().startActivity(intent);
        } catch (ActivityNotFoundException ignored) {
            // Keep the navigation blocked if the device has no browser.
        }
    }

    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
        if (!isLocal(Uri.parse(url))) {
            view.stopLoading();
            return;
        }
        super.onPageStarted(view, url, favicon);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return intercept(request);
    }

    WebResourceResponse intercept(WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!isLocal(url)) {
            if (request.isForMainFrame()) {
                return text("text/plain", 403, "Forbidden", "Navigation blocked");
            }
            return null;
        }
        String path = url.getPath();
        if (!StaticRoutes.isLocalPath(path)) {
            return text("text/plain", 400, "Bad Request", "Invalid path");
        }
        if (!request.getMethod().equals("GET") && !request.getMethod().equals("HEAD")) {
            return text("text/plain", 405, "Method Not Allowed", "Method not allowed");
        }

        StaticRoutes.Rule rule = routes.match(path);
        if (rule != null && rule.isRedirect()) {
            // WebResourceResponse forbids 3xx. This also handles navigations
            // that bypass shouldOverrideUrlLoading, such as a reload.
            String target = TextUtils.htmlEncode(redirectUrl(url, rule).toString());
            return text("text/html", 200, "OK",
                    "<!doctype html><meta http-equiv=\"refresh\" content=\"0;url=" + target + "\">");
        }

        String asset = StaticRoutes.resolveAsset(path, rule, this::hasAsset);
        if (asset == null) {
            return text("text/plain", 404, "Not Found", "Not found");
        }

        Uri assetUrl = url.buildUpon().path(asset).build();
        if (!assetUrl.getLastPathSegment().contains(".")) {
            // Capacitor treats extensionless paths as SPA navigations.
            try {
                return new WebResourceResponse("text/plain", "UTF-8", assets.open(WEB_ROOT + asset));
            } catch (IOException ignored) {
                return text("text/plain", 404, "Not Found", "Not found");
            }
        }
        return bridge.getLocalServer().shouldInterceptRequest(new AssetRequest(request, assetUrl));
    }

    private Uri redirectUrl(Uri url, StaticRoutes.Rule rule) {
        return url.buildUpon().path(rule.destination).build();
    }

    private boolean hasAsset(String path) {
        try (InputStream ignored = assets.open(WEB_ROOT + path)) {
            return true;
        } catch (IOException ignored) {
            return false;
        }
    }

    private static WebResourceResponse text(String mime, int status, String reason, String body) {
        return new WebResourceResponse(mime, "UTF-8", status, reason,
                Collections.singletonMap("Cache-Control", "no-store"),
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private static final class AssetRequest implements WebResourceRequest {
        private final WebResourceRequest original;
        private final Uri url;

        AssetRequest(WebResourceRequest original, Uri url) {
            this.original = original;
            this.url = url;
        }

        @Override public Uri getUrl() { return url; }
        @Override public boolean isForMainFrame() { return original.isForMainFrame(); }
        @Override
        public boolean isRedirect() {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && original.isRedirect();
        }
        @Override public boolean hasGesture() { return original.hasGesture(); }
        @Override public String getMethod() { return original.getMethod(); }
        @Override public Map<String, String> getRequestHeaders() { return original.getRequestHeaders(); }
    }
}
