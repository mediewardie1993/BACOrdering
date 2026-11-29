package com.beginagaincafe.app;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Lets staff connect the phone to the cafe PC: either "Find the PC automatically"
 * (scans the Wi-Fi / hotspot network for the BAC server) or type the address.
 */
public class SetupActivity extends Activity {

    static final int PORT = 3000;

    private EditText urlInput;
    private EditText deviceInput;
    private TextView status;
    private ProgressBar progress;
    private Button findButton;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ExecutorService scanner;
    private final AtomicBoolean found = new AtomicBoolean(false);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#2F1E14"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(24), dp(32), dp(24), dp(24));
        root.setBackgroundColor(Color.parseColor("#F2EADF"));

        TextView title = text(getString(R.string.app_name) + " – connect to the cafe PC", 22, true);
        root.addView(title);
        root.addView(text("1. Turn on the phone's hotspot (or join the cafe Wi-Fi).\n"
                + "2. Connect the cafe PC to it and start \"BAC Server\" on the PC.\n"
                + "3. Press \"Find the PC automatically\".", 15, false), margins(0, 12, 0, 16));

        findButton = button("Find the PC automatically", true);
        findButton.setOnClickListener(v -> startScan());
        root.addView(findButton, margins(0, 0, 0, 8));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setVisibility(View.GONE);
        root.addView(progress);

        status = text("", 14, false);
        status.setTextColor(Color.parseColor("#725947"));
        root.addView(status, margins(0, 4, 0, 20));

