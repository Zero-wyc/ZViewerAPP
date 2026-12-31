package com.zviewer.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import mobile.Mobile;

@CapacitorPlugin(name = "ServerConnection")
public class ServerConnectionPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService originalServerWorker = Executors.newSingleThreadExecutor();
    @PluginMethod public void configure(PluginCall call) {
        worker.execute(() -> {
            try { call.resolve(new JSObject(Mobile.configureServer(call.getString("url", ""), call.getBoolean("allowUntrustedCertificate", false)))); }
            catch (Exception error) { call.reject("服务器连接策略应用失败", error); }
        });
    }
    @PluginMethod public void probe(PluginCall call) {
        worker.execute(() -> {
            try { call.resolve(new JSObject(Mobile.probeServerWithPolicy(call.getString("url", ""), call.getBoolean("allowUntrustedCertificate", false)))); }
            catch (Exception error) { call.reject("服务器探测失败", error); }
        });
    }
    @PluginMethod public void requestOriginalServer(PluginCall call) {
        originalServerWorker.execute(() -> {
            try {
                String headers = call.getObject("headers") == null ? "" : call.getObject("headers").toString();
                call.resolve(new JSObject(Mobile.requestServer(
                    call.getString("baseUrl", ""),
                    call.getString("path", "/"),
                    call.getBoolean("allowUntrustedCertificate", false),
                    call.getString("method", "GET"),
                    headers,
                    call.getString("body", "")
                )));
            } catch (Exception error) { call.reject("原地址认证请求失败", error); }
        });
    }
    @Override protected void handleOnDestroy() {
        originalServerWorker.shutdownNow();
        worker.shutdownNow();
        super.handleOnDestroy();
    }
}
