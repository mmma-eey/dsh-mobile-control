package local.dsh.mobilecontrol;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.Spinner;
import android.widget.TextView;
import java.io.ByteArrayInputStream;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.util.Locale;
import java.util.regex.Pattern;

public final class MainActivity extends Activity {
    private static final String USB_ADDRESS = "http://127.0.0.1:4176/";
    private static final String TAILSCALE_PREF = "tailscale_address";
    private static final String DIRECT_PREF = "direct_address";
    private static final String EMBEDDED_PREF = "embedded_tailscale";
    private static final int EMBEDDED_ROUTE = 2;
    private static final Pattern PRIVATE_HOST = Pattern.compile(
        "[a-z0-9-]+(?:\\.[a-z0-9-]+)+\\.ts\\.net"
    );
    private static final int BLUE = Color.rgb(49, 92, 168);
    private static final int INK = Color.rgb(25, 34, 50);
    private static final int MUTED = Color.rgb(92, 104, 122);
    private static final int PAPER = Color.rgb(253, 253, 254);
    private static final int BAR = Color.rgb(245, 247, 251);

    private SharedPreferences preferences;
    private WebView view;
    private ProgressBar progress;
    private LinearLayout errorPanel;
    private TextView errorTitle;
    private TextView errorMessage;
    private Button authorize;
    private Uri loginUrl;
    private boolean embedded;
    private boolean embeddedBusy;
    private boolean routeSettled;
    private boolean certRejected;
    private boolean probeOnResume;
    private volatile URI target;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final EmbeddedTailnet tailnet = new EmbeddedTailnet(mainHandler);
    private final Runnable directTimeout = () -> {
        view.stopLoading();
        connectionError("IPv6 直连超时。请检查两端网络，或在连接设置中切回 Tailscale。");
    };

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        preferences = getSharedPreferences("connection", MODE_PRIVATE);
        buildScreen();
        configureWebView();
        String saved = preferences.getString("address", USB_ADDRESS);
        URI origin = allowedAddress(saved);
        embedded = preferences.getBoolean(EMBEDDED_PREF, false) && isTailnet(origin);
        if (origin != null) {
            open(origin);
        } else {
            connectionError("请在连接设置中添加桌面上的私有 Tailscale HTTPS 地址。");
            errorTitle.setText("尚未配置连接");
        }
    }

    private void buildScreen() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setBackgroundColor(PAPER);

        LinearLayout toolbar = new LinearLayout(this);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        toolbar.setBackgroundColor(BAR);
        toolbar.setPadding(dp(16), 0, dp(8), 0);
        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextColor(INK);
        title.setTextSize(17);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setOnLongClickListener(label -> {
            new AlertDialog.Builder(this).setTitle("内嵌 Tailscale 诊断")
                .setMessage(tailnet.diagnostics()).setPositiveButton("关闭", null).show();
            return true;
        });
        toolbar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button settings = new Button(this, null, android.R.attr.borderlessButtonStyle);
        settings.setText("连接设置");
        settings.setTextColor(BLUE);
        settings.setOnClickListener(button -> showSettings());
        toolbar.addView(settings);
        layout.addView(toolbar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(54)));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        layout.addView(progress, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2)));
        FrameLayout page = new FrameLayout(this);
        view = new WebView(this);
        view.setBackgroundColor(PAPER);
        page.addView(view, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        errorPanel.setBackgroundColor(PAPER);
        errorPanel.setPadding(dp(26), dp(24), dp(26), dp(24));
        errorTitle = new TextView(this);
        errorTitle.setText("无法连接电脑");
        errorTitle.setTextSize(22);
        errorTitle.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        errorTitle.setTextColor(INK);
        errorPanel.addView(errorTitle);
        errorMessage = new TextView(this);
        errorMessage.setTextSize(15);
        errorMessage.setTextColor(MUTED);
        errorMessage.setGravity(Gravity.CENTER);
        errorMessage.setPadding(0, dp(12), 0, dp(16));
        errorPanel.addView(errorMessage);
        authorize = new Button(this);
        authorize.setText("去 Tailscale 授权");
        authorize.setVisibility(View.GONE);
        authorize.setOnClickListener(button -> {
            if (loginUrl == null) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, loginUrl));
            } catch (ActivityNotFoundException failure) {
                errorMessage.setText("请先安装一个浏览器，再打开 Tailscale 授权。");
            }
        });
        errorPanel.addView(authorize);
        Button retry = new Button(this);
        retry.setText("重试");
        retry.setOnClickListener(button -> {
            if (target == null) showSettings();
            else if (embedded && !embeddedBusy && !certRejected) checkEmbedded(true);
            else open(target);
        });
        errorPanel.addView(retry);
        errorPanel.setVisibility(View.GONE);
        page.addView(errorPanel, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        layout.addView(page, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(layout);
    }

    private void configureWebView() {
        WebView.setWebContentsDebuggingEnabled(
            (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
        );
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);

        view.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView source, int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 && errorPanel.getVisibility() != View.VISIBLE
                    ? View.VISIBLE : View.INVISIBLE);
            }
        });
        view.setWebViewClient(new WebViewClient() {
            @Override public void onPageCommitVisible(WebView source, String url) {
                if (sameOrigin(Uri.parse(url))) {
                    routeSettled = true;
                    mainHandler.removeCallbacks(directTimeout);
                }
            }

            @Override public void onReceivedSslError(WebView source, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if (sameOrigin(Uri.parse(error.getUrl()))) {
                    rejectCertificate();
                }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView source, WebResourceRequest request) {
                return !sameOrigin(request.getUrl());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView source, WebResourceRequest request) {
                if (sameOrigin(request.getUrl())) return null;
                return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onReceivedError(WebView source, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && sameOrigin(request.getUrl())) {
                    if (error.getErrorCode() == ERROR_FAILED_SSL_HANDSHAKE) {
                        rejectCertificate();
                    } else if (embedded) {
                        if (!embeddedBusy && !certRejected) embeddedFailure(
                            error.getErrorCode() == ERROR_TIMEOUT ? "path_timeout" : "desktop_unreachable");
                    } else connectionError(isUsb()
                        ? "检查 USB 调试连接，并在电脑的 DSH「手机连接」中开启服务。"
                        : isDirect(target)
                            ? "检查手机网络是否支持 IPv6，以及电脑上的 IPv6 直连是否开启。"
                            : "检查手机的 Tailscale 是否已连接，以及电脑上的 DSH 服务是否开启。");
                }
            }

            @Override public void onReceivedHttpError(
                WebView source, WebResourceRequest request, WebResourceResponse response
            ) {
                if (request.isForMainFrame() && sameOrigin(request.getUrl()) && !certRejected) {
                    connectionError("连接入口返回 HTTP " + response.getStatusCode()
                        + "。请检查 DSH 服务和连接地址。");
                }
            }
        });
    }

    private void showSettings() {
        EditText field = new EditText(this);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setSingleLine(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(24), dp(8), dp(24), 0);
        TextView hint = new TextView(this);
        hint.setText("输入电脑上 DSH「手机连接」显示的地址。App 内连接首次使用需要授权。");
        hint.setTextColor(MUTED);
        Spinner routes = new Spinner(this);
        String[] choices = BuildConfig.DIRECT_CA
            ? new String[] { "IPv6 直连", "Tailscale（系统连接）", "Tailscale（App 内连接）" }
            : new String[] { "Tailscale（系统连接）", "Tailscale（App 内连接）" };
        int routeOffset = BuildConfig.DIRECT_CA ? 0 : 1;
        ArrayAdapter<String> routeAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, choices);
        routeAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        routes.setAdapter(routeAdapter);
        String[] addresses = { preferences.getString(DIRECT_PREF, ""), preferences.getString(TAILSCALE_PREF, "") };
        int[] currentRoute = { embedded || target == null ? EMBEDDED_ROUTE
            : BuildConfig.DIRECT_CA && (isDirect(target) || (isUsb() && !addresses[0].isEmpty())) ? 0 : 1 };
        if (target != null && !isUsb()) addresses[Math.min(currentRoute[0], 1)] = target.toString();
        routes.setSelection(currentRoute[0] - routeOffset);
        field.setText(addresses[Math.min(currentRoute[0], 1)]);
        field.setHint(currentRoute[0] == 0 ? "https://[IPv6 地址]:8443/" : "https://电脑名.网络名.ts.net");
        routes.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(AdapterView<?> parent, View item, int position, long id) {
                position += routeOffset;
                if (position == currentRoute[0]) return;
                addresses[Math.min(currentRoute[0], 1)] = field.getText().toString();
                currentRoute[0] = position;
                field.setError(null);
                field.setText(addresses[Math.min(position, 1)]);
                field.setHint(position == 0 ? "https://[IPv6 地址]:8443/" : "https://电脑名.网络名.ts.net");
            }

            @Override public void onNothingSelected(AdapterView<?> parent) {}
        });
        content.addView(hint);
        content.addView(routes);
        content.addView(field);

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
            .setTitle("连接设置")
            .setView(content)
            .setNegativeButton("取消", null)
            .setPositiveButton("连接", null);
        if (BuildConfig.DEBUG) builder.setNeutralButton("USB 测试",
            (ignored, action) -> saveAndOpen(URI.create(USB_ADDRESS), false));
        AlertDialog dialog = builder.create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            .setOnClickListener(button -> {
                URI address = allowedAddress(field.getText().toString());
                int selected = routes.getSelectedItemPosition() + routeOffset;
                boolean direct = selected == 0;
                if (address == null || !"https".equals(address.getScheme()) || direct != isDirect(address)) {
                    field.setError(direct ? "请输入有效的 IPv6 HTTPS 地址。" : "请输入有效的 Tailscale HTTPS 地址。");
                    return;
                }
                saveAndOpen(address, selected == EMBEDDED_ROUTE);
                dialog.dismiss();
            }));
        dialog.show();
    }

    private void saveAndOpen(URI address, boolean useEmbedded) {
        SharedPreferences.Editor changes = preferences.edit()
            .putString("address", address.toString())
            .putBoolean(EMBEDDED_PREF, useEmbedded);
        if (target != null && "https".equals(target.getScheme())) {
            changes.putString(isDirect(target) ? DIRECT_PREF : TAILSCALE_PREF, target.toString());
        }
        if ("https".equals(address.getScheme())) {
            changes.putString(isDirect(address) ? DIRECT_PREF : TAILSCALE_PREF, address.toString());
        }
        changes.apply();
        embedded = useEmbedded;
        open(address);
    }

    private boolean isUsb() {
        return target != null && "http".equals(target.getScheme());
    }

    private static boolean isDirect(URI address) {
        return address != null && ipv6Host(address.getHost()) != null;
    }

    private static boolean isTailnet(URI address) {
        return address != null && PRIVATE_HOST.matcher(address.getHost()).matches();
    }

    private void open(URI address) {
        mainHandler.removeCallbacks(directTimeout);
        certRejected = false;
        routeSettled = false;
        embeddedBusy = embedded;
        target = address;
        view.stopLoading();
        view.loadUrl("about:blank");
        if (embedded) tailnetWaiting("正在启动 App 内的 Tailscale…", null);
        tailnet.reset(() -> {
            if (!embedded) {
                loadPage(address);
                return;
            }
            tailnetWaiting("正在启动 App 内的 Tailscale…", null);
            tailnet.start(getFilesDir(), address, new EmbeddedTailnet.Listener() {
                @Override public void waiting(String message, String url) { tailnetWaiting(message, url); }
                @Override public void failed(String reason) { embeddedFailure(reason); }
                @Override public void ready() { loadPage(address); }
            });
        }, () -> embeddedFailure("node_down"));
    }

    private void loadPage(URI address) {
        embeddedBusy = false;
        routeSettled = false;
        loginUrl = null;
        progress.setProgress(0);
        progress.setVisibility(View.VISIBLE);
        errorPanel.setVisibility(View.GONE);
        view.setVisibility(View.VISIBLE);
        if (isDirect(address)) mainHandler.postDelayed(directTimeout, 15_000);
        view.loadUrl(address.toString());
    }

    private void connectionError(String text) {
        mainHandler.removeCallbacks(directTimeout);
        embeddedBusy = false;
        routeSettled = true;
        errorTitle.setText("无法连接电脑");
        errorTitle.setTextColor(INK);
        loginUrl = null;
        authorize.setVisibility(View.GONE);
        showConnectionPanel(text);
    }

    private void checkEmbedded(boolean reloadIfHealthy) {
        URI address = target;
        embeddedBusy = true;
        if (reloadIfHealthy) tailnetWaiting("正在检测内嵌节点与桌面连接…", null);
        tailnet.probe(address, (reachable, reason) -> {
            if (!embedded || !address.equals(target) || certRejected) return;
            embeddedBusy = false;
            if (reachable) {
                if (reloadIfHealthy) loadPage(address);
            } else if ("cert_rejected".equals(reason)) {
                rejectCertificate();
            } else {
                open(address);
            }
        });
    }

    private void rejectCertificate() {
        certRejected = true;
        String message = "无法验证电脑的 HTTPS 证书。请核对连接地址和证书。";
        connectionError(embedded ? message + "\n\n" + tailnet.diagnostics() : message);
        errorTitle.setText("证书校验失败");
        errorTitle.setTextColor(Color.rgb(155, 31, 44));
    }

    private void embeddedFailure(String reason) {
        if ("cert_rejected".equals(reason)) {
            rejectCertificate();
            return;
        }
        String message = switch (reason) {
            case "proxy_unsupported" -> "当前 WebView 不支持 App 内连接。请更新 WebView 或使用 Tailscale（系统连接）。";
            case "path_timeout" -> "通过内嵌 Tailscale 访问桌面超时。请检查当前网络后重试。";
            case "desktop_unreachable" -> "内嵌 Tailscale 未能访问桌面服务。请检查电脑上的 Tailscale Serve 和 DSH 手机连接。";
            default -> "内嵌节点未能正常启动或关闭。请重试，或退出 App 后重开。";
        };
        connectionError(message + "\n\n" + tailnet.diagnostics());
    }

    private void tailnetWaiting(String text, String url) {
        errorTitle.setText("连接 Tailscale");
        errorTitle.setTextColor(INK);
        Uri candidate = url == null ? null : Uri.parse(url);
        loginUrl = candidate != null && "https".equals(candidate.getScheme())
            && "login.tailscale.com".equals(candidate.getHost())
            && candidate.getUserInfo() == null && candidate.getPort() == -1 ? candidate : null;
        authorize.setVisibility(loginUrl == null ? View.GONE : View.VISIBLE);
        showConnectionPanel(text);
    }

    private void showConnectionPanel(String text) {
        errorMessage.setText(text);
        errorPanel.setVisibility(View.VISIBLE);
        progress.setVisibility(View.INVISIBLE);
        view.setVisibility(View.INVISIBLE);
    }

    private boolean sameOrigin(Uri url) {
        URI origin = target;
        return origin != null
            && origin.getScheme().equalsIgnoreCase(url.getScheme())
            && sameHost(origin.getHost(), url.getHost())
            && normalizedPort(origin.getScheme(), origin.getPort()) == normalizedPort(url.getScheme(), url.getPort());
    }

    private static int normalizedPort(String scheme, int port) {
        return port < 0 ? ("https".equalsIgnoreCase(scheme) ? 443 : 80) : port;
    }

    private static boolean sameHost(String first, String second) {
        if (first.equalsIgnoreCase(second)) return true;
        Inet6Address left = ipv6Host(first);
        return left != null && left.equals(ipv6Host(second));
    }

    private static Inet6Address ipv6Host(String host) {
        if (host == null) return null;
        String address = host.startsWith("[") && host.endsWith("]") ? host.substring(1, host.length() - 1) : host;
        if (!address.contains(":") || !address.matches("[0-9a-fA-F:]+")) return null;
        try {
            return InetAddress.getByName(address) instanceof Inet6Address ipv6 ? ipv6 : null;
        } catch (UnknownHostException error) {
            return null;
        }
    }

    private static URI allowedAddress(String input) {
        try {
            URI candidate = new URI(input.trim());
            String host = candidate.getHost();
            String path = candidate.getRawPath();
            if (host == null || candidate.getUserInfo() != null || candidate.getRawQuery() != null
                || candidate.getRawFragment() != null || (!path.isEmpty() && !"/".equals(path))) {
                return null;
            }
            int port = candidate.getPort();
            if (port == 0 || port > 65535) return null;
            if (BuildConfig.DEBUG && "http".equalsIgnoreCase(candidate.getScheme()) && "127.0.0.1".equals(host) && port == 4176) {
                return URI.create(USB_ADDRESS);
            }
            host = host.toLowerCase(Locale.ROOT);
            if (!"https".equalsIgnoreCase(candidate.getScheme())) return null;
            Inet6Address ipv6 = ipv6Host(host);
            if (!PRIVATE_HOST.matcher(host).matches()
                && (!BuildConfig.DIRECT_CA || ipv6 == null || (ipv6.getAddress()[0] & 0xe0) != 0x20)) {
                return null;
            }
            return new URI("https", null, host, port, "/", null, null);
        } catch (URISyntaxException error) {
            return null;
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (probeOnResume && embedded && !embeddedBusy && !certRejected) {
            checkEmbedded(errorPanel.getVisibility() == View.VISIBLE);
        }
        probeOnResume = false;
    }

    @Override
    protected void onPause() {
        probeOnResume = embedded && routeSettled;
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacks(directTimeout);
        tailnet.reset(() -> {}, () -> {});
        if (view != null) {
            view.stopLoading();
            if (view.getParent() instanceof ViewGroup parent) parent.removeView(view);
            view.destroy();
        }
        super.onDestroy();
    }
}

