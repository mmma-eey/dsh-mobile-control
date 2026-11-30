package local.dsh.mobilecontrol;

import android.os.Handler;
import android.os.SystemClock;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;
import java.io.File;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;
import local.dsh.mobilebridge.Connection;
import local.dsh.mobilebridge.Mobilebridge;
import local.dsh.mobilebridge.State;

final class EmbeddedTailnet {
    interface Listener {
        void waiting(String message, String loginUrl);
        void failed(String reason);
        void ready();
    }

    interface ProbeListener {
        void result(boolean reachable, String reason);
    }

    private static final int WORKER_TIMEOUT = 8_000;
    private static final int PROBE_TIMEOUT = 2_500;
    // Serialize use of the private node state even when Android recreates the Activity.
    private static final ScheduledExecutorService WORKER = Executors.newSingleThreadScheduledExecutor();
    private final Handler main;
    private volatile int revision;
    private Connection connection;
    private URI nodeTarget;
    private boolean proxyRequested;
    private boolean proxyReady;
    private volatile String nodeState = "Stopped";
    private volatile int proxyPort;
    private volatile long lastProbeMs = -1;

    EmbeddedTailnet(Handler main) {
        this.main = main;
    }

    void start(File files, URI target, Listener listener) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            listener.failed("proxy_unsupported");
            return;
        }
        int attempt = revision;
        String host = target.getHost();
        File directory = new File(files, "tailscale/" + host.substring(host.indexOf('.') + 1));
        int port = target.getPort() < 0 ? 443 : target.getPort();
        runWorker(attempt, () -> {
            connection = Mobilebridge.start(directory.getAbsolutePath(), host, port);
            nodeTarget = target;
            nodeState = "Starting";
            proxyPort = (int) connection.proxyPort();
            lastProbeMs = -1;
            schedulePoll(attempt, SystemClock.elapsedRealtime(), 0, listener);
        }, () -> listener.failed("node_down"));
    }

    void reset(Runnable ready, Runnable failed) {
        int attempt = ++revision;
        proxyReady = false;
        runWorker(attempt, () -> {
            if (connection != null) connection.close();
            connection = null;
            nodeTarget = null;
            nodeState = "Stopped";
            proxyPort = 0;
            lastProbeMs = -1;
            report(attempt, () -> clearProxy(attempt, ready, failed));
        }, failed);
    }

    void probe(URI target, ProbeListener listener) {
        int attempt = revision;
        runWorker(attempt, () -> {
            String reason = "node_down";
            if (connection != null && target.equals(nodeTarget)) {
                nodeState = connection.status().getPhase();
                if ("Running".equals(nodeState)) reason = probeDesktop(target);
            }
            String result = reason;
            report(attempt, () -> {
                if (result != null || proxyReady) listener.result(result == null, result);
                else routeWebView(attempt, () -> listener.result(true, null), () -> listener.result(false, "node_down"));
            });
        }, () -> listener.result(false, "node_down"));
    }

    String diagnostics() {
        return "节点状态  " + nodeState + "\n代理端口  " + (proxyPort > 0 ? proxyPort : "—")
            + "\n最近 HTTPS 探测  " + (lastProbeMs < 0 ? "—" : lastProbeMs + " ms")
            + "\n直连／中继  桥接层未报告";
    }

    private void clearProxy(int attempt, Runnable ready, Runnable failed) {
        if (!proxyRequested) {
            ready.run();
            return;
        }
        Runnable timeout = watchdog(attempt, failed);
        try {
            ProxyController.getInstance().clearProxyOverride(main::post, () -> {
                main.removeCallbacks(timeout);
                if (attempt != revision) return;
                proxyRequested = false;
                ready.run();
            });
        } catch (RuntimeException error) {
            main.removeCallbacks(timeout);
            failed.run();
        }
    }

    private void schedulePoll(int attempt, long started, int delay, Listener listener) {
        WORKER.schedule(() -> report(attempt, () -> runWorker(attempt,
            () -> poll(attempt, started, delay, listener),
            () -> listener.failed("node_down"))), delay, TimeUnit.MILLISECONDS);
    }

    private void poll(int attempt, long started, int delay, Listener listener) throws Exception {
        State state = connection.status();
        String phase = state.getPhase();
        nodeState = phase;
        if ("Running".equals(phase)) {
            String reason = probeDesktop(nodeTarget);
            if (reason == null) report(attempt, () -> routeWebView(attempt, listener::ready, () -> listener.failed("node_down")));
            else report(attempt, () -> listener.failed(reason));
            return;
        }
        String login = state.getLoginURL();
        if (!login.isEmpty()) {
            report(attempt, () -> listener.waiting("请用和电脑相同的账号授权，然后返回 DSH。", login));
        } else if ("NeedsMachineAuth".equals(phase)) {
            report(attempt, () -> listener.waiting("等待 Tailscale 管理员批准这台设备。", null));
        } else if (SystemClock.elapsedRealtime() - started > 45_000) {
            report(attempt, () -> listener.waiting("仍在等待 Tailscale。请确认手机可以访问互联网，或点重试。", null));
        } else {
            report(attempt, () -> listener.waiting("正在启动 App 内的 Tailscale…", null));
        }
        schedulePoll(attempt, started, delay == 0 ? 200 : Math.min(delay * 2, 2_000), listener);
    }

    private String probeDesktop(URI target) {
        HttpsURLConnection request = null;
        long started = SystemClock.elapsedRealtime();
        lastProbeMs = -1;
        try {
            Proxy proxy = new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", proxyPort));
            request = (HttpsURLConnection) target.resolve("/api/auth").toURL().openConnection(proxy);
            request.setConnectTimeout(PROBE_TIMEOUT);
            request.setReadTimeout(PROBE_TIMEOUT);
            request.setInstanceFollowRedirects(false);
            request.setUseCaches(false);
            int response = request.getResponseCode();
            String type = request.getContentType();
            return response == 200 && type != null && type.startsWith("application/json")
                ? null : "desktop_unreachable";
        } catch (SSLException failure) {
            return "cert_rejected";
        } catch (SocketTimeoutException failure) {
            return "path_timeout";
        } catch (IOException failure) {
            return "desktop_unreachable";
        } finally {
            lastProbeMs = SystemClock.elapsedRealtime() - started;
            if (request != null) request.disconnect();
        }
    }

    private void routeWebView(int attempt, Runnable ready, Runnable failed) {
        ProxyConfig proxy = new ProxyConfig.Builder()
            .addProxyRule("http://127.0.0.1:" + proxyPort, ProxyConfig.MATCH_HTTPS)
            .build();
        proxyRequested = true;
        Runnable timeout = watchdog(attempt, failed);
        try {
            ProxyController.getInstance().setProxyOverride(proxy, main::post, () -> {
                main.removeCallbacks(timeout);
                if (attempt != revision) return;
                proxyReady = true;
                ready.run();
            });
        } catch (RuntimeException error) {
            main.removeCallbacks(timeout);
            failed.run();
        }
    }

    private interface NodeOperation {
        void run() throws Exception;
    }

    private void runWorker(int attempt, NodeOperation task, Runnable failed) {
        Runnable timeout = watchdog(attempt, failed);
        WORKER.execute(() -> {
            try {
                if (attempt == revision) task.run();
            } catch (Exception | LinkageError error) {
                report(attempt, failed);
            } finally {
                main.removeCallbacks(timeout);
            }
        });
    }

    private Runnable watchdog(int attempt, Runnable failed) {
        Runnable timeout = () -> {
            if (attempt != revision) return;
            revision++;
            nodeState = "Timeout";
            failed.run();
        };
        main.postDelayed(timeout, WORKER_TIMEOUT);
        return timeout;
    }

    private void report(int attempt, Runnable update) {
        main.post(() -> {
            if (attempt == revision) update.run();
        });
    }
}
