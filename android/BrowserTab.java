package app.vave;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;

import java.util.ArrayList;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

// Use the public Custom Tabs intent contract. Chrome supplies the page URL
// when the viewer explicitly presses the toolbar button or menu entry.
public final class BrowserTab {
    private static final String SHELL = "file:///android_asset/index.html";
    private static final String OPEN = "app.vave.PREVIEW";
    private static final String EXTRA = "android.support.customtabs.extra.";
    private static final String KEY = "android.support.customtabs.customaction.";
    private static final Pattern URL = Pattern.compile("(?i)(?:^|\\s)(https://[^\\s<>]+)");

    private static Bitmap icon() {
        Bitmap icon = Bitmap.createBitmap(72, 72, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(icon);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.WHITE);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(5);
        canvas.drawRoundRect(6, 12, 66, 60, 9, 9, paint);
        paint.setStyle(Paint.Style.FILL);
        Path path = new Path();
        path.moveTo(29, 23);
        path.lineTo(50, 36);
        path.lineTo(29, 49);
        path.close();
        canvas.drawPath(path, paint);
        return icon;
    }

    public static void open(Activity activity, WebView shell, String url) {
        if (!SHELL.equals(shell.getUrl())) return;
        try {
            Uri uri = Uri.parse(url);
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) return;
            Intent back = new Intent(activity, activity.getClass())
                .setAction(OPEN).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            // Chrome must fill in the current URI. The destination is explicit
            // and Vave asks for confirmation before navigating to any URL.
            int flags = PendingIntent.FLAG_CANCEL_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent preview = PendingIntent.getActivity(activity, 71, back, flags);
            Bundle action = new Bundle();
            action.putInt(KEY + "ID", 0);
            action.putParcelable(KEY + "ICON", icon());
            action.putString(KEY + "DESCRIPTION", "Play in Vave");
            action.putParcelable(KEY + "PENDING_INTENT", preview);
            Bundle menu = new Bundle();
            menu.putString(KEY + "MENU_ITEM_TITLE", "Play in Vave");
            menu.putParcelable(KEY + "PENDING_INTENT", preview);
            ArrayList<Bundle> items = new ArrayList<>();
            items.add(menu);
            Bundle extras = new Bundle();
            extras.putBinder(EXTRA + "SESSION", null);
            extras.putInt(EXTRA + "TOOLBAR_COLOR", 0xff171320);
            extras.putInt("androidx.browser.customtabs.extra.COLOR_SCHEME", 2);
            extras.putBundle(EXTRA + "ACTION_BUTTON_BUNDLE", action);
            extras.putParcelableArrayList(EXTRA + "MENU_ITEMS", items);
            Intent tab = new Intent(Intent.ACTION_VIEW, uri).setPackage("com.android.chrome");
            tab.putExtras(extras);
            activity.startActivity(tab);
        } catch (RuntimeException missingChrome) {
            shell.evaluateJavascript("window.chromeUnavailable()", null);
        }
    }

    public static void receiveShare(Activity activity, WebView shell) {
        if (shell == null || !SHELL.equals(shell.getUrl())) return;
        Intent intent = activity.getIntent();
        if (intent == null) return;
        try {
            if (Intent.ACTION_VIEW.equals(intent.getAction()) && "vave".equals(intent.getScheme())) {
                activity.setIntent(new Intent());
                String uri = intent.getDataString();
                if (uri != null && uri.length() <= 26000)
                    shell.evaluateJavascript("window.receiveAndroidRoom(" + JSONObject.quote(uri) + ")", null);
                return;
            }
            String text;
            if (OPEN.equals(intent.getAction())) text = intent.getDataString();
            else if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType()))
                text = intent.getStringExtra(Intent.EXTRA_TEXT);
            else return;
            activity.setIntent(new Intent());
            if (text == null || text.length() > 8192) return;
            Matcher match = URL.matcher(text);
            String url = match.find() ? match.group(1) : "";
            shell.evaluateJavascript("window.receiveBrowserLink(" + JSONObject.quote(url) + ")", null);
        } catch (RuntimeException ignored) {
            // Ignore malformed external intents.
        }
    }
}
