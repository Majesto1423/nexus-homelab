package de.homelab.portal;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.view.MotionEvent;
import android.view.ViewGroup;
import androidx.core.content.ContextCompat;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.widget.Toast;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Runs in load(), i.e. before the bridge loads the start page, so the JavaScript interface is already available there.
 */
@CapacitorPlugin(name = "Portal")
public class PortalPlugin extends Plugin {

    static final String EXAMPLE_SERVER = "http://192.168.1.20";
    private static final String TAG = "HomelabPortal";

    // Android's WebView does not support <a download> for blob:/data: links
    private static final String DOWNLOAD_HOOK = """
        (function () {
          if (window.__homelabApp || !window.HomelabApp) return;
          window.__homelabApp = true;
          var app = window.HomelabApp;
          function handle(a) {
            if (!a || !a.hasAttribute || !a.hasAttribute('download') || !a.href) return false;
            var href = a.href, name = a.getAttribute('download') || '';
            if (/^(blob|data):/i.test(href)) {
              fetch(href)
                .then(function (r) { return r.blob(); })
                .then(function (b) {
                  return new Promise(function (res, rej) {
                    var fr = new FileReader();
                    fr.onload = function () { res(fr.result); };
                    fr.onerror = function () { rej(fr.error); };
                    fr.readAsDataURL(b);
                  });
                })
                .then(function (data) { app.saveFile(data, name); })
                .catch(function (e) { app.toast('Download fehlgeschlagen: ' + e); });
              return true;
            }
            if (/^https?:/i.test(href) && a.origin === location.origin) { app.download(href, name); return true; }
            return false;
          }
          var click = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function () { if (!handle(this)) click.call(this); };
          HTMLAnchorElement.prototype.dispatchEvent = function (e) {
            if (e && e.type === 'click' && handle(this)) return false;
            return EventTarget.prototype.dispatchEvent.call(this, e);
          };
          document.addEventListener('click', function (e) {
            var a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
            if (a && handle(a)) e.preventDefault();
          }, true);
          // pull-to-refresh: native side assumes "blocked" on every touch until this says otherwise,
          // so touches inside iframes (no event here) or a slow answer never trigger a reload
          function blocked(t) {
            if ((document.scrollingElement || document.documentElement).scrollTop > 0) return true;
            if (document.querySelector('.modal, [role=dialog]')) return true;
            for (var el = t; el && el.nodeType === 1; el = el.parentElement) {
              if (/^(CANVAS|IFRAME|VIDEO|INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || el.draggable) return true;
              if (el.scrollTop > 0) return true;
              if (el.matches && el.matches('.rack-stage, .cable-layer, [data-no-refresh]')) return true;
            }
            return false;
          }
          document.addEventListener('touchstart', function (e) {
            app.setRefreshBlocked(e.touches.length !== 1 || blocked(e.target));
          }, { capture: true, passive: true });
        })();
        """;

    private SharedPreferences prefs;
    // WebView.getUrl() may only be called on the UI thread, JavaScript interface calls arrive on another one
    private volatile String currentUrl = "";
    private volatile boolean refreshBlocked = true;
    private SwipeRefreshLayout refresher;
    private static boolean updateChecked = false;
    private boolean clearHistory = false;
    static volatile String pendingPath = null;

