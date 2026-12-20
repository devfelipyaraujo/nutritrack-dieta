import fs from 'fs';
import path from 'path';

const manifestPath = path.join(process.cwd(), 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (!fs.existsSync(manifestPath)) {
  throw new Error('AndroidManifest.xml não encontrado em ' + manifestPath);
}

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
  'android.permission.POST_NOTIFICATIONS'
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

fs.writeFileSync(manifestPath, xml, 'utf8');
console.log('AndroidManifest.xml atualizado com permissões de GPS em segundo plano.');

// 2) Ajusta MainActivity.java para respeitar Status Bar (topo) e Navigation Bar (base) no Android 15+ edge-to-edge
const mainActivityPath = path.join(
  process.cwd(),
  'android', 'app', 'src', 'main', 'java', 'com', 'nutritrack', 'pro', 'MainActivity.java'
);

if (fs.existsSync(mainActivityPath)) {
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
  console.log('MainActivity.java atualizado com WindowInsets (Status Bar + Navigation Bar safe-area).');
} else {
  console.warn('MainActivity.java não encontrado em:', mainActivityPath);
}
