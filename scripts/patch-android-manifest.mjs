import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const ALLOWED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.WAKE_LOCK',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.VIBRATE',
  'android.permission.RECORD_AUDIO'
];

export const FORBIDDEN_PERMISSIONS = [
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.USE_EXACT_ALARM'
];

/**
 * Transforma o AndroidManifest.xml de forma idempotente:
 * 1) Remove explicitamente permissões proibidas mesmo em pastas android/ reaproveitadas
 * 2) Adiciona permissões permitidas que faltem
 * 3) Define android:allowBackup="false" (decisão consciente de privacidade para dados de saúde/alarmes locais)
 * 4) Registra NutriGpsForegroundService, NutriAlarmReceiver, NutriBootReceiver e deep link OAuth com.nutritrack.pro://auth-callback
 */
export function patchManifestXmlContent(rawXml) {
  let xml = String(rawXml || '');

  // 1) Remove permissões proibidas existentes (suporta self-closing e tags fechadas)
  for (const forbidden of FORBIDDEN_PERMISSIONS) {
    const escaped = forbidden.replace(/\./g, '\\.');
    const re = new RegExp(`\\s*<uses-permission[^>]*android:name="${escaped}"[^>]*(?:\\/>|>\\s*<\\/uses-permission>)`, 'g');
    xml = xml.replace(re, '');
  }

  // 2) Adiciona permissões permitidas que faltem
  for (const perm of ALLOWED_PERMISSIONS) {
    if (!xml.includes(`"${perm}"`)) {
      xml = xml.replace(
        '<application',
        `    <uses-permission android:name="${perm}" />\n    <application`
      );
    }
  }

  // 3) Decisão consciente de privacidade (Item 5 v131): desativa Auto Backup / ADB Backup do sistema Android
  // para impedir cópia automática não solicitada de dados de saúde (WebView localStorage + SharedPreferences de alarmes).
  if (/android:allowBackup\s*=\s*"[^"]*"/.test(xml)) {
    xml = xml.replace(/android:allowBackup\s*=\s*"[^"]*"/g, 'android:allowBackup="false"');
  } else {
    xml = xml.replace('<application', '<application\n        android:allowBackup="false"');
  }

  if (!xml.includes('android.hardware.location.gps')) {
    xml = xml.replace(
      '<application',
      `    <uses-feature android:name="android.hardware.location.gps" android:required="false" />\n    <application`
    );
  }

  if (!xml.includes('android.speech.RecognitionService')) {
    if (xml.includes('</queries>')) {
      xml = xml.replace(
        '</queries>',
        `        <intent>\n            <action android:name="android.speech.RecognitionService" />\n        </intent>\n    </queries>`
      );
    } else {
      xml = xml.replace(
        '<application',
        `    <queries>\n        <intent>\n            <action android:name="android.speech.RecognitionService" />\n        </intent>\n    </queries>\n    <application`
      );
    }
  }

  if (!xml.includes('NutriGpsForegroundService')) {
    xml = xml.replace(
      '</application>',
      `        <service\n            android:name=".NutriGpsForegroundService"\n            android:enabled="true"\n            android:exported="false"\n            android:foregroundServiceType="location" />\n    </application>`
    );
  }

  if (!xml.includes('NutriAlarmReceiver')) {
    xml = xml.replace(
      '</application>',
      `        <receiver\n            android:name=".NutriAlarmReceiver"\n            android:enabled="true"\n            android:exported="false" />\n        <receiver\n            android:name=".NutriBootReceiver"\n            android:enabled="true"\n            android:exported="true">\n            <intent-filter>\n                <action android:name="android.intent.action.BOOT_COMPLETED" />\n                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />\n            </intent-filter>\n        </receiver>\n    </application>`
    );
  }

  if (!xml.includes('android:scheme="com.nutritrack.pro"')) {
    const deepLinkFilter = `            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.nutritrack.pro" android:host="auth-callback" />
            </intent-filter>
        </activity>`;
    xml = xml.replace('</activity>', deepLinkFilter);
  }

  if (/android:windowSoftInputMode\s*=\s*"[^"]*"/.test(xml)) {
    xml = xml.replace(/android:windowSoftInputMode\s*=\s*"[^"]*"/g, 'android:windowSoftInputMode="adjustResize"');
  } else if (xml.includes('<activity')) {
    xml = xml.replace('<activity', '<activity\n            android:windowSoftInputMode="adjustResize"');
  }

  return xml;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
const androidMain = path.join(process.cwd(), 'android', 'app', 'src', 'main');
const manifestPath = path.join(androidMain, 'AndroidManifest.xml');
const javaPkgDir = path.join(androidMain, 'java', 'com', 'nutritrack', 'pro');

if (!fs.existsSync(manifestPath)) {
  throw new Error('AndroidManifest.xml não encontrado em ' + manifestPath);
}

const xml = patchManifestXmlContent(fs.readFileSync(manifestPath, 'utf8'));
fs.writeFileSync(manifestPath, xml, 'utf8');
console.log('AndroidManifest.xml atualizado com allowBackup=false, remoção de permissões legadas + NutriGpsForegroundService + NutriAlarmReceiver + NutriBootReceiver.');

// 2) Criar NutriGpsForegroundService.java (roda em 2º plano com tela bloqueada + PARTIAL_WAKE_LOCK + buffer nativo)
fs.mkdirSync(javaPkgDir, { recursive: true });

