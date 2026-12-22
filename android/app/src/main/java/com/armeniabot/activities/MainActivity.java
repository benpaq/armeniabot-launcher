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
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebHistoryItem;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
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
  private static final int FILES = 11, NOTIFY = 12, MIC = 13;
  private PermissionRequest micAsk;   // (a game's page waiting for Android's microphone question)
  // the window may go to the library and Discord's sign-in (and its captcha); every other link opens in the browser
  private static final Pattern SIGN_IN = Pattern.compile("^((.+\\.)?discord\\.com|(.+\\.)?discordapp\\.com|(.+\\.)?hcaptcha\\.com)$");

  private WebView web;
  // (a home screen shortcut) the game's picture over the library while the game opens, so it goes straight in
  private View cover;
  private long coverAt;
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
    @Override public void run() {
      updater.check(false);
      if (asked++ > 0) refreshGames();        // (the first time is onCreate's; an app left open for days heard of no new games)
      ui.postDelayed(this, Updater.EVERY);
    }
    private int asked;
  };

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    web = new WebView(this);
    web.setBackgroundColor(0xFF101826);
    FrameLayout root = new FrameLayout(this);
    root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    setContentView(root);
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
    // (Android ended the app in the background: back where it was, when that was a page. The "can't reach" page, or
    // nothing kept at all, came back as an empty screen)
    WebBackForwardList back = saved == null ? null : web.restoreState(saved);
    WebHistoryItem at = back == null ? null : back.getCurrentItem();
    if (at == null || at.getUrl() == null || !allowedHere(Uri.parse(at.getUrl()))) web.loadUrl(SERVER + "/");
    refreshGames();
    ui.postDelayed(every, 6000);
    Reminder.schedule(this);
    Shortcuts.sync(this);
    // the native ports (Procedural Crystal on LÖVE): what their games say goes to the page (window.armeniaNative.game.on)
    NativeGames.get(this).attach(this, ev -> {
      try { send(new JSONObject().put("event", "game").put("ev", ev)); } catch (Exception ignored) { /* fine */ }
    });
  }

  private void refreshGames() { Games.refresh(this, changed -> { if (changed) runOnUiThread(this::gamesChanged); }); }

  // (web is null once its page's process is gone: Client.onRenderProcessGone)
  @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); if (web != null) web.saveState(out); }

  @Override
  protected void onResume() {
    super.onResume();
    if (web != null) web.onResume();
    updater.resume();
    NativeGames.get(this).startAgain();
  }

  @Override
  protected void onPause() {
    if (web != null) web.onPause();
    CookieManager.getInstance().flush();        // (signed in just now, then the app is swiped away: still signed in)
    super.onPause();
  }

  @Override
  protected void onDestroy() {
    ui.removeCallbacksAndMessages(null);
    if (web != null) { web.destroy(); web = null; }
    super.onDestroy();
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    handle(intent);
  }

  @Override
  public void onBackPressed() {
    if (web == null) return;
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
    // (a test hook for the emulator screenshots: Android's "Add to home screen?" box for a game)
    String pin = i.getStringExtra("test_pin");
    if (pin != null) { i.removeExtra("test_pin"); addShortcut(pin, i.getStringExtra("test_pin_title"), null, null, why -> { if (why != null) Toast.makeText(this, why, Toast.LENGTH_LONG).show(); }); }
    // (and a game's icon picture, "game:base64", as if the bot had cover art for it)
    String art = i.getStringExtra("test_art");
    if (art != null && art.indexOf(':') > 0) {
      i.removeExtra("test_art");
      try {
        byte[] b = android.util.Base64.decode(art.substring(art.indexOf(':') + 1), android.util.Base64.DEFAULT);
        Shortcuts.setArt(this, art.substring(0, art.indexOf(':')), android.graphics.BitmapFactory.decodeByteArray(b, 0, b.length));
      } catch (Exception ignored) { /* a bad test picture */ }
    }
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
    if (i.getBooleanExtra(Shortcuts.EXTRA_SHORTCUT, false)) {
      i.removeExtra(Shortcuts.EXTRA_SHORTCUT);
      Shortcuts.used(this, open);
      showCover(open);
    }
    pendingOpen = open;
    busyTold = false;
    openTry++;
    if (pageReady) tryOpen(0, openTry);
  }

  private int openTry;
  private boolean busyTold;

  /**
   * Open pendingOpen in the library once it can: signed in, and nothing else open on top. Tries every second for 3
   * minutes (time to sign in with Discord first, or to leave the game that's open).
   */
  private void tryOpen(int n, int which) {
    if (pendingOpen == null || which != openTry || web == null) return;
    String id = JSONObject.quote(pendingOpen);
    String js = "(function(){try{var L=window.__armeniaLibrary;if(!L||!L.play)return 'wait';"
        + "var o=L.open&&L.open();if(o&&o.id===" + id + ")return 'ok';"
        + "if(L.token&&!L.token())return 'signin';"
        + "if(L.play(" + id + "))return 'ok';"
        + "return o&&o.id&&o.id!=='library'?'busy:'+(o.title||o.id):'busy'}catch(e){return 'wait'}})()";
    web.evaluateJavascript(js, r -> {
      if (which != openTry) return;
      String st = "";
      try { st = new JSONArray("[" + r + "]").optString(0, ""); } catch (Exception ignored) { /* not yet */ }
      if (st.equals("ok")) {
        pendingOpen = null;
        ui.postDelayed(this::hideCover, 900);     // (the game's own loading screen is up by then)
        return;
      }
      if (st.startsWith("busy:") && !busyTold) {
        busyTold = true;
        hideCover();
        Toast.makeText(this, st.substring(5) + " is open. Go back to the library and your shortcut's game opens.", Toast.LENGTH_LONG).show();
      }
      // signing in, or the library still loading: the library shows after a few seconds
      if (cover != null && System.currentTimeMillis() - coverAt > 8000) hideCover();
      if (n >= 180) { pendingOpen = null; hideCover(); }
      else ui.postDelayed(() -> tryOpen(n + 1, which), 1000);
    });
  }

  private int dp(float v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics())); }

  private void showCover(String game) {
    hideCover();
    if (web == null) return;
    String title = Shortcuts.title(this, game);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    box.setBackgroundColor(0xFF101826);
    box.setClickable(true);
    ImageView pic = new ImageView(this);
    pic.setImageBitmap(Shortcuts.picture(this, game, title));
    pic.setScaleType(ImageView.ScaleType.CENTER_CROP);
    pic.setOutlineProvider(new ViewOutlineProvider() {
      @Override public void getOutline(View v, Outline o) { o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), dp(28)); }
    });
    pic.setClipToOutline(true);
    box.addView(pic, new LinearLayout.LayoutParams(dp(136), dp(136)));
    TextView name = new TextView(this);
    name.setText(title);
    name.setTextColor(0xFFFFFFFF);
    name.setTypeface(Typeface.DEFAULT_BOLD);
    name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
    name.setGravity(Gravity.CENTER);
    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
    lp.topMargin = dp(18);
    box.addView(name, lp);
    TextView sub = new TextView(this);
    sub.setText("Opening…");
    sub.setTextColor(0xFF8B98AD);
    sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
    LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(-2, -2);
    lp2.topMargin = dp(6);
    box.addView(sub, lp2);
    ((FrameLayout) web.getParent()).addView(box, new FrameLayout.LayoutParams(-1, -1));
    cover = box;
    coverAt = System.currentTimeMillis();
    ui.postDelayed(() -> { if (cover == box) hideCover(); }, 20000);
  }

  private void hideCover() {
    View c = cover;
    if (c == null) return;
    cover = null;
    c.animate().alpha(0f).setDuration(250).withEndAction(() -> { if (c.getParent() != null) ((FrameLayout) c.getParent()).removeView(c); }).start();
  }

  /** The library's "Add to home screen" (and the test hook): Android's own box asks where it goes. */
  private void addShortcut(String game, String title, String image, JSONObject colours, java.util.function.Consumer<String> done) {
    Shortcuts.pin(this, game, title, image, colours, done);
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
    if (web == null || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
    if (shim != null) shim.remove();
    shim = WebViewCompat.addDocumentStartJavaScript(web, asset("shim.js").replace("__INFO__", info().toString()), Collections.singleton(SERVER));
  }

  private void send(JSONObject m) {
    if (page != null) try { page.postMessage(m.toString()); } catch (Exception ignored) { /* the page went */ }
  }

  private void gamesChanged() {
    registerShim();
    Shortcuts.sync(this);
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
      // home screen shortcuts (Shortcuts.java): the bot's cover art for their icons, and the library's "Add to home screen"
      case "covers": Shortcuts.setCovers(this, args.optJSONObject(0)); break;
      case "pinned": result = new JSONArray(Shortcuts.pinned(this)); break;
      case "shortcut": {
        String game = args.optString(0, null), title = args.optString(1, null), image = args.optString(2, null);
        final String rid = id;
        addShortcut(game, title, image, args.optJSONObject(3), why -> {
          if (rid == null) return;
          try {
            JSONObject res = new JSONObject().put("ok", why == null);
            if (why != null) res.put("error", why);
            reply.postMessage(new JSONObject().put("id", rid).put("result", res).toString());
          } catch (Exception ignored) { /* the page went */ }
        });
        return;
      }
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
    if (code == MIC) {
      PermissionRequest ask = micAsk;
      micAsk = null;
      if (ask == null) return;
      if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) ask.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
      else ask.deny();
      return;
    }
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
      if (url != null && !url.startsWith(SERVER)) hideCover();     // (Discord's sign-in)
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
      if (pendingOpen != null) tryOpen(0, openTry);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
      if (!req.isForMainFrame()) return;
      String html = asset("offline.html").replace("__SERVER__", SERVER + "/")
          .replace("__WHY__", android.text.Html.escapeHtml(String.valueOf(err.getDescription())));
      view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    /**
     * The page's own process ended: out of memory in a big game, or Android took it in the background. Unless the app
     * says it dealt with it, Android ends the whole app. The page can't be used any more: the window is made again, on
     * the library.
     */
    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
      if (view != web) return true;
      android.util.Log.w("armeniabot", "the page's process ended" + (detail.didCrash() ? " (crashed)" : " (memory)"));
      web = null; page = null; shim = null; gameFrame = null;
      boolean inGame = openGame != null;
      if (inGame) { openGame = null; playing(false); }
      if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view);
      view.destroy();
      if (inGame || detail.didCrash()) Toast.makeText(MainActivity.this, "The page stopped (your phone may be low on memory). Opening the library again.", Toast.LENGTH_LONG).show();
      recreate();
      return true;
    }
  }

  private class Chrome extends WebChromeClient {
    /**
     * A game's page wants the microphone (Armiinia Home's setting that moves your mouth while you talk): only the bot's
     * own pages may ask, only for the microphone, and Android asks the player the first time. Anything else: no.
     */
    @Override
    public void onPermissionRequest(PermissionRequest ask) {
      runOnUiThread(() -> {
        Uri from = ask.getOrigin(), own = Uri.parse(SERVER);
        boolean ours = from != null && "https".equals(from.getScheme()) && own.getHost() != null && own.getHost().equalsIgnoreCase(from.getHost());
        String[] want = ask.getResources();
        if (!ours || want.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(want[0])) { ask.deny(); return; }
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { ask.grant(want); return; }
        if (micAsk != null) micAsk.deny();
        micAsk = ask;
        requestPermissions(new String[] { android.Manifest.permission.RECORD_AUDIO }, MIC);
      });
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest ask) { if (micAsk == ask) micAsk = null; }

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
