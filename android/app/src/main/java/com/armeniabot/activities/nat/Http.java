package com.armeniabot.activities.nat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import java.util.function.LongConsumer;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/** The native ports' line to the bot (OkHttp: plain requests, downloads, the co-op WebSocket). Blocking calls: never on the UI thread. */
public final class Http {
  public static final class Res {
    public final int code;
    public final byte[] body;
    Res(int code, byte[] body) { this.code = code; this.body = body; }
    public String text() { return new String(body, StandardCharsets.UTF_8); }
  }

  private final OkHttpClient client;
  private final String userAgent;

  public Http(String userAgent) {
    this.userAgent = userAgent;
    client = new OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .pingInterval(0, TimeUnit.SECONDS)
        .build();
  }

  private Request.Builder req(String url, boolean noCache) {
    Request.Builder b = new Request.Builder().url(url).header("User-Agent", userAgent);
    if (noCache) b.header("Cache-Control", "no-cache");
    return b;
  }

  private Res run(Request r, int timeoutMs) throws IOException {
    OkHttpClient c = timeoutMs > 0 ? client.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build() : client;
    try (Response res = c.newCall(r).execute()) {
      ResponseBody b = res.body();
      return new Res(res.code(), b == null ? new byte[0] : b.bytes());
    }
  }

  public Res get(String url, int timeoutMs, boolean noCache) throws IOException { return run(req(url, noCache).build(), timeoutMs); }

  public Res post(String url, String text, int timeoutMs) throws IOException {
    return run(req(url, false).post(RequestBody.create(text.getBytes(StandardCharsets.UTF_8), MediaType.get("text/plain"))).build(), timeoutMs);
  }

  /** Streams url into file (the count of bytes so far to progress); the HTTP status. */
  public int download(String url, File file, LongConsumer progress) throws IOException {
    try (Response res = client.newCall(req(url, false).build()).execute()) {
      if (res.code() != 200 || res.body() == null) return res.code();
      long n = 0, told = 0;
      try (InputStream in = res.body().byteStream(); OutputStream out = new FileOutputStream(file)) {
        byte[] buf = new byte[1 << 16];
        for (int k; (k = in.read(buf)) > 0; ) {
          out.write(buf, 0, k);
          n += k;
          if (n - told > (1 << 19)) { told = n; progress.accept(n); }
        }
      }
      progress.accept(n);
      return 200;
    } catch (IOException e) {
      file.delete();                 // (half a download only takes up room, most of all when the phone is full)
      throw e;
    }
  }

  public WebSocket socket(String url, String origin, WebSocketListener l) {
    return client.newWebSocket(req(url, false).header("Origin", origin).build(), l);
  }
}