const serviceJava = `package com.nutritrack.pro;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class NutriGpsForegroundService extends Service {
    public static final String CHANNEL_ID = "nutritrack_gps_channel";
    public static final int NOTIF_ID = 4102;
    public static final String ACTION_START = "com.nutritrack.pro.GPS_START";
    public static final String ACTION_STOP = "com.nutritrack.pro.GPS_STOP";

    public static class TrackPoint {
        public final double lat;
        public final double lng;
        public final double alt;
        public final boolean hasAlt;
        public final float accuracy;
        public final long timeMs;

        public TrackPoint(double lat, double lng, double alt, boolean hasAlt, float accuracy, long timeMs) {
            this.lat = lat;
            this.lng = lng;
            this.alt = alt;
            this.hasAlt = hasAlt;
            this.accuracy = accuracy;
            this.timeMs = timeMs;
        }
    }

    public interface PointCallback {
        void onPoint(TrackPoint pt);
    }

    private static final Object LOCK = new Object();
    private static final List<TrackPoint> BUFFER = new ArrayList<>();
    private static volatile boolean running = false;
    private static volatile double totalMeters = 0.0;
    private static volatile PointCallback activeCallback = null;

    private LocationManager locationManager;
    private LocationListener locationListener;
    private PowerManager.WakeLock wakeLock;
    private Location lastAccepted = null;

    public static boolean isRunning() {
        return running;
    }

    public static void setCallback(PointCallback cb) {
        activeCallback = cb;
    }

    public static void clearBuffer() {
        synchronized (LOCK) {
            BUFFER.clear();
            totalMeters = 0.0;
        }
    }

    public static List<TrackPoint> getPointsSince(long sinceMs) {
        List<TrackPoint> out = new ArrayList<>();
        synchronized (LOCK) {
            for (TrackPoint p : BUFFER) {
                if (p.timeMs > sinceMs) {
                    out.add(p);
                }
            }
        }
        return out;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopTrackingInternal();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (intent != null && intent.getBooleanExtra("reset", false)) {
            clearBuffer();
            lastAccepted = null;
        }

        Notification notif = buildNotification("Buscando sinal GPS...");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_ID, notif);
        }

        startTrackingInternal();
        return START_STICKY;
    }

    private void startTrackingInternal() {
        if (running) return;
        running = true;

        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NutriTrack::GpsWakeLock");
                wakeLock.acquire(4 * 60 * 60 * 1000L); // até 4h
            }
        } catch (Exception ignored) {}

        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (locationManager == null) return;

        locationListener = new LocationListener() {
            @Override
            public void onLocationChanged(Location loc) {
                if (loc == null) return;
                handleLocation(loc);
            }
            @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
            @Override public void onProviderEnabled(String provider) {}
            @Override public void onProviderDisabled(String provider) {}
        };

        try {
            if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 2.0f, locationListener);
            }
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000L, 10.0f, locationListener);
            }
        } catch (SecurityException ignored) {}
    }

    private void handleLocation(Location loc) {
        float acc = loc.hasAccuracy() ? loc.getAccuracy() : 20f;
        if (lastAccepted != null && acc > 80f) return;

        long now = System.currentTimeMillis();
        if (lastAccepted != null) {
            float dist = lastAccepted.distanceTo(loc);
            double dtSec = Math.max(0.5, (now - lastAccepted.getTime()) / 1000.0);
            double speedKmh = (dist / dtSec) * 3.6;
            double minMove = Math.max(3.5, Math.min(12.0, acc * 0.35));
            if (dist < minMove || speedKmh > 85.0) return;
            totalMeters += dist;
        }

        lastAccepted = loc;
        TrackPoint pt = new TrackPoint(
            loc.getLatitude(),
            loc.getLongitude(),
            loc.hasAltitude() ? loc.getAltitude() : 0.0,
            loc.hasAltitude(),
            acc,
            now
        );

        synchronized (LOCK) {
            BUFFER.add(pt);
        }

        double km = totalMeters / 1000.0;
        String text = String.format(Locale.forLanguageTag("pt-BR"), "Distância: %.2f km · GPS ativo em 2º plano", km);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIF_ID, buildNotification(text));
        }

        PointCallback cb = activeCallback;
        if (cb != null) {
            cb.onPoint(pt);
        }
    }

    private void stopTrackingInternal() {
        running = false;
        if (locationManager != null && locationListener != null) {
            try { locationManager.removeUpdates(locationListener); } catch (Exception ignored) {}
        }
        if (wakeLock != null && wakeLock.isHeld()) {
            try { wakeLock.release(); } catch (Exception ignored) {}
        }
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        stopTrackingInternal();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "Rastreamento de Corrida (GPS)",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Mantém o GPS preciso mesmo com a tela bloqueada durante a corrida.");
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification(String text) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("NutriTrack Pro · Corrida em andamento")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
            .setContentIntent(pi)
            .build();
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriGpsForegroundService.java'), serviceJava, 'utf8');
console.log('NutriGpsForegroundService.java criado.');

// 3) Criar NutriBgGpsPlugin.java (ponte Capacitor JS <-> Foreground Service Java)
const pluginJava = `package com.nutritrack.pro;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "NutriBgGps")
public class NutriBgGpsPlugin extends Plugin {

    @Override
    public void load() {
        super.load();
        NutriGpsForegroundService.setCallback(pt -> {
            JSObject data = pointToJs(pt);
            notifyListeners("gpsPoint", data);
        });
    }

