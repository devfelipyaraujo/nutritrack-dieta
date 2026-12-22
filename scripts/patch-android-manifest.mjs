import fs from 'fs';
import path from 'path';

const androidMain = path.join(process.cwd(), 'android', 'app', 'src', 'main');
const manifestPath = path.join(androidMain, 'AndroidManifest.xml');
const javaPkgDir = path.join(androidMain, 'java', 'com', 'nutritrack', 'pro');

if (!fs.existsSync(manifestPath)) {
  throw new Error('AndroidManifest.xml não encontrado em ' + manifestPath);
}

// 1) Permissões + Foreground Service com foregroundServiceType="location" no AndroidManifest.xml
let xml = fs.readFileSync(manifestPath, 'utf8');

const permissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.WAKE_LOCK',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'
];

for (const perm of permissions) {
  if (!xml.includes(perm)) {
    xml = xml.replace(
      '<application',
      `    <uses-permission android:name="${perm}" />\n    <application`
    );
  }
}

if (!xml.includes('android.hardware.location.gps')) {
  xml = xml.replace(
    '<application',
    `    <uses-feature android:name="android.hardware.location.gps" android:required="false" />\n    <application`
  );
}

if (!xml.includes('NutriGpsForegroundService')) {
  xml = xml.replace(
    '</application>',
    `        <service\n            android:name=".NutriGpsForegroundService"\n            android:enabled="true"\n            android:exported="false"\n            android:foregroundServiceType="location" />\n    </application>`
  );
}

fs.writeFileSync(manifestPath, xml, 'utf8');
console.log('AndroidManifest.xml atualizado com NutriGpsForegroundService (foregroundServiceType=location).');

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

// 4) Atualizar MainActivity.java registrando NutriBgGpsPlugin + WindowInsets (Status Bar & Navigation Bar)
const mainActivityPath = path.join(javaPkgDir, 'MainActivity.java');
const patchedMainActivity = `package com.nutritrack.pro;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NutriBgGpsPlugin.class);
        super.onCreate(savedInstanceState);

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
                Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
            ViewCompat.requestApplyInsets(content);
        }
    }
}
`;
fs.writeFileSync(mainActivityPath, patchedMainActivity, 'utf8');
console.log('MainActivity.java atualizado com registerPlugin(NutriBgGpsPlugin.class) + WindowInsets.');
