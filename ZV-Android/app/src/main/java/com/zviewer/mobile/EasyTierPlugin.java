package com.zviewer.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native EasyTier guest-side mesh for Android (no root, no VpnService).
 *
 * Mirrors the CLI guest behaviour (see .refs/cli/mesh.go):
 *   - no_tun = true and bind_device = false;
 *   - [[port_forward]] 127.0.0.1:forwardPort -> hostVirtualIP:hostPort;
 *   - binaries are extracted from nativeLibraryDir (libeasytier_core.so / libeasytier_cli.so);
 *   - the network secret only ever touches the private TOML config file.
 */
@CapacitorPlugin(name = "EasyTier")
public class EasyTierPlugin extends Plugin {
    private static final String PREFS_NAME = "zviewer-easytier";
    private static final String PREF_INSTANCE_ID = "instance_id";
    private static final String PREF_PROCESS_PID = "process_pid";
    private static final String CORE_LIB = "libeasytier_core.so";
    private static final String CLI_LIB = "libeasytier_cli.so";
    private static final String INSTANCE_ID_PATTERN =
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
    private static final int DEFAULT_LISTEN_PORT = 11010;
    private static final int DEFAULT_FORWARD_PORT = 19333;
    private static final int DEFAULT_RPC_PORT = 15888;
    private static final int DEFAULT_HOST_PORT = 3333;
    private static final int PORT_SPAN = 68;
    private static final long READY_TIMEOUT_MS = 15000L;
    private static final long CLI_TIMEOUT_MS = 2000L;
    private static final long POLL_INTERVAL_MS = 300L;
    private static final long REFRESH_INTERVAL_MS = 10000L;
    private static final int OUTPUT_LIMIT = 30;
    private static final int OUTPUT_LINE_LIMIT = 512;
    private static final int CLI_OUTPUT_LIMIT = 256 * 1024;
    private static final String STARTING_MESSAGE = "正在启动 EasyTier…";
    private static final String WAITING_MESSAGE = "已加入网络，等待分配虚拟 IP / 发现对端";
    private static final Pattern PEER_SCHEME = Pattern.compile("^(tcp|udp|ws|wss)://");
    private static final Pattern IPV4_PATTERN = Pattern.compile("(?<![0-9.])((?:[0-9]{1,3}\\.){3}[0-9]{1,3})(?![0-9.])");

    private final Object lock = new Object();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ArrayDeque<String> output = new ArrayDeque<>();

    private String state = "stopped";
    private int forwardPort = 0;
    private String virtualIp = "";
    private String message = "";
    private int pid = 0;
    private Process process = null;
    private File configFile = null;
    private int rpcPort = 0;
    private long generation = 0;
    private boolean stopping = false;
    private boolean destroyed = false;
    private String lastError = "";

    private static final class NodeInfo {
        final String ipv4;
        final String hostname;

        NodeInfo(String ipv4, String hostname) {
            this.ipv4 = ipv4;
            this.hostname = hostname;
        }
    }

    @Override
    protected void handleOnDestroy() {
        Process proc;
        int cleanupPid;
        File config;
        Context context = null;
        synchronized (lock) {
            destroyed = true;
            proc = process;
            cleanupPid = pid > 0 ? pid : processPid(proc);
            process = null;
            config = configFile;
            configFile = null;
            generation++;
            stopping = true;
            state = "stopped";
            forwardPort = 0;
            virtualIp = "";
            message = "";
            pid = 0;
            rpcPort = 0;
        }
        try { context = appContext(); } catch (Exception ignored) { /* best effort */ }
        final Context cleanupContext = context;
        final Process cleanupProcess = proc;
        final File cleanupConfig = config;
        Thread cleanup = new Thread(() -> {
            if (cleanupProcess != null) terminate(cleanupProcess);
            if (cleanupContext != null && cleanupPid > 0) clearStoredProcessPid(cleanupContext, cleanupPid);
            deleteConfigFile(cleanupConfig);
        }, "easytier-destroy-cleanup");
        cleanup.setDaemon(true);
        cleanup.start();
        worker.shutdownNow();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(snapshot());
    }