    private JSObject pointToJs(NutriGpsForegroundService.TrackPoint pt) {
        JSObject obj = new JSObject();
        obj.put("latitude", pt.lat);
        obj.put("longitude", pt.lng);
        if (pt.hasAlt) obj.put("altitude", pt.alt);
        obj.put("accuracy", pt.accuracy);
        obj.put("timeMs", pt.timeMs);
        return obj;
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        Context ctx = getContext();
        boolean reset = call.getBoolean("reset", true);

        // Solicita permissões necessárias se ainda não concedidas
        List<String> needed = new ArrayList<>();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasFine) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION);
            needed.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!needed.isEmpty() && getActivity() != null) {
            ActivityCompat.requestPermissions(getActivity(), needed.toArray(new String[0]), 9012);
            if (!hasFine) {
                call.reject("Conceda a permissão de Localização e toque em Iniciar novamente.");
                return;
            }
        }

        // Solicita isenção de otimização de bateria se ainda não liberada (evita corte no bolso)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(ctx.getPackageName())) {
                try {
                    Intent batIntent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    batIntent.setData(Uri.parse("package:" + ctx.getPackageName()));
                    batIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(batIntent);
                } catch (Exception ignored) {}
            }
        }

        Intent svc = new Intent(ctx, NutriGpsForegroundService.class);
        svc.setAction(NutriGpsForegroundService.ACTION_START);
        svc.putExtra("reset", reset);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(svc);
        } else {
            ctx.startService(svc);
        }

        JSObject res = new JSObject();
        res.put("started", true);
        call.resolve(res);
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        Context ctx = getContext();
        Intent svc = new Intent(ctx, NutriGpsForegroundService.class);
        svc.setAction(NutriGpsForegroundService.ACTION_STOP);
        try {
            ctx.startService(svc);
        } catch (Exception ignored) {
            ctx.stopService(new Intent(ctx, NutriGpsForegroundService.class));
        }
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    @PluginMethod
    public void getBufferedPoints(PluginCall call) {
        long sinceMs = call.getLong("sinceMs", 0L);
        List<NutriGpsForegroundService.TrackPoint> pts = NutriGpsForegroundService.getPointsSince(sinceMs);
        JSArray arr = new JSArray();
        for (NutriGpsForegroundService.TrackPoint p : pts) {
            arr.put(pointToJs(p));
        }
        JSObject res = new JSObject();
        res.put("running", NutriGpsForegroundService.isRunning());
        res.put("points", arr);
        call.resolve(res);
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriBgGpsPlugin.java'), pluginJava, 'utf8');
console.log('NutriBgGpsPlugin.java criado.');

// 3B) Criar NutriAlarmReceiver.java (dispara notificação nativa de alta prioridade mesmo com o app fechado)
const alarmReceiverJava = `package com.nutritrack.pro;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;

public class NutriAlarmReceiver extends BroadcastReceiver {
    public static final String CH_MEDS = "nutritrack_meds_alerts";
    public static final String CH_WATER = "nutritrack_water_alerts";
    public static final String CH_WORKOUT = "nutritrack_workout_alerts";

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        AudioAttributes audioAttr = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        createChannel(nm, CH_MEDS, "Alertas de Medicação", "Lembretes no horário das suas medicações e repetições até confirmar.", audioAttr);
        createChannel(nm, CH_WATER, "Lembretes de Água", "Avisos periódicos para manter sua hidratação em dia.", audioAttr);
        createChannel(nm, CH_WORKOUT, "Alertas de Treino", "Fim do tempo de descanso entre séries e avisos de treino.", audioAttr);
    }

    private static void createChannel(NotificationManager nm, String id, String name, String desc, AudioAttributes audioAttr) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription(desc);
        ch.enableLights(true);
        ch.setLightColor(Color.parseColor("#A3E635"));
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 260, 120, 260});
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), audioAttr);
        nm.createNotificationChannel(ch);
    }

    public static String resolveChannelId(String channelType) {
        if ("water".equals(channelType)) return CH_WATER;
        if ("workout".equals(channelType)) return CH_WORKOUT;
        return CH_MEDS;
    }

    public static void showNotificationNow(Context ctx, int id, String title, String body, String channelType, String openView) {
        ensureChannels(ctx);
        String chId = resolveChannelId(channelType);

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (openView != null && !openView.isEmpty()) {
            openIntent.putExtra("nutriOpenView", openView);
        }
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(ctx, id, openIntent, piFlags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, chId)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setColor(Color.parseColor("#A3E635"))
            .setContentTitle(title != null && !title.isEmpty() ? title : "NutriTrack Pro")
            .setContentText(body != null ? body : "")
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null ? body : ""))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(pi);

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(id, builder.build());
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        int id = intent.getIntExtra("id", (int) (System.currentTimeMillis() & 0x7fffffff));
        String key = intent.getStringExtra("key");
        String title = intent.getStringExtra("title");
        String body = intent.getStringExtra("body");
        String channel = intent.getStringExtra("channel");
        String view = intent.getStringExtra("view");

        if ("water".equals(channel) && NutriNotifyPlugin.isWaterGoalMetToday(context)) {
            if (key != null && !key.isEmpty()) {
                NutriNotifyPlugin.removeSavedAlarmKey(context, key);
            }
            return;
        }

        showNotificationNow(context, id, title, body, channel, view);

        if (key != null && !key.isEmpty()) {
            NutriNotifyPlugin.removeSavedAlarmKey(context, key);
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriAlarmReceiver.java'), alarmReceiverJava, 'utf8');
console.log('NutriAlarmReceiver.java criado.');

// 3C) Criar NutriBootReceiver.java (reagenda todos os alarmes futuros após reiniciar o celular)
const bootReceiverJava = `package com.nutritrack.pro;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class NutriBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            NutriNotifyPlugin.rescheduleAllSavedAlarms(context);
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriBootReceiver.java'), bootReceiverJava, 'utf8');
console.log('NutriBootReceiver.java criado.');

// 3D) Criar NutriNotifyPlugin.java (ponte Capacitor JS <-> AlarmManager nativo Android)
const notifyPluginJava = `package com.nutritrack.pro;

import android.Manifest;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import android.service.notification.StatusBarNotification;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

@CapacitorPlugin(name = "NutriNotify")
public class NutriNotifyPlugin extends Plugin {
    private static final String PREFS_NAME = "nutritrack_native_alarms_v1";
    private static final String KEY_ALARMS_JSON = "alarms_json";
    private static final String KEY_WATER_GOAL_MET_DATE = "water_goal_met_date";

    public static String getTodayIsoLocal() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    public static String formatIsoLocal(long ms) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(ms));
    }

    public static void setWaterGoalMetDate(Context ctx, String isoDate) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_WATER_GOAL_MET_DATE, isoDate != null ? isoDate : "").apply();
    }

    public static boolean isWaterGoalMetToday(Context ctx) {
        if (ctx == null) return false;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String metDate = prefs.getString(KEY_WATER_GOAL_MET_DATE, "");
        return !metDate.isEmpty() && metDate.equals(getTodayIsoLocal());
    }

    public static void cancelDeliveredWaterNotifications(Context ctx) {
        if (ctx == null) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                StatusBarNotification[] active = nm.getActiveNotifications();
                if (active != null) {
                    for (StatusBarNotification sbn : active) {
                        if (sbn != null && sbn.getNotification() != null &&
                            NutriAlarmReceiver.CH_WATER.equals(sbn.getNotification().getChannelId())) {
                            nm.cancel(sbn.getTag(), sbn.getId());
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void load() {
        super.load();
        NutriAlarmReceiver.ensureChannels(getContext());
    }

    private static PendingIntent buildAlarmPendingIntent(Context ctx, int id, String key, String title, String body, String channel, String view) {
        Intent intent = new Intent(ctx, NutriAlarmReceiver.class);
        intent.setAction("com.nutritrack.pro.ALARM_" + id);
        intent.putExtra("id", id);
        intent.putExtra("key", key);
        intent.putExtra("title", title);
        intent.putExtra("body", body);
        intent.putExtra("channel", channel);
        intent.putExtra("view", view);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getBroadcast(ctx, id, intent, flags);
    }

    public static void scheduleSingleAlarm(Context ctx, int id, String key, long triggerAtMs, String title, String body, String channel, String view) {
        if (triggerAtMs <= System.currentTimeMillis() + 500L) return;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = buildAlarmPendingIntent(ctx, id, key, title, body, channel, view);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.canScheduleExactAlarms()) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            }
        } catch (SecurityException se) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                }
            } catch (Exception ignored) {}
        } catch (Exception ignored) {}
    }

    private static void cancelSingleAlarm(Context ctx, int id) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent intent = new Intent(ctx, NutriAlarmReceiver.class);
        intent.setAction("com.nutritrack.pro.ALARM_" + id);
        int flags = PendingIntent.FLAG_NO_CREATE | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, id, intent, flags);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    private static List<JSONObject> loadSavedAlarms(Context ctx) {
        List<JSONObject> list = new ArrayList<>();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_ALARMS_JSON, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj != null) list.add(obj);
            }
        } catch (Exception ignored) {}
        return list;
    }

    private static void saveAlarms(Context ctx, List<JSONObject> list) {
        JSONArray arr = new JSONArray();
        for (JSONObject obj : list) arr.put(obj);
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_ALARMS_JSON, arr.toString()).apply();
    }

    public static synchronized void removeSavedAlarmKey(Context ctx, String key) {
        List<JSONObject> saved = loadSavedAlarms(ctx);
        List<JSONObject> kept = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (JSONObject obj : saved) {
            String k = obj.optString("key", "");
            long trig = obj.optLong("triggerAtMs", 0L);
            if (!k.equals(key) && trig > now) {
                kept.add(obj);
            }
        }
        saveAlarms(ctx, kept);
    }

    public static synchronized void rescheduleAllSavedAlarms(Context ctx) {
        NutriAlarmReceiver.ensureChannels(ctx);
        List<JSONObject> saved = loadSavedAlarms(ctx);
        List<JSONObject> kept = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (JSONObject obj : saved) {
            long trig = obj.optLong("triggerAtMs", 0L);
            if (trig <= now + 500L) continue;
            int id = obj.optInt("id", 0);
            String key = obj.optString("key", "");
            String title = obj.optString("title", "NutriTrack Pro");
            String body = obj.optString("body", "");
            String channel = obj.optString("channel", "medications");
            String view = obj.optString("view", "dashboard");
            scheduleSingleAlarm(ctx, id, key, trig, title, body, channel, view);
            kept.add(obj);
        }
        saveAlarms(ctx, kept);
    }

    private boolean isNotificationGranted(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            return nm.areNotificationsEnabled();
        }
        return true;
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        Context ctx = getContext();
        boolean granted = isNotificationGranted(ctx);
        boolean canExact = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            canExact = am != null && am.canScheduleExactAlarms();
        }
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("canExact", canExact);
        call.resolve(res);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        Context ctx = getContext();
        NutriAlarmReceiver.ensureChannels(ctx);
        boolean granted = isNotificationGranted(ctx);
        boolean requested = false;
        if (!granted && Build.VERSION.SDK_INT >= 33 && getActivity() != null) {
            ActivityCompat.requestPermissions(getActivity(), new String[]{Manifest.permission.POST_NOTIFICATIONS}, 9044);
            requested = true;
        }
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("requested", requested);
        call.resolve(res);
    }

    @PluginMethod
    public void showNow(PluginCall call) {
        Context ctx = getContext();
        int id = call.getInt("id", (int) (System.currentTimeMillis() & 0x7fffffff));
        String title = call.getString("title", "NutriTrack Pro");
        String body = call.getString("body", "");
        String channel = call.getString("channel", "medications");
        String view = call.getString("view", "dashboard");
        if ("water".equals(channel) && isWaterGoalMetToday(ctx)) {
            cancelDeliveredWaterNotifications(ctx);
            JSObject res = new JSObject();
            res.put("shown", false);
            res.put("skipped", "goal_met");
            call.resolve(res);
            return;
        }
        NutriAlarmReceiver.showNotificationNow(ctx, id, title, body, channel, view);
        JSObject res = new JSObject();
        res.put("shown", true);
        call.resolve(res);
    }

    @PluginMethod
    public synchronized void syncAlarms(PluginCall call) {
        Context ctx = getContext();
        NutriAlarmReceiver.ensureChannels(ctx);
        String prefix = call.getString("prefix", "");
        JSArray incoming = call.getArray("alarms");
        boolean isWaterSync = "water_".equals(prefix);
        String todayIso = getTodayIsoLocal();
        if (isWaterSync && call.getData().has("waterGoalMetDate")) {
            String metDate = call.getString("waterGoalMetDate", "");
            setWaterGoalMetDate(ctx, metDate);
        }
        boolean skipTodayWater = isWaterSync && isWaterGoalMetToday(ctx);
        if (skipTodayWater) {
            cancelDeliveredWaterNotifications(ctx);
        }

        List<JSONObject> existing = loadSavedAlarms(ctx);
        List<JSONObject> kept = new ArrayList<>();
        long now = System.currentTimeMillis();

        for (JSONObject obj : existing) {
            String k = obj.optString("key", "");
            int id = obj.optInt("id", 0);
            boolean matchesPrefix = prefix == null || prefix.isEmpty() || k.startsWith(prefix);
            if (matchesPrefix) {
                cancelSingleAlarm(ctx, id);
            } else if (obj.optLong("triggerAtMs", 0L) > now + 500L) {
                kept.add(obj);
            }
        }

        int scheduledCount = 0;
        if (incoming != null) {
            for (int i = 0; i < incoming.length(); i++) {
                JSONObject item = incoming.optJSONObject(i);
                if (item == null) continue;
                long trig = item.optLong("triggerAtMs", 0L);
                if (trig <= now + 500L) continue;
                int id = item.optInt("id", 0);
                String key = item.optString("key", prefix + "_" + id);
                String title = item.optString("title", "NutriTrack Pro");
                String body = item.optString("body", "");
                String channel = item.optString("channel", "medications");
                String view = item.optString("view", "dashboard");

                if (skipTodayWater && ("water".equals(channel) || key.startsWith("water_" + todayIso + "_") || todayIso.equals(formatIsoLocal(trig)))) {
                    continue;
                }

                scheduleSingleAlarm(ctx, id, key, trig, title, body, channel, view);
                kept.add(item);
                scheduledCount++;
            }
        }

        saveAlarms(ctx, kept);

        JSObject res = new JSObject();
        res.put("scheduled", scheduledCount);
        call.resolve(res);
    }

    @PluginMethod
    public synchronized void cancelByPrefix(PluginCall call) {
        Context ctx = getContext();
        String prefix = call.getString("prefix", "");
        if ("water_".equals(prefix)) {
            cancelDeliveredWaterNotifications(ctx);
        }
        List<JSONObject> existing = loadSavedAlarms(ctx);
        List<JSONObject> kept = new ArrayList<>();
        int cancelled = 0;
        for (JSONObject obj : existing) {
            String k = obj.optString("key", "");
            int id = obj.optInt("id", 0);
            if (prefix == null || prefix.isEmpty() || k.startsWith(prefix)) {
                cancelSingleAlarm(ctx, id);
                cancelled++;
            } else {
                kept.add(obj);
            }
        }
        saveAlarms(ctx, kept);
        JSObject res = new JSObject();
        res.put("cancelled", cancelled);
        call.resolve(res);
    }

    @PluginMethod
    public synchronized void clearAll(PluginCall call) {
        Context ctx = getContext();
        List<JSONObject> existing = loadSavedAlarms(ctx);
        int cancelled = 0;
        for (JSONObject obj : existing) {
            int id = obj.optInt("id", 0);
            cancelSingleAlarm(ctx, id);
            cancelled++;
        }
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().clear().apply();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancelAll();
        }
        JSObject res = new JSObject();
        res.put("cleared", true);
        res.put("cancelled", cancelled);
        call.resolve(res);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        Context ctx = getContext();
        boolean opened = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            } catch (Exception ignored) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                    opened = true;
                } catch (Exception ignored2) {}
            }
        }
        JSObject res = new JSObject();
        res.put("opened", opened);
        call.resolve(res);
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriNotifyPlugin.java'), notifyPluginJava, 'utf8');
console.log('NutriNotifyPlugin.java criado.');

// 3E) Criar NutriSharePlugin.java (compartilha PNG transparente no Instagram/WhatsApp e salva na Galeria Android)
const sharePluginJava = `package com.nutritrack.pro;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

@CapacitorPlugin(name = "NutriShare")
public class NutriSharePlugin extends Plugin {

    @PluginMethod
    public void shareImage(PluginCall call) {
        String base64 = call.getString("base64", "");
        String filename = call.getString("filename", "nutritrack-sticker.png");
        String text = call.getString("text", "NutriTrack Pro");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Imagem vazia.");
            return;
        }
        try {
            Context ctx = getContext();
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            File dir = new File(ctx.getCacheDir(), "shared_stickers");
            if (!dir.exists()) dir.mkdirs();
            File outFile = new File(dir, filename.replaceAll("[^a-zA-Z0-9._-]", "_"));
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(bytes);
                fos.flush();
            }
            Uri contentUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", outFile);
            Intent sendIntent = new Intent(Intent.ACTION_SEND);
            sendIntent.setType("image/png");
            sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
            sendIntent.putExtra(Intent.EXTRA_TEXT, text);
            sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(sendIntent, "Compartilhar Sticker NutriTrack Pro");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);

            JSObject res = new JSObject();
            res.put("shared", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Falha ao compartilhar imagem: " + e.getMessage());
        }
    }

    @PluginMethod
    public void saveImageToGallery(PluginCall call) {
        String base64 = call.getString("base64", "");
        String filename = call.getString("filename", "nutritrack-sticker.png");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Imagem vazia.");
            return;
        }
        try {
            Context ctx = getContext();
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            String safeName = filename.replaceAll("[^a-zA-Z0-9._-]", "_");

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = ctx.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/NutriTrack");
                Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("Não foi possível criar arquivo na galeria.");
                try (OutputStream os = resolver.openOutputStream(uri)) {
                    if (os != null) {
                        os.write(bytes);
                        os.flush();
                    }
                }
            } else {
                File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_PICTURES), "NutriTrack");
                if (!dir.exists()) dir.mkdirs();
                File outFile = new File(dir, safeName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
            }

            JSObject res = new JSObject();
            res.put("saved", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Falha ao salvar na galeria: " + e.getMessage());
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriSharePlugin.java'), sharePluginJava, 'utf8');
console.log('NutriSharePlugin.java criado.');

// 3F) Criar NutriAuthBrowserPlugin.java (abre Chrome Custom Tabs / navegador do sistema para OAuth Google seguro no Android)
const authBrowserPluginJava = `package com.nutritrack.pro;

import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NutriAuthBrowser")
public class NutriAuthBrowserPlugin extends Plugin {
    private static volatile String pendingCallbackUrl = null;

    public static synchronized void setPendingCallbackUrl(String url) {
        pendingCallbackUrl = url;
    }

    @PluginMethod
    public synchronized void consumePendingCallback(PluginCall call) {
        String url = pendingCallbackUrl;
        pendingCallbackUrl = null;
        JSObject res = new JSObject();
        res.put("url", url != null ? url : "");
        call.resolve(res);
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("URL de autenticação vazia.");
            return;
        }
        try {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            if (scheme == null || !scheme.equalsIgnoreCase("https")) {
                call.reject("Apenas URLs HTTPS são permitidas para autenticação.");
                return;
            }
            Context ctx = getActivity() != null ? getActivity() : getContext();
            CustomTabColorSchemeParams darkParams = new CustomTabColorSchemeParams.Builder()
                .setToolbarColor(Color.parseColor("#0B0E14"))
                .build();
            CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                .setDefaultColorSchemeParams(darkParams)
                .setShowTitle(true)
                .build();
            if (getActivity() == null) {
                customTabsIntent.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
            customTabsIntent.launchUrl(ctx, uri);
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                JSObject res = new JSObject();
                res.put("opened", true);
                res.put("fallback", true);
                call.resolve(res);
            } catch (Exception e2) {
                call.reject("Falha ao abrir navegador para login Google: " + e2.getMessage());
            }
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriAuthBrowserPlugin.java'), authBrowserPluginJava, 'utf8');
console.log('NutriAuthBrowserPlugin.java criado.');

// 3G) Criar NutriSpeechPlugin.java (reconhecimento de voz nativo Android — resolve bloqueio de webkitSpeechRecognition no WebView)
const speechPluginJava = `package com.nutritrack.pro;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

@CapacitorPlugin(
    name = "NutriSpeech",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        )
    }
)
public class NutriSpeechPlugin extends Plugin {
    private SpeechRecognizer speechRecognizer;
    private volatile String activeSessionId = "default";
    private volatile String lastPartialText = "";
    private volatile boolean listening = false;

