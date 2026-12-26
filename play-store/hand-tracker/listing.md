# Hand Tracker: Google Play listing (draft, 2026-11-30)

The bundle: `npm run android:aab` → `dist/HandTracker-<version>-unsigned.aab` (the "play" flavor, scripts/build-play.js),
built from what's committed. Sign it with your own upload key before uploading, as with Hand Mouse's:

    jarsigner -keystore <your upload keystore> dist/HandTracker-1.1.0-unsigned.aab <its alias>

Google Play's Hand Tracker is the app you install yourself without its hidden dashboard features (Capture Sessions and
Live Rigs). Its package is com.handtracker.app, as the APK's is, but the APK is signed with another key: a phone with
the APK installed must uninstall it before installing Hand Tracker from Google Play (its settings go with it).
The version code is 1 (android/app/build.gradle): raise it for each upload after the first.

## App name (30 characters max)

Hand Tracker

## Short description (80 characters max)

Hand tracking and motion capture by camera, plus touch-free phone control.

(74 characters)

## Full description (4,000 characters max)

Hand Tracker follows your hands with your phone's camera: 21 points on each hand, both hands at once, as you move. Use it to capture hand motion for animation, robotics and research, to control your phone or computer without touching it, and to run camera rigs from your phone.

TRACK YOUR HANDS
• Both hands at once, each with its skeleton and its gesture.
• Gestures: pinch, OK, thumbs up and down, fist, open palm, peace, point, rock on, call me, finger counting and more, plus your own.
• Far-away hands (up to about 5 m), black gloves, square crop, zoom (the camera's, or just your view) and turning the picture for a camera on its side.
• A 3D view of each hand at its real size.

MOTION CAPTURE
• Record a take, then save it as JSON, CSV, BVH, GLB, C3D, TRC, NPZ or MCAP (ROS 2), for Blender, Unity, Unreal, Maya, MotionBuilder, OpenSim, MATLAB, Python and ROS.
• Record video with the tracking drawn on it, track a video file instead of the camera, and convert videos and recordings to other formats.

TOUCH-FREE CONTROL
• Control this phone by hand: move a pointer over any app, tap, swipe, scroll and type, with a small camera window in a corner.
• Use your phone as your computer's mouse and keyboard over Bluetooth, or over Wi-Fi with the free Hand Tracker app on your computer.
• Gesture actions: a gesture presses keys or does what you choose.
• Browse websites by hand.

CAMERA RIGS AND YOUR DEVICES
• Remote recording: start, stop and watch the cameras of your own computers and Raspberry Pis (webcams, Luxonis OAK, Kinect and more) from your phone, or use the phone as one of their cameras.
• Sentry mode: alerts when something moves or an animal appears in a camera's picture.
• Baby monitor: alerts for loud sounds and crying.
• Cluster: your Raspberry Pis and computers in one place.
• Cluster Call: video calls between your own devices, and with people you invite with a link.
• OptiTrack Motive's live data on your network.

AND MORE
• Theremin mode: play music by moving your hands.
• Plant namer (beta): names the plant or fungus in the picture.
• Sign Reader (beta): reads everyday signs and fingerspelling of American Sign Language and writes them as captions.

PRIVATE BY DESIGN
• Hand tracking runs on your phone. Your camera's pictures aren't sent anywhere unless you use a feature that sends them to your own devices or a call.
• No account, no ads, no analytics, no trackers.
• Hand control uses Android's Accessibility service only to tap, swipe and type for you while you've started it. It reads nothing on screen except the text box you're typing in, and nothing it does leaves your phone. The app explains this and asks you before opening the Accessibility settings.

Privacy policy: https://hand-tracker.com/privacy-hand-tracker

## Category

Tools (or: Productivity)

## Tags / keywords to pick in the Console

hand tracking, motion capture, gesture control, touch-free, mocap, camera

## Pictures

- App icon: play-store/hand-tracker/icon-512.png (512 × 512; Hand Tracker's icon, the one Hand Mouse shares)
- Feature graphic: play-store/hand-tracker/feature-graphic.png (1024 × 500)
- Phone screenshots: still needed, at least 2 (taken on the phone: both hands tracked with their labels; the motion capture export; the pointer over another app; remote recording's cameras).

## Accessibility declaration (Play Console → App content → Accessibility API)

Hand Tracker is not marked an accessibility tool (isAccessibilityTool="false": hand control is one of its features, and the app's main purpose is hand tracking and motion capture). Its hand control lets people use their phone without touching the screen: the camera follows their hand, and the accessibility service performs the taps, long presses, swipes, global actions (Back, Home, Recents) and media/volume keys they make with hand gestures, and types into the focused text box. It retrieves only the focused text field (typeViewFocused events) so it can type into it. It acts only while the user has started "Control this phone" in the app. No data from the service is collected, stored, or shared. The app shows a notice explaining this, with "Agree and open Accessibility" and "Not now", before it opens the Accessibility settings, each time.

Video to record: open Hand Tracker → the "Control your PC" card's "Control this phone" → tap "2. Turn on hand control in Accessibility" → show the notice → Agree → turn it on → Start controlling this phone → tap, scroll and type in another app by hand.

## Foreground service declarations

- Camera (PhoneControlService): keeps following the user's hand with the camera while they use other apps (the hand-controlled pointer); it shows a notification while it runs and stops when the user taps × on the camera window or stops it in the app.
- Special use (SentryWatchService): "Watching your own computers for Sentry mode alerts while the app is in the background": asks the user's own computers (remote recording's list) for new Sentry alerts and shows them; on only while the user has it turned on, with a notification.
- Special use (ClusterCallService): "Ready for video calls from the user's own devices over their Tailscale network, while the app is in the background": keeps the app's small call service listening so the user's other devices can ring this phone; on only while the user has it turned on, with a notification.

## Full-screen intent (Play Console → App content)

Used to show an incoming Cluster Call over the lock screen. Calling isn't Hand Tracker's core function, so answer that it isn't: on Android 14 and later the permission is then off by default for Google Play's installs, and calls ring as a notification instead (the user can allow it in Android's settings for the app).

## Display over other apps

Draws the pointer and a small camera window over other apps while the user controls the phone by hand.

## Data safety form (suggested answers; check them against the privacy policy)

- Data collected: only for Cluster Call with devices outside Tailscale, and only if the user uses it:
  - Personal info → Name: the names the user gives their devices and invites, kept on hand-tracker.com's meeting point until removed. Optional; for app functionality; not shared; not used for anything else.
  - Device or other IDs: each device's own random call id, for app functionality.
- Not collected: camera pictures and microphone sound (processed on the phone; a call's picture and sound are end-to-end encrypted, through Cloudflare's relay only when needed, which can't read them); recordings (saved on the phone); location (Android 11 and older ask for it only to find Bluetooth devices; it isn't used).
- Data shared: none. (Alerts sent through ntfy go to the ntfy server the user chose, at their request.)
- Is data encrypted in transit? Yes (the meeting point is HTTPS/WSS; calls are WebRTC, encrypted).
- Can users request data deletion? Yes: removing an invite or paired device in the app deletes it from the meeting point.

## Content rating

Fill in the IARC questionnaire: no violence; users can communicate (Cluster Call: video calls with the user's own devices and people they invite with a link, no public discovery); no ads, no purchases.

## Target audience

18+ (or 13+); not designed for children.

## App access

All functions are available without an account or login. Some need the user's own other devices (a computer with the Hand Tracker app for controlling it over Wi-Fi or remote recording; a Raspberry Pi for Cluster); the rest work on the phone alone.

## Ads

No ads.