    @PluginMethod
    public void start(PluginCall call) {
        synchronized (lock) {
            if (destroyed) {
                call.reject("EasyTier 插件已销毁");
                return;
            }
        }
        worker.execute(() -> {
            try {
                startBlocking(call);
            } catch (Throwable error) {
                failStart(call, "启动 EasyTier 失败");
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        synchronized (lock) {
            if (destroyed) {
                call.reject("EasyTier 插件已销毁");
                return;
            }
        }
        worker.execute(() -> {
            Process proc;
            int stoppedPid;
            File stoppedConfig;
            synchronized (lock) {
                proc = process;
                stoppedPid = pid;
                stoppedConfig = configFile;
                process = null;
                configFile = null;
                generation++;
                stopping = true;
                state = "stopped";
                forwardPort = 0;
                virtualIp = "";
                message = "";
                pid = 0;
                rpcPort = 0;
            }
            if (proc != null) terminate(proc);
            if (stoppedPid > 0) clearStoredProcessPid(appContext(), stoppedPid);
            deleteConfigFile(stoppedConfig);
            call.resolve(snapshot());
        });
    }

    private void startBlocking(PluginCall call) {
        JSObject data = call.getData();
        if (data == null) data = new JSObject();

        Context context = appContext();
        File core = coreBinary();

        synchronized (lock) {
            if (destroyed) {
                call.reject("EasyTier 插件已销毁");
                return;
            }
            if (process != null || "starting".equals(state) || "running".equals(state)) {
                call.reject("组网正在启动或运行中，请先停止");
                return;
            }
        }
        cleanupStaleProcess(context, core);
        deleteStaleConfigFiles(context);
        String networkName = data.optString("networkName", "").trim().toLowerCase(Locale.ROOT);
        String networkSecret = data.optString("networkSecret", "").trim();
        String hostVirtualIP = data.optString("hostVirtualIP", "").trim();
        if (networkName.isEmpty()) {
            call.reject("请填写网络名称");
            return;
        }
        if (networkSecret.isEmpty()) {
            call.reject("请填写网络密钥");
            return;
        }
        if (hostVirtualIP.isEmpty()) {
            call.reject("请填写宿主虚拟 IP");
            return;
        }
        if (!isIPv4(hostVirtualIP)) {
            call.reject("宿主虚拟 IP 格式不正确");
            return;
        }
        int hostPort = data.optInt("hostPort", DEFAULT_HOST_PORT);
        if (hostPort <= 0 || hostPort > 65535) hostPort = DEFAULT_HOST_PORT;
        List<String> peers = parsePeers(data.optJSONArray("peers"));
        int preferredListen = data.optInt("listenPort", 0);
        if (preferredListen <= 0 || preferredListen > 65535) preferredListen = DEFAULT_LISTEN_PORT;

        File cli = cliBinary();
        if (!isFile(core) || !isFile(cli)) {
            failStart(call, "缺少 EasyTier 组件，当前安装包未包含可执行文件");
            return;
        }

        int listenPort = pickListenPort(preferredListen);
        int forward = pickTcpPort(DEFAULT_FORWARD_PORT);
        int rpc = pickTcpPort(DEFAULT_RPC_PORT);

        if (forward <= 0 || rpc <= 0) {
            failStart(call, "没有可用的 EasyTier 本机端口");
            return;
        }

        File dir = new File(context.getFilesDir(), "easytier");
        if (!dir.isDirectory() && !dir.mkdirs()) {
            failStart(call, "无法创建组网目录");
            return;
        }
        File configPath = new File(dir, "config-" + UUID.randomUUID() + ".toml");
        String config = buildToml(
            instanceId(context), hostName(), networkName, networkSecret, peers,
            hostVirtualIP, hostPort, listenPort, forward
        );
        try {
            writeConfig(configPath, config);
        } catch (IOException error) {
            failStart(call, "写入组网配置失败");
            return;
        }

        Process proc;
        try {
            ProcessBuilder builder = new ProcessBuilder(
                core.getAbsolutePath(),
                "-c", configPath.getAbsolutePath(),
                "-r", "127.0.0.1:" + rpc
            );
            builder.redirectErrorStream(true);
            builder.directory(dir);
            proc = builder.start();
        } catch (Exception error) {
            deleteConfigFile(configPath);
            failStart(call, "启动 EasyTier 失败：" + safeText(error.getMessage()));
            return;
        }

        int processPid = processPid(proc);
        saveProcessPid(context, processPid);
        long gen;
        synchronized (lock) {
            if (destroyed) {
                terminate(proc);
                clearStoredProcessPid(context, processPid);
                deleteConfigFile(configPath);
                return;
            }
            generation++;
            gen = generation;
            process = proc;
            configFile = configPath;
            state = "starting";
            forwardPort = forward;
            virtualIp = "";
            message = STARTING_MESSAGE;
            pid = processPid;
            rpcPort = rpc;
            stopping = false;
            lastError = "";
            output.clear();
        }

        startOutputReader(proc, networkSecret);
        startExitWatcher(proc, gen, configPath);
        startReadinessWatcher(proc, gen, cli, rpc);
        call.resolve(snapshot());
    }

    private void failStart(PluginCall call, String text) {
        synchronized (lock) {
            state = "error";
            message = text;
            virtualIp = "";
            forwardPort = 0;
            pid = 0;
            rpcPort = 0;
        }
        call.reject(text);
    }

    private JSObject snapshot() {
        boolean available = isFile(coreBinary()) && isFile(cliBinary());
        synchronized (lock) {
            JSObject result = new JSObject();
            result.put("state", state);
            result.put("available", available);
            result.put("forwardPort", forwardPort);
            result.put("virtualIp", virtualIp == null ? "" : virtualIp);
            result.put("message", message == null ? "" : message);
            result.put("pid", pid);
            return result;
        }
    }

    private Context appContext() {
        Context context = getContext();
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }

    private File coreBinary() {
        return binaryFile(CORE_LIB);
    }

    private File cliBinary() {
        return binaryFile(CLI_LIB);
    }

    private File binaryFile(String name) {
        Context context = appContext();
        String dir = null;
        if (context != null && context.getApplicationInfo() != null) {
            dir = context.getApplicationInfo().nativeLibraryDir;
        }
        if (dir == null || dir.isEmpty()) {
            return new File(context != null ? context.getFilesDir() : new File("/"), name + ".missing");
        }
        return new File(dir, name);
    }

    private static boolean isFile(File file) {
        return file != null && file.isFile();
    }

    private void startOutputReader(Process proc, String networkSecret) {
        Thread thread = new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8)
            )) {
                String line;
                while ((line = reader.readLine()) != null) {
                    String safe = redact(line, networkSecret);
                    if (safe.isEmpty()) continue;
                    if (safe.length() > OUTPUT_LINE_LIMIT) {
                        safe = safe.substring(0, OUTPUT_LINE_LIMIT);
                    }
                    synchronized (lock) {
                        output.addLast(safe);
                        while (output.size() > OUTPUT_LIMIT) output.pollFirst();
                        String upper = safe.toUpperCase(Locale.ROOT);
                        if (upper.contains("ERROR") || upper.contains("PANIC")) lastError = safe;
                    }
                }
            } catch (IOException ignored) {
                // Process closed; the exit watcher updates the state.
            }
        }, "easytier-output");
        thread.setDaemon(true);
        thread.start();
    }

    private void startExitWatcher(Process proc, long gen, File ownedConfig) {
        Thread thread = new Thread(() -> {
            int exitCode;
            try {
                exitCode = proc.waitFor();
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return;
            }
            boolean current = false;
            synchronized (lock) {
                if (process != proc || generation != gen) return;
                current = true;
                process = null;
                pid = 0;
                virtualIp = "";
                forwardPort = 0;
                rpcPort = 0;
                if (stopping) {
                    state = "stopped";
                    message = "";
                    return;
                }
                state = "error";
                if (message == null || message.isEmpty() || STARTING_MESSAGE.equals(message)
                    || WAITING_MESSAGE.equals(message)) {
                    message = "EasyTier 进程已退出：" + failureText(lastError, exitCode);
                }
            }
            if (current) {
                clearStoredProcessPid(appContext(), processPid(proc));
                deleteConfigFile(ownedConfig);
            }
        }, "easytier-exit");
        thread.setDaemon(true);
        thread.start();
    }

    private void startReadinessWatcher(Process proc, long gen, File cli, int rpc) {
        Thread thread = new Thread(() -> {
            long deadline = System.currentTimeMillis() + READY_TIMEOUT_MS;
            boolean ready = false;
            while (System.currentTimeMillis() < deadline) {
                if (!isCurrent(proc, gen)) return;
                NodeInfo node = probeNode(cli, rpc);
                if (node != null) {
                    synchronized (lock) {
                        if (process != proc || generation != gen) return;
                        state = "running";
                        if (node.ipv4 != null && !node.ipv4.isEmpty()) virtualIp = node.ipv4;
                        message = virtualIp.isEmpty() ? WAITING_MESSAGE : "";
                    }
                    ready = true;
                    break;
                }
                sleepQuietly(POLL_INTERVAL_MS);
            }
            if (!ready) {
                boolean timedOut = false;
                synchronized (lock) {
                    if (process != proc || generation != gen) return;
                    if ("starting".equals(state)) {
                        timedOut = true;
                        state = "error";
                        message = "EasyTier 已启动但读不到状态，请检查管理端口是否被占用";
                        virtualIp = "";
                        forwardPort = 0;
                        pid = 0;
                        rpcPort = 0;
                        process = null;
                        generation++;
                        stopping = true;
                    }
                }
                if (timedOut) {
                    terminate(proc);
                    clearStoredProcessPid(appContext(), processPid(proc));
                    File ownedConfig;
                    synchronized (lock) { ownedConfig = configFile; configFile = null; }
                    deleteConfigFile(ownedConfig);
                }
                return;
            }
            while (isCurrent(proc, gen)) {
                sleepQuietly(REFRESH_INTERVAL_MS);
                if (!isCurrent(proc, gen)) return;
                NodeInfo node = probeNode(cli, rpc);
                if (node == null) continue;
                synchronized (lock) {
                    if (process != proc || generation != gen) return;
                    if (!"running".equals(state)) return;
                    if (node.ipv4 != null && !node.ipv4.isEmpty()) {
                        virtualIp = node.ipv4;
                        if (WAITING_MESSAGE.equals(message)) message = "";
                    }
                }
            }
        }, "easytier-readiness");
        thread.setDaemon(true);
        thread.start();
    }

    private boolean isCurrent(Process proc, long gen) {
        synchronized (lock) {
            return process == proc && generation == gen;
        }
    }

    private void terminate(Process proc) {
        try { proc.destroy(); } catch (Exception ignored) { /* already gone */ }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (!proc.waitFor(3000, TimeUnit.MILLISECONDS)) {
                    try { proc.destroyForcibly(); } catch (Exception ignored) { /* best effort */ }
                }
            } else {
                long deadline = System.currentTimeMillis() + 3000L;
                while (System.currentTimeMillis() < deadline) {
                    try {
                        proc.exitValue();
                        return;
                    } catch (IllegalThreadStateException running) {
                        Thread.sleep(50);
                    }
                }
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        }
    }

    private NodeInfo probeNode(File cli, int rpc) {
        Process proc = null;
        try {
            ProcessBuilder builder = new ProcessBuilder(
                cli.getAbsolutePath(), "-o", "json", "-p", "127.0.0.1:" + rpc, "node"
            );
            builder.redirectErrorStream(true);
            proc = builder.start();
            final Process running = proc;
            final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            final Object bufferLock = new Object();
            Thread reader = new Thread(() -> {
                byte[] chunk = new byte[4096];
                try (InputStream in = running.getInputStream()) {
                    int count;
                    while ((count = in.read(chunk)) != -1) {
                        synchronized (bufferLock) {
                            int room = CLI_OUTPUT_LIMIT - buffer.size();
                            if (room > 0) buffer.write(chunk, 0, Math.min(count, room));
                        }
                    }
                } catch (IOException ignored) { /* stream closed */ }
            }, "easytier-cli-reader");
            reader.setDaemon(true);
            reader.start();
            boolean finished = waitFor(running, CLI_TIMEOUT_MS);
            if (!finished) {
                try { running.destroy(); } catch (Exception ignored) { /* best effort */ }
                try { reader.join(300); } catch (InterruptedException error) { Thread.currentThread().interrupt(); }
                return null;
            }
            int exitCode = -1;
            try { exitCode = running.exitValue(); } catch (Exception ignored) { /* unknown */ }
            try { reader.join(500); } catch (InterruptedException error) { Thread.currentThread().interrupt(); }
            if (exitCode != 0) return null;
            String raw;
            synchronized (bufferLock) {
                raw = new String(buffer.toByteArray(), StandardCharsets.UTF_8).trim();
            }
            if (raw.isEmpty()) return null;
            return parseNode(raw);
        } catch (Exception error) {
            if (proc != null) {
                try { proc.destroy(); } catch (Exception ignored) { /* best effort */ }
            }
            return null;
        }
    }

    private static boolean waitFor(Process proc, long timeoutMs) throws InterruptedException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return proc.waitFor(timeoutMs, TimeUnit.MILLISECONDS);
        }
        long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
        while (System.nanoTime() < deadline) {
            try {
                proc.exitValue();
                return true;
            } catch (IllegalThreadStateException running) {
                Thread.sleep(30);
            }
        }
        return false;
    }

    private static NodeInfo parseNode(String raw) {
        int start = raw.indexOf('{');
        int end = raw.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        try {
            JSONObject object = new JSONObject(raw.substring(start, end + 1));
            if (object.length() == 0) return null;
            String ipv4 = object.optString("ipv4_addr", "").trim();
            if (ipv4.isEmpty()) ipv4 = object.optString("ipv4", "").trim();
            String hostname = object.optString("hostname", "").trim();
            return new NodeInfo(ipv4Only(ipv4), hostname);
        } catch (Exception error) {
            return null;
        }
    }

    private static String ipv4Only(String value) {
        if (value == null) return "";
        String text = value.trim();
        if (text.isEmpty()) return "";
        Matcher matcher = IPV4_PATTERN.matcher(text);
        if (matcher.find() && isIPv4(matcher.group(1))) return matcher.group(1);
        return "";
    }

    private static String failureText(String last, int exitCode) {
        String lower = last == null ? "" : last.toLowerCase(Locale.ROOT);
        if (lower.contains("parse config") || lower.contains("load config") || lower.contains("failed to parse")) {
            return "配置文件无效";
        }
        if (lower.contains("address already in use") || lower.contains("os error 10048") || lower.contains("addrinuse")) {
            return "监听端口已被占用";
        }
        if (lower.contains("permission denied") || lower.contains("access is denied")
            || lower.contains("operation not permitted")) {
            return "权限不足";
        }
        if (last != null && !last.isEmpty()) return last;
        return "进程提前退出（退出码 " + exitCode + "）";
    }

    private static String redact(String raw, String secret) {
        if (raw == null) return "";
        String line = raw.trim();
        if (line.isEmpty()) return "";
        if (secret != null && !secret.isEmpty()) line = line.replace(secret, "***");
        int idx = line.indexOf("network_secret");
        if (idx >= 0) {
            int sep = -1;
            for (int i = idx + "network_secret".length(); i < line.length(); i++) {
                char c = line.charAt(i);
                if (c == '=' || c == ':') {
                    sep = i;
                    break;
                }
            }
            if (sep >= 0) line = line.substring(0, sep + 1) + " \"***\"";
        }
        return line;
    }

    private static String safeText(String value) {
        if (value == null) return "未知错误";
        String text = value.trim();
        if (text.isEmpty()) return "未知错误";
        if (text.length() > 200) text = text.substring(0, 200);
        return text;
    }

    private static int processPid(Process proc) {
        if (proc == null) return 0;
        Object value = null;
        try {
            // Process.pid() is not available on every supported Android level;
            // resolve it reflectively so older devices fall back to 0.
            value = proc.getClass().getMethod("pid").invoke(proc);
        } catch (Throwable ignored) {
            try {
                java.lang.reflect.Field field = proc.getClass().getDeclaredField("pid");
                field.setAccessible(true);
                value = field.get(proc);
            } catch (Throwable unavailable) {
                return 0;
            }
        }
        if (value instanceof Number) {
            long pid = ((Number) value).longValue();
            if (pid > 0 && pid <= Integer.MAX_VALUE) return (int) pid;
        }
        return 0;
    }

    private String instanceId(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String stored = prefs.getString(PREF_INSTANCE_ID, "");
        if (stored == null || !stored.matches(INSTANCE_ID_PATTERN)) {
            stored = UUID.randomUUID().toString();
            prefs.edit().putString(PREF_INSTANCE_ID, stored).apply();
        }
        return stored;
    }

    private static String hostName() {
        String raw = Build.MODEL == null ? "" : Build.MODEL;
        StringBuilder builder = new StringBuilder();
        for (int i = 0; i < raw.length() && builder.length() < 32; i++) {
            char c = raw.charAt(i);
            boolean allowed = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                || (c >= '0' && c <= '9') || c == '-' || c == '_';
            builder.append(allowed ? c : '-');
        }
        String text = builder.toString();
        int start = 0;
        int end = text.length();
        while (start < end && (text.charAt(start) == '-' || text.charAt(start) == '_')) start++;
        while (end > start && (text.charAt(end - 1) == '-' || text.charAt(end - 1) == '_')) end--;
        text = text.substring(start, end);
        return text.isEmpty() ? "zviewer-android" : text;
    }

    private static List<String> parsePeers(JSONArray array) {
        Set<String> unique = new LinkedHashSet<>();
        if (array != null) {
            for (int i = 0; i < array.length(); i++) {
                Object item = array.opt(i);
                if (!(item instanceof String)) continue;
                String peer = normalizePeer((String) item);
                if (peer != null) unique.add(peer);
            }
        }
        return new ArrayList<>(unique);
    }

    private static String normalizePeer(String raw) {
        if (raw == null) return null;
        String text = raw.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "tcp://" + text;
        if (!PEER_SCHEME.matcher(text).find()) return null;
        String rest = text.substring(text.indexOf("://") + 3);
        int colon = rest.lastIndexOf(':');
        if (colon <= 0 || colon >= rest.length() - 1) return null;
        String host = rest.substring(0, colon);
        String portText = rest.substring(colon + 1);
        if (host.isEmpty()) return null;
        for (int i = 0; i < host.length(); i++) {
            if (Character.isWhitespace(host.charAt(i))) return null;
        }
        int port;
        try {
            port = Integer.parseInt(portText);
        } catch (NumberFormatException error) {
            return null;
        }
        if (port < 1 || port > 65535) return null;
        return text;
    }

    private static boolean isIPv4(String value) {
        if (value == null) return false;
        String[] parts = value.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (part.isEmpty() || part.length() > 3) return false;
            int number = 0;
            for (int i = 0; i < part.length(); i++) {
                char c = part.charAt(i);
                if (c < '0' || c > '9') return false;
                number = number * 10 + (c - '0');
            }
            if (number > 255) return false;
        }
        return true;
    }

    private static String buildToml(
        String instanceId, String hostname, String networkName, String networkSecret,
        List<String> peers, String hostVirtualIP, int hostPort, int listenPort, int forwardPort
    ) {
        StringBuilder sb = new StringBuilder();
        sb.append("instance_id = ").append(tomlEscape(instanceId)).append('\n');
        sb.append("hostname = ").append(tomlEscape(hostname)).append('\n');
        sb.append("dhcp = true\n");
        sb.append("listeners = [\n");
        sb.append("    ").append(tomlEscape("tcp://0.0.0.0:" + listenPort)).append(",\n");
        sb.append("    ").append(tomlEscape("udp://0.0.0.0:" + listenPort)).append(",\n");
        sb.append("]\n");
        sb.append("\n[network_identity]\n");
        sb.append("network_name = ").append(tomlEscape(networkName)).append('\n');
        sb.append("network_secret = ").append(tomlEscape(networkSecret)).append('\n');
        for (String peer : peers) {
            sb.append("\n[[peer]]\n");
            sb.append("uri = ").append(tomlEscape(peer)).append('\n');
        }
        if (forwardPort > 0 && hostVirtualIP != null && !hostVirtualIP.isEmpty()) {
            sb.append("\n[[port_forward]]\n");
            sb.append("proto = \"tcp\"\n");
            sb.append("bind_addr = ").append(tomlEscape("127.0.0.1:" + forwardPort)).append('\n');
            sb.append("dst_addr = ").append(tomlEscape(hostVirtualIP + ":" + hostPort)).append('\n');
        }
        // no_tun maps this node's virtual IP to loopback services. Deny
        // peer-initiated input and subnet proxying. EasyTier tracks responses
        // to our outbound requests, so the host port-forward keeps working.
        for (int chainType : new int[] { 1, 3 }) {
            sb.append("\n[[acl.acl_v1.chains]]\n");
            sb.append("name = \"mobile-private-").append(chainType).append("\"\n");
            sb.append("chain_type = ").append(chainType).append('\n');
            sb.append("enabled = true\ndefault_action = 2\nrules = []\n");
        }
        sb.append("\n[flags]\n");
        sb.append("no_tun = true\n");
        sb.append("bind_device = false\n");
        return sb.toString();
    }

    private static String tomlEscape(String value) {
        String text = value == null ? "" : value;
        StringBuilder sb = new StringBuilder(text.length() + 2);
        sb.append('"');
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '\\': sb.append("\\\\"); break;
                case '"': sb.append("\\\""); break;
                case '\b': sb.append("\\b"); break;
                case '\t': sb.append("\\t"); break;
                case '\n': sb.append("\\n"); break;
                case '\f': sb.append("\\f"); break;
                case '\r': sb.append("\\r"); break;
                default:
                    if (c < 0x20 || c == 0x7f) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static void writeConfig(File file, String content) throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("Cannot create config directory");
        }
        try (FileOutputStream out = new FileOutputStream(file, false)) {
            out.write(content.getBytes(StandardCharsets.UTF_8));
            out.flush();
            try { out.getFD().sync(); } catch (IOException ignored) { /* best effort */ }
        }
        try {
            file.setReadable(false, false);
            file.setWritable(false, false);
            file.setExecutable(false, false);
            file.setReadable(true, true);
            file.setWritable(true, true);
        } catch (SecurityException ignored) { /* owner-only is best effort */ }
    }

    private static void deleteConfigFile(File file) {
        if (file != null && file.isFile()) {
            try { file.delete(); } catch (SecurityException ignored) { /* best effort */ }
        }
    }

    private static void deleteStaleConfigFiles(Context context) {
        if (context == null) return;
        File dir = new File(context.getFilesDir(), "easytier");
        File[] files = dir.listFiles((candidate, name) -> name != null && name.startsWith("config") && name.endsWith(".toml"));
        if (files == null) return;
        for (File file : files) deleteConfigFile(file);
    }

    private static boolean tcpFree(String host, int port) {
        try (ServerSocket socket = new ServerSocket()) {
            socket.setReuseAddress(false);
            socket.bind(new InetSocketAddress(host, port), 1);
            return true;
        } catch (IOException | RuntimeException error) {
            return false;
        }
    }

    private static boolean udpFree(String host, int port) {
        try (DatagramSocket socket = new DatagramSocket(null)) {
            socket.bind(new InetSocketAddress(host, port));
            return true;
        } catch (IOException | RuntimeException error) {
            return false;
        }
    }

    private static int pickTcpPort(int preferred) {
        int start = preferred > 0 ? preferred : DEFAULT_FORWARD_PORT;
        for (int port = start; port < start + PORT_SPAN && port < 65535; port++) {
            if (tcpFree("127.0.0.1", port)) return port;
        }
        return 0;
    }

    private static int pickListenPort(int preferred) {
        int start = preferred > 0 && preferred <= 65535 ? preferred : DEFAULT_LISTEN_PORT;
        for (int port = start; port <= start + PORT_SPAN && port < 65535; port++) {
            if (tcpFree("0.0.0.0", port) && udpFree("0.0.0.0", port)) return port;
        }
        return start;
    }

    private static void saveProcessPid(Context context, int processId) {
        if (context == null || processId <= 0) return;
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putInt(PREF_PROCESS_PID, processId).apply();
    }

    private static void clearStoredProcessPid(Context context, int processId) {
        if (context == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int stored = prefs.getInt(PREF_PROCESS_PID, 0);
        if (processId > 0 && stored == processId) {
            prefs.edit().remove(PREF_PROCESS_PID).apply();
        }
    }

    /**
     * Android does not guarantee that a child process is killed with its app.
     * On the next start, reclaim only the previously recorded EasyTier process
     * after verifying its command line still points at this app's binary.
     */
    private static void cleanupStaleProcess(Context context, File core) {
        if (context == null || core == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int stalePid = prefs.getInt(PREF_PROCESS_PID, 0);
        if (stalePid <= 0 || stalePid == android.os.Process.myPid()) {
            if (stalePid == android.os.Process.myPid()) prefs.edit().remove(PREF_PROCESS_PID).apply();
            return;
        }
        String commandLine = readProcessCommandLine(stalePid);
        if (!commandLine.contains(core.getAbsolutePath())) {
            prefs.edit().remove(PREF_PROCESS_PID).apply();
            return;
        }
        try { android.os.Process.sendSignal(stalePid, 15); } catch (Exception ignored) { /* best effort */ }
        sleepQuietly(250L);
        if (processExists(stalePid)) {
            try { android.os.Process.sendSignal(stalePid, 9); } catch (Exception ignored) { /* best effort */ }
        }
        prefs.edit().remove(PREF_PROCESS_PID).apply();
    }

    private static String readProcessCommandLine(int processId) {
        File file = new File("/proc/" + processId + "/cmdline");
        if (!file.isFile()) return "";
        try (InputStream input = new FileInputStream(file)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[512];
            int count;
            while ((count = input.read(buffer)) != -1 && output.size() < 8192) {
                output.write(buffer, 0, Math.min(count, 8192 - output.size()));
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8).replace('\0', ' ');
        } catch (IOException error) {
            return "";
        }
    }

    private static boolean processExists(int processId) {
        return new File("/proc/" + processId).isDirectory();
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        }
    }
}