    private boolean hasMicrophonePermission() {
        Context ctx = getContext();
        return getPermissionState("microphone") == PermissionState.GRANTED ||
            (ctx != null && ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        if (!hasMicrophonePermission()) {
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        beginListeningInternal(call);
    }

    @PermissionCallback
    private void microphonePermsCallback(PluginCall call) {
        if (hasMicrophonePermission()) {
            beginListeningInternal(call);
        } else {
            Activity act = getActivity();
            boolean permanentlyDenied = act != null &&
                !ActivityCompat.shouldShowRequestPermissionRationale(act, Manifest.permission.RECORD_AUDIO);
            call.reject(
                permanentlyDenied
                    ? "Permissão do microfone bloqueada nas configurações do Android. Libere o microfone para o NutriTrack Pro."
                    : "Permissão do microfone negada. Autorize o microfone para usar o ditado com IA.",
                permanentlyDenied ? "PERMISSION_DENIED_PERMANENT" : "PERMISSION_DENIED"
            );
        }
    }

    private void beginListeningInternal(PluginCall call) {
        final String lang = call.getString("lang", "pt-BR");
        final String sessionId = call.getString("sessionId", "default");
        final String prompt = call.getString("prompt", "Fale naturalmente...");
        final Activity act = getActivity();
        final Context ctx = getContext();

        if (act == null || ctx == null) {
            call.reject("Atividade Android indisponível para iniciar o microfone.", "ACTIVITY_UNAVAILABLE");
            return;
        }

        final Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1800L);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.getPackageName());

        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
            intent.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt);
            try {
                activeSessionId = sessionId;
                lastPartialText = "";
                listening = true;
                startActivityForResult(call, intent, "onSpeechDialogResult");
            } catch (Exception e) {
                listening = false;
                call.reject("Nenhum serviço de reconhecimento de voz encontrado neste aparelho.", "UNAVAILABLE", e);
            }
            return;
        }

        act.runOnUiThread(() -> {
            try {
                destroyRecognizerLocked();
                activeSessionId = sessionId;
                lastPartialText = "";
                listening = true;

                speechRecognizer = SpeechRecognizer.createSpeechRecognizer(ctx);
                speechRecognizer.setRecognitionListener(new RecognitionListener() {
                    @Override
                    public void onReadyForSpeech(Bundle params) {
                        JSObject ev = new JSObject();
                        ev.put("sessionId", activeSessionId);
                        ev.put("state", "listening");
                        notifyListeners("speechState", ev);
                    }

                    @Override public void onBeginningOfSpeech() {}
                    @Override public void onRmsChanged(float rmsdB) {}
                    @Override public void onBufferReceived(byte[] buffer) {}

                    @Override
                    public void onEndOfSpeech() {
                        JSObject ev = new JSObject();
                        ev.put("sessionId", activeSessionId);
                        ev.put("state", "processing");
                        notifyListeners("speechState", ev);
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        ArrayList<String> matches = partialResults != null
                            ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        if (matches != null && !matches.isEmpty()) {
                            String txt = matches.get(0);
                            if (txt != null && !txt.trim().isEmpty()) {
                                lastPartialText = txt.trim();
                                JSObject ev = new JSObject();
                                ev.put("sessionId", activeSessionId);
                                ev.put("text", lastPartialText);
                                notifyListeners("speechPartial", ev);
                            }
                        }
                    }

                    @Override
                    public void onResults(Bundle results) {
                        listening = false;
                        ArrayList<String> matches = results != null
                            ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        String finalTxt = "";
                        if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                            finalTxt = matches.get(0).trim();
                        }
                        if (finalTxt.isEmpty() && lastPartialText != null && !lastPartialText.isEmpty()) {
                            finalTxt = lastPartialText;
                        }
                        lastPartialText = "";
                        destroyRecognizerLocked();

                        JSObject ev = new JSObject();
                        ev.put("sessionId", activeSessionId);
                        ev.put("text", finalTxt);
                        ev.put("isFinal", true);
                        notifyListeners("speechResult", ev);
                    }

                    @Override
                    public void onError(int error) {
                        listening = false;
                        String partialFallback = lastPartialText != null ? lastPartialText.trim() : "";
                        lastPartialText = "";
                        destroyRecognizerLocked();

                        if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
                            && !partialFallback.isEmpty()) {
                            JSObject resEv = new JSObject();
                            resEv.put("sessionId", activeSessionId);
                            resEv.put("text", partialFallback);
                            resEv.put("isFinal", true);
                            notifyListeners("speechResult", resEv);
                            return;
                        }

                        JSObject errEv = new JSObject();
                        errEv.put("sessionId", activeSessionId);
                        errEv.put("code", mapSpeechError(error));
                        errEv.put("errorCode", error);
                        notifyListeners("speechError", errEv);
                    }

                    @Override public void onEvent(int eventType, Bundle params) {}
                });

                speechRecognizer.startListening(intent);
                JSObject res = new JSObject();
                res.put("started", true);
                res.put("mode", "inline");
                call.resolve(res);
            } catch (Exception e) {
                listening = false;
                destroyRecognizerLocked();
                call.reject("Não foi possível iniciar o reconhecimento de voz: " + e.getMessage(), "START_FAILED", e);
            }
        });
    }

    @ActivityCallback
    private void onSpeechDialogResult(PluginCall call, ActivityResult result) {
        listening = false;
        String finalTxt = "";
        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                finalTxt = matches.get(0).trim();
            }
        }
        JSObject res = new JSObject();
        res.put("started", true);
        res.put("mode", "dialog");
        call.resolve(res);

        if (!finalTxt.isEmpty()) {
            JSObject ev = new JSObject();
            ev.put("sessionId", activeSessionId);
            ev.put("text", finalTxt);
            ev.put("isFinal", true);
            notifyListeners("speechResult", ev);
        } else {
            JSObject errEv = new JSObject();
            errEv.put("sessionId", activeSessionId);
            errEv.put("code", "no-speech");
            notifyListeners("speechError", errEv);
        }
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (speechRecognizer != null) {
                try { speechRecognizer.stopListening(); } catch (Exception ignored) {}
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void cancelListening(PluginCall call) {
        Activity act = getActivity();
        listening = false;
        lastPartialText = "";
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            destroyRecognizerLocked();
            call.resolve();
        });
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível abrir as configurações do app: " + e.getMessage());
        }
    }

    @Override
    protected void handleOnDestroy() {
        Activity act = getActivity();
        if (act != null) {
            act.runOnUiThread(this::destroyRecognizerLocked);
        }
        super.handleOnDestroy();
    }

    private void destroyRecognizerLocked() {
        if (speechRecognizer != null) {
            try { speechRecognizer.cancel(); } catch (Exception ignored) {}
            try { speechRecognizer.destroy(); } catch (Exception ignored) {}
            speechRecognizer = null;
        }
    }

    private String mapSpeechError(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "not-allowed";
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "no-speech";
            case SpeechRecognizer.ERROR_AUDIO:
                return "audio-capture";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "network";
            case SpeechRecognizer.ERROR_CLIENT:
                return "aborted";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "busy";
            default:
                return "service-error";
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'NutriSpeechPlugin.java'), speechPluginJava, 'utf8');
console.log('NutriSpeechPlugin.java criado.');

