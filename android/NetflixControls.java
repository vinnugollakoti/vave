package app.vave;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSession;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.webkit.WebView;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// An enabled listener may access active media sessions. Vave has no
// notification callbacks and never queries notification content.
public final class NetflixControls extends NotificationListenerService {
    private static final String NETFLIX = "com.netflix.mediaclient";
    private static final Pattern TITLE_LINK = Pattern.compile(
        "(?i)(?:^|\\s)https://(?:(?:www|m)\\.)?netflix\\.com/" +
        "(?:[a-z]{2}(?:-[a-z]{2})?/)?(watch|title)/([1-9][0-9]{0,11})/?(?=[?#\\s]|$)");

    public static void receiveShare(Activity activity, WebView web) {
        if (web == null || !"file:///android_asset/index.html".equals(web.getUrl())) return;
        Intent intent = activity.getIntent();
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        activity.setIntent(new Intent());
        try {
            if (!"text/plain".equals(intent.getType())) return;
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text == null || text.length() > 8192) return;
            Matcher match = TITLE_LINK.matcher(text);
            String url = match.find() ? "https://www.netflix.com/" +
                ("watch".equalsIgnoreCase(match.group(1)) ? "watch/" : "title/") + match.group(2) : "";
            // The receiving user reviews the address before sending an invite.
            web.evaluateJavascript("window.vaveNetflixShare(" + JSONObject.quote(url) + ")", null);
        } catch (RuntimeException ignored) {
            // Untrusted or malformed share extras must not interrupt the room.
        }
    }

    // Bind one WebView, party and local session. Never send metadata to JS.
    private static final class Link {
        final String id;
        final MediaSession.Token token;
        final String title;

        Link(String id, MediaController controller, String title) {
            this.id = id;
            this.token = controller.getSessionToken();
            this.title = title;
        }
    }

    // Called by Main's command loop for the bundled UI only. There is no
    // JavaScript interface in the WebView that displays third-party sites.
    public static void handle(WebView web, String raw) {
        if (!"file:///android_asset/index.html".equals(web.getUrl())) return;
        try {
            JSONObject command = new JSONObject(raw);
            String id = command.getString("id");
            if (!id.matches("[0-9-]{5,48}")) return;
            String op = command.getString("op");
            Link link = web.getTag() instanceof Link ? (Link) web.getTag() : null;
            if ("unlink".equals(op)) {
                if (link != null && link.id.equals(id)) web.setTag(null);
                return;
            }
            JSONObject result = new JSONObject().put("id", id).put("key", command.optString("key", ""));
            String failure;
            try {
                if ("settings".equals(op)) {
                    web.getContext().startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    return;
                }
                failure = process(web, link, id, op, command, result);
            } catch (SecurityException e) {
                failure = "permission";
            } catch (RuntimeException e) {
                failure = "unavailable";
            }
            if (failure != null) {
                if (link != null && link.id.equals(id)) web.setTag(null);
                result.put("error", failure);
            }
            web.evaluateJavascript("window.vaveNetflixStatus(" + result.toString() + ")", null);
        } catch (JSONException ignored) {
            // Ignore malformed commands.
        }
    }

    private static String process(WebView web, Link link, String id, String op,
                                  JSONObject cmd, JSONObject result) throws JSONException {
        boolean linking = "link".equals(op);
        if (!linking && (link == null || !link.id.equals(id))) return "changed";
        Context context = web.getContext();
        ComponentName component = new ComponentName(context, NetflixControls.class);
        if (Build.VERSION.SDK_INT >= 27 &&
            !context.getSystemService(NotificationManager.class).isNotificationListenerAccessGranted(component))
            return "permission";

        MediaController player = null;
        for (MediaController candidate : context.getSystemService(MediaSessionManager.class)
                .getActiveSessions(component)) {
            if (!NETFLIX.equals(candidate.getPackageName())) continue;
            if (player != null) return "ambiguous";
            player = candidate;
        }
        if (player == null) return "missing";
        MediaMetadata meta = player.getMetadata();
        String title = meta == null ? null : meta.getString(MediaMetadata.METADATA_KEY_TITLE);
        if (!linking && (!link.token.equals(player.getSessionToken()) ||
                (link.title != null && !link.title.equals(title)))) return "changed";

        PlaybackState state = player.getPlaybackState();
        if (state == null) return "unavailable";
        int status = state.getState();
        if (status == PlaybackState.STATE_STOPPED || status == PlaybackState.STATE_ERROR ||
                status == PlaybackState.STATE_NONE) return "missing";
        if (linking) web.setTag(new Link(id, player, title));
        if (status != PlaybackState.STATE_PAUSED && status != PlaybackState.STATE_PLAYING) {
            result.put("waiting", true);
            return null;
        }
        boolean playing = status == PlaybackState.STATE_PLAYING;
        long actions = state.getActions();
        long at = state.getPosition();
        if (at >= 0 && playing && state.getLastPositionUpdateTime() > 0) {
            long elapsed = Math.max(0, SystemClock.elapsedRealtime() - state.getLastPositionUpdateTime());
            at += Math.round(elapsed * state.getPlaybackSpeed());
        }
        boolean seek = (actions & PlaybackState.ACTION_SEEK_TO) != 0;
        result.put("playing", playing).put("seek", seek);
        if (at >= 0 && at < 86400000) result.put("at", at / 1000.0);

        if (!"apply".equals(op)) return null;
        boolean play = cmd.getBoolean("playing");
        double seconds = cmd.getDouble("at");
        if (!(seconds >= 0 && seconds < 86400)) return "unavailable";
        long target = Math.round(seconds * 1000);
        long duration = meta == null ? 0 : meta.getLong(MediaMetadata.METADATA_KEY_DURATION);
        MediaController.TransportControls controls = player.getTransportControls();
        if (!play && playing && (actions & PlaybackState.ACTION_PAUSE) != 0) controls.pause();
        if (seek && at >= 0 && Math.abs(target - at) > 850 && (duration <= 0 || target < duration))
            controls.seekTo(target);
        if (play && !playing && (actions & PlaybackState.ACTION_PLAY) != 0) controls.play();
        result.put("applied", true);
        return null;
    }
}
