package com.bilicache.manager;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Binder;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * 播放期间的前台服务。
 * 四件事：保活（前台通知 + PARTIAL_WAKE_LOCK）、音频焦点、媒体会话（耳机/蓝牙/锁屏）、通知栏控制。
 * 解码仍在 WebView 里，这里只做系统侧对接。
 * 用框架自带的 android.media.session.MediaSession（API 21+），不引入 AndroidX。
 */
public class PlaybackService extends Service {

    private static final String CHANNEL = "bcm-playback";
    private static final int NOTIFY_ID = 1001;

    static final String ACT_TOGGLE = "com.bilicache.manager.TOGGLE";
    static final String ACT_NEXT = "com.bilicache.manager.NEXT";
    static final String ACT_PREV = "com.bilicache.manager.PREV";
    static final String ACT_STOP = "com.bilicache.manager.STOP";

    /** Activity 侧设置，把系统事件转成 JS 调用 */
    interface CommandSink {
        void onCommand(String cmd);
    }

    static volatile CommandSink sink;
    static volatile String title = "缓存管家";
    static volatile String subtitle = "";
    static volatile boolean playing = false;
    static volatile long durationMs = 0;
    static volatile long positionMs = 0;
    static volatile Bitmap cover;

    private MediaSession session;
    private PowerManager.WakeLock lock;
    private AudioManager audio;
    private AudioFocusRequest focusReq;
    private boolean pausedByFocusLoss = false;
    private boolean ducked = false;
    private BroadcastReceiver cmdReceiver;