// Garante que file_paths.xml do FileProvider inclua cache-path para shared_stickers
const xmlDir = path.join(androidMain, 'res', 'xml');
const filePathsXml = path.join(xmlDir, 'file_paths.xml');
if (fs.existsSync(filePathsXml)) {
  let fp = fs.readFileSync(filePathsXml, 'utf8');
  if (!fp.includes('shared_stickers')) {
    fp = fp.replace('</paths>', '    <cache-path name="shared_stickers" path="shared_stickers/" />\n</paths>');
    fs.writeFileSync(filePathsXml, fp, 'utf8');
    console.log('file_paths.xml atualizado com cache-path shared_stickers.');
  }
}

// 4) Atualizar MainActivity.java registrando NutriBgGpsPlugin + NutriNotifyPlugin + WindowInsets
const mainActivityPath = path.join(javaPkgDir, 'MainActivity.java');
const patchedMainActivity = `package com.nutritrack.pro;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NutriBgGpsPlugin.class);
        registerPlugin(NutriNotifyPlugin.class);
        registerPlugin(NutriSharePlugin.class);
        registerPlugin(NutriAuthBrowserPlugin.class);
        registerPlugin(NutriSpeechPlugin.class);
        super.onCreate(savedInstanceState);

        NutriAlarmReceiver.ensureChannels(this);

        // Permissão POST_NOTIFICATIONS solicitada apenas em contexto (ao ativar lembretes ou GPS)

        Window window = getWindow();
        int bgColor = Color.parseColor("#0B0E14");
        window.setStatusBarColor(bgColor);
        window.setNavigationBarColor(bgColor);

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }

        View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(bgColor);
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
                Insets sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                Insets imeInsets = insets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomPad = Math.max(sysBars.bottom, imeInsets.bottom);
                v.setPadding(sysBars.left, sysBars.top, sysBars.right, bottomPad);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(content);
        }

        handleOpenViewIntent(getIntent());
        handleAuthDeepLinkIntent(getIntent());

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().evaluateJavascript(
                        "(window.__nutriHandleBackButton ? window.__nutriHandleBackButton(false) : 'ALLOW_EXIT')",
                        result -> {
                            if (result == null || "null".equals(result) || result.contains("ALLOW_EXIT")) {
                                runOnUiThread(() -> finish());
                            }
                        }
                    );
                } else {
                    finish();
                }
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleOpenViewIntent(intent);
        handleAuthDeepLinkIntent(intent);
    }

    private void handleAuthDeepLinkIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"com.nutritrack.pro".equalsIgnoreCase(data.getScheme())) return;
        final String fullUrl = data.toString();
        intent.setData(null);
        NutriAuthBrowserPlugin.setPendingCallbackUrl(fullUrl);
        if (getBridge() != null && getBridge().getWebView() != null) {
            final String jsQuoted = JSONObject.quote(fullUrl);
            getBridge().getWebView().post(() -> {
                getBridge().getWebView().evaluateJavascript(
                    "window.__nutriPendingOAuthCallbackUrl = " + jsQuoted + "; window.dispatchEvent(new CustomEvent('nutri-oauth-callback', { detail: { url: " + jsQuoted + " } }));",
                    null
                );
            });
        }
    }

    private void handleOpenViewIntent(Intent intent) {
        if (intent == null) return;
        String openView = intent.getStringExtra("nutriOpenView");
        if (openView != null && !openView.isEmpty() && getBridge() != null && getBridge().getWebView() != null) {
            final String safeView = openView.replaceAll("[^a-zA-Z0-9_-]", "");
            getBridge().getWebView().post(() -> {
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('nutri-open-view', { detail: '" + safeView + "' }));",
                    null
                );
            });
        }
    }
}
`;
fs.writeFileSync(mainActivityPath, patchedMainActivity, 'utf8');
console.log('MainActivity.java atualizado com NutriBgGpsPlugin + NutriNotifyPlugin + WindowInsets.');