        root.addView(text("Or type the PC address (shown in the BAC Server window):", 14, false));
        urlInput = input("http://192.168.x.x:3000", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setText(MainActivity.serverUrl(this));
        root.addView(urlInput, margins(0, 6, 0, 16));

        root.addView(text("Name of this phone (shown in the points history):", 14, false));
        deviceInput = input("e.g. Counter phone", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        deviceInput.setText(MainActivity.prefs(this).getString(MainActivity.KEY_DEVICE, ""));
        root.addView(deviceInput, margins(0, 6, 0, 20));

        Button save = button("Save and connect", true);
        save.setOnClickListener(v -> saveTyped());
        root.addView(save);

        TextView version = text("Version " + BuildConfig.VERSION_NAME, 12, false);
        version.setGravity(Gravity.CENTER);
        version.setTextColor(Color.parseColor("#725947"));
        root.addView(version, margins(0, 24, 0, 0));

        ScrollView scroll = new ScrollView(this);
        scroll.addView(root);
        setContentView(scroll);

        if (MainActivity.serverUrl(this).isEmpty()) startScan();
    }

    // ---------- saving ----------

    private void saveTyped() {
        String url = normalize(urlInput.getText().toString());
        if (url.isEmpty()) {
            status.setText("Type the PC address first, e.g. 192.168.43.20");
            return;
        }
        status.setText("Checking " + url + " …");
        new Thread(() -> {
            boolean ok = isBacServer(url, 3000);
            main.post(() -> {
                if (ok) finishWith(url);
                else status.setText("No BAC server answered at " + url + ". Check the address and that the server window is open on the PC.");
            });
        }).start();
    }

    private void finishWith(String url) {
        MainActivity.prefs(this).edit()
                .putString(MainActivity.KEY_SERVER, url)
                .putString(MainActivity.KEY_DEVICE, deviceInput.getText().toString().trim())
                .apply();
        setResult(RESULT_OK);
        finish();
    }

    static String normalize(String raw) {
        String url = raw.trim();
        if (url.isEmpty()) return "";
        if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://" + url;
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        // add the default port if none was given
        String hostPart = url.replaceFirst("^https?://", "");
        if (!hostPart.contains(":")) url = url + ":" + PORT;
        return url;
    }

    // ---------- automatic discovery ----------

    private void startScan() {
        if (scanner != null) scanner.shutdownNow();
        found.set(false);
        List<String> prefixes = localPrefixes();
        if (prefixes.isEmpty()) {
            status.setText("This phone isn't on a Wi-Fi network or hotspot yet.");
            return;
        }
        findButton.setEnabled(false);
        progress.setVisibility(View.VISIBLE);
        status.setText("Searching " + String.join(", ", prefixes) + "…");

        scanner = Executors.newFixedThreadPool(48);
        List<String> candidates = new ArrayList<>();
        String saved = MainActivity.serverUrl(this);
        if (!saved.isEmpty()) candidates.add(saved);
        for (String prefix : prefixes) {
            for (int i = 1; i <= 254; i++) candidates.add("http://" + prefix + i + ":" + PORT);
        }
        for (String candidate : candidates) {
            scanner.execute(() -> {
                if (found.get()) return;
                if (isBacServer(candidate, 700) && found.compareAndSet(false, true)) {
                    main.post(() -> {
                        urlInput.setText(candidate);
                        status.setText("Found the cafe PC at " + candidate);
                        finishScan();
                        finishWith(candidate);
                    });
                }
            });
        }
        scanner.shutdown();
        new Thread(() -> {
            try {
                scanner.awaitTermination(60, TimeUnit.SECONDS);
            } catch (InterruptedException ignored) {
            }
            if (!found.get()) {
                main.post(() -> {
                    finishScan();
                    status.setText("Couldn't find the PC. Is the BAC Server window open on the PC, and is the PC "
                            + "connected to this phone's hotspot? Windows Firewall must allow Node.js on private networks. "
                            + "You can also type the address below.");
                });
            }
        }).start();
    }

    private void finishScan() {
        findButton.setEnabled(true);
        progress.setVisibility(View.GONE);
    }

    /** "192.168.43." style prefixes for every IPv4 network this phone is on (Wi-Fi and hotspot). */
    static List<String> localPrefixes() {
        Set<String> prefixes = new LinkedHashSet<>();
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName().toLowerCase();
                if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("dummy")) continue; // mobile data
                for (InetAddress address : Collections.list(nif.getInetAddresses())) {
                    if (!(address instanceof Inet4Address) || address.isLoopbackAddress()) continue;
                    String ip = address.getHostAddress();
                    if (ip == null || !address.isSiteLocalAddress()) continue;
                    prefixes.add(ip.substring(0, ip.lastIndexOf('.') + 1));
                }
            }
        } catch (Exception ignored) {
        }
        return new ArrayList<>(prefixes);
    }

    static boolean isBacServer(String baseUrl, int timeoutMs) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + "/api/health").openConnection();
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs * 2);
            if (connection.getResponseCode() != 200) return false;
            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(connection.getInputStream()))) {
                String line;
                while ((line = reader.readLine()) != null) sb.append(line);
            }
            JSONObject data = new JSONObject(sb.toString()).optJSONObject("data");
            return data != null && "begin-again-cafe".equals(data.optString("app"));
        } catch (Exception e) {
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    @Override
    protected void onDestroy() {
        if (scanner != null) scanner.shutdownNow();
        super.onDestroy();
    }

    // ---------- tiny UI helpers ----------

    private int dp(int value) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics());
    }

    private TextView text(String value, int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(sp);
        t.setTextColor(Color.parseColor("#2F1E14"));
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private EditText input(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setPadding(dp(14), dp(12), dp(14), dp(12));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.WHITE);
        bg.setCornerRadius(dp(12));
        bg.setStroke(dp(1), Color.parseColor("#D9C8B6"));
        e.setBackground(bg);
        return e;
    }

    private Button button(String label, boolean primary) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(16);
        b.setTextColor(primary ? Color.WHITE : Color.parseColor("#2F1E14"));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor(primary ? "#B65C2F" : "#FFFFFF"));
        bg.setCornerRadius(dp(12));
        b.setBackground(bg);
        b.setPadding(dp(16), dp(14), dp(16), dp(14));
        return b;
    }

    private LinearLayout.LayoutParams margins(int l, int t, int r, int b) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.setMargins(dp(l), dp(t), dp(r), dp(b));
        return p;
    }
}