    private final AudioManager.OnAudioFocusChangeListener focusListener =
            new AudioManager.OnAudioFocusChangeListener() {
                @Override
                public void onAudioFocusChange(int change) {
                    if (change == AudioManager.AUDIOFOCUS_LOSS) {
                        // 别的 App 长期占用（另开视频/音乐）：必须真的暂停，
                        // 否则只剩"静音但仍在播"的假状态。
                        pausedByFocusLoss = false;
                        dispatch("pause");
                        stopSelf();
                    } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                        // 通知提示音这类"可以压低"的：只把音量压下来，不打断观看
                        ducked = true;
                        dispatch("duck");
                    } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                        // 来电 / 另一个 App 短暂独占：暂停，焦点回来再续
                        pausedByFocusLoss = true;
                        dispatch("pause");
                    } else if (change == AudioManager.AUDIOFOCUS_GAIN) {
                        if (ducked) {
                            ducked = false;
                            dispatch("unduck");
                        } else if (pausedByFocusLoss) {
                            pausedByFocusLoss = false;
                            dispatch("play");
                        }
                    }
                }
            };

    @Override
    public void onCreate() {
        super.onCreate();
        try {
            createChannel();
            setupSession();
            setupReceiver();
            acquireLock();
            requestFocus();
            startForeground(NOTIFY_ID, buildNotification());
        } catch (Throwable t) {
            stopSelf();     // 任何一步失败都不能让服务崩
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(
                CHANNEL, "后台播放", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        ch.setSound(null, null);
        ch.enableVibration(false);
        nm.createNotificationChannel(ch);
    }

    /** 让系统知道"这个 App 在播媒体"，耳机键 / 蓝牙 / 锁屏才会走这里 */
    private void setupSession() {
        session = new MediaSession(this, "bcm");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() { dispatch("play"); }

            @Override
            public void onPause() { dispatch("pause"); }

            @Override
            public void onSkipToNext() { dispatch("next"); }

            @Override
            public void onSkipToPrevious() { dispatch("prev"); }

            @Override
            public void onStop() { dispatch("close"); stopSelf(); }

            @Override
            public void onSeekTo(long pos) { dispatch("seek:" + pos); }
        });
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setActive(true);
        pushState();
    }

    private void setupReceiver() {
        cmdReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                String a = i == null ? null : i.getAction();
                if (ACT_TOGGLE.equals(a)) {
                    dispatch(playing ? "pause" : "play");
                } else if (ACT_NEXT.equals(a)) {
                    dispatch("next");
                } else if (ACT_PREV.equals(a)) {
                    dispatch("prev");
                } else if (ACT_STOP.equals(a)) {
                    dispatch("close");
                    stopSelf();
                }
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(ACT_TOGGLE);
        f.addAction(ACT_NEXT);
        f.addAction(ACT_PREV);
        f.addAction(ACT_STOP);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(cmdReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(cmdReceiver, f);
        }
    }

    private void acquireLock() {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        // PARTIAL：CPU 保持运行、屏幕可灭 —— 熄屏听音频必需
        lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bcm:playback");
        lock.setReferenceCounted(false);
        lock.acquire(4 * 60 * 60 * 1000L);   // 上限 4 小时，防异常泄漏
    }

    private void requestFocus() {
        audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();
            focusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(focusListener)
                    .build();
        }
        ensureFocus();
    }

    /**
     * 确保持有音频焦点。
     * 换集、手动恢复播放、上一次被别的 App 抢走之后再播，都需要重新申请，
     * 否则我们不在焦点栈里，系统就不会再通知我们，只能被动被静音。
     */
    void ensureFocus() {
        if (audio == null) return;
        int r;
        try {
            if (Build.VERSION.SDK_INT >= 26 && focusReq != null) {
                r = audio.requestAudioFocus(focusReq);
            } else {
                r = audio.requestAudioFocus(focusListener,
                        AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
            }
        } catch (Throwable t) {
            return;
        }
        if (r == AudioManager.AUDIOFOCUS_REQUEST_FAILED) {
            // 别的 App 正独占着声音：不要硬播成"无声"，直接暂停
            pausedByFocusLoss = false;
            dispatch("pause");
        }
    }

    private void dispatch(String cmd) {
        CommandSink s = sink;
        if (s == null) return;
        try {
            s.onCommand(cmd);
        } catch (Throwable ignored) {
        }
    }

    private PendingIntent action(String act) {
        Intent i = new Intent(act).setPackage(getPackageName());
        int flags = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;
        return PendingIntent.getBroadcast(this, act.hashCode(), i, flags);
    }

    private Notification buildNotification() {
        PendingIntent open = PendingIntent.getActivity(
                this, 0, new Intent(this, MainActivity.class),
                Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);

        b.setContentTitle(title)
                .setContentText(subtitle.length() > 0 ? subtitle : "正在后台播放")
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentIntent(open)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC);

        if (cover != null) b.setLargeIcon(cover);

        b.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_previous, "上一首", action(ACT_PREV)).build());
        b.addAction(new Notification.Action.Builder(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放", action(ACT_TOGGLE)).build());
        b.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_next, "下一首", action(ACT_NEXT)).build());

        if (session != null) {
            Notification.MediaStyle style = new Notification.MediaStyle()
                    .setMediaSession(session.getSessionToken());
            style.setShowActionsInCompactView(0, 1, 2);
            b.setStyle(style);
        }
        return b.build();
    }

    /** 元数据 + 播放状态推给系统 */
    void pushState() {
        if (session == null) return;
        try {
            MediaMetadata.Builder md = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle);
            if (durationMs > 0) {
                md.putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
            }
            if (cover != null) {
                md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover);
            }
            session.setMetadata(md.build());

            int state = playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
            session.setPlaybackState(new PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_PLAY
                            | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_PLAY_PAUSE
                            | PlaybackState.ACTION_SKIP_TO_NEXT
                            | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                            | PlaybackState.ACTION_SEEK_TO
                            | PlaybackState.ACTION_STOP)
                    .setState(state, positionMs, playing ? 1f : 0f)
                    .build());
        } catch (Throwable ignored) {
        }
    }

    void refreshNotification() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.notify(NOTIFY_ID, buildNotification());
        } catch (Throwable ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        pushState();
        refreshNotification();
        // 只在 App 主动启动时运行：进程被杀后由系统拉起会得到一个没有
        // JS 桥（sink 为空）的空服务，通知栏挂着却控制不了任何东西。
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            if (cmdReceiver != null) unregisterReceiver(cmdReceiver);
        } catch (Throwable ignored) {
        }
        try {
            if (session != null) {
                session.setActive(false);
                session.release();
            }
        } catch (Throwable ignored) {
        }
        try {
            if (audio != null) {
                if (Build.VERSION.SDK_INT >= 26 && focusReq != null) {
                    audio.abandonAudioFocusRequest(focusReq);
                } else {
                    audio.abandonAudioFocus(focusListener);
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            if (lock != null && lock.isHeld()) lock.release();
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return new PlaybackBinder(this);
    }

    /** 本地 Binder：Activity 拿到服务实例才能推状态、刷通知 */
    static class PlaybackBinder extends Binder {
        private final PlaybackService svc;

        PlaybackBinder(PlaybackService svc) {
            this.svc = svc;
        }

        PlaybackService get() {
            return svc;
        }
    }
}
