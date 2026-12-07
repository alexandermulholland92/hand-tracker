package com.handtracker.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.webkit.PermissionRequest;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

// The page's asks for the camera and the microphone (getUserMedia), each answered once. Capacitor's own handler keeps
// one answer at a time, so two asks close together (the camera and the microphone, or two cameras) left the first one
// never answered and answered the second twice, which closes the app with "Either grant() or deny() has been already
// called" (the LG Wing, 2026-12-05, opening Hand Tracker). Now an ask the phone already allows is answered at once, as
// Capacitor's would be, and while the phone asks the person, other asks wait for that answer.
final class MediaPermissionChromeClient extends BridgeWebChromeClient {
    private final Bridge bridge;
    private final List<PermissionRequest> waiting = new ArrayList<>();

    MediaPermissionChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    // (what Capacitor asks the phone for, for an ask of the page's)
    private static List<String> needs(PermissionRequest request) {
        List<String> needs = new ArrayList<>();
        List<String> what = Arrays.asList(request.getResources());
        if (what.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) needs.add(Manifest.permission.CAMERA);
        if (what.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
            needs.add(Manifest.permission.MODIFY_AUDIO_SETTINGS);
            needs.add(Manifest.permission.RECORD_AUDIO);
        }
        return needs;
    }

    private boolean allowed(PermissionRequest request) {
        for (String permission : needs(request)) {
            if (ContextCompat.checkSelfPermission(bridge.getContext(), permission) != PackageManager.PERMISSION_GRANTED) return false;
        }
        return true;
    }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        if (allowed(request)) {
            request.grant(request.getResources());
            return;
        }
        waiting.add(request);
        // (the phone is asking already: this one is answered with that answer)
        if (waiting.size() > 1) return;
        super.onPermissionRequest(new Together(request, needs(request)));
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
        waiting.remove(request);
        super.onPermissionRequestCanceled(request);
    }

    // The phone's answer, for every ask waiting on it: one it allows now is granted, one that needed only what was
    // asked is refused, and one that needs more is asked for again.
    private void answered(List<String> asked) {
        List<PermissionRequest> all = new ArrayList<>(waiting);
        waiting.clear();
        for (PermissionRequest request : all) {
            if (allowed(request)) request.grant(request.getResources());
            else if (asked.containsAll(needs(request))) request.deny();
            else onPermissionRequest(request);
        }
    }

    // What Capacitor's handler answers: the first ask, standing for all that wait with it (an answer that comes twice
    // finds none waiting the second time).
    private final class Together extends PermissionRequest {
        private final PermissionRequest first;
        private final List<String> asked;

        Together(PermissionRequest first, List<String> asked) {
            this.first = first;
            this.asked = asked;
        }

        @Override
        public Uri getOrigin() {
            return first.getOrigin();
        }

        @Override
        public String[] getResources() {
            return first.getResources();
        }

        @Override
        public void grant(String[] resources) {
            answered(asked);
        }

        @Override
        public void deny() {
            answered(asked);
        }
    }
}
