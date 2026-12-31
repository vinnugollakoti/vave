package app.vave;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Message;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

// Configures the built-in Chromium WebView so browsing stays inside Vave,
// never redirects out to external Chrome/apps, and detects stream URLs loaded
// by custom website players (HLS, DASH, MP4, WebM, FLV, MPEG-TS).
public final class PageBrowser {
    private static final int MAX_SOURCES = 12;
    private static final Pattern MEDIA_PATH = Pattern.compile(
        "(?i)\\.(m3u8|mpd|mp4|webm|mov|m4v|ogv|flv|m2ts|mts)(?:$|\\?)"
    );
    private static final Pattern TS_PATH = Pattern.compile("(?i)\\.ts(?:$|\\?)");
    private static final Pattern SKIP_MEDIA = Pattern.compile(
        "(?i)(?:favicon|sprite|thumb(?:nail)?|poster|pixel|beacon|analytics|doubleclick|googlesyndication|adserver)"
    );
    private static final Pattern YOUTUBE_HOST = Pattern.compile(
        "(?i)(?:.*\\.)?(?:youtube(?:-nocookie)?\\.com|youtu\\.be)\\.?"
    );
    private static final Pattern NETFLIX_HOST = Pattern.compile(
        "(?i)(?:.*\\.)?netflix\\.com\\.?"
    );

    private static final LinkedHashMap<String, String> SOURCES = new LinkedHashMap<>();
    private static volatile Pattern adHosts;
    private static volatile boolean filterAds = true;
    private static volatile String activeHost = "";
    private static volatile boolean hasPlaylist = false;
    private static View customView;
    private static WebChromeClient.CustomViewCallback customCallback;

    public static void configure(Activity activity, WebView page, String adPattern) {
        adHosts = Pattern.compile(adPattern);
        WebSettings s = page.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccess(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setLoadsImagesAutomatically(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        // Present a standard mobile Chrome user agent so video sites don't
        // disable HTML5/custom players just because WebView adds "; wv".
        String ua = s.getUserAgentString();
        if (ua != null && ua.contains("; wv")) {
            s.setUserAgentString(ua.replace("; wv", ""));
        }

        page.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customCallback = callback;
                ViewGroup root = activity.findViewById(android.R.id.content);
                if (root != null) {
                    view.setBackgroundColor(Color.BLACK);
                    root.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    ));
                }
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                ViewGroup root = activity.findViewById(android.R.id.content);
                if (root != null) root.removeView(customView);
                customView = null;
                if (customCallback != null) {
                    customCallback.onCustomViewHidden();
                    customCallback = null;
                }
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                return false;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                result.cancel();
                return true;
            }
        });

        page.setWebViewClient(createClient());
    }

    public static void setFilter(WebView page, boolean enabled) {
        filterAds = enabled;
        page.setWebViewClient(createClient());
    }

    public static void clearMedia() {
        synchronized (SOURCES) {
            SOURCES.clear();
            hasPlaylist = false;
        }
    }

    public static void sendMedia(WebView shell) {
        JSONArray array = new JSONArray();
        synchronized (SOURCES) {
            for (Map.Entry<String, String> entry : SOURCES.entrySet()) {
                try {
                    JSONObject item = new JSONObject();
                    item.put("url", entry.getKey());
                    if (!entry.getValue().isEmpty()) item.put("format", entry.getValue());
                    array.put(item);
                } catch (RuntimeException ignored) {
                } catch (org.json.JSONException ignored) {
                }
            }
        }
        String payload = array.toString();
        shell.evaluateJavascript(
            "window.vaveNativeMedia && window.vaveNativeMedia(" + payload + ")",
            null
        );
    }

    private static WebViewClient createClient() {
        return new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return true;
                String scheme = uri.getScheme();
                if (scheme == null) return true;
                String lower = scheme.toLowerCase(Locale.US);
                // Keep HTTPS pages and about:blank inside Vave. Block external
                // intent://, market://, chrome://, etc. so nothing kicks the user out.
                if ("https".equals(lower) || "about".equals(lower)) {
                    if ("https".equals(lower) && uri.getUserInfo() != null) return true;
                    return false;
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                if (url == null) return;
                Uri uri = Uri.parse(url);
                String host = uri.getHost();
                activeHost = host == null ? "" : host.toLowerCase(Locale.US);
                clearMedia();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return null;
                String scheme = uri.getScheme();
                if (scheme == null || !"https".equalsIgnoreCase(scheme)) return null;
                String host = uri.getHost();
                if (host == null) return null;

                boolean isYoutube = YOUTUBE_HOST.matcher(activeHost).matches() || YOUTUBE_HOST.matcher(host).matches();
                Pattern hosts = adHosts;
                if (filterAds && !isYoutube && hosts != null && hosts.matcher(host).matches()) {
                    return new WebResourceResponse("text/plain", "UTF-8", null);
                }

                if (!isYoutube && !NETFLIX_HOST.matcher(host).matches() && (hosts == null || !hosts.matcher(host).matches())) {
                    sniff(uri);
                }
                return null;
            }
        };
    }

    private static void sniff(Uri uri) {
        if (uri.getUserInfo() != null) return;
        String url = uri.toString();
        if (url.length() > 4096) return;
        String path = uri.getPath();
        if (path == null) path = "";
        String lowerPath = path.toLowerCase(Locale.US);
        String query = uri.getQuery();
        String combined = query == null ? lowerPath : (lowerPath + "?" + query.toLowerCase(Locale.US));
        if (SKIP_MEDIA.matcher(combined).find()) return;

        String format = null;
        if (MEDIA_PATH.matcher(lowerPath).find() || MEDIA_PATH.matcher(combined).find()) {
            if (combined.contains(".m3u8")) format = "hls";
            else if (combined.contains(".mpd")) format = "dash";
            else if (combined.contains(".flv")) format = "flv";
            else if (combined.contains(".m2ts") || combined.contains(".mts")) format = "mpegts";
            else format = "";
        } else if (TS_PATH.matcher(lowerPath).find()) {
            // Skip individual HLS chunks once a playlist has already been captured.
            synchronized (SOURCES) {
                if (hasPlaylist) return;
            }
            format = "mpegts";
        } else {
            return;
        }

        synchronized (SOURCES) {
            if ("hls".equals(format) || "dash".equals(format)) {
                hasPlaylist = true;
                // Drop raw .ts chunks so the actual playlist stays front and center.
                SOURCES.entrySet().removeIf(e ->
                    "mpegts".equals(e.getValue()) && TS_PATH.matcher(e.getKey().toLowerCase(Locale.US)).find()
                );
            }
            if (!SOURCES.containsKey(url)) {
                if (SOURCES.size() >= MAX_SOURCES) {
                    String oldest = SOURCES.keySet().iterator().next();
                    SOURCES.remove(oldest);
                }
                SOURCES.put(url, format);
            }
        }
    }
}
