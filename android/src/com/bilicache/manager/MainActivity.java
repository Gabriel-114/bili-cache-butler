package com.bilicache.manager;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.IBinder;
import android.provider.Settings;
import android.text.InputType;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.concurrent.ConcurrentHashMap;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * 外壳：本地 HTTP 服务 + WebView 承载复用自 PWA 的界面与解析逻辑。
 * 相比浏览器，多了「所有文件访问」权限，可以直接读 Android/data 下的 B 站缓存。
 */
public class MainActivity extends Activity {

    private static final String TAG = "BiliCache";
    private static final int REQ_STORAGE = 1001;

    private WebView web;
    private FrameLayout root;
    private LocalServer server;
    private WebChromeClient chrome;
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;
    private boolean pendingStorage = false;
    private boolean notifyAsked = false;
    private PlaybackService playbackService;
    private String lastMediaTitle = "";
    private boolean lastMediaPlaying = false;

    /** 存储根目录下不需要再翻的常见文件夹 */
    private static final java.util.HashSet<String> SKIP_TOP = new java.util.HashSet<String>(
            java.util.Arrays.asList(
                    "Android", "DCIM", "Pictures", "Movies", "Music", "Documents",
                    "Download", "Downloads", "Alarms", "Notifications", "Podcasts",
                    "Ringtones", "Audiobooks", "Recordings", "Screenshots", "Fonts",
                    "miui", "MIUI", "ColorOS", "OPPO", "backups", "TWRP"));
    private final ConcurrentHashMap<String, String> jobs = new ConcurrentHashMap<String, String>();
    private static final int REQ_IMPORT_JSON = 71;
    private boolean immersiveOn = false;
    private volatile String pendingImport = null;     // null=未开始; ""=用户取消; 其他=文件内容
    private volatile long pendingImportAt = 0;
    private final ConcurrentHashMap<String, Long> jobAt = new ConcurrentHashMap<String, Long>();

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        try {
            server = new LocalServer(this);
            server.start();
        } catch (IOException e) {
            Log.e(TAG, "server start failed", e);
            Toast.makeText(this, "本地服务启动失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // 自动连播
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowFileAccess(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        // 顶部/底部系统栏用深色：播放器是黑底，白条会很扎眼
        try {
            getWindow().setStatusBarColor(0xFF070A14);
            getWindow().setNavigationBarColor(0xFF070A14);
            getWindow().setBackgroundDrawableResource(android.R.color.black);
        } catch (Throwable ignored) { }
        web.setBackgroundColor(0xFF070A14);

        web.addJavascriptInterface(new Bridge(), "BiliNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return url != null && !url.startsWith("http://127.0.0.1");
            }
        });

        chrome = new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                web.setVisibility(View.GONE);
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                root.removeView(customView);
                customView = null;
                web.setVisibility(View.VISIBLE);
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                if (customCallback != null) {
                    customCallback.onCustomViewHidden();
                    customCallback = null;
                }
            }
        };
        web.setWebChromeClient(chrome);

        web.loadUrl(server.url("/app/index.html"));
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            chrome.onHideCustomView();
            return;
        }
        web.evaluateJavascript(
                "(function(){try{return !!(window.__nativeBack && window.__nativeBack());}catch(e){return false;}})()",
                value -> {
                    if (!"true".equals(value)) {
                        finish();
                    }
                });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_IMPORT_JSON) return;
        try {
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                pendingImport = "";
                pendingImportAt = System.currentTimeMillis();
                return;
            }
            InputStream in = getContentResolver().openInputStream(data.getData());
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            byte[] tmp = new byte[8192];
            int n;
            while ((n = in.read(tmp)) > 0) buf.write(tmp, 0, n);
            in.close();
            String txt = buf.toString("UTF-8");
            // 8MB 上限，防止误选大文件把内存撑爆
            pendingImport = txt.length() > 8 * 1024 * 1024 ? "" : txt;
            pendingImportAt = System.currentTimeMillis();
        } catch (Throwable t) {
            pendingImport = "";
            pendingImportAt = System.currentTimeMillis();
        }
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            root.removeView(web);
            web.destroy();
        }
        try {
            if (server != null) server.stop();
        } catch (Throwable ignored) {
        }
        try {
            if (playbackService != null) unbindService(playbackConn);
        } catch (Throwable ignored) {
        }
        PlaybackService.sink = null;
        playbackService = null;
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && immersiveOn) applyImmersive(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 「所有文件访问」是特殊权限，改完只能靠 onResume 感知；
        // 拿到后自动重扫，用户不需要再点一次。
        if (pendingStorage) {
            pendingStorage = false;
            if (hasStorageNow()) {
                runJs("window.__onNativeStorage && window.__onNativeStorage()");
            }
        }
    }

    private boolean hasStorageNow() {
        if (Build.VERSION.SDK_INT >= 30) {
            return android.os.Environment.isExternalStorageManager();
        }
        return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_STORAGE && results.length > 0
                && results[0] == PackageManager.PERMISSION_GRANTED) {
            runJs("window.__onNativeStorage && window.__onNativeStorage()");
        }
    }

    /* ================= JS 桥 ================= */

    class Bridge {

        @JavascriptInterface
        public String ping() {
            return "v1";
        }

        @JavascriptInterface
        public boolean hasStorage() {
            if (Build.VERSION.SDK_INT >= 30) {
                return Environment.isExternalStorageManager();
            }
            return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestStorage() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 30) {
                    pendingStorage = true;
                    try {
                        Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                        i.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(i);
                    } catch (Exception e) {
                        startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                    }
                    Toast.makeText(MainActivity.this,
                            "请打开「允许访问所有文件」后返回", Toast.LENGTH_LONG).show();
                } else {
                    requestPermissions(new String[]{Manifest.permission.READ_EXTERNAL_STORAGE}, REQ_STORAGE);
                }
            });
        }

        /** 候选缓存目录：内置存储 + 所有外部卷（SD 卡等） */
        private List<File> candidateRoots() {
            List<File> out = new ArrayList<File>();
            String[] pkgs = {
                    "tv.danmaku.bili", "com.bilibili.app.in",
                    "tv.danmaku.bilibilihd", "com.bilibili.app.blue"
            };
            List<File> vols = externalVolumes();
            for (File v : vols) {
                for (String p : pkgs) {
                    out.add(new File(v, "Android/data/" + p + "/download"));
                }
            }
            // 手动复制出来的常见位置
            File dl = android.os.Environment.getExternalStoragePublicDirectory(
                    android.os.Environment.DIRECTORY_DOWNLOADS);
            out.add(new File(dl, "bili"));
            out.add(new File(dl, "BiliCache"));
            out.add(new File(dl, "b站缓存"));
            return out;
        }

        private boolean listable(File f) {
            if (f == null || !f.isDirectory()) return false;
            File[] kids = f.listFiles();
            return kids != null;
        }

        /** 自动探测 B 站缓存根目录；读不到就返回空串，绝不退到无关目录 */
        @JavascriptInterface
        public String defaultRoot() {
            for (File f : candidateRoots()) {
                if (listable(f)) return f.getAbsolutePath();
            }
            return "";
        }

        /** 扫描诊断：把权限、候选目录、可读性、文件数一次性摊开 */
        @JavascriptInterface
        public String diagnose() {
            return startJob("d", new Job() {
                @Override
                public String run() {
                    return diagnoseSync();
                }
            });
        }

        /** 最多遍历 4 万文件，必须放后台 */
        private String diagnoseSync() {
            JSONObject o = new JSONObject();
            try {
                o.put("sdk", Build.VERSION.SDK_INT);
                o.put("device", Build.MANUFACTURER + " " + Build.MODEL);
                o.put("allFiles", hasStorage());
                String picked = defaultRoot();
                o.put("picked", picked);

                JSONArray cands = new JSONArray();
                for (File f : candidateRoots()) {
                    JSONObject c = new JSONObject();
                    c.put("path", f.getAbsolutePath());
                    c.put("exists", f.exists());
                    boolean ok = listable(f);
                    c.put("listable", ok);
                    File[] kids = ok ? f.listFiles() : null;
                    c.put("children", kids == null ? -1 : kids.length);
                    cands.put(c);
                }
                o.put("candidates", cands);

                // 逐级探针：定位到底哪一层读不了
                JSONArray probes = new JSONArray();
                List<String> paths = new ArrayList<String>();
                String base = android.os.Environment.getExternalStorageDirectory().getAbsolutePath();
                paths.add(base);
                paths.add(base + "/Android");
                paths.add(base + "/Android/data");
                paths.add(base + "/Android/data/tv.danmaku.bili");
                paths.add(base + "/Android/data/tv.danmaku.bili/download");
                paths.add(base + "/Download");
                paths.add(base + "/Download/bili");
                for (String pth : paths) {
                    File pf = new File(pth);
                    JSONObject po = new JSONObject();
                    po.put("path", pth);
                    po.put("exists", pf.exists());
                    boolean ok = listable(pf);
                    po.put("listable", ok);
                    File[] kk = ok ? pf.listFiles() : null;
                    po.put("children", kk == null ? -1 : kk.length);
                    probes.put(po);
                }
                o.put("probes", probes);

                // Android/data 下所有与 bili 相关的包，用来定位缓存到底在哪
                JSONArray biliDirs = new JSONArray();
                for (File vol : externalVolumes()) {
                    File ad = new File(vol, "Android/data");
                    File[] kids = ad.listFiles();
                    if (kids == null) continue;
                    for (File k : kids) {
                        String n = k.getName().toLowerCase(java.util.Locale.US);
                        if (n.indexOf("bili") < 0) continue;
                        JSONObject f = new JSONObject();
                        f.put("pkg", k.getName());
                        f.put("vol", vol.getAbsolutePath());
                        File dl = new File(k, "download");
                        boolean ok = listable(dl);
                        f.put("download", ok);
                        File[] subs = ok ? dl.listFiles() : null;
                        f.put("count", subs == null ? 0 : subs.length);
                        biliDirs.put(f);
                    }
                }
                o.put("biliDirs", biliDirs);

                if (picked.length() > 0) {
                    int files = 0, dirs = 0, entries = 0;
                    JSONArray sample = new JSONArray();
                    JSONArray dirSample = new JSONArray();
                    ArrayDeque<File> stack = new ArrayDeque<File>();
                    stack.push(new File(picked));
                    while (!stack.isEmpty() && files < 40000) {
                        File d = stack.pop();
                        File[] kids = d.listFiles();
                        if (kids == null) continue;
                        for (File k : kids) {
                            if (k.isDirectory()) {
                                dirs++;
                                if (dirSample.length() < 5) dirSample.put(k.getName());
                                stack.push(k);
                            } else {
                                files++;
                                if (k.getName().equalsIgnoreCase("entry.json")) entries++;
                                if (sample.length() < 5) sample.put(k.getName());
                            }
                        }
                    }
                    o.put("files", files);
                    o.put("dirs", dirs);
                    o.put("entries", entries);
                    o.put("sample", sample);
                    o.put("dirSample", dirSample);
                }
            } catch (Exception e) {
                try { o.put("error", e.toString()); } catch (Exception ignored) {}
            }
            return o.toString();
        }

        /**
         * 递归列出目录。
         * 返回 {ok:true, files:[[绝对路径,文件名,字节数],...], dirs, count}
         * 失败时 {ok:false, reason:"missing|notdir|denied"}
         */
        /** 同步实现，供异步任务调用 */
        private String walkSync(String root) {
            JSONObject res = new JSONObject();
            try {
                res.put("path", root);
                File r = new File(root);
                if (!r.exists()) {
                    res.put("ok", false);
                    res.put("reason", "missing");
                    return res.toString();
                }
                if (!r.isDirectory()) {
                    res.put("ok", false);
                    res.put("reason", "notdir");
                    return res.toString();
                }
                File[] top = r.listFiles();
                if (top == null) {             // 目录存在但列不出来 = 被系统拦了
                    res.put("ok", false);
                    res.put("reason", "denied");
                    return res.toString();
                }
                // 没拿到「所有文件访问」时，FUSE 会把非媒体文件过滤掉：
                // 目录能列出 0 项，但里面的 entry.json / m4s 实际还在。
                if (top.length == 0 && !hasStorageNow()) {
                    res.put("ok", false);
                    res.put("reason", "denied");
                    return res.toString();
                }

                JSONArray arr = new JSONArray();
                ArrayDeque<File> stack = new ArrayDeque<File>();
                stack.push(r);
                int count = 0, dirs = 0;

                while (!stack.isEmpty() && count < 60000) {
                    File dir = stack.pop();
                    File[] list = dir.listFiles();
                    if (list == null) continue;
                    for (File f : list) {
                        if (f.isDirectory()) {
                            dirs++;
                            stack.push(f);
                        } else {
                            JSONArray e = new JSONArray();
                            e.put(f.getAbsolutePath());
                            e.put(f.getName());
                            e.put(f.length());
                            arr.put(e);
                            count++;
                        }
                    }
                }
                res.put("ok", true);
                res.put("files", arr);
                res.put("dirs", dirs);
                res.put("count", count);
                // 如实报告截断：超过上限没扫完时前端要提示，不能装作扫过了
                res.put("truncated", !stack.isEmpty());
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("reason", "error:" + e);
                } catch (Exception ignored) {
                }
            }
            return res.toString();
        }


        /**
         * 异步扫描：几万文件时同步遍历会卡住 JS 线程，界面僵死。
         * 返回 token，前端轮询 walkStatus。
         */
        @JavascriptInterface
        public String walk(final String root) {
            final String target = root;
            return startJob("w", new Job() {
                @Override
                public String run() {
                    return walkSync(target);
                }
            });
        }

        /**
         * 同步兜底通道：某些 WebView 里任务表查询不通（jobStatus 一直 unknown），
         * 这时直接在当前 bridge 线程上把活干完并返回结果。
         * 会阻塞几秒，但比"扫描永远没结果"强得多。
         */
        @JavascriptInterface
        public String walkDirect(String root) {
            try {
                return walkSync(root);
            } catch (Throwable t) {
                return "{\"ok\":false,\"reason\":\"" + String.valueOf(t.getMessage()).replace("\"", "'") + "\"}";
            }
        }

        @JavascriptInterface
        public String diagnoseDirect() {
            try {
                return diagnoseSync();
            } catch (Throwable t) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String listRootsDirect() {
            try {
                return listRootsSync();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String deleteTreeDirect(String root) {
            try {
                return deleteTreeSync(root);
            } catch (Throwable t) {
                return "{\"ok\":false,\"reason\":\"error\"}";
            }
        }

        /** 通用任务状态查询（扫描/诊断/目录列表/删除共用） */
        @JavascriptInterface
        public String jobStatus(String token) {
            return takeJob(token);
        }

        @JavascriptInterface
        public String walkStatus(String token) {
            return takeJob(token);
        }

        @JavascriptInterface
        public String readText(String path) {
            File f = new File(path);
            if (!f.isFile() || f.length() > 8L * 1024 * 1024) return "";
            FileInputStream in = null;
            try {
                in = new FileInputStream(f);
                ByteArrayOutputStream buf = new ByteArrayOutputStream((int) Math.min(f.length(), 1 << 20));
                byte[] tmp = new byte[8192];
                int n;
                while ((n = in.read(tmp)) > 0) buf.write(tmp, 0, n);
                return new String(buf.toByteArray(), "UTF-8");
            } catch (IOException e) {
                return "";
            } finally {
                if (in != null) try { in.close(); } catch (IOException ignored) {}
            }
        }

        @JavascriptInterface
        public String mediaUrl(String path) {
            return server.url("/media?p=" + Uri.encode(path));
        }

        /**
         * 读文件头若干字节，base64 返回。前端解析 fMP4 的 stsd 拿编码格式。
         * 只给媒体诊断用，限制大小。
         */
        @JavascriptInterface
        public String readHead(String path, int bytes) {
            File f = new File(path);
            if (!f.isFile()) return "";
            int cap = bytes <= 0 || bytes > 262144 ? 65536 : bytes;
            FileInputStream in = null;
            try {
                in = new FileInputStream(f);
                byte[] buf = new byte[cap];
                int n = in.read(buf);
                if (n <= 0) return "";
                return android.util.Base64.encodeToString(buf, 0, n,
                        android.util.Base64.NO_WRAP);
            } catch (IOException e) {
                return "";
            } finally {
                if (in != null) try { in.close(); } catch (IOException ignored) {}
            }
        }

        /**
         * 枚举系统硬件解码器（MediaCodecList）。
         * 和网页侧 mediaCapabilities 对照：硬件有、内核没用上 = 换 ExoPlayer 有收益。
         */
        @JavascriptInterface
        public String codecInfo() {
            JSONArray out = new JSONArray();
            try {
                android.media.MediaCodecList list =
                        new android.media.MediaCodecList(
                                android.media.MediaCodecList.REGULAR_CODECS);
                String[] types = {
                        "video/av01", "video/hevc", "video/avc", "video/x-vnd.on2.vp9"
                };
                String[] labels = { "AV1", "HEVC", "H.264", "VP9" };
                // getCodecInfo() 是 API 21 就有的通用遍历（getCodecsForType 要 API 29）
                JSONArray[] buckets = new JSONArray[types.length];
                for (int i = 0; i < buckets.length; i++) buckets[i] = new JSONArray();
                for (android.media.MediaCodecInfo ci : list.getCodecInfos()) {
                    if (ci.isEncoder()) continue;
                    String[] sup = ci.getSupportedTypes();
                    for (int t = 0; t < types.length; t++) {
                        for (String ty : sup) {
                            if (types[t].equalsIgnoreCase(ty)) buckets[t].put(ci.getName());
                        }
                    }
                }
                for (int t = 0; t < types.length; t++) {
                    JSONObject o = new JSONObject();
                    o.put("label", labels[t]);
                    o.put("type", types[t]);
                    o.put("decoders", buckets[t]);
                    out.put(o);
                }
            } catch (Throwable t) {
                try { out.put(new JSONObject().put("error", String.valueOf(t))); }
                catch (Exception ignored) {
                }
            }
            return out.toString();
        }

        /** 弹出输入框让用户手填目录 */
        @JavascriptInterface
        public void promptRoot() {
            runOnUiThread(() -> {
                final EditText input = new EditText(MainActivity.this);
                input.setInputType(InputType.TYPE_CLASS_TEXT);
                input.setSingleLine(true);
                String preset = defaultRoot();
                input.setText(preset.length() > 0 ? preset
                        : "/sdcard/Android/data/tv.danmaku.bili/download");
                input.setSelection(input.getText().length());

                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("指定缓存目录")
                        .setMessage("填写包含 entry.json 的目录，通常是 …/tv.danmaku.bili/download")
                        .setView(input)
                        .setPositiveButton("扫描", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                String p = input.getText().toString().trim();
                                while (p.length() > 1 && p.endsWith("/")) {
                                    p = p.substring(0, p.length() - 1);
                                }
                                if (p.length() == 0) return;
                                runJs("window.__onNativeRoot && window.__onNativeRoot("
                                        + JSONObject.quote(p) + ")");
                            }
                        })
                        .setNegativeButton("取消", null)
                        .show();
            });
        }

        /** 导出清单：写到系统下载目录 */
        @JavascriptInterface
        public String saveText(String name, String content) {
            try {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                File out = new File(dir, name);
                FileOutputStream fos = new FileOutputStream(out);
                fos.write(content.getBytes("UTF-8"));
                fos.close();
                return out.getAbsolutePath();
            } catch (Exception e) {
                return "";
            }
        }

        /* ---- 定时退出：到点回调 JS（前台服务 + WakeLock 期间 Handler 准时触发） ---- */

        private android.os.Handler exitHandler;
        private Runnable exitTask;

        @JavascriptInterface
        public void setExitTimer(final long ms) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (exitHandler == null) {
                            exitHandler = new android.os.Handler(android.os.Looper.getMainLooper());
                        }
                        if (exitTask != null) exitHandler.removeCallbacks(exitTask);
                        long d = Math.max(500L, Math.min(ms, 24L * 3600L * 1000L));
                        exitTask = new Runnable() {
                            @Override
                            public void run() {
                                exitTask = null;
                                runJs("window.__onExitTimer && window.__onExitTimer()");
                            }
                        };
                        exitHandler.postDelayed(exitTask, d);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void clearExitTimer() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (exitHandler != null && exitTask != null) {
                            exitHandler.removeCallbacks(exitTask);
                        }
                    } catch (Throwable ignored) {
                    }
                    exitTask = null;
                }
            });
        }

        /* ---- 后台播放：前台服务保活 ---- */

        @JavascriptInterface
        public void startPlayback() {
            askNotifyOnce();
            try {
                Intent i = new Intent(MainActivity.this, PlaybackService.class);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
                else startService(i);
                if (playbackService == null) {
                    bindService(new Intent(MainActivity.this, PlaybackService.class),
                            playbackConn, Context.BIND_AUTO_CREATE);
                }
            } catch (Throwable ignored) {
            }
        }

        @JavascriptInterface
        public void stopPlayback() {
            clearExitTimer();
            try {
                stopService(new Intent(MainActivity.this, PlaybackService.class));
            } catch (Throwable ignored) {
            }
        }

        /**
         * 播放器把状态同步给系统：通知栏按钮、锁屏、耳机键都靠这个。
         * json = {title, subtitle, playing, duration(ms), position(ms)}
         */
        @JavascriptInterface
        public void mediaState(final String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                final boolean wasPlaying = PlaybackService.playing;
                PlaybackService.title = o.optString("title", "缓存管家");
                PlaybackService.subtitle = o.optString("subtitle", "");
                PlaybackService.playing = o.optBoolean("playing", false);
                PlaybackService.durationMs = o.optLong("duration", 0);
                PlaybackService.positionMs = o.optLong("position", 0);
                final boolean changed = !PlaybackService.title.equals(lastMediaTitle)
                        || PlaybackService.playing != lastMediaPlaying;
                lastMediaTitle = PlaybackService.title;
                lastMediaPlaying = PlaybackService.playing;
                if (playbackService != null) {
                    // 由暂停转为播放：重新申请音频焦点。
                    // 之前只在服务创建时申请一次，被别的 App 抢走后再播就一直不在焦点栈里，
                    // 系统不再通知我们，只能被动被静音 —— 表现就是"不暂停、无声播放"。
                    if (PlaybackService.playing && !wasPlaying) {
                        playbackService.ensureFocus();
                    }
                    playbackService.pushState();
                    if (changed) playbackService.refreshNotification();
                }
            } catch (Throwable ignored) {
            }
        }

        /* ---- 通用 HTTP 代理：绕开 WebView 的 CORS 限制，供 AI 接口调用 ---- */

        @JavascriptInterface
        public String httpRequest(final String method, final String url,
                                  final String headersJson, final String body) {
            final String token = "h" + System.nanoTime();
            putJob(token, "running");
            new Thread(new Runnable() {
                @Override
                public void run() {
                    HttpURLConnection conn = null;
                    try {
                        conn = (HttpURLConnection) new URL(url).openConnection();
                        conn.setRequestMethod(method == null || method.length() == 0 ? "POST" : method);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(120000);
                        boolean hasBody = body != null && body.length() > 0;
                        conn.setDoOutput(hasBody);
                        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        JSONObject h = new JSONObject(headersJson == null || headersJson.length() == 0
                                ? "{}" : headersJson);
                        for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                            String k = it.next();
                            conn.setRequestProperty(k, h.getString(k));
                        }
                        if (hasBody) {
                            byte[] data = body.getBytes("UTF-8");
                            conn.setFixedLengthStreamingMode(data.length);
                            OutputStream os = conn.getOutputStream();
                            os.write(data);
                            os.close();
                        }

                        int code = conn.getResponseCode();
                        InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                        String text = "";
                        if (is != null) {
                            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
                            byte[] tmp = new byte[8192];
                            int n;
                            while ((n = is.read(tmp)) > 0) buf.write(tmp, 0, n);
                            is.close();
                            text = buf.toString("UTF-8");
                        }
                        JSONObject r = new JSONObject();
                        r.put("status", code);
                        r.put("body", text);
                        putJob(token, "ok:" + r.toString());
                    } catch (Throwable t) {
                        putJob(token, "err:" + String.valueOf(t.getMessage()));
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                }
            }, "bcm-http").start();
            return token;
        }

        @JavascriptInterface
        public String httpStatus(String token) {
            return takeJob(token);
        }

        /**
         * 文件通道版 HTTP：结果写到缓存目录下的文件，前端读文件取结果。
         * 完全不依赖任务表 —— 有些 WebView 里 jobStatus/httpStatus 查询不到，
         * 但 readText 一直是好的（扫描读 entry.json 就靠它）。
         * 返回结果文件路径；失败返回空串。
         */
        @JavascriptInterface
        public String httpRequestFile(final String method, final String url,
                                      final String headersJson, final String body) {
            try {
                File dir = new File(getCacheDir(), "http");
                if (!dir.exists() && !dir.mkdirs()) return "";
                final File out = new File(dir, "r" + System.nanoTime() + ".json");
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        HttpURLConnection conn = null;
                        JSONObject r = new JSONObject();
                        try {
                            conn = (HttpURLConnection) new URL(url).openConnection();
                            conn.setRequestMethod(method == null || method.length() == 0 ? "POST" : method);
                            conn.setConnectTimeout(15000);
                            conn.setReadTimeout(120000);
                            boolean hasBody = body != null && body.length() > 0;
                            conn.setDoOutput(hasBody);
                            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                            JSONObject h = new JSONObject(headersJson == null || headersJson.length() == 0
                                    ? "{}" : headersJson);
                            for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                                String k = it.next();
                                conn.setRequestProperty(k, h.getString(k));
                            }
                            if (hasBody) {
                                byte[] data = body.getBytes("UTF-8");
                                conn.setFixedLengthStreamingMode(data.length);
                                OutputStream os = conn.getOutputStream();
                                os.write(data);
                                os.close();
                            }
                            int code = conn.getResponseCode();
                            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                            String text = "";
                            if (is != null) {
                                java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
                                byte[] tmp = new byte[8192];
                                int n;
                                while ((n = is.read(tmp)) > 0) buf.write(tmp, 0, n);
                                is.close();
                                text = buf.toString("UTF-8");
                            }
                            r.put("status", code);
                            r.put("body", text);
                        } catch (Throwable t) {
                            try { r.put("status", 0); r.put("error", String.valueOf(t.getMessage())); }
                            catch (Exception ignored) { }
                        } finally {
                            if (conn != null) conn.disconnect();
                        }
                        try {
                            File tmp = new File(out.getAbsolutePath() + ".tmp");
                            FileOutputStream fos = new FileOutputStream(tmp);
                            fos.write(r.toString().getBytes("UTF-8"));
                            fos.close();
                            tmp.renameTo(out);      // 原子出现，前端不会读到半截
                        } catch (Throwable ignored) {
                        }
                    }
                }, "bcm-httpf").start();
                return out.getAbsolutePath();
            } catch (Throwable t) {
                return "";
            }
        }

        /** 前端取完结果后删除临时文件（只允许删缓存目录下的） */
        @JavascriptInterface
        public void deleteHttpTemp(String path) {
            try {
                if (path == null) return;
                File f = new File(path);
                String base = new File(getCacheDir(), "http").getCanonicalPath();
                if (f.getCanonicalPath().startsWith(base)) f.delete();
            } catch (Throwable ignored) {
            }
        }

        /**
         * 列出所有像 B 站缓存的目录（标准位置 + 下载目录下任意名字的子文件夹）。
         * 按目录修改时间倒序 —— 用户刚复制进来的那份排最前，启动时优先用它。
         */
        @JavascriptInterface
        public String listRoots() {
            return startJob("r", new Job() {
                @Override
                public String run() {
                    return listRootsSync();
                }
            });
        }

        /** 会扫存储根目录下的文件夹，放后台 */
        private String listRootsSync() {
            final java.util.List<Object[]> found = new java.util.ArrayList<Object[]>();
            java.util.HashSet<String> seen = new java.util.HashSet<String>();
            try {
                for (File f : candidateRoots()) {
                    if (!listable(f)) continue;
                    String p = f.getAbsolutePath();
                    if (!seen.add(p)) continue;
                    int n = countEntries(f, 3);
                    if (n <= 0) continue;
                    found.add(new Object[]{f, "标准位置", Integer.valueOf(n)});
                }
                File dl = android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOWNLOADS);
                File[] subs = dl.listFiles();
                if (subs != null) {
                    for (File sub : subs) {
                        if (!sub.isDirectory()) continue;
                        String p = sub.getAbsolutePath();
                        if (seen.contains(p)) continue;
                        int n = countEntries(sub, 3);
                        if (n <= 0) continue;
                        seen.add(p);
                        found.add(new Object[]{sub, "下载目录", Integer.valueOf(n)});
                    }
                }
            } catch (Throwable t) {
                // 返回已经找到的即可
            }
            // 存储根目录下自建的文件夹：/sdcard/xxx/download 这种复制方式很常见
            try {
                File base = Environment.getExternalStorageDirectory();
                File[] tops = base.listFiles();
                if (tops != null) {
                    for (File t : tops) {
                        if (!t.isDirectory()) continue;
                        String nm = t.getName();
                        if (nm.length() == 0 || nm.charAt(0) == '.') continue;
                        if (SKIP_TOP.contains(nm)) continue;
                        String p = t.getAbsolutePath();
                        if (seen.contains(p)) continue;
                        int n = countEntries(t, 3);
                        if (n <= 0) continue;
                        seen.add(p);
                        found.add(new Object[]{t, "存储根目录", Integer.valueOf(n)});
                    }
                }
            } catch (Throwable ignored) {
            }
            try {
                java.util.Collections.sort(found, new java.util.Comparator<Object[]>() {
                    @Override
                    public int compare(Object[] a, Object[] b) {
                        long ma = ((File) a[0]).lastModified();
                        long mb = ((File) b[0]).lastModified();
                        return Long.compare(mb, ma);
                    }
                });
            } catch (Throwable ignored) {
            }
            JSONArray arr = new JSONArray();
            try {
                for (Object[] it : found) {
                    arr.put(rootInfo(((File) it[0]).getAbsolutePath(), (String) it[1],
                            ((Integer) it[2]).intValue()));
                }
            } catch (Throwable ignored) {
            }
            return arr.toString();
        }

        private JSONObject rootInfo(String path, String note, int entries) throws Exception {
            JSONObject o = new JSONObject();
            o.put("path", path);
            o.put("note", note);
            o.put("entries", entries);
            return o;
        }

        /** 统计最多 depth 层的 entry.json 数量（只往像缓存目录的子目录里钻） */
        private int countEntries(File dir, int depth) {
            File[] kids = dir.listFiles();
            if (kids == null) return 0;
            int n = 0;
            for (File k : kids) {
                if (k.isFile() && k.getName().equalsIgnoreCase("entry.json")) n++;
            }
            if (depth <= 0) return n;
            for (File k : kids) {
                if (!k.isDirectory()) continue;
                String nm = k.getName();
                boolean likely = nm.matches("\\d+") || nm.startsWith("c_")
                        || nm.equalsIgnoreCase("download");
                if (!likely) continue;
                n += countEntries(k, depth - 1);
                if (n > 5000) break;
            }
            return n;
        }

        /**
         * 删除扫描用的缓存副本目录，方便重新复制。
         * 硬性保护：
         *  - 拒绝任何 Android/data 下的路径（那是 B 站自己的缓存，绝不能删）
         *  - 拒绝存储卷根、Download/DCIM/Pictures 等公共目录
         * 返回 {ok, files, bytes, reason}
         */
        @JavascriptInterface
        public String deleteTree(String root) {
            final String target = root;
            return startJob("x", new Job() {
                @Override
                public String run() {
                    return deleteTreeSync(target);
                }
            });
        }

        /** 递归删几千文件会好几秒，必须放后台 */
        private String deleteTreeSync(String root) {
            JSONObject o = new JSONObject();
            try {
                if (root == null || root.trim().length() == 0) {
                    o.put("ok", false);
                    o.put("reason", "empty");
                    return o.toString();
                }
                File dir = new File(root.trim());
                String canon;
                try {
                    canon = dir.getCanonicalPath();
                } catch (Exception e) {
                    canon = dir.getAbsolutePath();
                }
                o.put("path", canon);

                boolean underExternal = canon.startsWith("/storage/") || canon.startsWith("/sdcard/")
                        || canon.startsWith("/mnt/");
                if (!underExternal) {
                    o.put("ok", false);
                    o.put("reason", "protected");
                    return o.toString();
                }
                if (canon.contains("/Android/data/") || canon.contains("/Android/obb/")) {
                    o.put("ok", false);
                    o.put("reason", "protected");
                    return o.toString();
                }
                String name = dir.getName();
                String[] banned = {"Download", "Downloads", "DCIM", "Pictures", "Documents",
                        "Movies", "Music", "Android", "data", "obb", "0", ""};
                for (String b : banned) {
                    if (name.equalsIgnoreCase(b)) {
                        o.put("ok", false);
                        o.put("reason", "protected");
                        return o.toString();
                    }
                }
                // 至少要比卷根深两层，避免误删整卷
                String base = android.os.Environment.getExternalStorageDirectory().getCanonicalPath();
                if (!canon.equals(base) && canon.startsWith(base)) {
                    String rel = canon.substring(base.length());
                    if (rel.split("/").length < 3) {
                        o.put("ok", false);
                        o.put("reason", "protected");
                        return o.toString();
                    }
                }

                long[] stats = new long[2];
                rmrf(dir, stats);
                o.put("ok", true);
                o.put("files", stats[0]);
                o.put("bytes", stats[1]);
                o.put("exists", dir.exists());
            } catch (Throwable t) {
                try {
                    o.put("ok", false);
                    o.put("reason", String.valueOf(t.getMessage()));
                } catch (Exception ignored) {
                }
            }
            return o.toString();
        }

        /** 在缓存根目录放一个 .nomedia，避免封面图被相册收录 */
        @JavascriptInterface
        public boolean hideFromGallery(String root) {
            try {
                File dir = new File(root);
                if (!dir.isDirectory()) return false;
                File nm = new File(dir, ".nomedia");
                if (!nm.exists()) return nm.createNewFile();
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        /** 播放缓存占用（字节）与文件数 */
        @JavascriptInterface
        public String cacheInfo() {
            JSONObject o = new JSONObject();
            try {
                File dir = new File(android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOWNLOADS), ".bcm-cache");
                long total = 0;
                int count = 0;
                File[] fs = dir.listFiles();
                if (fs != null) {
                    for (File f : fs) {
                        if (f.isFile()) {
                            total += f.length();
                            count++;
                        }
                    }
                }
                o.put("bytes", total);
                o.put("count", count);
                o.put("path", dir.getAbsolutePath());
            } catch (Throwable t) {
                try {
                    o.put("bytes", 0);
                    o.put("count", 0);
                } catch (Exception ignored) {
                }
            }
            return o.toString();
        }

        /** 异步版清空播放缓存：文件多时同步删会把界面卡住 */
        @JavascriptInterface
        public String clearCacheJob() {
            return startJob("c", new Job() {
                @Override
                public String run() {
                    JSONObject o = new JSONObject();
                    try {
                        File dir = new File(android.os.Environment.getExternalStoragePublicDirectory(
                                android.os.Environment.DIRECTORY_DOWNLOADS), ".bcm-cache");
                        long[] st = new long[2];
                        if (dir.exists()) rmrf(dir, st);
                        o.put("ok", true);
                        o.put("files", st[0]);
                        o.put("bytes", st[1]);
                    } catch (Throwable t) {
                        try { o.put("ok", false); o.put("reason", String.valueOf(t)); }
                        catch (Exception ignored) { }
                    }
                    return o.toString();
                }
            });
        }

        @JavascriptInterface
        public boolean clearCache() {
            try {
                File dir = new File(android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOWNLOADS), ".bcm-cache");
                File[] fs = dir.listFiles();
                if (fs != null) for (File f : fs) f.delete();
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "1.0";
            }
        }
    }

    /** 递归删除；stats[0]=文件数, stats[1]=字节数 */
    private static void rmrf(File f, long[] stats) {
        if (f == null) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) rmrf(k, stats);
            }
        }
        long len = f.isFile() ? f.length() : 0;
        if (f.delete()) {
            stats[0]++;
            stats[1] += len;
        }
    }

    /** 所有外部存储卷根目录：/storage/emulated/0、SD 卡的 /storage/XXXX-XXXX */
    private List<File> externalVolumes() {
        List<File> vols = new ArrayList<File>();
        try {
            File[] dirs = getExternalFilesDirs(null);
            if (dirs != null) {
                for (File d : dirs) {
                    if (d == null) continue;
                    File p = d;
                    // .../Android/data/<pkg>/files 往上 4 层即为卷根
                    for (int i = 0; i < 4 && p != null; i++) p = p.getParentFile();
                    if (p == null || !p.isDirectory()) continue;
                    String path = p.getAbsolutePath();
                    boolean dup = false;
                    for (File v : vols) {
                        if (v.getAbsolutePath().equals(path)) { dup = true; break; }
                    }
                    if (!dup) vols.add(p);
                }
            }
        } catch (Exception ignored) {
        }
        if (vols.isEmpty()) vols.add(new File("/storage/emulated/0"));
        return vols;
    }

    /** 后台任务体 */
    private interface Job {
        String run() throws Exception;
    }

    /** 把重活丢到后台线程，返回 token；前端轮询 jobStatus */
    private String startJob(final String prefix, final Job job) {
        final String token = prefix + System.nanoTime();
        putJob(token, "running");
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    putJob(token, "ok:" + job.run());
                } catch (Throwable t) {
                    putJob(token, "err:" + String.valueOf(t.getMessage()));
                }
            }
        }, "bcm-job").start();
        return token;
    }

    /**
     * 任务结果表。只 put 不 remove 会一直累积响应字符串（AI 一次整理几百批），
     * 所以：终态被读走就删；再加容量上限和过期清理兜底（前端异常退出时不会泄漏）。
     */
    private void putJob(String token, String value) {
        if (jobs.size() > 256) {
            long now = System.currentTimeMillis();
            java.util.Iterator<Map.Entry<String, String>> it = jobs.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, String> e = it.next();
                Long at = jobAt.get(e.getKey());
                if (at == null || now - at > 10 * 60 * 1000L) {
                    jobAt.remove(e.getKey());
                    it.remove();
                }
            }
        }
        jobs.put(token, value);
        jobAt.put(token, System.currentTimeMillis());
    }

    /** 读状态；拿到终态就移除，避免结果长期驻留 */
    /**
     * 读任务状态。注意：这里【不删除】。
     * 之前读走即删，一旦这次调用因为 bridge 异常/并发轮询没送到 JS，
     * 结果就永久消失，前端只能干等到超时 —— 表现为「显示正在，没有结果」。
     * 现在结果留在表里，由前端拿到终态后调 clearJob 释放；
     * 另有容量上限 + 10 分钟过期兜底，不会无限增长。
     */
    private String takeJob(String token) {
        String v = jobs.get(token);
        return v == null ? "unknown" : v;
    }

    /** 前端确认收到终态后释放 */
    @JavascriptInterface
    public void clearJob(String token) {
        if (token != null) {
            jobs.remove(token);
            jobAt.remove(token);
        }
    }

    /**
     * 锁屏幕方向：横屏视频必须真的转成横屏，否则只是竖屏里一条小画面。
     * 传 'landscape' / 'portrait' / 'sensor_landscape' / 'unspecified'。
     */
    @JavascriptInterface
    public void setOrientation(final String mode) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    int o;
                    if ("landscape".equals(mode)) o = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
                    else if ("portrait".equals(mode)) o = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
                    else if ("sensor_landscape".equals(mode)) o = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
                    else o = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
                    setRequestedOrientation(o);
                } catch (Throwable ignored) { }
            }
        });
    }

    /** 当前是横屏还是竖屏（给前端判断要不要自动转屏） */
    @JavascriptInterface
    public String getOrientation() {
        try {
            int r = getResources().getConfiguration().orientation;
            return r == Configuration.ORIENTATION_LANDSCAPE ? "landscape" : "portrait";
        } catch (Throwable t) {
            return "portrait";
        }
    }

    /** 拉起 B 站 App 搜索；没装就退回网页搜索 */
    @JavascriptInterface
    public void openBiliSearch(final String kw) {
        final String q = kw == null ? "" : kw;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                String enc;
                try { enc = Uri.encode(q); } catch (Throwable t) { enc = q; }
                String[] schemes = {
                        "bilibili://search?keyword=" + enc,
                        "bilibili://search/" + enc
                };
                // 国内版 / 国际版
                String[] pkgs = { "tv.danmaku.bili", "com.bilibili.app.in" };
                for (String pkg : pkgs) {
                    for (String sch : schemes) {
                        try {
                            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(sch));
                            i.setPackage(pkg);
                            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(i);
                            return;
                        } catch (Throwable ignored) { }
                    }
                }
                // 没装 B 站：退回浏览器
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW,
                            Uri.parse("https://search.bilibili.com/all?keyword=" + enc));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                    Toast.makeText(MainActivity.this, "没装 B 站，已用浏览器打开", Toast.LENGTH_SHORT).show();
                } catch (Throwable ignored) { }
            }
        });
    }

    /** 用系统浏览器打开链接（B 站搜索等） */
    @JavascriptInterface
    public void openUrl(final String url) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Throwable ignored) { }
    }

    /** 播放器全屏：边到边 + 隐藏系统栏（新旧 API 双保险） */
    @JavascriptInterface
    public void setImmersive(final boolean on) {
        immersiveOn = on;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                applyImmersive(on);
            }
        });
    }

    private void applyImmersive(boolean on) {
        try {
            Window w = getWindow();
            View dv = w.getDecorView();

            if (Build.VERSION.SDK_INT >= 30) {
                // 关键：让内容铺到系统栏下面，否则状态栏那块永远是一条边
                w.setDecorFitsSystemWindows(!on);
                WindowInsetsController c = w.getInsetsController();
                if (c != null) {
                    if (on) {
                        c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                        c.setSystemBarsBehavior(
                                WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    } else {
                        c.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    }
                }
            }

            // 旧版本 / 兜底
            if (on) {
                w.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                if (Build.VERSION.SDK_INT >= 19) {
                    dv.setSystemUiVisibility(
                            View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                }
            } else {
                w.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                if (Build.VERSION.SDK_INT >= 19) {
                    dv.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            }

            if (web != null) {
                web.setFitsSystemWindows(false);
                ViewGroup.LayoutParams lp = web.getLayoutParams();
                if (lp != null) {
                    lp.width = ViewGroup.LayoutParams.MATCH_PARENT;
                    lp.height = ViewGroup.LayoutParams.MATCH_PARENT;
                    web.setLayoutParams(lp);
                    web.requestLayout();
                }
            }
        } catch (Throwable ignored) { }
    }

    /** 打开系统文件选择器挑一个 JSON 备份；结果用 takePendingJson 取 */
    @JavascriptInterface
    public boolean pickJson() {
        try {
            pendingImport = null;
            pendingImportAt = 0;
            Intent it = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            it.addCategory(Intent.CATEGORY_OPENABLE);
            it.setType("*/*");
            it.putExtra(Intent.EXTRA_MIME_TYPES,
                    new String[]{"application/json", "text/plain", "application/octet-stream"});
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        startActivityForResult(it, REQ_IMPORT_JSON);
                    } catch (Throwable t) {
                        pendingImport = "";
                        pendingImportAt = System.currentTimeMillis();
                    }
                }
            });
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 取选择结果：{"state":"waiting"} / {"state":"cancel"} / {"state":"ok","data":"..."}
     */
    @JavascriptInterface
    public String takePendingJson() {
        if (pendingImport == null) return "{\"state\":\"waiting\"}";
        if (System.currentTimeMillis() - pendingImportAt > 180000) {
            pendingImport = null;
            return "{\"state\":\"waiting\"}";
        }
        String v = pendingImport;
        pendingImport = null;
        if (v.length() == 0) return "{\"state\":\"cancel\"}";
        JSONObject o = new JSONObject();
        try {
            o.put("state", "ok");
            o.put("data", v);
        } catch (Exception e) {
            return "{\"state\":\"cancel\"}";
        }
        return o.toString();
    }

    /** 绑定前台服务，拿到实例才能推播放状态；同时把系统命令回流到 JS */
    private final ServiceConnection playbackConn = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            if (binder instanceof PlaybackService.PlaybackBinder) {
                playbackService = ((PlaybackService.PlaybackBinder) binder).get();
                PlaybackService.sink = new PlaybackService.CommandSink() {
                    @Override
                    public void onCommand(String cmd) {
                        runJs("window.__onMediaCommand && window.__onMediaCommand("
                                + JSONObject.quote(cmd) + ")");
                    }
                };
                playbackService.pushState();
                playbackService.refreshNotification();
            }
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            playbackService = null;
        }
    };

    /** 通知权限等到真的要放后台时再要，启动就弹容易被反感 */
    private void askNotifyOnce() {
        if (notifyAsked || Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                == PackageManager.PERMISSION_GRANTED) {
            notifyAsked = true;
            return;
        }
        notifyAsked = true;
        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1004);
    }

    private void runJs(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (web != null) web.evaluateJavascript(code, null);
            }
        });
    }
}