// 5) Configurar versionCode, versionName e signingConfigs.release no android/app/build.gradle
const appGradlePath = path.join(process.cwd(), 'android', 'app', 'build.gradle');
if (fs.existsSync(appGradlePath)) {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const semver = String(pkg.version || '1.0.84').trim();
  const verCode = Math.max(1, Number(semver.split('.').pop()) || 1);

  let gradle = fs.readFileSync(appGradlePath, 'utf8');
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${verCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${semver}"`);

  if (!gradle.includes('signingConfigs {')) {
    const signingBlock = `    signingConfigs {
        release {
            def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ksPath != null && !ksPath.isEmpty()) {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {`;
    gradle = gradle.replace('    buildTypes {', signingBlock);
  }

  if (!gradle.includes('signingConfig signingConfigs.release')) {
    gradle = gradle.replace(
      /(buildTypes\s*\{\s*\r?\n\s*release\s*\{)/,
      `$1\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) {\n                signingConfig signingConfigs.release\n            }`
    );
  }

  if (!gradle.includes('androidx.browser:browser')) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      'dependencies {\n    implementation "androidx.browser:browser:1.8.0"'
    );
  }

  fs.writeFileSync(appGradlePath, gradle, 'utf8');
  console.log(`android/app/build.gradle atualizado: versionCode=${verCode}, versionName=${semver}, signingConfigs.release pronto.`);
}
}
