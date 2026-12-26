package com.omalang.app;

import android.os.Build;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.activity.OnBackPressedDispatcher;
import com.getcapacitor.BridgeActivity;
import java.io.IOException;
import java.net.CookieHandler;

public class MainActivity extends BridgeActivity {
    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null) {
            getBridge().getWebView().evaluateJavascript(
                "window.dispatchEvent(new Event('omalang:native-resume'))", null
            );
        }
    }

    @Override
    protected void load() {
        registerPlugin(DeviceSpeechPlugin.class);
        registerPlugin(SystemBarsPlugin.class);
        if (updateResourcesPresent()) {
            registerPlugin(AndroidUpdatePlugin.class);
        }
        super.load();
        // Capacitor's cookie plugin sets a default for the whole app, and our downloads must store and send no cookies.
        CookieHandler.setDefault(null);
        WebViewInsetsListener.install(getBridge().getWebView());
        final StaticExportWebViewClient client;
        try {
            client = new StaticExportWebViewClient(getBridge(), getAssets());
        } catch (IOException error) {
            throw new IllegalStateException("Cannot load the bundled static export rules", error);
        }
        getBridge().setWebViewClient(client);
        OnBackPressedDispatcher dispatcher = getOnBackPressedDispatcher();
        dispatcher.addCallback(this, new WebViewBackCallback(getBridge().getWebView(), dispatcher));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && getBridge().getConfig().isResolveServiceWorkerRequests()) {
            ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    return client.intercept(request);
                }
            });
        }
    }

    private boolean updateResourcesPresent() {
        return getResources().getIdentifier("omalang_android_version_url", "string", getPackageName()) != 0
                && getResources().getIdentifier("omalang_android_download_url", "string", getPackageName()) != 0;
    }
}
