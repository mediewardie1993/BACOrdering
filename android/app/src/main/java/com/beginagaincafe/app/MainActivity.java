package com.beginagaincafe.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.nfc.FormatException;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.nfc.tech.NdefFormatable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Shows the cafe PC's points (or admin) page full-screen.
 * In the BAC Points app the phone's NFC reader is on: every card tapped is sent
 * to the cafe PC over Wi-Fi, and every open points screen (phone or PC) shows it.
 */
public class MainActivity extends Activity implements NfcAdapter.ReaderCallback {

    static final String PREFS = "bac";
    static final String KEY_SERVER = "server_url";
    static final String KEY_DEVICE = "device_name";

    private WebView webView;
    private NfcAdapter nfcAdapter;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private String lastUid = "";
    private long lastUidAt = 0;
    /** Card number waiting to be written to the next tapped card (null = normal reading). */
    private volatile String pendingWrite = null;
    static final String CARD_PREFIX = "BAC-CARD:";

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    static String serverUrl(Context context) {
        return prefs(context).getString(KEY_SERVER, "");
    }

    static String deviceName(Context context) {
        String saved = prefs(context).getString(KEY_DEVICE, "");
        return saved.isEmpty() ? Build.MODEL : saved;
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#2F1E14"));
        if (BuildConfig.READS_NFC) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F2EADF"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setUserAgentString(settings.getUserAgentString() + " BACApp/" + BuildConfig.VERSION_NAME);
        webView.addJavascriptInterface(new Bridge(), "BACNative");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOfflinePage(String.valueOf(error.getDescription()));
            }
        });
        setContentView(webView);

        nfcAdapter = BuildConfig.READS_NFC ? NfcAdapter.getDefaultAdapter(this) : null;

        if (serverUrl(this).isEmpty()) {
            openSetup();
        } else {
            loadStartPage();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (nfcAdapter != null) {
            if (!nfcAdapter.isEnabled()) {
                Toast.makeText(this, "Turn on NFC in the phone settings to read cards", Toast.LENGTH_LONG).show();
            }
            Bundle options = new Bundle();
            options.putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 250);
            nfcAdapter.enableReaderMode(this, this,
                    NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
                            | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V
                            | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK,
                    options);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (nfcAdapter != null) nfcAdapter.disableReaderMode(this);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == 1) {
            if (serverUrl(this).isEmpty()) finish();
            else loadStartPage();
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    void openSetup() {
        startActivityForResult(new Intent(this, SetupActivity.class), 1);
    }

    void loadStartPage() {
        webView.loadUrl(serverUrl(this) + "/" + BuildConfig.START_PAGE);
    }

    void showOfflinePage(String reason) {
        String html = "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{font-family:sans-serif;background:#F2EADF;color:#2F1E14;padding:32px;text-align:center}"
                + "button{font-size:18px;padding:14px 22px;margin:8px;border-radius:12px;border:0;background:#B65C2F;color:#fff}"
                + "button.alt{background:#fff;color:#2F1E14;border:1px solid #ccc}</style></head><body>"
                + "<div style='font-size:56px'>📡</div><h2>Can't reach the cafe PC</h2>"
                + "<p>Make sure the PC is on, the BAC server is running, and this phone is on the same Wi-Fi or hotspot.</p>"
                + "<p style='color:#725947;font-size:13px'>" + escape(serverUrl(this)) + "<br>" + escape(reason) + "</p>"
                + "<button onclick='BACNative.retry()'>Try again</button>"
                + "<button class='alt' onclick='BACNative.openSettings()'>Change PC address</button>"
                + "</body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private static String escape(String s) {
        return s == null ? "" : s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
    }

    // ---------- NFC ----------

    @Override
    public void onTagDiscovered(Tag tag) {
        String toWrite = pendingWrite;
        if (toWrite != null) {
            pendingWrite = null;
            writeCard(tag, toWrite);
            return;
        }
        String written = readCardNumber(tag);
        String uid = written != null ? written : toHex(tag.getId());
        long now = System.currentTimeMillis();
        if (uid.equals(lastUid) && now - lastUidAt < 2000) return; // ignore the same card held on the phone
        lastUid = uid;
        lastUidAt = now;
        vibrate(60);
        network.execute(() -> sendTap(uid));
    }

    /** Returns the BAC card number written on the card, or null if none. */
    private String readCardNumber(Tag tag) {
        Ndef ndef = Ndef.get(tag);
        if (ndef == null) return null;
        try {
            ndef.connect();
            NdefMessage message = ndef.getNdefMessage();
            if (message == null) return null;
            for (NdefRecord record : message.getRecords()) {
                String text = textOf(record);
                if (text != null && text.startsWith(CARD_PREFIX)) {
                    String id = text.substring(CARD_PREFIX.length()).replaceAll("[^0-9A-Za-z]", "").toUpperCase();
                    if (id.length() >= 4) return id;
                }
            }
        } catch (Exception ignored) {
        } finally {
            try { ndef.close(); } catch (Exception ignored) { }
        }
        return null;
    }

    private static String textOf(NdefRecord record) {
        if (record.getTnf() != NdefRecord.TNF_WELL_KNOWN
                || !java.util.Arrays.equals(record.getType(), NdefRecord.RTD_TEXT)) return null;
        byte[] payload = record.getPayload();
        if (payload.length == 0) return null;
        int langLength = payload[0] & 0x3F;
        if (1 + langLength > payload.length) return null;
        boolean utf16 = (payload[0] & 0x80) != 0;
        return new String(payload, 1 + langLength, payload.length - 1 - langLength,
                utf16 ? StandardCharsets.UTF_16 : StandardCharsets.UTF_8);
    }

    private void writeCard(Tag tag, String cardNumber) {
        NdefMessage message = new NdefMessage(new NdefRecord[]{
                NdefRecord.createTextRecord("en", CARD_PREFIX + cardNumber),
                NdefRecord.createTextRecord("en", "Begin Again Cafe loyalty card"),
        });
        String error = null;
        try {
            Ndef ndef = Ndef.get(tag);
            if (ndef != null) {
                ndef.connect();
                try {
                    if (!ndef.isWritable()) error = "This card is locked (read-only).";
                    else if (ndef.getMaxSize() < message.toByteArray().length) error = "This card is too small.";
                    else ndef.writeNdefMessage(message);
                } finally {
                    ndef.close();
                }
            } else {
                NdefFormatable formatable = NdefFormatable.get(tag);
                if (formatable == null) {
                    error = "This card type can't be written. Use NTAG213/215/216 cards or stickers.";
                } else {
                    formatable.connect();
                    try {
                        formatable.format(message);
                    } finally {
                        formatable.close();
                    }
                }
            }
        } catch (FormatException | java.io.IOException e) {
            error = "Writing failed – hold the card still and try again.";
        } catch (Exception e) {
            error = "Writing failed: " + e.getMessage();
        }
        final String result = error;
        main.post(() -> {
            vibrate(result == null ? 120 : 400);
            String js = "window.bacOnWriteResult && window.bacOnWriteResult(" + (result == null)
                    + "," + JSONObject.quote(result == null ? cardNumber : result) + ")";
            webView.evaluateJavascript(js, null);
        });
    }

    private void sendTap(String uid) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(serverUrl(this) + "/api/nfc/tap");
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(6000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            JSONObject body = new JSONObject();
            body.put("uid", uid);
            body.put("device", deviceName(this));
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = connection.getResponseCode();
            if (code >= 400) toast("Card read, but the PC said: error " + code);
        } catch (Exception e) {
            main.post(() -> {
                vibrate(400);
                Toast.makeText(this, "Card read, but the cafe PC can't be reached. Check the Wi-Fi.", Toast.LENGTH_LONG).show();
            });
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void toast(String message) {
        main.post(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }

    static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02X", b));
        return sb.toString();
    }

    private void vibrate(long ms) {
        Vibrator vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        if (vibrator == null) return;
        if (Build.VERSION.SDK_INT >= 26) vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
        else vibrator.vibrate(ms);
    }

    // ---------- JavaScript bridge (window.BACNative) ----------

    class Bridge {
        @JavascriptInterface
        public boolean hasNfc() {
            return nfcAdapter != null;
        }

        @JavascriptInterface
        public String deviceName() {
            return MainActivity.deviceName(MainActivity.this);
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            main.post(() -> MainActivity.this.vibrate(Math.max(10, Math.min(ms, 1000))));
        }

        @JavascriptInterface
        public void openSettings() {
            main.post(MainActivity.this::openSetup);
        }

        /** Next card tapped will have this card number written to it. */
        @JavascriptInterface
        public boolean startWrite(String cardNumber) {
            if (nfcAdapter == null) return false;
            String clean = cardNumber == null ? "" : cardNumber.replaceAll("[^0-9A-Za-z]", "").toUpperCase();
            if (clean.length() < 4 || clean.length() > 32) return false;
            pendingWrite = clean;
            return true;
        }

        @JavascriptInterface
        public void cancelWrite() {
            pendingWrite = null;
        }

        @JavascriptInterface
        public boolean canWrite() {
            return nfcAdapter != null;
        }

        @JavascriptInterface
        public void retry() {
            main.post(MainActivity.this::loadStartPage);
        }

        @JavascriptInterface
        public String version() {
            return BuildConfig.VERSION_NAME;
        }
    }

    @Override
    protected void onDestroy() {
        network.shutdownNow();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }
}
