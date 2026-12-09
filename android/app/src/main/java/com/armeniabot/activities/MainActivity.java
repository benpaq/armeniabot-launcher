package com.armeniabot.activities;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.Toast;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.util.Collections;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * armeniabot Activities for Android: the bot's own library page (play.armeniabot.com), like the PC app, so the web
 * library, the Discord Activity and both apps are one piece of code. The page is told it's in the app (shim.js:
 * window.armeniaNative) and which games are ready here (Games.java); the rest say "Not available yet".
 */
public class MainActivity extends Activity {
  static final String SERVER = BuildConfig.SERVER;
  static final String EXTRA_OPEN = "open";
  private static final int FILES = 11, NOTIFY = 12;
  // the window may go to the library and Discord's sign-in (and its captcha); every other link opens in the browser
  private static final Pattern SIGN_IN = Pattern.compile("^((.+\\.)?discord\\.com|(.+\\.)?discordapp\\.com|(.+\\.)?hcaptcha\\.com)$");

  private WebView web;
  private JavaScriptReplyProxy page;
  private ScriptHandler shim;
  // (2026-12-09) a game open in the library's frame (frame.js): full screen, the screen kept on, Back goes to the game
  private GameFiles files;
  private String openGame;
  private JavaScriptReplyProxy gameFrame;
  private Updater updater;
  private String pendingOpen;
  private boolean pageReady;
  private ValueCallback<Uri[]> fileCallback;
  private final Handler ui = new Handler(Looper.getMainLooper());
  private final Runnable every = new Runnable() {
    @Override public void run() { updater.check(false); ui.postDelayed(this, Updater.EVERY); }
  };

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    web = new WebView(this);
    web.setBackgroundColor(0xFF101826);
    setContentView(web);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setSupportMultipleWindows(false);
    s.setUserAgentString(s.getUserAgentString() + " armeniabotActivities/" + BuildConfig.APP_BUILD);
    CookieManager.getInstance().setAcceptCookie(true);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

