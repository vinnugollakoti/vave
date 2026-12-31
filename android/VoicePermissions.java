package app.vave;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

// Grants microphone capture ONLY to the bundled Vave shell for in-room
// voice chat. Untrusted websites in the browsing WebView never get mic access.
public final class VoicePermissions {
    private static final String SHELL = "file:///android_asset/index.html";
    private static final int REQ_MIC = 88;
    private static PermissionRequest pending;

    private static boolean isShell(WebView shell, PermissionRequest request) {
        String url = shell.getUrl();
        if (url == null) return false;
        int cut = url.indexOf('#');
        if (cut >= 0) url = url.substring(0, cut);
        cut = url.indexOf('?');
        if (cut >= 0) url = url.substring(0, cut);
        if (!SHELL.equals(url)) return false;
        Uri origin = request.getOrigin();
        if (origin != null) {
            String scheme = origin.getScheme();
            if (scheme != null && !"file".equalsIgnoreCase(scheme)) return false;
        }
        return true;
    }

    private static void safeGrant(PermissionRequest request) {
        try {
            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } catch (RuntimeException ignored) {}
    }

    private static void safeDeny(PermissionRequest request) {
        try {
            request.deny();
        } catch (RuntimeException ignored) {}
    }

    public static void configure(Activity activity, WebView shell) {
        shell.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (request == null || !isShell(shell, request)) {
                    if (request != null) safeDeny(request);
                    return;
                }
                String[] resources = request.getResources();
                boolean wantsAudio = false;
                if (resources != null) {
                    for (String res : resources) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            wantsAudio = true;
                            break;
                        }
                    }
                }
                if (!wantsAudio) {
                    safeDeny(request);
                    return;
                }
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    safeGrant(request);
                    return;
                }
                if (pending != null && pending != request) {
                    safeDeny(pending);
                }
                pending = request;
                activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                waitForGrant(activity, request, new Handler(Looper.getMainLooper()), 0);
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pending == request) pending = null;
            }
        });
    }

    private static void waitForGrant(Activity activity, PermissionRequest request, Handler handler, int attempt) {
        if (pending != request || activity.isFinishing() || activity.isDestroyed()) {
            if (pending == request) pending = null;
            safeDeny(request);
            return;
        }
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            pending = null;
            safeGrant(request);
            return;
        }
        if (attempt >= 80) {
            pending = null;
            safeDeny(request);
            return;
        }
        handler.postDelayed(() -> waitForGrant(activity, request, handler, attempt + 1), 250);
    }
}
