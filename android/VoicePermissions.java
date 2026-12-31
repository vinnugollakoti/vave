package app.vave;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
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

    public static void configure(Activity activity, WebView shell) {
        shell.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (request == null || !SHELL.equals(shell.getUrl())) {
                    if (request != null) request.deny();
                    return;
                }
                boolean wantsAudio = false;
                for (String res : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                        wantsAudio = true;
                        break;
                    }
                }
                if (!wantsAudio) {
                    request.deny();
                    return;
                }
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    return;
                }
                activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                waitForGrant(activity, request, new Handler(Looper.getMainLooper()), 0);
            }
        });
    }

    private static void waitForGrant(Activity activity, PermissionRequest request, Handler handler, int attempt) {
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            try {
                request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } catch (RuntimeException ignored) {}
            return;
        }
        if (attempt >= 80) {
            try {
                request.deny();
            } catch (RuntimeException ignored) {}
            return;
        }
        handler.postDelayed(() -> waitForGrant(activity, request, handler, attempt + 1), 250);
    }
}