    Set<String> origin = Collections.singleton(SERVER);
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      WebViewCompat.addWebMessageListener(web, "ArmeniaAndroid", origin, this::onPageMessage);
    }
    registerShim();
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      WebViewCompat.addDocumentStartJavaScript(web, asset("frame.js"), origin);
    }
    files = new GameFiles(this, SERVER);
    web.setWebViewClient(new Client());
    web.setWebChromeClient(new Chrome());

    updater = new Updater(this);
    handle(getIntent());
    if (saved != null) web.restoreState(saved);
    else web.loadUrl(SERVER + "/");
    Games.refresh(this, changed -> { if (changed) runOnUiThread(this::gamesChanged); });
    ui.postDelayed(every, 6000);
    Reminder.schedule(this);
    // the native ports (Procedural Crystal on LÖVE): what their games say goes to the page (window.armeniaNative.game.on)
    NativeGames.get(this).attach(this, ev -> {
      try { send(new JSONObject().put("event", "game").put("ev", ev)); } catch (Exception ignored) { /* fine */ }
    });
  }

  @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

  @Override protected void onResume() { super.onResume(); web.onResume(); updater.resume(); }

  @Override protected void onPause() { web.onPause(); super.onPause(); }

  @Override protected void onDestroy() { ui.removeCallbacksAndMessages(null); web.destroy(); super.onDestroy(); }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    handle(intent);
  }

  @Override
  public void onBackPressed() {
    // in a game: the game's own B / cancel (frame.js); its touch screen and the page's "‹ Library" go back to the library
    if (openGame != null && gameFrame != null) {
      try { gameFrame.postMessage(new JSONObject().put("event", "back").toString()); return; } catch (Exception ignored) { /* the frame went */ }
    }
    if (web.canGoBack()) web.goBack();
    else moveTaskToBack(true);
  }

  // ---- the Daily reminder's tap: open the Daily once the library is signed in
  private void handle(Intent i) {
    if (i == null) return;
    // (a test hook for the emulator screenshots: show the Daily reminder now)
    if (i.getBooleanExtra("test_reminder", false)) { i.removeExtra("test_reminder"); Reminder.show(this, false); }
    // (and the real path: ask the bot first, then show it unless today's Daily is finished)
    if (i.getBooleanExtra("test_reminder_check", false)) { i.removeExtra("test_reminder_check"); Reminder.checkThenShow(this, null); }
    // (and for the native port: start Procedural Crystal with a made-up pass. The bot turns it down, so after its 70 s
    // of asking for the save the game plays this phone's own copy and stops at its ROM screen)
    String testCrystal = i.getStringExtra("test_crystal");
    if (testCrystal != null) {
      i.removeExtra("test_crystal");
      try { NativeGames.get(this).call("launch", "crystal", new JSONArray().put("launch").put("crystal").put(new JSONObject().put("ticket", testCrystal))); }
      catch (Exception ignored) { /* a test */ }
    }
    // (and the file picker with a ROM input like the games' (accept=".gba"), loaded as if from the bot)
    if (i.getBooleanExtra("test_picker", false)) { i.removeExtra("test_picker"); web.loadDataWithBaseURL(SERVER + "/", asset("picker-test.html"), "text/html", "utf-8", null); return; }
    String open = i.getStringExtra(EXTRA_OPEN);
    if (open == null) return;
    i.removeExtra(EXTRA_OPEN);
    pendingOpen = open;
    if (pageReady) tryOpen(0);
  }

  private void tryOpen(int n) {
    if (pendingOpen == null) return;
    String id = JSONObject.quote(pendingOpen);
    web.evaluateJavascript("(function(){try{return !!(window.__armeniaLibrary&&__armeniaLibrary.play&&__armeniaLibrary.play(" + id + "))}catch(e){return false}})()",
        r -> {
          if ("true".equals(r) || n >= 30) pendingOpen = null;
          else ui.postDelayed(() -> tryOpen(n + 1), 1000);
        });
  }

  // ---- window.armeniaNative (shim.js)
  private JSONObject info() {
    JSONObject o = new JSONObject();
    try {
      o.put("build", BuildConfig.APP_BUILD);
      o.put("version", BuildConfig.VERSION_NAME);
      o.put("games", Games.states(this));
      o.put("settings", Settings.all(this));
    } catch (Exception ignored) { /* can't happen */ }
    return o;
  }

  private String asset(String name) {
    try (InputStream in = getAssets().open(name)) { return Games.read(in); } catch (Exception e) { return ""; }
  }

  /** The page gets shim.js before its own scripts; it's set again when the games or settings change (for the next load). */
  private void registerShim() {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
    if (shim != null) shim.remove();
    shim = WebViewCompat.addDocumentStartJavaScript(web, asset("shim.js").replace("__INFO__", info().toString()), Collections.singleton(SERVER));
  }

  private void send(JSONObject m) {
    if (page != null) try { page.postMessage(m.toString()); } catch (Exception ignored) { /* the page went */ }
  }

  private void gamesChanged() {
    registerShim();
    try { send(new JSONObject().put("event", "games").put("games", Games.states(this))); } catch (Exception ignored) { /* fine */ }
  }

  private void onPageMessage(WebView view, WebMessageCompat message, Uri sourceOrigin, boolean isMainFrame, JavaScriptReplyProxy reply) {
    if (!SERVER.equals(sourceOrigin.toString().replaceAll("/+$", ""))) return;
    if (!isMainFrame) { onFrameMessage(message, reply); return; }
    page = reply;
    JSONObject m;
    try { m = new JSONObject(message.getData()); } catch (Exception e) { return; }
    String cmd = m.optString("cmd"), id = m.optString("id", null);
    JSONArray args = m.optJSONArray("args");
    if (args == null) args = new JSONArray();
    Object result = null;
    switch (cmd) {
      case "open": openExternal(args.optString(0)); break;
      case "update": updater.check(true); break;
      case "nativeGame": result = NativeGames.get(this).call(args.optString(0), args.optString(1), args); break;
      case "remindKey": Settings.setRemindKey(this, args.optString(0, null)); break;
      // (shim.js) the game's frame is gone from the library
      case "game": if (!args.optBoolean(1) && openGame != null) { openGame = null; gameFrame = null; playing(false); } break;
      case "set": {
        String key = args.optString(0);
        Object value = args.opt(1);
        boolean wasOn = Settings.reminderOn(this);
        JSONObject all = Settings.set(this, key, value);
        if (key.startsWith(Settings.REMINDER)) {
          Reminder.schedule(this);
          if (Settings.reminderOn(this) && !wasOn) reminderTurnedOn();
        }
        registerShim();
        result = all;
        break;
      }
      default: break;
    }
    if (id != null) {
      try { reply.postMessage(new JSONObject().put("id", id).put("result", result == null ? JSONObject.NULL : result).toString()); } catch (Exception ignored) { /* fine */ }
    }
  }

  // ---- a game's frame (frame.js): { cmd: 'game', args: [id, open] }
  private void onFrameMessage(WebMessageCompat message, JavaScriptReplyProxy reply) {
    JSONObject m;
    try { m = new JSONObject(message.getData()); } catch (Exception e) { return; }
    if (!"game".equals(m.optString("cmd"))) return;
    JSONArray a = m.optJSONArray("args");
    if (a == null) return;
    String id = a.optString(0, "");
    if (!id.matches("[a-z0-9]{1,20}")) return;
    if (a.optBoolean(1)) { openGame = id; gameFrame = reply; }
    else if (id.equals(openGame)) { openGame = null; gameFrame = null; }
    playing(openGame != null);
  }

  /** While a game is open: the whole screen (no status or navigation bar; a swipe brings them back for a moment), kept on. */
  @SuppressWarnings("deprecation")
  private void playing(boolean on) {
    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    if (Build.VERSION.SDK_INT >= 30) {
      WindowInsetsController c = getWindow().getInsetsController();
      if (c == null) return;
      if (on) {
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        c.hide(WindowInsets.Type.systemBars());
      } else c.show(WindowInsets.Type.systemBars());
    } else {
      View d = getWindow().getDecorView();
      d.setSystemUiVisibility(on ? View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
          | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE : 0);
    }
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus && openGame != null) playing(true);      // (back from another app: full screen again)
  }

  private void reminderTurnedOn() {
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, NOTIFY);
    } else if (!Reminder.allowed(this)) {
      blockedToast();
    } else {
      Toast.makeText(this, "Reminder set for " + Settings.reminderTime(this) + " every day.", Toast.LENGTH_SHORT).show();
    }
  }

  private void blockedToast() {
    Toast.makeText(this, "Notifications are off for this app. Turn them on in Android's Settings > Apps > armeniabot Activities.", Toast.LENGTH_LONG).show();
  }

  @Override
  public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
    super.onRequestPermissionsResult(code, perms, results);
    if (code != NOTIFY) return;
    if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
      Toast.makeText(this, "Reminder set for " + Settings.reminderTime(this) + " every day.", Toast.LENGTH_SHORT).show();
    } else blockedToast();
  }

  private void openExternal(String url) {
    if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return;
    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { /* no browser */ }
  }

  private static boolean allowedHere(Uri u) {
    String scheme = u.getScheme(), host = u.getHost();
    if (host == null || !("https".equals(scheme) || "http".equals(scheme))) return false;
    return SERVER.equals(scheme + "://" + host) || SIGN_IN.matcher(host).matches();
  }

  private class Client extends WebViewClient {
    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
      if (!req.isForMainFrame()) return false;
      Uri u = req.getUrl();
      if (allowedHere(u)) return false;
      String scheme = u.getScheme();
      if ("intent".equals(scheme)) return true;
      try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { /* nothing opens it */ }
      return true;
    }

    // a game's files: the phone's kept copy (GameFiles; runs on a WebView thread)
    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
      WebResourceResponse r = files == null ? null : files.intercept(req);
      return r != null ? r : super.shouldInterceptRequest(view, req);
    }

    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
      pageReady = false;
      if (openGame != null) { openGame = null; gameFrame = null; playing(false); }
      // (an old WebView without document-start scripts: as early as it gets)
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) && url != null && url.startsWith(SERVER)) {
        view.evaluateJavascript(asset("shim.js").replace("__INFO__", info().toString()), null);
      }
    }

    @Override
    public void onPageFinished(WebView view, String url) {
      if (url == null || !url.startsWith(SERVER)) return;
      pageReady = true;
      if (pendingOpen != null) tryOpen(0);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
      if (!req.isForMainFrame()) return;
      String html = asset("offline.html").replace("__SERVER__", SERVER + "/")
          .replace("__WHY__", android.text.Html.escapeHtml(String.valueOf(err.getDescription())));
      view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }
  }

  private class Chrome extends WebChromeClient {
    @Override
    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
      if (fileCallback != null) fileCallback.onReceiveValue(null);
      fileCallback = cb;
      try { startActivityForResult(pickIntent(params), FILES); }
      catch (Exception e) { fileCallback = null; cb.onReceiveValue(null); return false; }
      return true;
    }
  }

  /**
   * The file picker for a page's file input. WebView's own params.createIntent() takes the input's first accept entry
   * as the file type, and a game's ROM input says accept=".gba" (an extension, not a type), so Android's picker greyed
   * out every file. An extension in the list (or nothing) shows every file and the page checks what it got; a list of
   * real types (image/png) still narrows it. Several files when the input takes several.
   */
  static Intent pickIntent(WebChromeClient.FileChooserParams params) {
    java.util.LinkedHashSet<String> types = new java.util.LinkedHashSet<>();
    boolean any = false;
    String[] accept = params.getAcceptTypes();
    if (accept != null) {
      for (String entry : accept) {
        if (entry == null) continue;
        for (String one : entry.split(",")) {
          String t = one.trim().toLowerCase(java.util.Locale.ROOT);
          if (t.isEmpty()) continue;
          if (t.indexOf('/') > 0) types.add(t); else any = true;
        }
      }
    }
    Intent i = new Intent(Intent.ACTION_GET_CONTENT);
    i.addCategory(Intent.CATEGORY_OPENABLE);
    if (any || types.isEmpty()) i.setType("*/*");
    else if (types.size() == 1) i.setType(types.iterator().next());
    else { i.setType("*/*"); i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0])); }
    if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
    return i;
  }

  @Override
  protected void onActivityResult(int code, int result, Intent data) {
    super.onActivityResult(code, result, data);
    if (code == FILES && fileCallback != null) {
      Uri[] picked = null;
      if (result == RESULT_OK && data != null && data.getClipData() != null && data.getClipData().getItemCount() > 0) {
        android.content.ClipData clip = data.getClipData();
        picked = new Uri[clip.getItemCount()];
        for (int n = 0; n < picked.length; n++) picked[n] = clip.getItemAt(n).getUri();
      } else {
        picked = WebChromeClient.FileChooserParams.parseResult(result, data);
      }
      fileCallback.onReceiveValue(picked);
      fileCallback = null;
    }
  }
}
