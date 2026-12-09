package com.armeniabot.activities.nat;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The local line between the app and a native game (the game's side is native/common/native/bridge.lua): each message
 * "&lt;op&gt; &lt;length&gt; &lt;name&gt;\n" + &lt;length&gt; bytes, over TCP on 127.0.0.1. The first message from the game is
 * H with the one-time key, or the line is dropped. One game at a time: a new hello (the game started itself again)
 * takes over from the old one.
 */
public final class Line {
  public interface Handler {
    void connected(Line.Conn c);
    void frame(Line.Conn c, char op, String name, byte[] data);
    void closed(Line.Conn c);
  }

  public static byte[] frame(char op, String name, byte[] data) {
    if (data == null) data = new byte[0];
    byte[] head = (op + " " + data.length + " " + (name == null || name.isEmpty() ? "-" : name) + "\n").getBytes(StandardCharsets.UTF_8);
    byte[] out = new byte[head.length + data.length];
    System.arraycopy(head, 0, out, 0, head.length);
    System.arraycopy(data, 0, out, head.length, data.length);
    return out;
  }

  private static final Pattern HEAD = Pattern.compile("^([A-Z]) (\\d+) (.*)$");

  public static final class Conn {
    final Socket sock;
    private final OutputStream out;
    volatile boolean open = true;
    Conn(Socket s) throws IOException { sock = s; out = s.getOutputStream(); }
    public synchronized void send(char op, String name, byte[] data) {
      if (!open) return;
      try { out.write(frame(op, name, data)); out.flush(); } catch (IOException e) { close(); }
    }
    public void close() { open = false; try { sock.close(); } catch (IOException ignored) { /* gone */ } }
    public boolean isOpen() { return open; }
  }

  private final ServerSocket server;
  private final String key;
  private final Handler handler;
  private volatile boolean stopped;

  public Line(String key, Handler handler) throws IOException {
    this.key = key;
    this.handler = handler;
    server = new ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"));
    Thread t = new Thread(this::accept, "native-line");
    t.setDaemon(true);
    t.start();
  }

  public int port() { return server.getLocalPort(); }

  public void stop() { stopped = true; try { server.close(); } catch (IOException ignored) { /* fine */ } }

  private void accept() {
    while (!stopped) {
      Socket s;
      try { s = server.accept(); } catch (IOException e) { return; }
      Thread t = new Thread(() -> read(s), "native-line-in");
      t.setDaemon(true);
      t.start();
    }
  }

  private void read(Socket s) {
    Conn c = null;
    try {
      s.setTcpNoDelay(true);
      c = new Conn(s);
      DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream(), 1 << 16));
      boolean hello = false;
      ByteArrayOutputStream line = new ByteArrayOutputStream();
      while (true) {
        line.reset();
        for (int b; (b = in.read()) != '\n'; ) {
          if (b < 0) throw new IOException("closed");
          line.write(b);
          if (line.size() > 4096) throw new IOException("bad header");
        }
        Matcher m = HEAD.matcher(line.toString("UTF-8"));
        if (!m.matches()) throw new IOException("bad header");
        int len = Integer.parseInt(m.group(2));
        if (len < 0 || len > 128 * 1024 * 1024) throw new IOException("bad length");
        byte[] data = new byte[len];
        in.readFully(data);
        char op = m.group(1).charAt(0);
        String name = "-".equals(m.group(3)) ? "" : m.group(3);
        if (!hello) {
          if (op != 'H' || !key.equals(new String(data, StandardCharsets.UTF_8))) throw new IOException("no hello");
          hello = true;
          handler.connected(c);
          continue;
        }
        handler.frame(c, op, name, data);
      }
    } catch (IOException | RuntimeException e) {
      if (c != null) { c.close(); handler.closed(c); }
      else try { s.close(); } catch (IOException ignored) { /* gone */ }
    }
  }
}