    @Override
    public void load() {
        prefs = getContext().getSharedPreferences("portal", Context.MODE_PRIVATE);
        WebView webView = bridge.getWebView();
        webView.addJavascriptInterface(new AppInterface(), "HomelabApp");
        bridge.setWebViewClient(new PortalClient(bridge));
        addPullToRefresh(webView);
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) ->
            enqueueDownload(url, userAgent, fileName(url, contentDisposition, mimeType), mimeType)
        );
    }

    private void addPullToRefresh(WebView webView) {
        ViewGroup parent = (ViewGroup) webView.getParent();
        int index = parent.indexOfChild(webView);
        ViewGroup.LayoutParams params = webView.getLayoutParams();
        parent.removeView(webView);
        refresher = new SwipeRefreshLayout(getContext()) {
            @Override
            public boolean dispatchTouchEvent(MotionEvent ev) {
                // new gesture: blocked until the page's touchstart handler reports it may refresh
                if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) refreshBlocked = true;
                return super.dispatchTouchEvent(ev);
            }
        };
        refresher.addView(webView, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        parent.addView(refresher, index, params);
        refresher.setColorSchemeColors(ContextCompat.getColor(getContext(), R.color.ic_launcher_background));
        refresher.setOnChildScrollUpCallback((p, child) -> refreshBlocked || !isPortal(Uri.parse(currentUrl)));
        refresher.setOnRefreshListener(webView::reload);
    }

    void openPath(String path) {
        String server = savedServer();
        if (server.isEmpty() || !isPortal(Uri.parse(currentUrl))) {
            pendingPath = path;
            return;
        }
        pendingPath = null;
        bridge.executeOnMainThread(() -> bridge.getWebView().loadUrl(server + path));
    }

    private void stopRefreshing() {
        if (refresher != null) bridge.executeOnMainThread(() -> refresher.setRefreshing(false));
    }

    private String savedServer() {
        return prefs.getString("server", "");
    }

    private boolean isPortal(Uri url) {
        String server = savedServer();
        if (server.isEmpty() || url == null || url.getHost() == null) return false;
        Uri s = Uri.parse(server);
        return url.getHost().equalsIgnoreCase(s.getHost()) && String.valueOf(url.getScheme()).equalsIgnoreCase(s.getScheme()) && url.getPort() == s.getPort();
    }

    private void showStartPage(String error) {
        String url = bridge.getLocalUrl() + "/" + (error == null ? "" : "?error=" + Uri.encode(error) + (localNetworkAllowed() ? "" : "&lan=0"));
        bridge.executeOnMainThread(() -> bridge.getWebView().loadUrl(url));
    }

    private void withLocalNetwork(Runnable load) {
        if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).withLocalNetwork(load);
        else load.run();
    }

    private boolean localNetworkAllowed() {
        return !(getActivity() instanceof MainActivity) || ((MainActivity) getActivity()).localNetworkAllowed();
    }

    private static final String SPOTIFY = "com.spotify.music";

    /**
     * A bare "spotify:" link may match none of Spotify's intent filters, and Capacitor drops a failed link silently, so
     * the app is launched directly (needs the queries entry in the manifest).
     */
    private void openSpotify(Uri link) {
        Context ctx = getContext();
        try {
            Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(SPOTIFY);
            boolean bare = link.getSchemeSpecificPart() == null || link.getSchemeSpecificPart().isEmpty();
            Intent intent = launch != null && bare ? launch : new Intent(Intent.ACTION_VIEW, link);
            ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (android.content.ActivityNotFoundException e) {
            toast("Spotify ist auf diesem Handy nicht installiert");
            try {
                ctx.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + SPOTIFY)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {}
        }
    }

    private void toast(String text) {
        bridge.executeOnMainThread(() -> Toast.makeText(getContext(), text, Toast.LENGTH_LONG).show());
    }

    private class PortalClient extends BridgeWebViewClient {

        PortalClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (isPortal(request.getUrl())) return false;
            if ("spotify".equalsIgnoreCase(request.getUrl().getScheme())) {
                openSpotify(request.getUrl());
                return true;
            }
            return super.shouldOverrideUrlLoading(view, request);
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            currentUrl = url == null ? "" : url;
            super.onPageStarted(view, url, favicon);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            stopRefreshing();
            if (clearHistory) {
                clearHistory = false;
                view.clearHistory();
            }
            if (isPortal(Uri.parse(url))) {
                view.evaluateJavascript(DOWNLOAD_HOOK, null);
                if (!updateChecked) checkForUpdate();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            super.onReceivedError(view, request, error);
            if (request.isForMainFrame()) stopRefreshing();
            if (request.isForMainFrame() && isPortal(request.getUrl())) {
                showStartPage(String.valueOf(error.getDescription()));
            }
        }
    }

    /**
     * The JavaScript interface is visible in every frame, also in iframes from other hosts. Calls that change the app
     * may therefore only come while the bundled start page is shown.
     */
    private boolean onStartPage() {
        String local = bridge.getLocalUrl();
        String url = currentUrl;
        // empty: the very first page of the process is still starting, no portal (and no iframe) exists yet
        return url.isEmpty() || url.equals(local) || url.startsWith(local + "/") || url.startsWith(local + "?");
    }

    private class AppInterface {

        @JavascriptInterface
        public String getServer() {
            return savedServer();
        }

        @JavascriptInterface
        public boolean hasServer() {
            return !savedServer().isEmpty();
        }

        @JavascriptInterface
        public void open(String url) {
            // otherwise an embedded page could point the app at a server of its own, permanently
            if (!onStartPage()) return;
            Uri u = Uri.parse(url);
            if (!"http".equals(u.getScheme()) && !"https".equals(u.getScheme())) return;
            prefs.edit().putString("server", url).apply();
            String path = pendingPath;
            pendingPath = null;
            String target = path == null ? url : url.replaceAll("/+$", "") + path;
            bridge.executeOnMainThread(() -> withLocalNetwork(() -> bridge.getWebView().loadUrl(target)));
        }

        @JavascriptInterface
        public void openAppSettings() {
            if (!onStartPage()) return;
            bridge.executeOnMainThread(() -> {
                if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).openAppSettings();
            });
        }

        @JavascriptInterface
        public boolean getLock() {
            return prefs.getBoolean(MainActivity.PREF_LOCK, true);
        }

        @JavascriptInterface
        public void setLock(boolean enabled) {
            if (!onStartPage()) return;
            prefs.edit().putBoolean(MainActivity.PREF_LOCK, enabled).apply();
            bridge.executeOnMainThread(() -> {
                if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).onLockSettingChanged();
            });
        }

        // Embedded iframes see these calls too, so nothing here changes the app silently: switching the lock off asks
        // for fingerprint/PIN, a new server address is typed into a native dialog.

        @JavascriptInterface
        public String appSettings() {
            if (!portalShown()) return "{}";
            try {
                String version = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName;
                return new JSONObject()
                    .put("server", getServer())
                    .put("lock", getLock())
                    .put("lockTimeout", prefs.getInt(MainActivity.PREF_LOCK_TIMEOUT, MainActivity.DEFAULT_LOCK_TIMEOUT))
                    .put("lockTimeouts", new JSONArray(MainActivity.LOCK_TIMEOUTS))
                    .put("deviceLock", MainActivity.deviceLockAvailable(getContext()))
                    .put("version", version)
                    .toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void requestLock(boolean enabled) {
            if (!portalShown()) return;
            bridge.executeOnMainThread(() -> {
                if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).changeLock(enabled, PortalPlugin.this::notifyAppSettings);
            });
        }

        @JavascriptInterface
        public void requestLockTimeout(int seconds) {
            if (!portalShown()) return;
            bridge.executeOnMainThread(() -> {
                if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).changeLockTimeout(seconds, PortalPlugin.this::notifyAppSettings);
            });
        }

        @JavascriptInterface
        public void requestServerChange() {
            if (!portalShown()) return;
            String current = getServer();
            bridge.executeOnMainThread(() -> {
                if (!(getActivity() instanceof MainActivity)) return;
                ((MainActivity) getActivity()).askServer(current, (url) -> {
                    prefs.edit().putString("server", url).apply();
                    updateChecked = false;
                    clearHistory = true; // "back" must not lead to pages of the old server
                    withLocalNetwork(() -> bridge.getWebView().loadUrl(url));
                });
            });
        }

        @JavascriptInterface
        public void setRefreshBlocked(boolean blocked) {
            refreshBlocked = blocked;
        }

        @JavascriptInterface
        public void cancel() {
            if (!onStartPage()) return;
            bridge.executeOnMainThread(() -> bridge.getWebView().stopLoading());
        }

        @JavascriptInterface
        public void toast(String text) {
            PortalPlugin.this.toast(text);
        }

        @JavascriptInterface
        public void download(String url, String name) {
            // the request carries the portal's login cookie, so only files of the portal
            if (url == null || !isPortal(Uri.parse(url))) return;
            String file = name == null || name.isEmpty() ? fileName(url, null, null) : sanitize(name);
            enqueueDownload(url, bridge.getWebView().getSettings().getUserAgentString(), file, null);
        }

        private boolean portalShown() {
            return isPortal(Uri.parse(currentUrl));
        }

        @JavascriptInterface
        public void offlineSave(String id, String tripJson, String filesJson) {
            if (!portalShown() || id == null || !id.matches("\\d{1,9}") || tripJson == null || tripJson.length() > 2_000_000) return;
            new Thread(() -> saveOfflineTrip(id, tripJson, filesJson)).start();
        }

        /** no trip contents: iframes of embedded services see this too */
        @JavascriptInterface
        public String offlineStatus(String id) {
            if (!(portalShown() || onStartPage()) || id == null || !id.matches("\\d{1,9}")) return "";
            try {
                JSONObject meta = new JSONObject(readText(new File(offlineDir(id), "meta.json")));
                return new JSONObject().put("savedAt", meta.optLong("savedAt")).put("files", meta.optJSONArray("files") == null ? 0 : meta.getJSONArray("files").length()).put("failed", meta.optInt("failed")).toString();
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean offlineDelete(String id) {
            if (!(portalShown() || onStartPage()) || id == null || !id.matches("\\d{1,9}")) return false;
            return deleteTree(offlineDir(id));
        }

        @JavascriptInterface
        public String offlineList() {
            if (!onStartPage()) return "[]";
            JSONArray out = new JSONArray();
            File[] dirs = offlineRoot().listFiles();
            if (dirs == null) return "[]";
            for (File d : dirs) {
                if (!d.isDirectory() || !d.getName().matches("trip-\\d{1,9}")) continue;
                try {
                    out.put(new JSONObject()
                        .put("id", d.getName().substring(5))
                        .put("trip", new JSONObject(readText(new File(d, "trip.json"))))
                        .put("meta", new JSONObject(readText(new File(d, "meta.json")))));
                } catch (Exception e) {
                    Logger.warn(TAG, "offline trip unreadable: " + d.getName());
                }
            }
            return out.toString();
        }

        @JavascriptInterface
        public void offlineOpen(String id, String name) {
            if (!onStartPage() || id == null || !id.matches("\\d{1,9}") || name == null) return;
            try {
                File dir = new File(offlineDir(id), "files");
                File file = new File(dir, sanitize(name));
                if (!file.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator) || !file.isFile()) return;
                Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(file.getName()));
                String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
                Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime == null ? "*/*" : mime)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(Intent.createChooser(view, file.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) {
                PortalPlugin.this.toast("Datei lässt sich nicht öffnen: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void saveFile(String dataUrl, String name) {
            try {
                int comma = dataUrl.indexOf(',');
                String mime = dataUrl.substring(5, comma).split(";")[0];
                if (mime.isEmpty()) mime = "application/octet-stream";
                byte[] data = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                String file = name == null || name.isEmpty() ? "download" : sanitize(name);
                writeToDownloads(file, mime, data);
                PortalPlugin.this.toast("Gespeichert in Downloads: " + file);
            } catch (Exception e) {
                Logger.error(TAG, "saveFile failed", e);
                PortalPlugin.this.toast("Speichern fehlgeschlagen: " + e.getMessage());
            }
        }
    }

    private static final long MAX_OFFLINE_FILE = 60L * 1024 * 1024;

    private File offlineRoot() {
        return new File(getContext().getFilesDir(), "offline");
    }

    private File offlineDir(String id) {
        return new File(offlineRoot(), "trip-" + id);
    }

    private static String readText(File f) throws Exception {
        try (java.io.InputStream in = new java.io.FileInputStream(f)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static void writeText(File f, String text) throws Exception {
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static boolean deleteTree(File f) {
        if (!f.exists()) return true;
        File[] children = f.listFiles();
        if (children != null) for (File c : children) deleteTree(c);
        return f.delete();
    }

    /** written to a temporary folder and swapped in when complete */
    private void saveOfflineTrip(String id, String tripJson, String filesJson) {
        File tmp = new File(offlineRoot(), "trip-" + id + ".tmp");
        int saved = 0;
        int failed = 0;
        JSONArray list = new JSONArray();
        try {
            new JSONObject(tripJson); // must be valid, the start page parses it
            deleteTree(tmp);
            File files = new File(tmp, "files");
            if (!files.mkdirs()) throw new Exception("Speicher nicht beschreibbar");
            writeText(new File(tmp, "trip.json"), tripJson);
            JSONArray wanted = filesJson == null ? new JSONArray() : new JSONArray(filesJson);
            for (int i = 0; i < wanted.length() && i < 100; i++) {
                JSONObject f = wanted.optJSONObject(i);
                if (f == null) continue;
                String url = f.optString("url");
                String name = sanitize(f.optString("name", "datei"));
                if (!isPortal(Uri.parse(url))) { failed++; continue; }
                File target = new File(files, name);
                for (int n = 2; target.exists(); n++) target = new File(files, n + "-" + name);
                long size = fetchTo(url, target);
                if (size < 0) { failed++; target.delete(); continue; }
                list.put(new JSONObject().put("name", target.getName()).put("size", size));
                saved++;
            }
            writeText(new File(tmp, "meta.json"), new JSONObject().put("savedAt", System.currentTimeMillis()).put("files", list).put("failed", failed).toString());
            File dir = offlineDir(id);
            deleteTree(dir);
            if (!tmp.renameTo(dir)) throw new Exception("Umbenennen fehlgeschlagen");
            toast(failed == 0 ? "Offline gespeichert: " + saved + (saved == 1 ? " Datei" : " Dateien") : "Offline gespeichert, aber " + failed + " Datei(en) fehlen");
            notifyOffline(id, true, saved, failed, null);
        } catch (Exception e) {
            Logger.error(TAG, "offline save failed", e);
            deleteTree(tmp);
            toast("Offline speichern fehlgeschlagen: " + e.getMessage());
            notifyOffline(id, false, saved, failed, e.getMessage());
        }
    }

    /** returns the size or -1 */
    private long fetchTo(String url, File target) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(60000);
            conn.setInstanceFollowRedirects(false);
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null) conn.setRequestProperty("Cookie", cookies);
            if (conn.getResponseCode() != 200) return -1;
            long size = 0;
            try (java.io.InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(target)) {
                byte[] buf = new byte[16384];
                for (int n; (n = in.read(buf)) > 0; ) {
                    size += n;
                    if (size > MAX_OFFLINE_FILE) return -1;
                    out.write(buf, 0, n);
                }
            }
            return size;
        } catch (Exception e) {
            Logger.warn(TAG, "offline file failed: " + e);
            return -1;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void notifyAppSettings() {
        bridge.executeOnMainThread(() -> {
            if (isPortal(Uri.parse(currentUrl))) bridge.getWebView().evaluateJavascript("window.dispatchEvent(new CustomEvent('homelab-app-settings'))", null);
        });
    }

    private void notifyOffline(String id, boolean ok, int saved, int failed, String error) {
        try {
            String detail = new JSONObject().put("id", id).put("ok", ok).put("saved", saved).put("failed", failed).put("error", error == null ? JSONObject.NULL : error).toString();
            String js = "window.dispatchEvent(new CustomEvent('homelab-offline', { detail: " + detail + " }))";
            bridge.executeOnMainThread(() -> {
                if (isPortal(Uri.parse(currentUrl))) bridge.getWebView().evaluateJavascript(js, null);
            });
        } catch (Exception ignored) {}
    }

    // where build.sh puts homelab-<version>.apk; "" = the person's own files, where it was before there were several accounts
    private static final String[] UPDATE_FOLDERS = { "", "Gemeinsam" };

    private static final Pattern APK_NAME = Pattern.compile("^homelab-(\\d+)\\.(\\d+)\\.(\\d+)\\.apk$");

    private static int versionCode(String version) {
        Matcher m = Pattern.compile("^(\\d+)\\.(\\d+)\\.(\\d+)").matcher(version == null ? "" : version);
        return m.find() ? Integer.parseInt(m.group(1)) * 10000 + Integer.parseInt(m.group(2)) * 100 + Integer.parseInt(m.group(3)) : 0;
    }

    private JSONArray listFiles(String server, String folder) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(server + "/api/files?path=" + Uri.encode(folder)).openConnection();
        try {
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            String cookies = CookieManager.getInstance().getCookie(server);
            if (cookies != null) conn.setRequestProperty("Cookie", cookies);
            int status = conn.getResponseCode();
            if (status == 403) updateChecked = true; // logged in, but without the right to see files
            if (status != 200) return null;
            java.io.ByteArrayOutputStream body = new java.io.ByteArrayOutputStream();
            try (java.io.InputStream in = conn.getInputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) body.write(buf, 0, n);
            }
            return new JSONArray(body.toString(StandardCharsets.UTF_8.name()));
        } finally {
            conn.disconnect();
        }
    }

    private void checkForUpdate() {
        String server = savedServer();
        new Thread(() -> {
            try {
                String installed = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName;
                String best = null;
                int bestCode = versionCode(installed);
                String bestVersion = null;
                for (String folder : UPDATE_FOLDERS) {
                    JSONArray entries = listFiles(server, folder);
                    if (entries == null) {
                        if (folder.isEmpty()) return; // not logged in yet: try again on the next page load
                        continue; // a portal without the common folder
                    }
                    updateChecked = true;
                    for (int i = 0; i < entries.length(); i++) {
                        JSONObject e = entries.getJSONObject(i);
                        if (e.optBoolean("dir")) continue;
                        Matcher m = APK_NAME.matcher(e.optString("name"));
                        if (!m.matches()) continue;
                        String v = m.group(1) + "." + m.group(2) + "." + m.group(3);
                        if (versionCode(v) > bestCode) {
                            bestCode = versionCode(v);
                            bestVersion = v;
                            best = (folder.isEmpty() ? "" : folder + "/") + e.getString("name");
                        }
                    }
                }
                if (best == null) return;
                String file = best;
                String version = bestVersion;
                bridge.executeOnMainThread(() -> {
                    if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).offerUpdate(version, installed, () -> installUpdate(server, file));
                });
            } catch (Exception e) {
                Logger.warn(TAG, "update check failed: " + e);
            }
        }).start();
    }

    private void installUpdate(String server, String file) {
        try {
            String url = server + "/api/files/download?path=" + Uri.encode(file);
            File target = new File(getContext().getExternalFilesDir(null), "update.apk");
            if (target.exists()) target.delete();
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null) req.addRequestHeader("Cookie", cookies);
            req.setTitle("Nexus-Update");
            req.setMimeType("application/vnd.android.package-archive");
            req.setDestinationUri(Uri.fromFile(target));
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            long id = dm.enqueue(req);
            toast("Update wird heruntergeladen …");

            BroadcastReceiver receiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                    context.unregisterReceiver(this);
                    boolean ok = false;
                    try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
                        ok = c.moveToFirst() && c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_SUCCESSFUL;
                    }
                    if (!ok || !target.exists()) {
                        toast("Update-Download fehlgeschlagen");
                        return;
                    }
                    Uri apk = androidx.core.content.FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", target);
                    Intent install = new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(apk, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(install);
                }
            };
            ContextCompat.registerReceiver(getContext(), receiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), ContextCompat.RECEIVER_EXPORTED);
        } catch (Exception e) {
            Logger.error(TAG, "update failed", e);
            toast("Update fehlgeschlagen: " + e.getMessage());
        }
    }

    private void enqueueDownload(String url, String userAgent, String file, String mimeType) {
        try {
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null) req.addRequestHeader("Cookie", cookies);
            if (userAgent != null) req.addRequestHeader("User-Agent", userAgent);
            if (mimeType != null && !mimeType.isEmpty()) req.setMimeType(mimeType);
            req.setTitle(file);
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, file);
            } else {
                req.setDestinationInExternalFilesDir(getContext(), Environment.DIRECTORY_DOWNLOADS, file);
            }
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            dm.enqueue(req);
            toast("Download gestartet: " + file);
        } catch (Exception e) {
            Logger.error(TAG, "download failed", e);
            toast("Download fehlgeschlagen: " + e.getMessage());
        }
    }

    private void writeToDownloads(String file, String mime, byte[] data) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, file);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new Exception("MediaStore insert failed");
            try (OutputStream out = resolver.openOutputStream(item)) {
                out.write(data);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(item, values, null, null);
        } else {
            File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) throw new Exception("no storage");
            dir.mkdirs();
            try (FileOutputStream out = new FileOutputStream(new File(dir, file))) {
                out.write(data);
            }
        }
    }

    /** RFC 5987 filename* first, as sent by Express for non-ASCII names */
    static String fileName(String url, String contentDisposition, String mimeType) {
        if (contentDisposition != null) {
            Matcher m = Pattern.compile("filename\\*\\s*=\\s*[Uu][Tt][Ff]-8''([^;]+)").matcher(contentDisposition);
            if (m.find()) return sanitize(Uri.decode(m.group(1).trim()));
            m = Pattern.compile("filename\\s*=\\s*\"?([^\";]+)\"?").matcher(contentDisposition);
            if (m.find()) return sanitize(m.group(1).trim());
        }
        return sanitize(URLUtil.guessFileName(url, contentDisposition, mimeType));
    }

    static String sanitize(String name) {
        String s = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return s.isEmpty() ? "download" : s;
    }
}
