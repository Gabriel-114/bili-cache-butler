package com.bilicache.manager;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 极简本地 HTTP 服务：给 WebView 提供
 *   /app/**   前端资源（来自 assets）
 *   /media?p= 磁盘上的缓存文件，支持 Range（拖动进度必需）
 */
public class LocalServer {

    private static final String TAG = "BiliCacheSrv";
    private static final String PREF = "bcm-server";
    private static final String KEY_PORT = "port";
    private final AssetManager assets;
    private final SharedPreferences prefs;
    private final ExecutorService pool = Executors.newFixedThreadPool(6);
    private ServerSocket server;
    private volatile boolean running;
    private int port = -1;

    public LocalServer(Context ctx) {
        this.assets = ctx.getAssets();
        this.prefs = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public int start() throws IOException {
        // 端口决定 origin（协议+域名+端口），换了端口 IndexedDB / localStorage 就读不到，
        // 用户数据会"消失"。所以：优先用上次成功的端口，其次固定候选，最后才随机。
        InetAddress loop = InetAddress.getByName("127.0.0.1");
        int saved = prefs.getInt(KEY_PORT, -1);
        java.util.List<Integer> wanted = new java.util.ArrayList<Integer>();
        if (saved > 0) wanted.add(saved);
        int[] fixed = {8791, 8792, 8793, 8794, 8795};
        for (int f : fixed) {
            if (f != saved) wanted.add(f);
        }
        wanted.add(0);      // 兜底：实在都占了才随机

        IOException last = null;
        for (int i = 0; i < wanted.size(); i++) {
            int want = wanted.get(i);
            try {
                ServerSocket ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new java.net.InetSocketAddress(loop, want), 16);
                server = ss;
                port = ss.getLocalPort();
                if (port != saved) {
                    prefs.edit().putInt(KEY_PORT, port).apply();
                    if (saved > 0) {
                        Log.w(TAG, "port " + saved + " unavailable, fell back to " + port
                                + " (storage origin changes)");
                    }
                }
                break;
            } catch (IOException e) {
                last = e;
            }
        }
        if (server == null) throw last != null ? last : new IOException("bind failed");
        running = true;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        final Socket s = server.accept();
                        pool.execute(new Runnable() {
                            @Override
                            public void run() {
                                handle(s);
                            }
                        });
                    } catch (IOException e) {
                        if (running) Log.w(TAG, "accept failed", e);
                    }
                }
            }
        }, "local-http");
        t.setDaemon(true);
        t.start();
        return port;
    }

    public int getPort() {
        return port;
    }

    /** 关闭监听并停掉线程池：Activity 销毁时必须调用，否则 socket 和线程会一直挂着 */
    public void stop() {
        running = false;
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
        }
        server = null;
        try {
            pool.shutdownNow();
        } catch (Throwable ignored) {
        }
    }

    public String url(String pathAndQuery) {
        return "http://127.0.0.1:" + port + pathAndQuery;
    }

    /* ---------------- 请求处理 ---------------- */

    private void handle(Socket socket) {
        OutputStream out = null;
        try {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(20000);
            InputStream in = new BufferedInputStream(socket.getInputStream(), 16384);
            out = new BufferedOutputStream(socket.getOutputStream(), 131072);

            // HTTP keep-alive：浏览器对媒体元素会频繁发 Range 请求，
            // 每次都重建 TCP 连接会带来缓冲抖动（表现为播放一顿一顿）。
            int served = 0;
            while (served < 200) {
                String requestLine = readLine(in);
                if (requestLine == null || requestLine.length() == 0) break;

                String[] parts = requestLine.split(" ");
                String method = parts.length > 0 ? parts[0] : "GET";
                String target = parts.length > 1 ? parts[1] : "/";

                Map<String, String> headers = new HashMap<String, String>();
                String line;
                while ((line = readLine(in)) != null && line.length() > 0) {
                    int c = line.indexOf(':');
                    if (c > 0) {
                        headers.put(line.substring(0, c).trim().toLowerCase(Locale.US),
                                line.substring(c + 1).trim());
                    }
                }

                String path = target;
                String query = "";
                int q = target.indexOf('?');
                if (q >= 0) {
                    path = target.substring(0, q);
                    query = target.substring(q + 1);
                }
                path = URLDecoder.decode(path, "UTF-8");

                boolean head = "HEAD".equalsIgnoreCase(method);
                String conn = headers.get("connection");
                boolean keep = (conn == null || !conn.equalsIgnoreCase("close"))
                        && served < 199;

                if ("/media".equals(path)) {
                    serveMedia(out, head, param(query, "p"), headers, keep);
                } else if ("/".equals(path) || "/app".equals(path) || "/app/".equals(path)) {
                    serveAsset(out, head, "app/index.html", keep);
                } else if (path.startsWith("/app/")) {
                    serveAsset(out, head, path.substring(1), keep);
                } else {
                    byte[] body = "Not Found".getBytes("UTF-8");
                    writeHead(out, 404, "text/plain; charset=utf-8", body.length, null, keep);
                    if (!head) out.write(body);
                }
                out.flush();
                served++;
                if (!keep) break;
            }
        } catch (Exception e) {
            Log.w(TAG, "handle error", e);
        } finally {
            try {
                if (out != null) out.flush();
            } catch (IOException ignored) {
            }
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    /* ---------------- 静态资源 ---------------- */

    private void serveAsset(OutputStream out, boolean head, String assetPath,
                            boolean keep) throws IOException {
        InputStream is;
        try {
            is = assets.open(assetPath);
        } catch (IOException e) {
            byte[] body = "Not Found".getBytes("UTF-8");
            writeHead(out, 404, "text/plain; charset=utf-8", body.length, null);
            if (!head) out.write(body);
            return;
        }
        ByteArrayOutputStream buf = new ByteArrayOutputStream(65536);
        byte[] tmp = new byte[16384];
        int n;
        while ((n = is.read(tmp)) > 0) buf.write(tmp, 0, n);
        is.close();

        byte[] body = buf.toByteArray();
        writeHead(out, 200, mimeOf(assetPath), body.length, null, keep);
        if (!head) out.write(body);
    }

    /* ---------------- 缓存文件（Range） ---------------- */

    private void serveMedia(OutputStream out, boolean head, String encodedPath,
                            Map<String, String> headers, boolean keep) throws IOException {

        if (encodedPath == null || encodedPath.length() == 0) {
            byte[] body = "Bad Request".getBytes("UTF-8");
            writeHead(out, 400, "text/plain; charset=utf-8", body.length, null);
            if (!head) out.write(body);
            return;
        }

        String path = URLDecoder.decode(encodedPath, "UTF-8");
        File f = new File(path);

        // 只允许读外部存储。注意必须用规范路径比较：
        // /sdcard/... 与 /storage/emulated/0/... 字面不同，直接比较会全部 403。
        File real;
        try {
            real = f.getCanonicalFile();
        } catch (IOException e) {
            real = f;
        }
        String realPath = real.getAbsolutePath();
        boolean underExternal = realPath.startsWith("/storage/") || realPath.startsWith("/sdcard/")
                || realPath.startsWith("/mnt/");
        if (!underExternal || !real.isFile() || !real.canRead()) {
            byte[] body = "Forbidden".getBytes("UTF-8");
            writeHead(out, 403, "text/plain; charset=utf-8", body.length, null);
            if (!head) out.write(body);
            return;
        }

        File target = real;
        long total = target.length();
        long start = 0;
        long end = total - 1;
        boolean partial = false;

        String range = headers.get("range");
        if (range != null && range.startsWith("bytes=")) {
            String spec = range.substring(6).trim();
            int dash = spec.indexOf('-');
            try {
                if (dash > 0) {
                    start = Long.parseLong(spec.substring(0, dash).trim());
                    String tail = spec.substring(dash + 1).trim();
                    if (tail.length() > 0) end = Long.parseLong(tail);
                } else if (dash == 0 && spec.length() > 1) {
                    long suffix = Long.parseLong(spec.substring(1).trim());
                    start = Math.max(0, total - suffix);
                }
                if (start < 0) start = 0;
                if (end >= total) end = total - 1;
                if (start > end) {
                    byte[] body = new byte[0];
                    Map<String, String> ex = new HashMap<String, String>();
                    ex.put("Content-Range", "bytes */" + total);
                    writeHead(out, 416, "text/plain; charset=utf-8", body.length, ex, false);
                    return;
                }
                partial = true;
            } catch (NumberFormatException ignored) {
                start = 0;
                end = total - 1;
                partial = false;
            }
        }

        long len = end - start + 1;
        Map<String, String> extra = new HashMap<String, String>();
        extra.put("Accept-Ranges", "bytes");
        if (partial) extra.put("Content-Range", "bytes " + start + "-" + end + "/" + total);

        writeHead(out, partial ? 206 : 200, mediaMime(f.getName()), len, extra, keep);
        if (head) return;

        FileInputStream fis = new FileInputStream(target);
        try {
            long skipped = 0;
            while (skipped < start) {
                long s = fis.skip(start - skipped);
                if (s <= 0) break;
                skipped += s;
            }
            byte[] buf = new byte[65536];
            long left = len;
            while (left > 0) {
                int n = fis.read(buf, 0, (int) Math.min(buf.length, left));
                if (n <= 0) break;
                out.write(buf, 0, n);
                left -= n;
            }
        } finally {
            fis.close();
        }
    }

    /* ---------------- 工具 ---------------- */

    private static String param(String query, String key) {
        if (query == null || query.length() == 0) return null;
        String[] pairs = query.split("&");
        for (String p : pairs) {
            int eq = p.indexOf('=');
            if (eq > 0 && key.equals(p.substring(0, eq))) return p.substring(eq + 1);
        }
        return null;
    }

    private static String mediaMime(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".webm")) return lower.startsWith("audio.") ? "audio/webm" : "video/webm";
        if (lower.startsWith("audio.") || lower.startsWith("audio_")) return "audio/mp4";
        if (lower.endsWith(".m4s") || lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".ts")) return "video/mp2t";
        if (lower.endsWith(".xml")) return "text/xml; charset=utf-8";
        return mimeOf(name);
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".xml")) return "text/xml; charset=utf-8";
        if (p.endsWith(".m4s") || p.endsWith(".mp4")) return "video/mp4";
        return "application/octet-stream";
    }

    private static String reason(int code) {
        switch (code) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 400: return "Bad Request";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 416: return "Range Not Satisfiable";
            default: return "OK";
        }
    }

    private static void writeHead(OutputStream out, int code, String type, long length,
                                  Map<String, String> extra) throws IOException {
        writeHead(out, code, type, length, extra, false);
    }

    private static void writeHead(OutputStream out, int code, String type, long length,
                                  Map<String, String> extra, boolean keepAlive) throws IOException {
        StringBuilder sb = new StringBuilder(256);
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason(code)).append("\r\n");
        sb.append("Content-Type: ").append(type).append("\r\n");
        sb.append("Content-Length: ").append(length).append("\r\n");
        sb.append("Connection: ").append(keepAlive ? "keep-alive" : "close").append("\r\n");
        if (keepAlive) sb.append("Keep-Alive: timeout=15\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        if (extra != null) {
            for (Map.Entry<String, String> e : extra.entrySet()) {
                sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
            }
        }
        sb.append("\r\n");
        out.write(sb.toString().getBytes("UTF-8"));
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        int c;
        boolean any = false;
        while ((c = in.read()) != -1) {
            any = true;
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
        }
        if (!any) return null;
        return new String(buf.toByteArray(), "UTF-8");
    }
}
