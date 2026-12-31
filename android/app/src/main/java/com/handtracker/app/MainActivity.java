package com.handtracker.app;

import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    // A page of the app's own to open (a notification's: SentryWatchService.java): a computer's
    // remote recording page, there a Sentry alert's video, or the list of computers; Hand Tracker's
    // Cluster Call page, for a call ringing (ClusterCallService.java).
    static final String EXTRA_PAGE = "com.handtracker.app.PAGE";
    private static final Pattern PAGE = Pattern.compile(
            "^(remote\\.html|remote-client\\.html\\?rig=[A-Za-z0-9._*%-]{1,300}(#alert=\\d{1,15}-[a-z0-9]{1,8}(&take=[A-Za-z0-9._*%-]{1,600})?)?|cluster-call\\.html\\?in=hand-tracker)$");

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own native plugins (Capacitor's come from their packages). Hand Mouse has
        // only the hand mouse's: the PC link's key in the Keystore and its messages, this phone's
        // control, the Bluetooth mouse. Remote Recording has no hand mouse, Recording Converter
        // neither the hand mouse nor remote recording.
        // Cluster has neither either, only its way to the Pis (ClusterPlugin) and its updates of
        // this phone's apps (AppUpdatePlugin).
        boolean cluster = getResources().getBoolean(R.bool.cluster_app);
        // Cluster Call has only its own (ClusterCallPlugin: its calls, in its own code, so by name).
        boolean call = getResources().getBoolean(R.bool.cluster_call);
        // 3D Models has neither the hand mouse nor remote recording either: its AR (ModelArPlugin) and its way to
        // Cluster's devices (ClusterPlugin), for building models there.
        boolean models = getResources().getBoolean(R.bool.models_app);
        // Plant & Fungus Namer has none of those: only what every app has (its model's download, full screen).
        boolean plants = getResources().getBoolean(R.bool.plants_app);
        // Sign Reader neither.
        boolean signs = getResources().getBoolean(R.bool.signs_app);
        // Recipe Builder neither.
        boolean recipes = getResources().getBoolean(R.bool.recipes_app);
        boolean converter = getResources().getBoolean(R.bool.recording_converter) || cluster || call || models || plants || signs || recipes;
        // (Hand Tracker itself: none of the apps of its own)
        boolean full = !converter && !getResources().getBoolean(R.bool.remote_recording) && !getResources().getBoolean(R.bool.hand_mouse);
        registerPlugin(RemotePlugin.class);
        // (every app: full screen and picture-in-picture for its main view, a call or a camera: screen-modes.js)
        registerPlugin(ScreenPlugin.class);
        // (every app too: XR glasses plugged into the phone, their head tracking and their own screen: glasses.js, glasses-view.js)
        registerPlugin(GlassesPlugin.class);
        // (and VITURE's Pro Neckband's own camera, which it doesn't list to apps: only there)
        registerPlugin(NeckbandCamera.class);
        // Cluster Call's calls (src/calls: by name): in Cluster Call, and in Cluster (its Call tab) and Hand Tracker (its
        // Cluster Call page, at the top of its own: the user, 2026-11-29); which of them takes the phone's calls: CallHost.java.
        if (call || cluster || full) {
            try {
                registerPlugin(Class.forName("com.handtracker.app.ClusterCallPlugin").asSubclass(com.getcapacitor.Plugin.class));
            } catch (ClassNotFoundException ignored) {
                // (a build without it)
            }
        }
        // (Hand Tracker's Cluster page, at the top of its own: your devices running Cluster's service, as Cluster has them)
        if (full || models) registerPlugin(ClusterPlugin.class);
        // (the parts Hand Tracker's APK leaves out to be smaller, downloaded the first time they're wanted: app-parts.js;
        // the user, 2026-12-12)
        if (full) registerPlugin(AppPartsPlugin.class);
        // 3D Models' own AR with ARCore (src/ar: Hand Tracker's and 3D Models', so by name): models in the room, scans
        // with depth
        if (full || models) {
            try {
                registerPlugin(Class.forName("com.handtracker.app.ModelArPlugin").asSubclass(com.getcapacitor.Plugin.class));
            } catch (ClassNotFoundException ignored) {
                // (a build without it)
            }
            // ...and COLMAP + OpenMVS on the phone itself (src/photogrammetry: by name)
            try {
                registerPlugin(Class.forName("com.handtracker.app.PhotogrammetryPlugin").asSubclass(com.getcapacitor.Plugin.class));
            } catch (ClassNotFoundException ignored) {
                // (a build without it)
            }
        }
        if (cluster) {
            registerPlugin(ClusterPlugin.class);
            registerPlugin(AppUpdatePlugin.class);
            // This phone as a member of the cluster (MemberPlugin) and its FTP link to the Pis' shared folders (FtpPlugin):
            // only in the Cluster app's own code, so by name.
            for (String name : new String[] {"com.handtracker.app.MemberPlugin", "com.handtracker.app.FtpPlugin"}) {
                try {
                    registerPlugin(Class.forName(name).asSubclass(com.getcapacitor.Plugin.class));
                } catch (ClassNotFoundException ignored) {
                    // (a build without it)
                }
            }
        }
        if (!getResources().getBoolean(R.bool.remote_recording) && !converter) {
            registerPlugin(UdpPlugin.class);
            registerPlugin(PhoneControlPlugin.class);
            registerPlugin(BtHidPlugin.class);
        }
        if (!getResources().getBoolean(R.bool.hand_mouse) && !converter) {
            registerPlugin(NatNetPlugin.class);
            registerPlugin(RigServerPlugin.class);
            registerPlugin(SentryWatchPlugin.class);
            registerPlugin(BtLinkPlugin.class);
        }
        super.onCreate(savedInstanceState);
        // (the page's asks for the camera and the microphone, each answered once: MediaPermissionChromeClient)
        if (getBridge() != null) getBridge().getWebView().setWebChromeClient(new MediaPermissionChromeClient(getBridge()));
        // Tracking and recording shouldn't be cut off by the screen timing out. (Cluster Call: only during a call, its own.)
        if (!call) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // A video asked for (a take's ▶, an alert's notification) plays once it has come.
        if (getBridge() != null) getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
        if (savedInstanceState == null) openPage(getIntent());
        // Back: the page before this one in the app (the list of computers, a computer's page,
        // its settings), as in a browser; only from the first page does it leave the app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView web = getBridge() == null ? null : getBridge().getWebView();
                if (web != null && web.canGoBack()) {
                    web.goBack();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }

    // Picture-in-picture (ScreenPlugin): small by itself as you leave the app, while the page asks for that (Android 12
    // on does it itself), and the page told when it goes small or comes back.
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        ScreenPlugin screen = ScreenPlugin.current();
        if (screen != null) screen.onUserLeaveHint(this);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration newConfig) {
        super.onPictureInPictureModeChanged(inPip, newConfig);
        ScreenPlugin screen = ScreenPlugin.current();
        if (screen != null) screen.onPip(inPip);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openPage(intent);
    }

    // The page a notification asks for, in place of what's showing (not again from Recents).
    private void openPage(Intent intent) {
        String page = intent == null ? null : intent.getStringExtra(EXTRA_PAGE);
        if (page == null || !PAGE.matcher(page).matches() || getBridge() == null) return;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        intent.removeExtra(EXTRA_PAGE);
        String url = getBridge().getLocalUrl() + "/" + page;
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(url));
    }
}
