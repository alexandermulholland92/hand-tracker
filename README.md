# Hand Tracker

Real-time tracking of **both hands** from a webcam (MediaPipe Hands, 21 landmarks per hand), with a live 3D view, gesture and finger-curl readouts, **motion capture export in 8 formats**, **video recording**, and a **video converter** that opens nearly any video format and exports **36 formats**. Runs as a Windows or Linux desktop app, an Android app, or in a browser.

## Run it

**On the web:** open **https://hand-tracker.com** in Chrome, Edge or Safari, on a computer or a phone. Nothing to install, and tracking runs entirely on your device; no video leaves it. Its **Download** menu (top right) has each app for each device, from the [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release, and shows how to install the one picked as it downloads.

**Windows app:** double-click `dist/HandTracker-1.1.0-portable.exe`. Nothing to install; it works offline.

**Linux app** (Ubuntu, Debian, Mint and others that install `.deb` packages): run `sudo apt install ./dist/hand-tracker_1.1.0_amd64.deb`, then open **Hand Tracker** from the app menu or run `hand-tracker`. It works offline and does everything the Windows app does except open OptiTrack `.tak` takes, which needs Motive, and Motive only runs on Windows (export a take from Motive as C3D and open that instead). Motive's live data does work. To remove it: `sudo apt remove hand-tracker`.

**Mac app** (macOS 12 or later): from the [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release, `HandTracker-<version>-mac-arm64.dmg` for Apple silicon Macs (M1 and later) or `HandTracker-<version>-mac-x64.dmg` for Intel Macs. Open it and drag **Hand Tracker** into Applications. It isn't signed with an Apple Developer ID, so the first time macOS won't open it: try once, then open it from System Settings → Privacy & Security → **Open Anyway** (or run `xattr -dr com.apple.quarantine "/Applications/Hand Tracker.app"` in Terminal). macOS then asks before Hand Tracker uses the camera (and the microphone, for videos with sound); the hand mouse and floating keyboard need it turned on under Privacy & Security → Accessibility. Without a Developer ID, macOS asks for these again after each update. It does everything the Linux app does. It's built and checked on GitHub's Macs, but hasn't been tried on a real Mac yet.

**iPhone and iPad:** `HandTracker-<version>-ios-unsigned.ipa`, sideloaded with your Apple ID; see [iPhone and iPad app](#iphone-and-ipad-app).

**Raspberry Pi** (Pi 4 or 5 with 64-bit Raspberry Pi OS, and other 64-bit ARM Linux boards): the same, with the ARM package: `sudo apt install ./hand-tracker_1.1.0_arm64.deb` from the [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release. Tracking uses the Pi's GPU and starts with the Lite model (it's quicker on a Pi; Full is in Model). OAK cameras work on a Pi too. The hand mouse and floating keyboard work on Raspberry Pi OS's own (Wayland) desktop, through a virtual mouse and keyboard the package lets the person logged in at the screen use (and Raspberry Pi Connect's screen sharing keeps working); typing types the keys of a US keyboard. A Pi 5 is recommended; a Pi 4 tracks more slowly.

**Download the latest build:** every change to `main` rebuilds the apps on GitHub and puts them on the [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release (`.github/workflows/build-apps.yml`). When GitHub has no Mac free to build them, the Mac and iPhone files stay the ones that were there, and the release says which build they're from. Each APK built there installs over the last one, but it's signed with a different key from one built on your PC, so Android only installs it over a PC-built copy after that copy is uninstalled (and the other way round). The same happens whenever GitHub drops the saved key (after a week with no builds, or sooner when its cache fills up). To fix the key for good, save a `debug.keystore` as the repository secret `ANDROID_DEBUG_KEYSTORE` (base64; *Settings → Secrets and variables → Actions → New repository secret*): every build is then signed with it, and saving your PC's own (`%USERPROFILE%\.android\debug.keystore`; in Git Bash, `base64 -w0 ~/.android/debug.keystore | clip` copies it) makes GitHub's and your PC's APKs install over each other. The build's log shows which key it signed with (*Signing key in use*).

**Android app:** install `dist/HandTracker-1.1.0.apk` on your phone, or `HandTracker32-<version>.apk` on a phone or tablet that runs only 32-bit apps (see [Android app](#android-app) below).

**Hand Mouse**, **Remote Recording**, **Recording Converter**, **3D Models**, **Plant & Fungus Namer**, **Cluster** and **Cluster Call** are apps of their own, for every one of these (Windows, Mac, Linux and Raspberry Pi, Android, iPhone and iPad), from the same release: the hand mouse alone (`HandMouse-*`, `hand-mouse_*.deb`; see [Hand Mouse](#hand-mouse)), remote recording alone, controlling camera rigs or being one (`RemoteRecording-*`, `remote-recording_*.deb`; see [Remote Recording](#remote-recording-app)), the Recording Converter alone (`RecordingConverter-*`, `recording-converter_*.deb`; see [Recording Converter](#recording-converter-app)), 3D models built from pictures (`3DModels-*`, `3d-models_*.deb`; see [3D Models](#3d-models)), the plant and fungus namer alone (`PlantFungusNamer-*`, `plant-fungus-namer_*.deb`; see [Plant & Fungus Namer](#plant--fungus-namer-beta)), your computers, Pis and phones in one place (`Cluster-*`, `hand-tracker-cluster_*.deb`, and `Cluster32-*.apk` for phones and tablets that run only 32-bit apps; see [Cluster](#cluster)) and video calls between your own devices (`ClusterCall-*`, `cluster-call_*.deb`; see [Cluster Call](#cluster-call)). Each installs next to Hand Tracker. Hand Tracker's own page has **3D Models ↗**, **Plant & Fungus Namer ↗**, **Cluster Call ↗** and **Cluster ↗** at its top, beside the Recording Converter and Remote Recording, on the website and in the apps.

**From source** (Node.js 18+):

```bash
npm install
```

```bash
npm start
```

**In a browser, from source:** run `npm run web` and open http://localhost:8080. Browsers only allow the camera on `localhost` or `https`, so opening `index.html` directly from disk won't work.

Video import and export work in all three: the Windows, Mac and Linux app converts with its bundled ffmpeg; the website and the Android app use ffmpeg.wasm, which runs on the device (nothing is uploaded) and downloads once, about 32 MB, the first time it's needed, together with the device's own video encoders for HEVC, AV1 and AVIF (most phones have an HEVC one; Chrome has an AV1 one). The desktop app is faster. Only the Windows app can open OptiTrack `.tak` takes.

## Features

- **Two hands at once**: each hand gets its own card (Left in blue, Right in orange), an on-screen label with its gesture, a 3D skeleton and a simulated robot gripper. A *Both Hands* panel shows the distance between the wrists. Choose *Track: 1 hand* for a little extra speed.
  - The Left/Right labels are their normal size with a hand at arm's length or closer (a little bigger on a phone, whose screen is small), and grow as it moves further away (up to twice the normal size; 1.6 times on a phone, where the picture is small), so they can still be read from across the room. How far away is judged from the hand's size in the picture.
  - A hand's card stays in place, with its values blank, while the hand is out of view, so the cards and the Both Hands panel don't jump about as hands come and go.
- **Steady tracking**: every landmark is smoothed with a One Euro filter, which holds a still hand steady but follows fast movement closely, so the skeleton doesn't shake and gesture labels don't flicker. It was tuned on recorded hand movement: the skeleton trails a moving hand by about 50 ms (it used to be about 160 ms), with about 30% less error. Each hand keeps its Left/Right label unless MediaPipe disagrees for several frames in a row and, on average, over the whole time the hand has been tracked, so a few doubtful frames never swap it.
- **Far-away hands**: MediaPipe's hand detector was trained on hands within about 2 m. Turn on *Far-away hands* and a body model (MediaPipe Pose, lite) finds your wrists first, then the hand detector looks just around them, so hands are found up to about 5 m away. *Look for* picks both hands, the higher hand, or one side; *Raised hands only* ignores a hand hanging below its elbow (handy for gestures). Once a hand is found, a square follows it and the body model rests. Left and right come from the body, which is far more reliable at a distance. Adapted from depthai_hand_tracker's Body Pre Focusing.
- **Black gloves** (More settings): MediaPipe's hand detector learned hands from skin and hardly ever finds one in a black or dark glove. With *Black gloves* on, it's given a copy of the picture in which each spot shows how much darker it is than its surroundings, in skin colour, so a dark glove looks like a light, shaded hand in dim or bright light alike. The picture on screen doesn't change. On photos of real hands turned into black gloves it found 29 of 32 hands (none without it), with Left and Right right and the joints within about 4% of the hand's length. Bare hands are found less well while it's on, so turn it off without gloves. It's remembered, and doesn't apply to OAK cameras (they find hands on the camera).
- **Rotate**: turn the picture 90° right, 180° or 90° left (or press `T` to turn it another 90° right), for a camera mounted on its side or upside down. It's turned before tracking, so gestures, the hand mouse, recordings and motion capture all follow the turned view. Remembered for each camera and each video, and it works for webcams, windows, video files and OAK cameras.
- **Square crop**: track only the centre square of the picture. The hand detector works on squares, so a small or distant hand in the middle gets a bigger view.
- **Zoom** (beside *Rotate*): the camera zoomed, 1.5× to 4×: its own zoom where it has one (a phone's, some webcams'), else the middle of its picture, which is then what's tracked, shown and recorded, so hands further away come out bigger. Remembered for each camera. To look closer without changing what's tracked, zoom what you see: pinch, Ctrl+scroll (a trackpad's pinch) or double-click the picture, and drag it about; its button at the top sets it back. A tile in *Several cameras* zooms the same way.
- **Picture in picture** (*View*, off unless turned on): once the picture is scrolled out of sight it's drawn small over the page, so you see what the settings further down are changing as you change them. It shows whatever you're changing: the main picture, the tile whose settings you touched last with several cameras on, or a camera whose ⚙ is open in the Cameras card. Drag it anywhere in the window; pull a corner or an edge, pinch it, or press + and − to make it bigger or smaller (the picture keeps its shape). Where it is and how big are remembered.
- **Pause** (Space or the button) freezes the live picture and tracking.
- **What's drawn** (the *Show* buttons, keys 1–7 and F): a box around each hand turned with it, the skeleton, left/right, confidence (how sure the tracker is of left or right, on average since the hand was found; with an OAK camera, also of the hand itself), the gesture, the distance to each hand (OAK-D depth cameras), the body and search area in far-away mode, and the FPS counter. Recorded video shows the same.
- **Camera controls**: choose the camera, resolution (640×480 to 1920×1080) and model (Lite for speed, Full for accuracy). Full is the default on a PC: on real hands it lost them in a third as many frames as Lite, for a few milliseconds more per frame. Phones and a Raspberry Pi start with Lite. Settings are remembered.
- **Several cameras at once**: with two or more cameras connected, choose *Several cameras at once…* in the camera list and pick up to four (every camera found is ticked, OAK cameras first, except one you've unticked before; only the ticked ones start). Their grid takes the main view's place while they run (*Close* brings it back). Each gets its own tile and its own tracker, and a **role**: where the camera is worn (*Head*, *Chest*, *Left wrist* or *Right wrist*, given in order at first) or where it stands around the scene (*North*, *South*, *East* or *West*; pick another under its tile, and a camera that had it swaps; remembered for each camera). The tiles sit in a grid by role, two to a row: head, chest, left wrist, right wrist, so changing a camera's role moves it; a single camera takes the whole grid, and the roles with no camera are listed under it (*Not connected: …*). Each tile takes its camera's shape: a phone held upright gives a tall tile, not a wide one with black bars. Under each tile, **⟳** turns that camera's picture (and its tracking) 90° at a time and **Flip** mirrors it, each camera on its own and remembered for it: every camera starts mirrored like a selfie, OAK cameras too (flipping only changes the look: the left hand stays the left). Motion capture records them all together on one clock, each hand named after its camera's role (*Head Left*, *Chest Right*…; *Cam 1 Left* for a camera set to *No role*), and the recording lists each camera with its role. Each camera runs slower than one camera alone would. Luxonis OAK cameras can be among them (Windows, Mac and Linux app, after the [OAK setup](#luxonis-oak-cameras)): each one plugged in is listed, its hands are found on the camera itself, and they're started one after another. So can a [Kinect for Xbox One](#kinect-for-xbox-one) (Linux and Windows app), with its depth, infrared, bodies and microphones, and a [PlayStation 4 camera](#playstation-4-camera) (Linux and Windows app), with both its lenses and their depth.
  - **More settings and Overlay apply to every camera** while several run: *Square crop*, *Far-away hands* (and what it looks for), *Black gloves*, *Readable text*, the *Show* buttons and *Overlay*, changed at any time. *Pause* pauses every camera's tracking. Each tile draws the same tags as a single camera, sized by distance. OAK cameras find their own hands, so turning *Far-away hands* on or off starts each OAK camera again in that mode, and *Square crop*, *Black gloves* and *Readable text* don't apply to them. *Readable text* is only run in a tile while it's on (one text reader per camera).
- **Track a video file** instead of the camera: *Open Video…* accepts MP4, MOV, MKV, WebM, AVI, MPEG, WMV, FLV, 3GP, Ogg, MPEG-TS, MXF, DV, ProRes, GIF and more; see [Tracking a video file](#tracking-a-video-file). Android phone selfie videos, which are saved mirrored, are flipped back automatically; for any other video where Left and Right come out swapped, turn on *Mirrored video*.
- **Several videos at once**: choose more than one video in *Open Video…* (a capture rig's cameras, say) and they're tracked in turn and synced from the hand movement in them, their motion capture saved on one shared clock. Videos that don't line up can go to a motion capture queue and to the Recording Converter's export queue instead; see [Several videos at once](#several-videos-at-once).
- **Convert any video**: the Recording Converter's *Open Video…* opens nearly any video and converts it to any of 36 formats, one at a time or several in a queue; see [Converting videos](#converting-videos).
- **Mirror view with readable text**: front (selfie) cameras and webcams are shown mirrored so movements feel natural; rear cameras and video files are shown as they are. The Mirror button switches it, and the app remembers your choice for each camera. Times in the picture, like a clock or a timestamp, are always shown the right way round: the app finds them with on-device OCR (tesseract.js, bundled) and flips them back. Other text (signs, screens, printing) reads backwards unless you turn on the optional **Readable text** button (off by default; your choice is remembered), which flips all text back. The app's own labels are always drawn the right way round. To avoid flipping things that only look like text (cloth, shadows, stripes), an area is only shown the right way round once it has been read as text in three scans running, so real text straightens about a second after it appears. Anything read on or right next to a hand is ignored too (OCR takes an OK sign's ring for an "O"), so no flipped patch is left behind when the hand moves away.
- **Gestures**: pinch, OK sign (thumb and index in a ring, the other fingers out), thumbs up, fist, open palm, finger counting (*Two*: thumb and index out, like an L; *Three*: thumb, index and middle; *Four*: four fingers up with the thumb folded in; one is *Point* and five is *Open Palm*), peace (at any angle, upright, leaning or on its side), rock on, call me, shaka, point, thumbs down, *live long and prosper* (the Vulcan salute: fingers in two pairs with a V between the middle and ring fingers) and *the bird* (only the middle finger raised, pointing up or sideways but not down, with the hand facing the camera rather than side-on; sideways counts so it still works on a phone held on its side), plus palm yaw/pitch/roll and per-finger curl. Call Me and Shaka are the same hand shape: rocking the wrist back and forth makes it Shaka, holding it still is Call Me. A label must hold for a few frames before it changes, so it doesn't flicker. Gestures are judged mostly by how far each fingertip reaches from the wrist (in palm lengths), which holds up on real hands better than finger-bend angles do; the rules are checked against 202 hands measured from real photos (`scripts/fixtures/gesture-hands.json`) and were tuned on a live webcam session.
- **Recording Converter** (header link or *File → Open Recording Converter*): opens hand recordings (JSON, CSV, BVH, NPZ, GLB, MCAP), **C3D** and TRC files, and **OptiTrack `.tak`** takes. You can play them back, browse the frames, and convert them to every other motion format, or to any of the 36 video formats, one at a time or several in a queue; see [Viewing and converting recordings](#viewing-and-converting-recordings).
- **Recovers from camera dropouts**: if the camera stops sending frames, the app shows a notice and reconnects automatically.
- **3D view**: *Hand shape: Real size* draws each hand at its real size and shape in metres (MediaPipe's world landmarks), and with an OAK-D at its measured distance; *From the picture* shows it as the camera sees it. *View* can rotate or swing back and forth by itself.
- **Control your PC** (Windows, Mac and Linux app): a hand mouse, a floating keyboard and gesture actions. The Android app can do the same to a PC over Wi-Fi, or to the phone itself, and the computer or phone can work an iPhone or iPad as its Bluetooth mouse; see [Control your PC](#control-your-pc).
- **Luxonis OAK cameras** (Windows, Mac and Linux app): tracking on the camera itself, with each hand's distance on an OAK-D; see [Luxonis OAK cameras](#luxonis-oak-cameras).
- **Theremin** (*Theremin* beside *Mirror*): your hands play a theremin in front of the camera, its sound in what's recorded; see [Theremin](#theremin).
- **Plant & Fungus Namer (beta)** (**Plant & Fungus Namer ↗** at the top): names the plant or fungus your camera sees, or in a photo or video you open; see [Plant & Fungus Namer (beta)](#plant--fungus-namer-beta).
- **3D Models** (**3D Models ↗** at the top): build a 3D model of an object from pictures, a video or a depth camera, look around it with your hands and save it in six formats; see [3D Models](#3d-models).
- **XR glasses** (*Glasses* beside a picture or a 3D view): VITURE's glasses plugged into a computer or a phone show it over the whole of their screen, staying where it is as you turn your head, in real 3D in their 3D mode; and the Android app runs on VITURE's Pro Neckband; see [XR glasses (VITURE)](#xr-glasses-viture).
- **Sentry mode and the baby monitor** (remote recording's page, hidden until its title is tapped five times): a camera rig watches for movement or listens for crying while nobody's there, and alerts your phone; see [Sentry mode](#sentry-mode) and [Baby monitor](#baby-monitor).
- **Appearance** (More settings): how every page looks, *Glassy dark* until another is chosen, or *Auto* (the device's own light or dark), *Polished dark*, *Light* or *Bright and colorful*. Remembered on each device, for each app; every window of the app follows a change at once.
- **Without WebGL**: where the browser has none (Chrome 159 and later with graphics acceleration off, or no graphics card it can use), MediaPipe's own hand and body models run on the processor instead (converted to ONNX as they load, run in ONNX Runtime's WebAssembly build, with the same hands to about half a pixel on MediaPipe's test photos), and the 3D view, 3D Models' viewer and a Kinect's bodies and faces are drawn and found there too. On the website, in the apps and in the Chrome extension.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `R` | Start / stop video recording |
| `M` | Start / stop motion capture |
| `O` | Toggle the skeleton overlay |
| `Space` | Pause / resume |
| `T` | Turn the picture another 90° right |
| `1`–`7`, `F` | Show or hide: hand box, skeleton, left/right, confidence, gesture, distance, body & search area, FPS |
| `Ctrl+Alt+M` | Hand mouse on / off (from any app, even with Hand Tracker minimized) |
| `Ctrl+Alt+K` | Floating keyboard on / off (from any app) |

## Motion capture export

Press **Start Motion Capture**, do the movement, press **Stop**, then pick formats in the *Export Motion Capture* panel. Both hands are recorded on one shared clock.

| Format | Opens in | Contents |
| --- | --- | --- |
| **JSON** | Anything; the Recording Converter | Everything: 21 joints per frame with position, orientation, velocity and acceleration, plus trajectories and task phases; each frame also has `world_joints`, the hand's real shape in metres, and with an OAK-D `distance_mm`; with OAK cameras in *Several cameras at once*, `imu`: each one's motion sensor readings on the take's clock |
| **CSV** | Excel, Google Sheets, pandas, MATLAB | One row per hand per frame. Columns: `hand, frame, t, phase`, the wrist's camera-frame position (`wrist_world_x/y/z`), the palm quaternion, x/y/z for all 21 joints relative to the wrist (`wrist_x` … `pinky_tip_z`), and `image_width, image_height`; then the real shape in metres (`wrist_real_x` … `pinky_tip_real_z`) and, with an OAK-D, `distance_x_mm, distance_y_mm, distance_z_mm`. Can be imported back (see below) |
| **BVH** | Blender, Maya, MotionBuilder, Cinema 4D; Unity/Unreal via Blender | Animated skeleton, one file per hand (`…-left.bvh`, `…-right.bvh`) |
| **GLB** (glTF 2.0) | Blender, three.js, Unity, Unreal, Windows 3D Viewer | Animated 3D hands (joints and bones) that play straight away |
| **C3D** | Vicon Nexus, Qualisys, Visual3D, Mokka, ezc3d | 42 3D markers (21 per hand); frames where a hand wasn't visible are marked invalid |
| **TRC** | OpenSim | The same 42 markers as a text table |
| **NPZ** | Python / NumPy (`np.load`) | Per hand: `left_t`, `left_joints` (T×21×3), `left_wrist`, `left_palm_quat`, `left_phase`, `left_real_joints` (T×21×3, metres), with an OAK-D `left_distance_mm` (T×3); plus `joint_names`, `parents` |
| **MCAP** (ROS 2) | `ros2 bag play`, RViz, Foxglove | ROS 2 messages: each hand's 21 joints as a `geometry_msgs/PoseArray` on `/hand_tracker/<hand>/joints` (each joint's x axis along its bone, the wrist's the palm's), and the skeletons as a `visualization_msgs/MarkerArray` on `/hand_tracker/skeleton` (spheres and lines, a colour per hand), one message per recorded frame, timed from when the take was recorded. With *Several cameras at once*, each OAK camera's motion sensor (accelerometer and gyroscope, about 100 readings a second) as `sensor_msgs/Imu` on `/hand_tracker/<camera>/imu`. In the Windows, Mac and Linux app, the video recorded with it too, as JPEG pictures (`sensor_msgs/CompressedImage`, at most 960 wide) on `/hand_tracker/<camera>/image/compressed`, each at the moment it was taken: a remote recording take's cameras' videos, or *Record Video*'s while it recorded alongside the capture. The whole recording is attached (`hand_tracker.json`), which is what Hand Tracker reads back |

Units and axes:

- **JSON, CSV and NPZ** keep MediaPipe's raw units: x and y as fractions of the image width/height, and z as relative depth. The joint positions are relative to the wrist.
- **BVH, GLB, C3D, TRC and MCAP** are converted to real-world-style units: BVH in cm, GLB and MCAP in m, C3D and TRC in mm. They use right-handed axes: Y-up for BVH, GLB and TRC; Z-up for C3D; ROS's axes for MCAP (frame `hand_tracker`: x away from the camera, y to the left, z up).
- The real shape (`world_joints`, `…_real_…`) is MediaPipe's own estimate of the hand in metres, around the hand's centre (x right, y down, z away from the camera). An OAK-D's `distance_mm` is measured: the wrist's position from the camera in mm (x right, y down, z forward).
- A single webcam can't measure distance, so the size is **estimated** by assuming an average adult hand (wrist to middle fingertip ≈ 19 cm). Treat absolute distances as approximate; relative motion and angles are what's reliable.
- The 3D formats show the hands as the camera saw them (not mirrored), so a left hand stays a left hand.

## Control your PC

In the Windows, Mac and Linux app, the **Control your PC** card turns your hands into a mouse and keyboard. Nothing happens until you turn each part on.

- **Hand mouse** (`Ctrl+Alt+M` from anywhere): the pointer follows the centre of your palm, which hardly moves when a finger curls.
  - A quick curl of the **index finger** is a left click.
  - Curl it and move your hand straight away to **swipe**: the page or list under the pointer scrolls with your hand, like a finger on a phone (move your hand up to go down the page), and glides on if you let go while moving.
  - Curl it, hold still for half a second, then move to **drag** (the button stays down until the finger straightens): to select text or move things.
  - A quick curl of the **middle finger** is a right click.
  - Curl both, or make a fist, to **hold the pointer still** while you move your hand back to the middle.
  - Pick the hand to follow, how far you move for the pointer to cross the screen, and the main screen or all screens. It keeps working with Hand Tracker minimized.
- **Floating keyboard** (`Ctrl+Alt+K` from anywhere): a keyboard that stays on top of every window and never takes the focus, so what you click on it is typed into the app you were using, like Windows' on-screen keyboard. Click its keys with the hand mouse (or a mouse). Shift applies to the next key; Ctrl, Alt and Win make shortcuts with the next key (Ctrl, then C, copies). Its *Hand mouse* button turns the hand mouse on and off.
- **Gesture actions**: make a gesture press keys (`ctrl+c`, `volumeup`, `playpause`, `f5`…), type text, click, double-click, right-click, drag, scroll, or call a web address (for smart-home hubs such as Home Assistant, IFTTT or Node-RED; POST sends the gesture, hand and time as JSON). For each action choose the gesture, the hand, and when it fires:
  - when the gesture starts;
  - when it starts and ends (keys and the mouse button are held down while it lasts);
  - repeatedly while it's held;
  - on every frame.

  A mouse action can hold keys down while it clicks or scrolls (**with keys**: `shift`, `ctrl`, `ctrl+shift`…), so one gesture can Shift-click or Ctrl-scroll; for *Hold left button* they're held as long as the button is.

  Also set how long the gesture must be held first; a few misread frames don't end it. The **Keyboard**, **Mouse** and **Web requests** switches turn whole kinds of action off, and each action has its own switch. Three examples (volume up and down with thumbs up and down, play/pause with a fist) are there but switched off. Adapted from depthai_hand_tracker's HandController.
- **My gestures**: record gestures of your own, under *Gesture actions* (in Hand Mouse: its *My gestures* choice). Type a name, then:
  - **Record a hand shape**: after a 3-second countdown, hold the shape up to the camera for a moment. Afterwards a hand that close to it is that gesture, ahead of the built-in ones (either hand: a left hand counts as the mirror image of a right one; tilted up to about 35° still counts, but a thumb down isn't a thumb up).
  - **Record a movement**: draw it in the air three times (a circle, a swipe, a zigzag…), each from when your hand starts moving until it stops. Afterwards drawing the same path, about as big and about as quickly, is that gesture for a moment, once your hand stops. If you kept one hand shape while recording it (say, pointing), it counts only with that shape, so the hand mouse's own movements don't set it off.

  Each one then appears in gesture actions like the built-in gestures (a movement acts as soon as it's made). A recorded hand shape can also be the hand mouse's **Click / tap**, **Right click / long press** or **Hold still** instead of the finger curls (the choices appear once one's recorded). They're kept with the app's settings; **Delete** (tap twice) removes one, and an action that used it says it's no longer recorded. Tested on real hands' landmarks (photos of hands): a recorded peace sign was recognised on the same hand and when turned 30°, and the OK sign and The Bird kept their own names; across 202 photos of other hands, different shapes were mistaken for a recorded one 0–2% of the time. Movements were tested with simulated hand paths.

On Windows this uses Windows' own input functions (nothing to install). On a Mac it uses macOS's own (a small helper built with the app), once Hand Tracker is turned on under System Settings → Privacy & Security → Accessibility (it asks the first time); there, the floating keyboard's Win key is ⌘ Command and Alt is ⌥ Option (⌘, then C, copies), and a gesture action's `cmd+c` (or `win+c`) copies. On Linux with a Wayland desktop (Raspberry Pi OS's, GNOME's, KDE's), where apps may not move the pointer or type into other apps, it makes a virtual mouse and keyboard with the kernel's uinput (`electron/input-helper-linux.py`, using Python 3): the .deb lets whoever is logged in at the screen use it (`/lib/udev/rules.d/70-hand-tracker-uinput.rules`, removed with the app), and typing types the keys of a US keyboard. On an X11 (Xorg) desktop it uses **xdotool** (`sudo apt install xdotool`).

### An iPhone or iPad

The hand mouse, gesture actions and floating keyboard can work an iPhone or iPad instead of the computer, in every app on it. iOS doesn't let an app control other apps, so Hand Tracker becomes something it already accepts: a **Bluetooth mouse and keyboard**, with the tracking done on the camera of whatever is being the mouse. Three ways:

- **The computer as the mouse** (Windows and Linux app, a Raspberry Pi too): in **Control your PC**, set **Controls** to *an iPhone or iPad (Bluetooth)*, and pick its screen (iPhone or iPad, upright or sideways). The computer's own Bluetooth advertises a mouse and keyboard: nothing to install (on Windows, a small helper is built the first time with the C# compiler Windows comes with; on Linux it needs python3-dbus and python3-gi, which Raspberry Pi OS has). On the iPhone: Settings → Bluetooth, tap **Hand Tracker** (or the computer's name) under Other Devices; it connects by itself after that. Turn on Settings → Accessibility → Touch → **AssistiveTouch** for the pointer. A click is a tap, holding the index curl drags (to scroll and swipe), the right button opens AssistiveTouch's menu. Gesture actions' keys reach it too, plus `homescreen`, `search` (Spotlight) and `onscreenkeyboard`; typing works for the letters, digits and symbols of a US keyboard. **Pointer speed** matches your hand's movement to the iPhone's pointer: a Bluetooth mouse moves the pointer by steps, so Hand Tracker pushes it into the corner when the iPhone connects and keeps track from there; moving your hand to any edge puts it right again.
- **The phone as the mouse** (Android app): the same, with **Controls** → *an iPhone or iPad (Bluetooth)* in the phone's Control your PC card, and the phone's camera. Allow *Nearby devices* when asked, and let the phone be visible so the iPhone finds it (**Pair a new one** asks again). Needs Android 9 or later.
- **iPhone Mirroring** (Mac app, macOS 15 with iOS 18): a Mac can't be a Bluetooth mouse (macOS doesn't let apps be one), but iPhone Mirroring shows the iPhone in a window and works it with the Mac's pointer. Tap **Open iPhone Mirroring**, then set **Screen** to *iPhone Mirroring window*: the hand mouse then moves over the iPhone in its window only.

Being a Bluetooth mouse hasn't been tried with a real iPhone yet: the reports, the routing and both helpers' Bluetooth setup are checked (the Linux one on a Raspberry Pi 5), but not an iPhone pairing with them.

### From the website

The website has the hand mouse too (**Control your PC**). **Moves** chooses what your hand moves:

- **this page's pointer**: a pointer drawn over the website, which clicks, drags, scrolls and types into it. Nothing to install.
- **this computer's pointer**: the real pointer, in any window, like the app's own hand mouse. A website can't move it itself, so it goes through the Hand Tracker app on the same computer: in the app, turn on **Let the website control this computer** (at the bottom of its Control your PC card). The app then takes the website's moves from this computer only (never from the network) and only from the Hand Tracker website, and keeps working with the website minimized. Chrome asks once whether the website may reach apps on this device. The floating keyboard opens through the app the same way.

### Chrome extension: every web page

`HandTracker-<version>-chrome-extension.zip`, from the [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release, is the hand mouse for **any web page in Chrome** (or Edge, Brave and other Chromium browsers), with nothing else installed: the same tracking, clicks and gesture actions as the app, working whichever tab is in front.

- **Install it:** unzip it, open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and pick the unzipped folder. (Not on the Chrome Web Store yet.)
- **Use it:** click its toolbar button (pin it from the puzzle-piece menu). Its page opens as a pinned tab: allow the camera once, turn on **Hand mouse**, and go to any other tab. A pointer follows your palm over that page: a quick curl of your index finger clicks (curl it and move straight away to swipe the page up or down; curl, hold still, then move to drag), a quick curl of your middle finger right-clicks, and a gesture action can type, press keys or scroll. **Alt+Shift+M** turns it on and off from anywhere in Chrome (change it at `chrome://extensions/shortcuts`). Keep its tab open; tracking carries on while you're in other tabs.
- **What it can't do:** it works web pages only, not Chrome's own controls (tabs, the address bar), its own pages (a new tab, settings), the Web Store, or other apps; for those, use the app. A few sites ignore clicks that don't come from a real mouse. Everything stays on your computer: the camera is only read on its own page, and no picture goes anywhere.
- **How it's made:** `extension/` (its control page, background script and the pointer put into each page), built by `scripts/build-extension.js` with the app's own `hand-tracker.js`, `gestures.js`, `pc-control.js` and `web-pc.js`, and MediaPipe Hands. Chrome doesn't let an extension's page run code made from text, which MediaPipe's WebAssembly glue does in three places; the build swaps each for the same function written out (as Emscripten's own builds without it do), and on MediaPipe's own test photos its hands' landmarks matched the original's exactly. `scripts/check-extension.js` checks it in Chrome for Testing on every build.

### From your phone

The Android app's **Control your PC** card controls a PC over Wi-Fi with the phone's camera: the same hand mouse, gesture actions and floating keyboard, carried out on the PC.

1. On the PC, turn on **Let a phone control this PC** (at the bottom of the card). It shows a QR code. Allow Hand Tracker through the firewall if Windows asks.
2. On the phone, tap **Scan the PC's code** and point the camera at it (or **Type the code…** and enter the text under the QR code).
3. Turn on the hand mouse or gesture actions on the phone.

The phone and PC must be on the same network. Only a phone that has read the code can send input: every message is signed with the code's key, and a new connection gets a new session, so recorded messages can't be played back. **New code** on the PC unpairs every phone. The phone remembers the PC (the key in the Android Keystore) until you tap **Forget this PC**.

### The phone itself

**Control this phone** (Android app) moves a pointer over any app with your hand, like the hand mouse on a PC: a curl of the index finger taps (however long you hold it, so a slow tap doesn't become a long press), **flick your open hand up or down** to swipe the page that way (a quicker flick goes further; bringing your hand back doesn't swipe back), curl it and move your hand to drag (it follows your hand, on Android 8 and later), a quick curl of the middle finger is a long press. The area your hand moves in slides along when you push past its edge, and a fist holds the pointer still while you move your hand, so the whole screen is in reach wherever your hand is in the picture (*Moves: small* needs the least movement). It follows one hand, which keeps tracking at the camera's full rate (unless a gesture action is for the other hand). Gesture actions can press Back, Home, Recents, Notifications, volume and media keys, take a screenshot, or type into the text box in use.

It needs two permissions, each one tap away in the card: **Display over other apps** (for the pointer and a small camera window) and Hand Tracker's **hand control** in Android's Accessibility settings (to tap, swipe and type). Then tap **Start controlling this phone** and switch to any app. A small window in a corner shows the camera while it runs, and a notification says it's on; tap the window's × or the notification's **Stop** to end it. Hand control does nothing unless this is running, and reads nothing on screen except the text box being typed into.

On Android 13 and later, an app installed from a downloaded APK (not the Play Store) can't have hand control turned on at first: Android shows a **"Restricted setting"** box. Allow it once: in the card tap **Open App info** (it appears when you come back from Accessibility settings with hand control still off), then **⋮** (top right) → **Allow restricted settings**, and confirm with your PIN or fingerprint; then turn on hand control again. The ⋮ option appears only after the "Restricted setting" box has been seen once. Installing a newer Hand Tracker over the old one keeps it allowed; uninstalling and reinstalling needs it again.

<a id="hand-mouse-android"></a><a id="hand-mouse"></a>
### Hand Mouse

**Hand Mouse** is the hand mouse alone, as an app of its own, for Android, iPhone and iPad, Windows, Mac and Linux, from the same [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release: `HandMouse-<version>.apk`, `HandMouse-<version>-ios-unsigned.ipa` (sideloaded as Hand Tracker's is), `HandMouse-<version>-portable.exe`, `HandMouse-<version>-mac-arm64.dmg` or `-mac-x64.dmg`, `hand-mouse_<version>_amd64.deb` or `_arm64.deb`. It installs next to Hand Tracker (it's `com.handtracker.mouse`), with its own permissions and settings.

**Each time it opens** it asks what your hand should control, and starts it as soon as one is picked; Back (or ←) stops it and asks again:

- **Android**: **This phone** (a pointer over any app, as above: it asks for the camera, *Display over other apps* and its *hand control* in Accessibility the first time, then starts by itself), **A PC** (over Wi-Fi, paired from the code Hand Mouse or Hand Tracker on the PC shows, as in [From your phone](#from-your-phone)), or **Bluetooth mouse** (this phone as an iPhone's or iPad's Bluetooth mouse).
- **Windows, Mac and Linux**: **This computer** (your hand moves this computer's pointer: it clicks, scrolls, drags and types, with the floating keyboard; Ctrl+Alt+M turns it on and off from anywhere; the camera is picked under its picture), **A phone controls it** (it shows the code for Hand Mouse or Hand Tracker on your phone to pair with: the phone's camera follows your hand and works this computer), or **Bluetooth mouse** (this computer as an iPhone's or iPad's Bluetooth mouse and keyboard, on Windows and Linux; on a Mac, **iPhone or iPad**: your iPhone in iPhone Mirroring's window).
- **iPhone and iPad**: **Hand browser** (websites full screen, worked with your hand, with the camera in a small window: iOS lets no app tap inside other apps; see [iPhone and iPad app](#iphone-and-ipad-app)).
- **My gestures** (everywhere): the camera on, to record your own hand shapes and movements and try them (it shows what each hand is doing), as described under *My gestures* above.
- **The same gestures** as Hand Tracker's hand mouse, and its **gesture actions** (keys, typing, clicks, scrolling, web requests; on Android also Back, Home, Recents, volume and media keys). They're set up on the other choices' pages, not This phone's; the ones set up there still run while it controls the phone.
- It's the same code as Hand Tracker's: its page is `hand-mouse.html` (`hand-mouse.js`). `npm run android:apk` builds the Android apps (the Android project's flavors *full*, *mouse*, *remote* and *converter*), `node scripts/dist.js <portable|deb|mac> --app mouse` the computer app, and GitHub's iPhone job makes the iPhone app from Hand Tracker's (`scripts/ios-variant.js`: its own pages, ID and name).

<a id="remote-recording-app"></a>
### Remote Recording (the app)

**Remote Recording** is [remote recording](#remote-recording) alone, as an app of its own, for the same devices: `RemoteRecording-<version>.apk`, `RemoteRecording-<version>-ios-unsigned.ipa`, `RemoteRecording-<version>-portable.exe`, `RemoteRecording-<version>-mac-arm64.dmg` or `-mac-x64.dmg`, `remote-recording_<version>_amd64.deb` or `_arm64.deb` (a Raspberry Pi). It installs next to Hand Tracker (it's `com.handtracker.remote`), with its own settings. **Each time it opens** it asks what this device is for now:

- **Control a rig**: the computers (and phones) you've reached before, each with its running cameras' previews, its page a tap away to pick the cameras and mode, start and stop recording and run the timing check, over Wi-Fi, Tailscale or Bluetooth, as described under [Remote recording](#remote-recording). *← Remote Recording* (or Back) comes back to the choices.
- **Be a rig**: Hand Tracker's page with only what a camera rig needs: the camera list (and *Several cameras at once*), *Record* with remote recording (on by itself) and its settings, and OptiTrack. The cameras stay off until a phone or browser starts them. On a computer, **Open Remote Recording when this computer starts** opens it straight as the rig at login (a Raspberry Pi with no screen, say). *← Remote Recording* goes back to the choices, and remote recording turns off.
- It has no hand mouse (on Android, no *hand control* in Accessibility). Its first page is `remote-recording.html` (`remote-recording.js`); the rig is `index.html?rig=1`.

<a id="recording-converter-app"></a>
### Recording Converter (the app)

**Recording Converter** is the [Recording Converter](#viewing-and-converting-recordings) alone, as an app of its own, for the same devices: `RecordingConverter-<version>.apk`, `RecordingConverter-<version>-ios-unsigned.ipa`, `RecordingConverter-<version>-portable.exe`, `RecordingConverter-<version>-mac-arm64.dmg` or `-mac-x64.dmg`, `recording-converter_<version>_amd64.deb` or `_arm64.deb`. It installs next to Hand Tracker (it's `com.handtracker.converter`), with its own settings, and opens straight on the converter: recordings to open, play back and convert, videos to convert, the export queues and, in the Windows, Mac and Linux apps, [Annotate](#annotate-windows-mac-and-linux-app).

- It has no tracker, hand mouse or remote recording, and doesn't use the camera (on Android, no *hand control* in Accessibility and no Sentry alerts). Its export queue is its own, apart from Hand Tracker's: videos sent from Hand Tracker's several-videos panel go to Hand Tracker's own converter.
- The computer apps open `viewer.html`; the phone apps open `recording-converter.html` (`recording-converter.js`), which opens `viewer.html` in its place without the *Back to tracker* link. `node scripts/dist.js <portable|deb|mac> --app converter` builds the computer app.

## Remote recording

In the Windows, Mac and Linux app, a phone can start and stop motion capture with *Several cameras at once*, and show a live preview of each camera with its hands drawn. It's made for a camera rig on a computer nobody's sitting at, a Raspberry Pi with no screen say. The Android app can be the rig too, with its own cameras (front and back, and any plugged into it; tested on a phone: both at once at 14 and 20 fps): the same page, listing them to pick, start and stop, from the PC's Hand Tracker or any browser. It still opens other computers' pages as well. So can the iPhone and iPad app (its remote recording card, the same page and rules, over Wi-Fi, Tailscale and Bluetooth Low Energy), while the app is open: iOS keeps an app's server running only then, so the screen stays on while remote recording is. Its key is kept in the Keychain, its Bluetooth password's key too. Checked in the iPhone simulator (the server, its key, state and commands, and the Bluetooth link against the website's), not yet on a real iPhone.

1. In the **Record** card, turn on **Remote recording**.
2. Open the computer's remote recording page:
   - **From the apps**: *Remote recording* at the top of the Android app or the Windows, Mac and Linux app remembers your computers' names; the page opens right there in the app (the app reaches the computer for it). Under each name are its running cameras' small previews, about once a second (tap one to open it), with a **Previews** switch for that computer and one at the top for all of them (both on until turned off).
   - **Over Tailscale** (from anywhere, no code needed): `http://<the computer's Tailscale name>:47821`, for example `http://pi:47821`, in any browser, or that name in the apps. The card shows the full address. Only your own devices can reach the computer over Tailscale, and it encrypts everything.
   - **On the computer's own hotspot** (a Raspberry Pi set up with `pi/hotspot-setup.sh`, below; no code needed): join its Wi-Fi, then `http://10.42.0.1:47821`.
   - **On the same Wi-Fi**: scan the QR code in the card with a phone's camera, or paste the address under it (it ends in `#k=` and a code) into the apps. The page keeps the code, so next time just open it again. **New code** stops phones that have the old one. This page isn't encrypted on the way, like most devices' own pages on a home network, so use it on a network you trust.
   - **From the website**: [hand-tracker.pages.dev/remote.html](https://hand-tracker.pages.dev/remote.html) (*Remote recording* at the top of the web version) remembers your computers' names too, and opens the computer's own page: browsers don't let a website talk to a device on your network directly.

The page has:

- **Mode**: **Ego** needs all four cameras (*Head*, *Chest*, *Left wrist* and *Right wrist*), **Stereo** needs a *Head* camera (any others picked record with it), **Freeform** takes any. Start cameras and Start recording wait for what the mode needs, and say what's missing.
- **Cameras**: every camera the computer can start, any kind (OAK cameras and webcams), to tick and give a role; one picked that isn't plugged in says so. The picks and roles are the same as *Several cameras at once…* (every camera found is ticked, up to four, unless it's been unticked; only the ticked ones start). While the cameras run the list stays on show, locked: *Stop cameras* to choose others. Why OAK cameras can't be listed (OAK support not set up, say) is said, rather than them just missing. Every camera's **⚙** has a **Hand tracking** switch: off, that camera's picture carries on with no hands found (an OAK camera starts again without its hand models), and a take records its video without hands (with every camera's off, a take is videos only); a take keeps each camera's as it was when it started. A camera that doesn't find objects itself (a webcam, a phone's camera, a Kinect: any but an OAK camera) also has **Second look at animals (Sentry)**, off to start: with Sentry mode's *Track animals*, an animal the app's object finder finds in its picture is an alert only once Sentry's second look finds one there too, and not where it finds a person (as an OAK camera's animals always have); meanwhile, and while that model isn't ready or doesn't work, no animal is told of there (Sentry says why). The second look is a model of another kind than the object finder's (SSDLite with MobileNetV3, trained for this app on black-and-white pictures of animals and people), looking at a close-up around the animal (four times its size, made black and white), so a cat far off is as plain to it as one near by. Its model (9 MB) is downloaded and checked the first time it's wanted. Each OAK camera's **⚙** also has its own settings, remembered for that camera: *Hand model* (Lite or Full), *Hands* (one or two), *Depth* (each hand's distance; off frees the camera's processor), *Frame rate*, *Find objects*, *Picture* (*Colour*; *Depth*; *Colour + depth*, the depth laid over the colour picture half see-through; *Colour | depth*, the two side by side; *Left mono* or *Right mono*, that black-and-white camera's picture, the hands found on it as night vision does, *Night vision* On lighting it), *Night vision* (Automatic, On or Off; cameras with an infrared light) and *Infrared dots*. Its *Zoom* (1.5× to 4×) zooms on the camera itself: its picture's middle is what its hand models look at, so hands further away come out bigger, and its picture, videos and depth picture are that middle part (from its 4K sensor size above 2×, 3.3× at most; in night vision the middle of its black-and-white picture); zoomed, the objects it finds have no distance, and if a camera won't start zoomed it starts unzoomed and says so. The main window's *Zoom* does the same for an OAK camera there. Until one is changed there, a camera has the computer's own (its model, both hands, depth, More settings → *OAK camera*). Changed while the cameras run, only that camera starts again with them (a few seconds); not while recording. Depth and the picture are shown only for a camera with depth cameras, night vision only for one with an infrared light (once it's been started, the page knows which it has). Each webcam's **⚙** (any USB camera, and a phone's own) has its own settings too, remembered for that camera: *Hand model* and *Hands*, *Picture size* (those its camera gives) and *Frame rate*, *Zoom* (as Hand Tracker's own, below), *Picture* (*Colour* or *Black and white*), *Turned* and *Mirrored*, *Night vision* (Automatic, On or Off, off to start: its picture made black and white and brightened in the dark; Automatic once it's dark, or once its own infrared light makes its picture grey), *Find objects* (people, animals and things found in its picture by the object finder, on the computer's processor: slower than an OAK camera finds them on its own chip) and *Show objects*, and its own controls as its camera has them: *Brightness*, *Contrast*, *Sharpness*, *Exposure* and *White balance (warmth)*, each automatic or set, and on Linux *Gain* (through `v4l2-ctl`, from `v4l-utils`). Hand model, Hands, Picture size and Frame rate start it again (a few seconds); the rest change as it runs; not while recording. On the page, a camera's picture zooms on your screen alone: pinch or Ctrl+scroll its box, or pinch, scroll and drag it full screen (where a tap goes back once it isn't zoomed).
- **Start cameras**, **Start recording** (which starts the cameras first if need be), **Stop recording** and **Stop cameras**. Only the cameras picked that are plugged in start. Nothing starts by itself: the cameras run only once the phone (or someone at the computer) asks, or as the app opens with Sentry mode left on (after a restart, say: tried again every 30 seconds, up to 10 times, while a camera takes its time to show up). On the computer, the cameras' grid takes the main view's place while they run.
- **Take details**: *Contributor*, *Location* and *Task*, optional, and folded away until **Show** opens them (their values in one line meanwhile; open or not is remembered on that device). A take is named after them, then the time it started and its length, or just its time and length without them. Tapping *Take details* five times shows a switch that makes all three needed before a recording starts (the page then keeps them open and points out any that are empty), for every phone. The computer keeps them (every phone sees the same), so fill them in once and change only what changes between takes. From **Start recording** until the take is saved they're locked: each take keeps the details it started with. The previews carry on as usual.
- **Changing a take's details afterwards**: **Edit details** under a take in *Takes* (on the phone's page), or **Takes…** in the computer's own *Remote recording* section, shows the details it was saved with; **Save** changes them inside its files (its JSON, its MCAP file's metadata, the file name inside a TRC file) and renames every file of the take to match (its time and length kept, in that order for takes named the older way too; Annotate's `.annotations.json` too). Not while it's being saved, nor to a name another take has. A copy already downloaded keeps its old name.
- A box per camera in the same grid by role (one camera takes the whole grid; the roles with none are listed under it), each in its camera's shape, with its frame rate and hands, its preview (hands drawn) up to about 15 pictures a second while the page is open (fewer when making them would take much of the computer's time, as on a Raspberry Pi with several cameras), and its role, **⟳**, **Flip** and **Restart** (only that camera stopped and started again; if it isn't sending pictures within 30 seconds, its USB turned off and on where the computer can, and it's started once more; not while recording), so the cameras can be set up without the computer's screen. Tap a camera's picture to see it alone, full screen and bigger, up to about 30 pictures a second (the computer sends only that one meanwhile, and the page asks for four at once, so a slow link costs less); tap it again, **✕** or Back to go back.
- **Device settings ›** (under Sentry): a page of its own for the computer, back to the cameras at its top (the cameras' pictures pause meanwhile):
  - **Pictures on its screen** (OAK cameras): *Off* stops the computer drawing the cameras' pictures on its own screen, which on a Raspberry Pi with four cameras is most of its work: the hands are still tracked and recorded on every frame, and this page still shows the cameras (pictures are then made only as often as it asks for them). *Hide pictures* under the tiles does the same at the computer.
  - **Takes**: the takes saved on the computer, newest first, each with its files (JSON, MCAP, both BVHs…). Each camera's video (and each Sentry clip) has a **▶** under its take to watch it right there first: it comes over, then plays (over Bluetooth that's slow); each photo (a camera's from the take's start, a Sentry alert's) has a **📷** to look at it. Watching one, **Download** keeps just that file (in a browser as the file itself, elsewhere as below) and **Share** hands it to another app (the phone's share menu: Save to Photos, a message…; in the phone apps and browsers that can). Each Sentry alert has **Download photo**, **Download video** (and **Share** for each) too. Each take has **Download photos** and **Download videos** for just those of its files (and **Share** for each), and once some are ticked, so do the ticked takes (several in a browser as one `.zip`). Tick some (or *Select all*) and **Download**: in a browser they come as one `.zip` in its downloads; in the Android app into `Documents/Hand Tracker/Takes from <computer>`; in the Windows, Mac and Linux app into a folder you pick. Each file comes in slices and is checked (its length and a CRC32). Only once they're on the device does **Delete … from <computer>** appear (tap it twice), and the computer first checks every file against the same CRC32s: a take that didn't arrive whole, or changed since, stays. (A phone recording with its own cameras keeps its takes in its own Documents/Hand Tracker.)
  - **Wi-Fi** (on the computer's hotspot or over Tailscale only, where the password is encrypted on the way): the computer's network, and **Change** to see the ones around it and have it join one (a saved one needs no password). One that can't be joined (a wrong password) isn't kept. **Saved networks**: the ones it joins by itself when in range, each with **Forget** (a second tap), and a new one saved (its name and password) to join later, not now. **Hotspot mode** (a Pi set up with `pi/hotspot-setup.sh`, updated with `--update` since): its hotspot comes on and stays on, whatever saved networks are in range, until **Back to Wi-Fi** (or it restarts); the phone then reaches it on the hotspot (or over Bluetooth).
  - **Restart**: **Restart cameras** stops the cameras, turns the USB ports they're on off and on (as unplugging them would: an OAK camera that's stopped answering needs that), and starts the ones that ran again; **Restart <its name>** restarts the computer and **Turn off <its name>** turns it off (Linux, a Raspberry Pi, Windows, Mac; not a phone); turned off, it stays off until its power is turned on again (a Pi 5's power button, or unplugging it), as this page can't turn it on. Each asks once more (a second tap). On a Pi, `sudo bash pi/restart-setup.sh` lets Hand Tracker do all three (it installs `uhubctl`, and allows only `systemctl reboot`, `systemctl poweroff` and `uhubctl` without a password; run it again after the update that added Turn off); before that, Restart cameras only resets the cameras on the USB, which doesn't wake an OAK camera that's stopped answering. A Raspberry Pi 5's own four USB ports can only be switched off together (one alone is only logically off), so they all go off and on (a keyboard on them too); a USB controller's ports are switched as one, and never ports with a USB drive on them.

Each take is saved by itself when you stop, in the export card's formats (JSON unless you've picked others), into `Documents/Hand Tracker recordings` (**Change…** picks another folder), named after its details, the time it started and its length: `Sam-Smith_Lab-2_Pick-up-cup_2026-10-01_16-30-00_1m05s.json` (`2026-10-01_16-30-00_1m05s.json` without details). The JSON also holds them as `metadata`: `{ contributor, location, task, length: "1:05", length_s: 65.2 }`. The page shows the file's name. A take still waiting to be exported on the computer is saved the same way before a new one starts, rather than asking there.

**Video with each take** (on unless turned off, on the computer or the phone's page): each camera's video, its picture with the hands drawn, is saved beside the take as `<take>-video-<role>.mp4` (H.264 with AAC sound, a plain MP4 that plays everywhere; WebM only where the browser can't record MP4), with sound from the computer's microphone (**with sound**). They're in the Takes list too. **A photo from each camera as the take starts** (on unless turned off, on the phone's page under *Video with each take*, or in the Record card) is saved beside it as `<take>-photo-<role>.jpg`: what the camera sees, without the hands drawn. **Quality** (on the phone's page, or beside *with sound* in the Record card) sets how much of each picture's detail the video keeps, from the next take: *Small files* is under half the size of *Standard* with a softer picture, *High* is sharper at about twice the size, *Best* the sharpest at about four times. (The detail can't go beyond the camera's own picture, 1152 × 648 for an OAK camera.)

**Battery reminder** (a switch under *Remote recording*, and on its page; off at first): for a computer on a battery, such as a Raspberry Pi on a power bank, once it has been on for the time set (4 h at first, picked as hours and minutes, up to 99 h 59 min, under *Remote recording* or on its page's settings), counted through restarts from the reminder's own *Reset* beside it, *On for about 4 h: change or charge the battery* is said in red on both, and told once each time it starts through Sentry's ntfy (if that's set up) and on Android phones watching it for Sentry alerts.

**Time on since the battery was changed** (under *Remote recording*, and on its page under *Cameras*' title, folded or not): how long the computer has been on, counted through restarts (a start it didn't see the end of counts to its last minute), with a *Reset* for when you put in a new or charged battery. Its *Reset* resets the battery reminder's count too (a new battery); the reminder's own *Reset* leaves the time on as it is. A phone rig doesn't say how long it has been on, so it has neither. On remote recording's page, *Sentry mode*'s settings and alerts fold away under its line until its *Show* is tapped (its On/Off stays), closed at first; open or not is remembered on that phone or computer, as *Cameras* is. Folded, *Cameras* lists every camera found on a line of its own, saying which aren't ticked.

**Transmission slowed while you watch** (Linux): while a page looks at the cameras, Transmission (the torrent app) is put on its alternative (turtle) speeds, so its uploading leaves the Wi-Fi to the cameras' pictures, and back as it was once nobody looks or the app closes; one already on them is left as it is. It's done through Transmission's remote control on the computer itself, so that has to be on: in Transmission's preferences, Remote, allow remote access on port 9092, for 127.0.0.1 only and with no password (port 9091 is often Transmission's background service's). Without it, nothing changes.

**Cameras** (on remote recording's page): folded to one line, which cameras are ticked, until its *Show* is tapped (open or not is remembered on that phone or computer), so the list doesn't take up the page.

**Space, battery and temperature** (under the page's title, and under *Remote recording* in the Record card): how much space is free where the takes are saved, about how many hours of takes it holds at the settings picked (each camera's video at its quality, with sound or not, and its hands in each motion format picked in the export card: two hands at 30 a second in JSON are about 3.7 GB an hour for each camera, as much as a camera's standard video; in the Windows, Mac and Linux app an MCAP file holds the video again, as pictures), and while Sentry mode is on, how many hours of its videos. Each take saved on a computer teaches it how big takes really come out (fewer hands in view, or a still picture, make them smaller). A take being recorded is kept in memory until it's saved, so its share comes off as it records. Then the battery, where the device has one: its charge, and its time left, as the computer says, or worked out from how fast it falls once it's been unplugged a few minutes (an Android phone guesses sooner from how fast it's draining). A power bank can't be seen, so a Raspberry Pi on one shows no battery. Then its temperature: a computer's processor (a Raspberry Pi or another Linux computer; Windows where the PC tells it, which many don't; not a Mac, which tells it only with an administrator's password), an Android phone's battery, or how warm an iPhone says it is (normal, warm, hot or critical, as it gives no degrees); and each OAK camera's chip, beside that camera. Under an hour of takes, a battery under 15%, or too hot (85 °C or more, until it's back under 80 °C; an Android phone when it says its battery is overheating) is shown in red.

**With no screen**: tick **Open Hand Tracker when this computer starts** (installed app only). It then opens at login with Remote recording on and no camera running, waiting for the phone (Remote Recording, the app, opens as its rig). On Windows it opens the portable `.exe` from where it was when you ticked it: if you move it, tick it again there. On a Mac, move the app into Applications first. On a Raspberry Pi this needs the desktop to log in by itself, which Raspberry Pi OS does unless you've changed it. The page uses port 47821 (the next free one if that's taken), so it doesn't get in the way of other servers on the computer, such as Jellyfin's 8096.

**A hotspot of its own** (Raspberry Pi): `sudo bash pi/hotspot-setup.sh` (on the Pi) gives it a Wi-Fi hotspot, `HandTracker-<its name>`, so a phone can reach it wherever it is: whenever the Pi isn't on a Wi-Fi network it knows (at boot, or out of range), within about half a minute it's the hotspot instead. One that dropped off a network still in range (a router's hiccup while it reconnects) joins it again first, rather than going to the hotspot. You choose its password (or get a random one). The Pi's Wi-Fi is one or the other: its chip can't be a hotspot while on a network (on a second interface beside one, the hotspot shows up, but no phone can join it). While no phone is on the hotspot, every three minutes the Pi looks for a network it knows and joins it if one's in range (the hotspot goes off); while a phone is on it, it stays. From the hotspot, **Wi-Fi** (above) has the Pi join a network: the phone then reaches it on that network, or over Tailscale. The hotspot is WPA2 (the chip can't be a WPA3 one), on 2.4 GHz channel 6 at first; Cluster's **Wi-Fi** switches it to 5 GHz (channel 36) and back (see [cluster/README.md](cluster/README.md)). **A travel router** (`sudo bash pi/hotspot-setup.sh --travel`, with a USB Wi-Fi adapter plugged in): the adapter joins the networks and the Pi's own Wi-Fi is the hotspot beside it all the time, sharing the adapter's network (on 5 GHz at first), with the phones on it let through Docker's firewall and using Pi-hole where the Pi has it. Remote recording's **Wi-Fi** then joins networks on the adapter. When the house's router doesn't answer on 5 GHz, the adapter joins it on 2.4 GHz instead, the hotspot staying on, and 5 GHz is tried again later. A stuck adapter is taken off its USB port and put back, and while the adapter has been off a network for three minutes the Pi's own Wi-Fi joins one itself, as without it; `--no-travel` makes it a plain hotspot again. `sudo bash pi/hotspot-setup.sh --update` brings a Pi set up before up to date (the same name and password); `--remove` takes it away.

**Busy networks and Tailscale** (Raspberry Pi): `sudo bash pi/network-tuning.sh` (on the Pi) keeps it reachable over Tailscale while it's busy on the network (copying files, a download): TCP uses BBR (with fq), so a big transfer doesn't fill the Wi-Fi's queues, and Tailscale's packets are marked urgent (DSCP EF), which the Wi-Fi sends ahead of bulk traffic. It also turns IPv6 off on the Wi-Fi (`wlan0`; the hotspot and Ethernet keep theirs): on some networks a Pi gets a Tailscale tunnel that works one way only (`tailscale ping` answers, SSH and web pages time out), and over IPv4 it works. `--remove` takes it all away.

**Over Bluetooth** (the recording side: Linux, a Raspberry Pi especially; Windows 10 or later, a Mac, and the Android app too): with no network between them at all, a phone, the website or another computer reaches remote recording over Bluetooth instead, while remote recording is on. Over Bluetooth Low Energy (iPhones, the website in Chrome, the Windows, Mac and Linux app) every request the page makes goes over a link of Hand Tracker's own and is relayed to remote recording here, so everything works: each request and answer is sealed (AES-256-GCM) with a key made for that connection from a password, which is never sent, so a device that doesn't know it gets nothing, and one listening near by reads nothing. Answers are deflated, as Bluetooth is slow: a phone's link carried about 4 KB a second each way (a round trip in 26 to 62 ms), a Windows PC's under 1 KB (the page's state is about 0.7 KB deflated). The Android app uses the Pi's Bluetooth network when it can (pair with the Pi in the phone's Bluetooth settings once, then turn on **Internet access** for it there): the page as on Wi-Fi, live pictures and all, with the password (asked for once, kept in the app encrypted). When the phone isn't on it, or a VPN such as Tailscale keeps apps off other networks (Android won't let an app step around it), the app goes over Bluetooth Low Energy instead by itself, as the website does (a camera's picture took 0.4 to 2.5 s on a phone), and back to the Bluetooth network once it can. The iPhone app (which can't join a Bluetooth network) uses Bluetooth Low Energy of its own, with the same page: **Connect over Bluetooth** or **Bluetooth** beside a saved computer on its Remote recording page (it asks to use Bluetooth the first time); over Wi-Fi or Tailscale it reaches a computer as the Android app does. Pairing needs nothing confirmed on the Pi. The password: on a Pi, `sudo bash pi/bluetooth-setup.sh` makes it the hotspot's (and a new hotspot password is Bluetooth's too), and sets up the Bluetooth network (10.43.0.1; with Pi-hole on the same Pi, its DHCP server does no DNS of its own, which would keep Pi-hole from starting, and gives the phones Pi-hole's address instead), and has the Pi's Bluetooth Low Energy use a private address (BlueZ's Privacy), so other Linux computers (another Pi, or Chrome or Hand Tracker on Linux) reach it over Bluetooth Low Energy rather than trying classic Bluetooth; run again with the same password, phones and pages that kept it needn't be given it again; elsewhere, set one in the remote recording card (*Bluetooth*). Only its key (PBKDF2-SHA256) is kept. On Windows a small helper is built the first time with the C# compiler Windows comes with, and the computer shows up under its own name; a Mac asks the first time whether Hand Tracker may use Bluetooth; the Android app asks to allow *Nearby devices* when its Bluetooth password is set (only Bluetooth Low Energy reaches it: no Bluetooth network). Not yet used end to end on a real device: on the one Windows PC tried, Windows advertised the service but not as connectable, so nothing could connect (a phone app says so when one is picked: *near by, but its Bluetooth isn't taking connections now*); the Android app's is seen advertising, but no device has connected to it yet (its end of the link is checked against the website's on a computer's Java); the Mac's hasn't been tried. To connect: on the Remote recording page (the website in Chrome, or the Windows, Mac and Linux app), **Connect over Bluetooth**, or **Bluetooth** beside a saved computer; it's offered by itself too when a computer can't be reached over the network. The password is asked for the first time only (the page keeps its key, not the password). Over Bluetooth the page asks for the computer's state every 2 seconds, and a camera's picture only when its box is tapped; a tap on the picture once it's there opens it full screen.

**Labels as a layer of their own** (computers and Pis): remote recording's takes, Sentry's clips, the grid videos and the Record card's videos are saved twice once recorded: a clean `.mkv` whose labels are subtitle tracks any player can switch on or off (*All labels*, *Hand points*, *Sentry's boxes*, *Steps* from Annotate, with the ones not reviewed yet marked "?", and in a grid *Camera names*), and a "(labels)" MP4 with them drawn in. The Steps track is made again when Annotate's steps change. Phones keep their labels drawn in, as they have no ffmpeg to put tracks in a video.

**Home Assistant**: each camera's live picture as a camera in Home Assistant (*Settings › Devices & services › Add integration*, **MJPEG IP Camera**, once for each camera, with the addresses and password the remote recording page shows under *Home Assistant*). Sentry's and the baby monitor's alerts, with links to their photos and clips, go to a Home Assistant webhook set in Sentry mode's settings.

## Sentry mode

A camera rig watches its cameras for movement while nobody's there. It's set up, turned on and off, and its alerts seen on the remote recording page, where it's hidden: tap the page's title five times (or press `Ctrl+Alt+S` there) to show it, and again to hide it (Sentry keeps watching meanwhile, if it's on). It watches remote recording's cameras.

- **Where it watches:** each camera's picture is split into boxes (the same grid for every camera), drawn over its preview. Every box is watched except the ones you tap (a window with trees outside, a screen, a fan; tap again to watch it again). Remembered for each camera and grid.
- **An alert:** movement in a watched box for a moment saves a photo, and a video of that camera until it's been still for a while, into the remote recording folder (so they're in the page's *Takes*), shows on the page with its photo, and sends a notification to a phone: by the Hand Tracker app, which keeps an eye on the computers it's told to, by the ntfy app (through ntfy.sh or your own server), or both. At most one alert a camera every so often; the video goes on while there's movement.
- **How movement is measured:** about eight times a second each picture is made a small grey one, 64 pixels across (an OAK camera makes it itself), and a box moves when enough of its pixels changed. When most of the picture changes at once, that's the light (a lamp, the camera adjusting), not movement. A Kinect can watch its depth too (*Movement in its picture* and *Movement in its depth* under its ⚙), which light doesn't change, so it sees movement at night.
- **Ignore pets and animals:** movement where a cat, dog, bird or other animal is found (and no person) doesn't count. An OAK camera finds them itself; other cameras use the app's object finder, only when something moves.
- **Track animals** instead: only an animal found in a watched box is an alert, and its video goes on for as long as one is found there. It's made sure of first: found steadily for a second, not where a person is, not as tall as a person (by a depth camera), and found again by a second model of another kind looking at a close-up (an OAK camera's always; another camera's where its ⚙ asks for it).
- **Hand tracking is off while it's on**, so the processor is left for watching and no skeletons are drawn on its photos and videos (an OAK camera starts again without the hands' models). A switch on the page tracks them anyway.

## Baby monitor

A rig listens and alerts you when there's sound: a computer's or Pi's microphone (a USB one, a webcam's, a Kinect's), or a phone's, left in the room with the app open (its screen kept awake and dimmed). It's set up on the remote recording page, hidden with Sentry's.

- **What sets it off** (*Set off by*): *Loud sound* (louder than the room usually is, for a second or more; *Sensitivity* Low, Medium or High), or *Crying only* (MediaPipe's YAMNet sound classifier, downloaded the first time).
- **Its alert** reaches your phone as Sentry's do (the Hand Tracker app watching that rig, ntfy, or both). With each of its switches off, an alert is just the notification. **Sound clip of each alert** saves what it heard from a few seconds before it went off until it's been quiet for 15 seconds, as a WAV beside the takes; **Video from every camera** records every camera with sound meanwhile, as Sentry's clips; **Listen live** plays what the microphone hears on the page. **Send a test** tries the alert.
- **🎙 Talk:** the page sends its own microphone's sound to the rig, which plays it; its alerts pause meanwhile.

## Luxonis OAK cameras

With a Luxonis OAK camera (OAK-D, OAK-D Lite, OAK-1…), pick **Luxonis OAK camera** in the camera list. The hands are found on the camera itself, using depthai_hand_tracker's Edge mode, and an OAK-D also measures each hand's distance (Show → Distance). Everything else works as with any camera: gestures, recording, motion capture, the hand mouse. Tested with an OAK-D Pro W over USB 3: about 20 frames a second with both hands, distances from 0.4 to 3 m, and far-away mode on the camera. *Model*, *Track* and *Far-away hands* apply too (far-away hands on the camera uses its own body model, MoveNet).

- **OAK camera options** (More settings → *OAK camera*, desktop app; they apply to every OAK camera, the main one and those in *Several cameras*, which start again with them):
  - **Find objects**: the camera also finds objects on its own processor, alongside the hands: people, cats, dogs and 130 other kinds (YOLOv8 nano, trained on COCO's 80 kinds and further, for this app, on 52 more animals: owls, coyotes, raccoons, deer…, on air conditioners, and on pictures by day and by night). Each gets a box with its name, how sure it is (*Show → Confidence*) and, on an OAK-D or OAK-D Lite, how far away it is (*Show → Distance*). *Show → Objects* (key 8) hides them. They're drawn only while the camera's own *Find objects* is on: Sentry mode's *Ignore pets and animals* and *Track animals* have every OAK camera find objects too (to tell a pet from a person, or to follow one), without drawing them. Track animals makes sure of one before it's an alert: found at least 45% sure, steadily for a second, not where a person is found too, not measured as tall as a person, and found again by Sentry's second look, close up (see *Second look at animals* above). The object finder (6 MB) is downloaded and checked the first time it's turned on. On the cameras of 2026-11-07's tests (run 7), it and the second look told of the cat in all 55 pictures of a video where the models before missed it, in 12 of 14 at night by an OAK camera's infrared and 33 of 34 by a Kinect's, and of an animal in 2 of 2,400 pictures with people and none (no person taken for one); the models before, in 0, 3 of 14, 0 of 34 and 3. If a camera can't run it alongside finding the hands, it starts again without it and says so.
  - **Picture: Depth** (OAK-D, OAK-D Lite): shows the depth picture instead of the colour one, lined up with it (near is red, far is blue, black is unknown). The hands are still found in colour. Remote recording's page has more for each camera (its **⚙**): the two blended or side by side, and either black-and-white camera's picture. Measured on a Pi 5 with an OAK-D-PRO-W (full model, two hands, depth): 28 frames a second blended, 29 side by side, 30 for a black-and-white camera.
  - **Frame rate**: *Automatic* suits the hand models (about 30 frames a second); *60* is smoother where the camera and computer keep up. With *Hand tracking* off (as Sentry mode watches) a camera keeps 60 with *Find objects* and depth on too, and Sentry mode's videos from it are 60 frames a second (about twice the size). In the dark, 60 a second leaves each picture half as long to gather light, so night pictures can be darker or grainier.
  - **Night vision** (a camera with an infrared light: OAK-D Pro, OAK-D Pro W): the camera's infrared flood light comes on, and its black-and-white left camera's picture (1280 × 720) is used for everything: the hands, objects, depth (lined up with it), Sentry mode and the videos. It sees in the dark: in a dark room at half its strength, the camera needed ISO 103 instead of 1549. *Automatic* (the usual) turns it on once it's been too dark for the colour camera for 8 seconds (at its highest sensitivity) and off once it's been light again for 20 seconds, watching the light with the colour camera a few times a second meanwhile; the camera starts again each time, about 3 seconds. *On* and *Off* keep it so. A tile says *night vision* while it's on. Cameras without an infrared light (OAK-D, OAK-D Lite, OAK-1) stay in colour. On an OAK-D Pro W on a Raspberry Pi 5 it ran at 31 frames a second with both hands and depth (full model), 30 for Sentry mode with objects, 17 with far-away hands. **Infrared dots** turns on the camera's dot projector, day or night: better distances, in the dark too, but a pattern of dots on the black-and-white pictures (night vision's, *Left mono*, *Right mono*); the colour camera doesn't see them.
  - For Sentry mode, the camera also makes a small grey picture (64 × 36) of each frame, so measuring motion needs almost nothing from the computer. While Sentry mode watches without tracking hands, the camera is started again without its hand models (its picture, that grey picture and any objects carry on; it starts again with them, a few seconds each time, when hand tracking comes back).
  - These have been checked with depthai (the pipeline it builds, with and without depth cameras) and against a simulated camera, but not yet on a real OAK camera.
- **One-time setup** (the first time you pick it, about 150 MB, a minute or so): Luxonis's depthai library version 2, which the tracking code is written for, needs Python 3.8–3.13, so Hand Tracker installs its own. It downloads [uv](https://github.com/astral-sh/uv), which installs a private Python 3.12 with depthai, OpenCV and NumPy, plus the camera models from depthai_hand_tracker. The first time a camera starts, it also downloads the same hand models built for 6 of the camera's cores rather than 4 (22 MB, from this project's [oak-models-1](https://github.com/alexandermulholland92/hand-tracker/releases/tag/oak-models-1) release, built by `scripts/build-oak-models.py` from MediaPipe's own): they give exactly the same results, faster (an OAK-D-PRO-W with two hands, depth and Sentry's pet filter: 27 frames a second, against 21). Everything goes in Hand Tracker's own data folder (`%APPDATA%\Hand Tracker\oak` on Windows); nothing else on your computer changes, and every download is checked against a known size or checksum.
- **Timing check** (*Several cameras at once*): how far apart the cameras' timings are. **Timing check** under the tiles flashes this screen (white for the first half of each second) for about 12 seconds while every camera films it, or **Timing check** on Remote recording's page flashes the phone. Each camera's pictures are measured as they come (where the beacon is in them is found by itself) and each one's flashes compared with the first camera's: under the tiles and on the page, *Chest: +42 ms (±5)* say, and with this screen's flashing, how long after the screen each camera saw it. A camera that didn't see the beacon says so. Measured with stand-in cameras 80 ms apart: 76 ms (±14).
- **Several OAK cameras at once** (a head, chest and wrist camera rig, say): choose *Several cameras at once…* in the camera list; each OAK camera plugged in is listed, named by its model once it's been used, and gets a tile and a role like any camera. **Hide pictures** (under the tiles) stops drawing their pictures on this screen, leaving the processor for finding hands (a Raspberry Pi especially): the hands are still tracked and recorded, and Remote recording's page still shows the cameras. A minimized window doesn't draw them either. Each camera's hands never wait for its picture: on a Raspberry Pi with nobody at its screen a picture can take a second to draw, so the hands go on at the camera's rate and the pictures come as they can (measured on a Pi 5 with four cameras, before this: 27–33 frames a second from the OAK-1 Lites with pictures off, 2–3 with them on). An OAK camera that's plugged in but doesn't answer (one can get stuck until it's unplugged) is named by its USB port, rather than just missing. Several OAK cameras can need more power than a computer's USB ports give (a Raspberry Pi especially): plug them into a powered USB hub.
- **A camera that can't keep a USB 3 connection** (its cable or its port) starts in USB 2 mode by itself; the note under the picture then says so. Pictures come a little slower over USB 2. That's only for that start: every start (and every start again) tries USB 3 first, so a camera put right (a powered hub, a better cable) is back on USB 3 by itself. One that drops off its USB 3 connection while running is started again in USB 3 mode, and only after dropping off again, in USB 2 mode until it next starts. A camera whose own software crashed (depthai keeps a crash report then) isn't taken for a cable problem, so it isn't moved to USB 2. Several OAK cameras on one computer start **one at a time** (each waits for the one before to start, and a moment more), as they do when they all start again after dropping off together: a camera starting draws the most, and several at once can be more than a hub or a Raspberry Pi's USB ports can power. In *Several cameras at once*, a camera that didn't start gets **Try again** under its picture; the others carry on. One that ran and then stopped by itself (crashed, say), or that runs but sends nothing for 10 seconds, while Sentry mode is on or a take is recording is started again by itself: 10 seconds later the first time, twice as long each time after that (up to a minute), and one that's failed twice in 5 minutes rests 2 minutes first. That's up to 5 times in 10 minutes; after that it's left off, saying so, with **Try again**.
- **"The OAK camera couldn't be started: it's busy"**: close **OAK Viewer** or any other program using the camera. If that doesn't help, unplug it and plug it back in, ideally into a USB 3 port with its own cable.
- **Linux** (64-bit PCs, and 64-bit ARM boards like the Raspberry Pi 4 and 5): installing the `.deb` lets Hand Tracker use OAK cameras over USB. It adds Luxonis's USB rule for them (`/lib/udev/rules.d/80-hand-tracker-oak.rules`, removed with the app), and a camera that's already plugged in can be used at once. The setup then works as on Windows, into `~/.config/Hand Tracker/oak`. Running from the source folder instead, allow it once: `echo 'SUBSYSTEM=="usb", ATTRS{idVendor}=="03e7", MODE="0666"' | sudo tee /etc/udev/rules.d/80-movidius.rules`, then `sudo udevadm control --reload-rules && sudo udevadm trigger`, and replug it. If Linux still doesn't let the app use the camera, it says so and what to do.
- **Mac** (Apple silicon and Intel): nothing to allow first; the setup works as on Windows, into `~/Library/Application Support/Hand Tracker/oak`.
  - On a Raspberry Pi, an OAK-D can need more power than the Pi's USB ports give: if it won't start or keeps disconnecting, power it from its own supply or a powered USB hub.
  - GitHub checks this on every change to the OAK code (`.github/workflows/check-oak.yml`, without a camera): the setup on a 64-bit PC and on 64-bit ARM, depthai looking for cameras, and the helper's stream. Each Linux build also installs and removes the `.deb`, checking the camera rule.

## Kinect for Xbox One

A **Kinect for Xbox One** (Kinect v2, with its *Kinect Adapter for Windows*: power, and USB 3) is one of *Several cameras at once* in the Linux app (a Raspberry Pi 5 included) and the Windows app, and of Remote recording's cameras. Pick it in *Several cameras at once…* (it can run alone); Remote recording lists it with the other cameras. Its tile finds the hands in its pictures and, with the Kinect's depth, where each one is (*Show → Distance*), and its **bodies**: each person's 25 joints as the Kinect gives them (spine, neck, head, shoulders to hand tips and thumbs, hips to feet), where each is, each hand *open*, *closed* or *lasso* (green, red, blue on the picture) and how the body leans. What it can do, all set under its **⚙** (and remembered for it): on Remote recording's page, on its tile in *Several cameras*, and in the main page's **Cameras** section:

- **Picture**: its colour camera's (1920 × 1080, made smaller for tracking: *Picture size*), its **depth** (near red, far blue, black unknown), the two laid over each other, or side by side. Depth up to 3, 4.5 or 8 m (*Depth up to*).
- **Night vision**: its infrared camera (512 × 424, it lights the room itself, so it sees in the dark). *Automatic* (the usual) switches to it once the colour picture has been dark for 3 seconds and back once it's been light for 5, as it runs; *On* and *Off* keep it so.
- **Bodies** and **People** (up to 6): on Linux, where Microsoft's own body tracking isn't there, MediaPipe's pose model finds each person in the picture (in a worker of its own) and the Kinect's depth places each joint (a joint the depth doesn't fit, behind something say, comes from the body model and is marked *inferred*, as the Kinect does); on Windows, the Kinect's own body tracking, through Microsoft's SDK.
- **Faces** (off unless turned on: it costs frame rate on a Pi): each tracked body's face, as the Kinect's face tracking gives it: which way it looks (yaw, pitch, roll), *happy*, each eye closed, mouth open, mouth moved, *looking away* or *engaged*, a box on the picture, and MediaPipe's 52 expression scores in the take. From MediaPipe's face model on Linux and Windows alike, on the body it belongs to.
- **Its microphones** (4): where the loudest sound comes from (a dial at the top of its picture, roughly: on Linux from the microphones' delays, only for a sound above the room's steady one, so the Kinect's own hum doesn't hold it still; on Windows the Kinect's own beam), and its sound kept with each take.
- **Brightness** (its colour camera's exposure, -2 to +2) and **its light** (on, dim, off), on Linux.
- **Sentry**: two switches under its ⚙, *Movement in its picture* and *Movement in its depth* (both on at first): Sentry watches whichever are on, both at once when both are. Its depth sees movement in the dark and isn't set off by light changing; its picture also sees past its depth's reach.
- **What each take keeps** beside it, as `<take>-<kind>-<camera>`: its **depth** and **infrared** (16-bit, lossless: FFV1 in `.mkv`, with each frame's time in a `-times.csv`), its **sound** (Linux: `-sound` 4 channels, 32-bit, 16 kHz; and `-sound-beam`, the four lined up on the loudest sound, mono; Windows: the Kinect's beam) with `-sound-direction.csv`, and if asked, its **full-size colour** (1920 × 1080, the Kinect's own JPEGs, `.mkv`). The depth, infrared and colour also go into `<take>-kinect-<camera>.mcap`, as ROS 2's own compressed images (`16UC1; compressedDepth png` and so on) with each camera's `CameraInfo`, so Foxglove or ROS make point clouds of it. The hands go into the take with their places, and the bodies into its JSON, a table of their own (`-bodies.csv`) and its MCAP file (`/hand_tracker/<camera>/bodies`).
- **Linux**: the `.deb` has the Kinect's helper (`kinect/kinect2-helper`: [libfreenect2](https://github.com/OpenKinect/libfreenect2) at a fixed commit with a small change, `kinect/libfreenect2.patch`, built by `kinect/build-linux.sh` on GitHub's Intel and ARM computers, nothing to install) and its USB rule (`/lib/udev/rules.d/80-hand-tracker-kinect.rules`, removed with the app). Its depth is worked out on the graphics chip (OpenGL) where that works, else by the processor (*Depth worked out by* chooses; its ⚙ says which it is). *Depth smoothing* (libfreenect2's two filters) is off unless turned on: on a Raspberry Pi 5 it takes most of the graphics chip (about 30 ms of it for each depth frame, 11 ms without), which the hand model needs. On a Pi the *Lite* hand model keeps up about twice as well as *Full* (about 20 pictures a second against 12). A Kinect that stops sending pictures starts again by itself (after 3, 6, 12, 24 and 48 seconds; then it asks for its power to go off and on, which a stuck Kinect needs); its helper's messages are kept in `kinect/helper-<id>.log` in the app's data folder. Its microphones are read through PipeWire where it runs (Raspberry Pi OS), so they stay shared with everything else. The Kinect needs a USB 3 port (a Raspberry Pi 5's blue ones) and its own power.
- **Windows**: install Microsoft's [Kinect for Windows Runtime 2.0](https://www.microsoft.com/download/details.aspx?id=44559) first; Hand Tracker builds its helper (`kinect/KinectHelper.cs`) the first time with the C# compiler Windows has. Brightness, its light and depth's range can't be set through Microsoft's SDK.
- Checked with a stand-in Kinect (`npm run check`: its frames, depth and microphones, the hands' places, bodies, views, night vision, its settings on each page, starting again by itself, a take's files and their MCAP), the Linux helper's own check on a Raspberry Pi 5 and GitHub's computers, and a real Kinect on a Raspberry Pi 5 (about 24 pictures a second from it).

## Kinect for Xbox 360

A **Kinect for Xbox 360** (Kinect v1, with its power and USB adapter: models 1414 and 1473) works the same way, in the Linux app (a Raspberry Pi included), the Mac app and the Windows app: it's listed as *Kinect for Xbox 360* in *Several cameras at once…* and Remote recording, its tile finds the hands with their places from its depth, and a take keeps its depth, infrared and sound as the Kinect for Xbox One's do. Its own, under its **⚙**:

- **Picture size**: its colour camera's 640 × 480 (30 a second), or 1280 × 960 (10 to 15 a second). Its depth and infrared are 640 × 480.
- **Night vision**: its infrared camera, lit by its own projector, sees in the dark. It can't run its colour and infrared cameras at once, so *Automatic* switches to infrared once the colour picture has been dark for 3 seconds, and back to colour every minute to look again; its depth runs either way. Its projector's dots are the only light its infrared camera has, so that picture is dim and grainy and hands aren't found in it (none in a minute of hands moving at 2.4 m, nor with it smoothed or enlarged); its depth isn't affected.
- **Sentry**: as the Kinect for Xbox One's, *Movement in its picture* and *Movement in its depth* under its ⚙. At night its depth is what sees movement (that minute: hands moving at 2.4 m caught in 436 of its boxes' looks on High and 71 on Medium, nothing elsewhere; its infrared picture, none).
- **Its tilt**: the motor in its stand tilts it from −27° (down) to 27° (up), as it runs; **its light**: green, red, yellow, blinking, or off; and **its tilt sensor**, which way is down, shown under its ⚙ (each frame has its tilt and the sensor's reading).
- **Bodies**: on Windows the Kinect's own body tracking (its 20 joints, given as the Kinect for Xbox One's 25, the hand tips and thumbs it hasn't left out); on Linux and the Mac, MediaPipe's pose model with its depth, as for the Kinect for Xbox One.
- **Its microphones** (4): on Windows Microsoft's SDK gives its beam and where the sound comes from; on Linux and the Mac the four themselves, placed as the Kinect for Xbox One's are. There, its microphones (and a model 1473's motor, light and tilt sensor, which it reaches through them) need its **audio firmware**, Microsoft's `audios.bin`: choose your copy once under its ⚙ (*Its audio firmware… Choose…*), and it's sent each time it starts. It isn't part of Hand Tracker.
- **Linux and the Mac**: the app has its helper (`kinect/kinect360-helper`: [libfreenect](https://github.com/OpenKinect/libfreenect) 0.7.5, built by `kinect/build-kinect360.sh` on GitHub's Intel and ARM Linux computers and its Mac, for Apple silicon and Intel, nothing to install), and the `.deb` its USB rule beside the Kinect for Xbox One's. It needs only USB 2.
- **Windows**: install Microsoft's [Kinect for Windows Runtime 1.8](https://www.microsoft.com/download/details.aspx?id=40277) first; Hand Tracker builds its helper (`kinect/Kinect360Helper.cs`) the first time with the C# compiler Windows has. Its light can't be set through Microsoft's SDK.
- Checked with a stand-in Kinect for Xbox 360 (`npm run check`: its pictures and depth, the hands' places, its tilt, light and tilt sensor, night vision, its ⚙, a take's 640 × 480 files), and on Windows its helper built and run against a stand-in for the SDK's library (`scripts/fake-kinect18.cs`). Tried with a real one (model 1414) on a Raspberry Pi 5: colour and depth at 30 a second, infrared, its tilt, light and tilt sensor, and its microphones with `audios.bin` from Microsoft's Xbox 360 system update (libfreenect's `src/fwfetcher.py` downloads it and takes it out).

## PlayStation 4 camera

The **PlayStation 4 camera** (CUH-ZEY1 or CUH-ZEY2, the one PlayStation VR uses: two lenses side by side) is one of *Several cameras at once* in the Linux app (a Raspberry Pi 5 included) and the Windows app, and of Remote recording's cameras. Pick it in *Several cameras at once…* (it can run alone). Its plug isn't USB: it needs an adapter to a USB 3 port (Sony's PlayStation Camera adaptor for the PS5, say). Each time it's plugged in, it starts in a mode that only takes its **firmware**, which the app then sends it; the firmware is Sony's (the `firmware.bin` the PC tools for this camera use), so it isn't in the app: choose your copy once (the picker asks, or its **⚙ → Choose…**; it's kept in the app's data folder, `ps4cam/firmware.bin`). Its helper (`ps4cam/ps4cam_helper.py`) runs with the Python the app keeps for OAK cameras: the first time, a one-time setup installs it (about 150 MB, or 1 MB more where OAK support is set up already: pyusb and its libusb). Its tile finds the hands on its left lens's picture. Under its **⚙** (on Remote recording's page, on its tile, and in the main page's **Cameras** section; remembered for it):
- **Picture**: both lenses side by side; *Merged into one* (the right lens's picture moved onto the left's by its depth, and the two put together where they agree: one solid picture, less grainy); red/cyan 3D; the two laid over each other; either lens alone; the depth alone, laid over the picture, or beside it (near red, far blue).
- **Depth**: each hand's distance, from its two lenses (78.6 mm apart): to about 5 mm at 1 m, from 0.3 m on. *Merged* and the depth pictures work it out anyway.
- **Night vision** (*Automatic* after 8 s of dark, *On*, *Off*): it has no light of its own, so in the dark its gain goes up (in a dark room on a Pi, 3.5 times as bright and hardly grainier) and its pictures are made black and white and brightened.
- **Picture size** (each lens's: 1280 × 800, up to 60 a second, or 640 × 400, up to 120: faster, and the default on a Raspberry Pi) and **Frame rate**; these two start it again (a few seconds), the rest change as it runs.
- **Linux**: the `.deb` has its USB rule (`/lib/udev/rules.d/80-hand-tracker-ps4cam.rules`, for its start-up mode; removed with the app). On a Raspberry Pi 5: about 26 pictures a second at 640 × 400, 18 at 1280 × 800.
- **Windows**: its start-up mode needs the WinUSB driver once: with [Zadig](https://zadig.akeo.ie), pick *USB Boot* (05A9 0580), then *WinUSB* and *Install Driver*. With its firmware it's a webcam (*USB Camera-OV580*) that Windows sets up itself. (Not yet tried with a real camera on Windows.)
- Its helper's messages are kept in `ps4cam/helper-<port>.log` in the app's data folder. Checked with a stand-in PS4 camera (`npm run check`: the picker, its depth for the hands, its views and picture size changing as it runs, its settings on each page, a take) and its helper on made-up stereo pictures, and with a real one on a Raspberry Pi 5.

## Viewing and converting recordings

The **Recording Converter** opens:

| File | Where it comes from | Notes |
| --- | --- | --- |
| **JSON** | Hand Tracker's motion capture | All versions, including older single-hand files |
| **CSV** | Hand Tracker's CSV export, including after editing it in Excel or Google Sheets | Handles semicolon separators, decimal commas and reordered rows. Joint orientations and velocities are recalculated from the positions, and task phases come from the `phase` column, so your edits carry through |
| **C3D** | Any motion capture system: Vicon, Qualisys, OptiTrack Motive, and Hand Tracker itself | Read as labelled 3D markers, converted to millimetres, with gaps kept as gaps. Hand Tracker's own C3D (and TRC, GLB, NPZ) opens as the hands again |
| **Motive CSV** | OptiTrack Motive's CSV export | Markers, rigid-body centres, solved rigid-body markers and bones, as points (rotations aren't shown). Converted so the take looks the same as when it's opened as `.tak` or C3D: Motive's CSV is a mirror image of its C3D and internal coordinates |
| **TRC** | OpenSim, OptiTrack Motive, and Hand Tracker | Y-up TRC is turned Z-up with the standard OpenSim rotation |
| **BVH** | Blender, MotionBuilder, and Hand Tracker | Every joint and end site, from the skeleton and its rotations, as points (in centimetres, as BVH is usually written); a Hand Tracker BVH opens as its hand again |
| **NPZ** | NumPy, and Hand Tracker | Marker positions with their labels |
| **GLB** | glTF animations, and Hand Tracker | The animated nodes' positions, as points |
| **MCAP** | ROS 2 (`ros2 bag record`), Foxglove, and Hand Tracker | Hand Tracker's own exactly as recorded (from the recording attached to it; if a ROS tool dropped it, its hands are rebuilt from the joint messages). Others: every `geometry_msgs` PoseArray pose, PoseStamped and PointStamped as a marker named after its topic, converted from ROS's axes to Z-up millimetres; uncompressed, LZ4 and zstd files (ROS 2's recorder uses zstd) |
| **.tak** | OptiTrack Motive takes | Windows app only, and **OptiTrack Motive must be installed on that PC** (see below) |

For every recording you get:

- A summary.
- **Playback**: hand skeletons for hand recordings, and markers with front, side and top views for C3D and `.tak`.
- A **frame table**; click a row to jump to it.
- An **Export** panel that converts the recording:
  - **Hand recordings** can be exported to all 8 motion capture formats. So a CSV you edited can become BVH, GLB, C3D and so on.
  - **Marker recordings** (C3D, `.tak`) can be exported to C3D, TRC, CSV, GLB, NPZ, JSON and MCAP.
  - **Any recording can become a video** in any of the 36 video formats: its playback (the skeletons, or the markers from the front) is drawn frame by frame, 1280 pixels wide, at the recording's frame rate (up to 60), so it's as long as the recording.
- **Several recordings at once**: choose or drop more than one, or use **Convert recordings…**, pick the formats and click **Convert all**. Hand recordings go to any format and marker recordings to the marker ones (BVH needs a skeleton, so a marker recording says it can't); a file isn't converted to its own format again. Each one leaves the list once it's done.

Any file can be chosen or dropped either way: recordings (`.json`, `.csv`, `.c3d`, `.trc`, `.bvh`, `.npz`, `.glb`, `.mcap`, `.tak`) open in the converter, and everything else opens as a video. **Convert videos…** queues several videos for converting.

The **Markers** list, the **frame table** and the export **Formats** list start collapsed to one line, which says what's inside (for example "42 markers" or the formats that are ticked). Click **Show** to open them and **Hide** to fold them away again. The video converter's format list works the same way.

In the frame table for hand recordings, joint positions are measured **from the wrist**, so the wrist joint is always 0, 0, 0. *Wrist world* is where the wrist is in the camera image; its z is always 0, because the tracker measures depth relative to the wrist.

### Annotate (Windows, Mac and Linux app)

A take opened in the Recording Converter (its JSON, with its cameras' videos beside it as `<take>-video-<camera>.mp4`, as Remote recording saves them), or any video, can be **annotated**, as a capture pipeline's QA and annotation would:

- **Picture quality**: each camera's video looked at twice a second, for blurry, too dark and too bright pictures: how much of it, the longest bad stretch, how much was looked at, its size and frame rate, and a verdict (*pass*, *flag*, *fail*).
- **Steps**: [Claude](https://www.anthropic.com/claude) (Opus 5.5) is shown the main camera's video a minute at a time, a frame every 2.5 seconds, with the take's task and where the hands suggest a step changes (where they come into sight, go, start or stop moving, from the take's tracking). It divides it into steps, each with an instruction-style label ("Fold the towel in half", or *Transition or idle*), a sentence of what the person does, and its kind: hands-on task, setup, waiting, screen, or transition. It also says, for each frame, whether hands are in sight (used where there's no tracking).
- Each step's **picture verdict** (*reject*, *flag* or ok) and **share of hands in sight**.
- **Useful footage**: the recorded time, less the time hands weren't in sight, setup, waiting or idle and screen work (each step counted by its share of hands in sight); rejected steps aren't counted. A timeline shows the steps by kind.
- **Review**: approve or reject each step, edit it (label, description, times, kind), add subtasks inside it. Keys: **j**/**k** next and previous, **a** approve, **r** reject, **e** edit, **,**/**.** a second back or on. Click a step to see it in the video.

It's kept beside the take as `<take>.annotations.json` (saved as the review goes, and shown again when the take is opened), and **Save the table (CSV)** writes `<take>.annotations.csv`. It needs your own **Claude API key** (*Claude API key…*: kept on this computer, encrypted by the operating system); what a video costs is said before it starts (about $0.05 a minute). Only the main camera's frames go to Anthropic's API.

### OptiTrack .tak takes

`.tak` is OptiTrack's proprietary, undocumented format, which only OptiTrack's own software can read. So Hand Tracker opens takes through the **Motive installed on your PC**. A small script (`electron/tak-convert.ps1`) uses Motive's NMotive API to read the take. None of OptiTrack's software is bundled with Hand Tracker. Your original take is never modified; Motive works on a temporary copy.

- **Viewing**: Motive exports the take's markers to C3D behind the scenes, and the converter shows them.
- **Exporting**: C3D, TRC, CSV (Motive's format, including rigid bodies) and FBX come from **Motive's own exporters**. BVH is also available when the take contains a skeleton; Motive only writes BVH for skeletons. GLB, NPZ and JSON come from Hand Tracker.
- **Without Motive** (another PC, the Android app, or the website): in Motive, use *File → Export Tracking Data* to save the take as **C3D**, then open that C3D in the converter.

## OptiTrack cameras and Motive

OptiTrack cameras belong to one program at a time: while Motive has them open, nothing else can read them (the Motive API reports the cameras as taken). The Windows app works alongside Motive in two ways.

**Track a camera's picture from Motive's window.** In the camera list, choose **Screen or window…**, pick Motive's window, and drag a box around one camera's view in Motive's 2D Camera viewport (or track the whole window). Hand Tracker then tracks hands in that picture live while Motive keeps recording. The picture isn't mirrored, and it works with any other window or screen too.
- Prime Color cameras give full-colour video, which tracks well.
- Infrared cameras only show a usable picture when Motive displays them in grayscale or MJPEG video mode, and hand detection on infrared pictures is less reliable.
- Motive's window must stay open, not minimised. It can be covered by other windows.

**Receive Motive's live data.** The **OptiTrack Motive** panel (hidden until **More settings → OptiTrack Motive** is turned on; remembered, and on while Motive is connected) connects to Motive's NatNet stream: labelled markers, rigid bodies and skeletons, shown live from the front with the stream's rate. In Motive, open View → Streaming Pane and turn on **Broadcast Frame Data**. Enter the address of Motive's PC (127.0.0.1 if it's this one) and match its **Transmission Type** (multicast is Motive's default). NatNet 3.0 to 4.1 (Motive 2 and 3) are supported.
- While motion capture records, every Motive frame is recorded too.
- **Record Video** can include Motive's view below the camera's (and the 3D view), as it's drawn live. These layouts are offered while Motive is connected; a chosen one comes back when Motive reconnects. If Motive disconnects mid-recording, its part of the video says so.
- Motive's data is exported next to the hand files as `<name>-motive.c3d`, `.trc`, `.csv`, `.glb`, `.npz` or `.json`, in each chosen format that holds markers. It includes labelled markers, rigid-body pivots and skeleton bones.
- Positions are in millimetres, Z-up: the same axes as Motive's own C3D export, so a live recording lines up with the same take opened as `.tak`.
- Both recordings start together. Motive's keeps its own frame rate and numbering, and dropped network packets leave gaps.
- The **Android app** receives Motive's live data too: enter the address of Motive's PC (the phone must be on the same Wi-Fi). It's recorded and exported the same way.

## Tracking a video file

Click **Open Video…** next to the camera picker to track hands in a recorded video instead of the live camera. A transport bar appears with restart, play/pause, seek, speed, **Capture Whole Video** and **Use Camera**.

- **Every frame is tracked.** Playback pauses while each frame is analysed and then continues, so no frame is skipped, however slow the computer. On a slow machine the video just plays more slowly.
- **Timing comes from the video**, not from how fast it was processed. Motion capture timestamps match the footage exactly, and the frame rate is measured from the video (shown next to FPS).
- **Capture Whole Video** rewinds, records motion capture across the whole video, and stops at the end, ready to export.
- **Mirrored video**: Android phones save front-camera (selfie) videos mirrored, the way the preview looked. In a mirrored video every hand looks like the other one, so your right hand is labelled Left for the whole video (and moves the wrong way in the motion data). With **Mirrored video** on in the transport bar, the video is flipped back before tracking, so Left and Right, positions and exports are as a normal camera would have seen them. Motion captured from it notes that it was flipped.
  - **Phone videos are handled automatically.** The app reads the video's metadata (MP4 and MOV): a video from an Android phone opens with Mirrored video on, and a note says why, unless it's from the back camera. The file doesn't name the camera, but its rotation gives it away when the phone was held upright (the two cameras' sensors are mounted opposite ways round). Held sideways there's no telling, so it's taken to be the front camera; turn Mirrored video off for a back-camera video. iPhones save selfie videos the right way round, so they, like webcam and other videos, open with it off.
  - Turning it on or off is remembered for that video (by file name) and wins over the automatic choice.
- **Recording video from a file**: the annotated video is re-timed to the source frame rate on export, so it plays at the original speed.
- **Formats:**
  - Formats the device plays itself (MP4, MOV, M4V, MKV, WebM, and more depending on the device) open directly.
  - Anything else is converted automatically first, with progress shown over the camera view: AVI, MPEG-1/2 (`.mpg`, `.mpeg`, `.vob`), WMV/ASF, FLV, 3GP, Ogg Theora, MPEG-TS (`.ts`, `.m2ts`), MXF, DV, ProRes, Y4M, GIF and others ffmpeg can read. The Windows app uses its bundled ffmpeg; the website and Android app use ffmpeg.wasm on the device.
  - The file picker also offers camcorder files (`.mod`, `.tod`, `.m2t`), GoPro and Insta360 files (`.lrv`, `.360`, `.insv`), Phantom high-speed camera files (`.cine`), Windows Media Center and TiVo recordings (`.wtv`, `.dvr-ms`, `.ty`), Dahua CCTV recordings (`.dav`), RealVideo (`.rm`, `.rmvb`, `.ivr`), broadcast GXF and LXF, raw AV1 (`.obu`), and game video (Bink, Smacker, FLIC, RoQ, THP, PlayStation STR, Xbox XMV). A file is recognised by what's inside it, not its name, so a video with an unusual extension still opens (choose *All files* in the picker).

## Several videos at once

Choose more than one video in **Open Video…** (the cameras of a capture rig, say). A *Several videos* panel lists them, each with a **role**: where its camera was worn (*Head*, *Chest*, *Left wrist* or *Right wrist*) or stood (*North*, *South*, *East* or *West*), taken from its name when it says (`…_head.mp4`, `wrist_left.mp4`, `R-wrist.mov`, `north.mp4`) and otherwise given in order; pick another in the *Role* column (a video that had it swaps). It tracks each in turn, every frame at the video's own speed (as **Capture Whole Video** does), then lines them up from the hand movement in them.

- **When they line up**, a green message says how much later each video started and how well it matched.
  - **Save synced motion capture…** saves each video's motion capture on one shared clock: `t = 0` is the moment every video was running, and each file is trimmed to the stretch all of them cover. Files are named `<name>-<role>` (`<name>-head`, `<name>-wrist_left`…; `<name>-<video>` for a video with no role) in the formats you pick, each saying its role (`camera_role`), with `<name>-sync.json` next to them: each video's role, offset, where the shared stretch starts in it (`trim_start_s`), its length and how well each matched. In every file, `time_origin_s + t` is still the time in that video.
  - **Export synced videos in the Recording Converter** puts the videos in the converter's [export queue](#the-export-queue), each trimmed to the same stretch, so the converted videos (`<video>-synced`) start and end together.
- **When they don't**, a red message says *The motion capture data doesn't line up*, and why for each video: no hands were seen, the hands hardly move, the movement doesn't match, it only matches for part of the time, or it repeats so that several lineups fit.
  - **Add to motion capture queue**: each video's motion capture is saved on its own (`<video>-motion`). Videos already tracked aren't tracked again. **Add videos…** puts more in the queue (they're tracked when it runs), and **Capture and save all…** works through it; the Windows, Mac and Linux app asks for a folder once.
  - **Add to Recording Converter queue**: each video is converted on its own, whole.
- **How it works:** 30 times a second, the app measures how fast the hands move in each video (the wrists and fingertips, in hand lengths per second, so a near and a far camera measure alike). It slides each video along the longest one to find where the movement matches best. Slow changes are ignored (every session starts with hands resting, then moving), because the detail of the movement is what tells two sessions apart. A lineup is trusted only when it matches well overall and in each half of the shared stretch, and no other lineup fits nearly as well. Offsets come out to within about a frame.
- **For a good sync**, each camera should see at least one hand moving for most of the time, and the videos should overlap for at least half of the shortest one (and 2 seconds). A few claps or a quick wave at the start helps.

## Video export

Press **Record Video**, choosing whether to include just the camera view or the camera view with the 3D view below it. While Motive's live data is connected (Windows, Mac and Linux app), Motive's view can go below them too: **Camera + Motive view** or **Camera + 3D + Motive view**. When you stop, a preview appears; pick one or more of the [36 formats](#video-formats) (and, in the Windows app, a folder).

## Converting videos

In the **Recording Converter**, click **Open Video…** (or drop a video on it) to open a video in nearly any format: everything in the list under *Tracking a video file*, and anything else ffmpeg can read. The converter plays it (converting a preview copy first if the device can't play it), shows its length, size, frame rate, codec and whether it has sound, and converts it to any of the formats below. Pick as many as you like, or **Select all**.

- Conversion always starts from the original file, and keeps the sound wherever the format has sound.
- **Windows app:** choose a folder; **Show in folder** opens each result.
- **Website:** each file downloads as soon as it's ready. Nothing is uploaded.
- **Android app:** files are saved to Documents/Hand Tracker, each with a **Share** button.
- ffmpeg.wasm runs on one processor core, so long or high-resolution videos take a while on the website and phone; the Windows app is several times faster.

### The export queue

Choose or drop several videos at once in the Recording Converter and they go into its **Export queue**. So do videos sent from the tracker's [several-videos panel](#several-videos-at-once), including synced ones, which are trimmed to the stretch they share. The queue is shared by the tracker and the converter (an open converter shows new videos straight away) and is still there after a restart.

Pick formats and click **Convert all**. The videos are converted one after another, each on its own, into one folder (Windows, Mac and Linux app), as downloads (website) or into Documents/Hand Tracker (Android). A video leaves the queue once it has converted; if anything failed, it stays for another go. On the website and Android, the browser keeps a copy of each queued video until it leaves the queue; the desktop app only remembers where the file is.

### Video formats

| Format | Codec | Good for |
| --- | --- | --- |
| **Common** | | |
| MP4 | H.264 | Plays almost everywhere |
| MOV | H.264 | QuickTime and video editors |
| WebM | VP9 (VP8 on the website and phone) | Web pages and browsers |
| MKV | H.264 (recordings: the original VP9, unchanged) | Matroska players, archiving |
| AVI | MPEG-4 (Xvid) | Older players and software |
| GIF | Animated, 15 fps, up to 800 px wide | Chat and docs |
| **More formats** | | |
| M4V | H.264 | Apple devices and iTunes |
| WMV | Windows Media Video 8 | Windows Media Player, PowerPoint |
| MPG | MPEG-2 | DVD-era players |
| MPEG-1 | MPEG-1 | Plays on nearly anything |
| VOB | MPEG-2, AC-3 sound | DVD video files |
| TS | H.264 in MPEG transport stream | Broadcast and streaming |
| M2TS | H.264, AC-3 sound | Blu-ray and AVCHD camcorders |
| FLV | H.264 | Flash Video players |
| 3GP, 3G2 | H.264 (baseline) | Older phones |
| OGV | Theora, Vorbis sound | Open-source players |
| RM | RealVideo 2, up to 720 px wide, AC-3 sound | RealPlayer-era players |
| **Newer codecs** (Windows app only) | | |
| HEVC | H.265 in MP4 | About half the size of H.264 |
| AV1 | AV1 in WebM | Smallest files; slow to make |
| AV1 MP4 | AV1 in MP4 | Small files that play on phones and Windows; slow to make |
| **Editing** | | |
| ProRes | ProRes 422 in MOV | Final Cut, Premiere, Resolve |
| DNxHR | DNxHR HQ in MOV | Avid, Premiere, Resolve |
| CineForm | GoPro CineForm, 10-bit, in MOV | Premiere, Resolve (width rounded to a multiple of 16) |
| MXF | MPEG-2 4:2:2 | Broadcast |
| Motion JPEG | MJPEG in AVI | Frame-accurate editing |
| DV | DV, 720 × 480 (NTSC) or 576 (PAL) | MiniDV tools; letterboxed to fit |
| **Lossless and uncompressed** | | |
| FFV1 | Lossless, in MKV | Archiving; the smallest lossless files |
| UT Video | Lossless, in AVI | Editors and capture software; fast |
| HuffYUV | Lossless, in AVI | Older editors (VirtualDub and others) |
| QuickTime Animation | Lossless RLE, in MOV | Classic editing format |
| Uncompressed AVI | Raw RGB frames (Windows app only) | MATLAB, OpenCV and other research tools; about 80 MB a second at 720p |
| Y4M | Raw YUV frames, no sound (Windows app only) | Encoders and research tools; about 40 MB a second at 720p |
| **Animated images** | | |
| WebP | Animated WebP, 15 fps, up to 800 px wide | Web pages, chat |
| APNG | Animated PNG, 15 fps, up to 640 px wide | Lossless animations |
| AVIF | Animated AV1, 15 fps, up to 800 px wide (Windows app only) | Far smaller than GIF; modern browsers |

MPEG-1, MPG, VOB, MXF and DV only allow standard TV frame rates, so they use the nearest one (24, 25, 29.97, 30, 50, 59.94 or 60 fps). RealMedia can't hold a frame over 64 kB, so RM is kept to standard definition, as RealPlayer-era video was. The Windows app converts with the ffmpeg bundled with it (`ffmpeg-static`); the website and the Android app with ffmpeg.wasm (`@ffmpeg/ffmpeg`), whose VP9 encoder crashes (hence VP8 for WebM there). ffmpeg.wasm has no AV1 encoder and its HEVC encoder needs threads it doesn't have, so for HEVC, AV1 and AVIF it decodes the frames and the device's own encoder (WebCodecs) compresses them, then ffmpeg.wasm puts them, with the sound, in their container (`video-native.js`). Uncompressed AVI (OpenDML over 1 GB, as ffmpeg writes it) and Y4M are written a stretch at a time. So the website and phone offer all 36, except HEVC, AV1 or AVIF on a device without that encoder. Both are GPL builds of [FFmpeg](https://ffmpeg.org), whose source is available from the FFmpeg project.

## Theremin

**Theremin** (beside *Mirror*) has your hands play a theremin in front of the camera. Where they are sets the note and the volume, in one of four ways (*Play with*):

- **Like a real theremin**: the right hand's nearness to a pitch line on your right sets the note (nearer, higher), across the right half of the picture, so its whole range is within an arm's reach; the left hand's height sets the volume (lower, quieter).
- **Both hands up and down**: the right hand higher, a higher note; the left hand higher, louder.
- **Distance from the camera**: the right hand's distance sets the note (measured by an OAK-D or a Kinect, else judged from the hand's size in the picture); the left hand's height the volume.
- **One hand**: its height sets the note, and how far apart its thumb and index finger are the volume (pinched shut, silent).

With no hand for the note it's silent; with no hand for the volume it plays at full volume, as a real theremin does. The note slides freely, or lands on a scale with **Snap to notes** (its *Key* and *Scale*). **Sound**: *Classic* (the default: nearly a pure sine with a little vibrato), *Ethereal hall* (a breathy, airy voice tuned to the note, in a long hall with a soft echo) or *Choir* (four voices a few cents apart, with a fifth an octave above, in the same hall). Its sound goes into recordings started while it's on (the Record card's video, remote recording's takes and Sentry's clips), mixed with the microphone's or as their only sound; its guides are drawn on screen only. The switch starts off each time (a page can't make sound before you click); the choices are remembered.

## Plant & Fungus Namer (beta)

A beta, still being tested: it names the plant or fungus in a picture, as iNaturalist does. **Plant & Fungus Namer ↗** at the top of Hand Tracker opens its page, on the website and in the apps; it's also an app of its own (`PlantFungusNamer-*`, `plant-fungus-namer_*.deb`, Android's and the iPhone's).

- **Where:** in a tall window, the camera (a phone's back camera first), or a photo or video you open, drop or paste; the middle is named again as it changes. Tap the window and it fills the screen, where a tap names that spot; ✕, Back or Escape goes back.
- **On Hand Tracker's cameras:** with **Plant namer on cameras (beta)** in More settings (off unless turned on), a 🌿 on each of several cameras' tiles, and on the remote recording page, where the computer the cameras are on names that camera's full-size picture.
- **What it looks at:** a square in the middle, or around a spot you click or tap.
- **Several photos of a plant:** **＋ Another photo** (with the camera or a video, **＋ Keep this view**) adds more of the same plant, say its leaf and then its flower, up to six, and names them together. On 860 plants with two photos each, its first guess was right about 90% of the time with both and 78% with one (each kind counted as often as it's seen in the Bay Area).
- **Where you are:** a menu, the Bay Area (as it starts), California or North America: what's seen there more often counts for more, on Hand Tracker's cameras too. It never asks for your location, and it's remembered on the device.
- **What it says:** the species when it's sure enough, else the genus, else the family, else that it isn't sure, each right 9 times in 10 on its validation photos, with its five likeliest species beside. It never says whether anything is safe to eat.
- **Its model:** plant run 4, YOLO11s-cls trained for this app on iNaturalist's open photos of 25,682 plants and fungi of North America; its answers count for more what's seen more often where you are. Counted as often as each kind is seen in the Bay Area, its first guess is right 83% of the time and one of its five 94%; it names a species for 93% of photos, and is right for 87% of those. In California its first guess is right 80% of the time and one of its five 93%, in all of North America 76% and 92%. The apps download it (55.3 MB) the first time it's wanted and check it; the website keeps its own copy beside the page. It runs in a worker of its own.

## 3D Models

**3D Models ↗** at the top of Hand Tracker opens the 3D Models page; it's also an app of its own (`3DModels-*`, `3d-models_*.deb`, Android's and the iPhone's), with a **Computers & devices** menu for Hand Tracker's computers and camera rigs and Cluster's devices. On a computer the two apps share one library of models (a folder both use, so a model kept by one shows in the other).

- **Models you have:** **Open model files…** (GLB, glTF, OBJ with MTL, PLY, STL, USDZ), look around them with the mouse, a finger or your hands (**Use my hands**), rename, delete, **Save as…** any of those six formats, **Set real size** (how long the longest side is), and **See in AR** (ARCore on Android, Quick Look on an iPhone, WebXR on the website). Your live hands can be shown inside a model, and a recorded take played inside it.
- **Build a model…** from pictures: **Film it with a camera** (only sharp pictures are kept, and only when the view has changed), or **Open photos or a video…**. Either the camera moves round an object that stays still, or the object turns (on a turntable or in your hand) in front of a camera that stays still, and the room behind it is painted out.
- **The ways it can build** (the *Build* list shows the ones this device can use):
  - **This computer**: COLMAP and OpenMVS (downloaded by the app the first time, on Windows, Mac, Linux PCs and Raspberry Pis alike, with no password asked; the model capped at 200,000 triangles).
  - **This phone** (Android): COLMAP and OpenMVS in the app itself (about 12 to 20 minutes for 90 pictures on a phone). On a 64-bit phone it can also train **Splats** (Gaussian splats, *Quick* 5,000 steps or *Best* 30,000, with Brush's trainer, downloaded the first time), shown in the viewer with a mesh made from them for the library and exports.
  - **Another computer of yours**, the pictures sent to its Hand Tracker, or through **Cluster** when none can be reached straight (the website always builds this way).
  - **Apple's Object Capture** on a Mac (macOS 12 or later), and its guided scan on an iPhone.
  - **A depth scan** with an OAK camera or a Kinect (here or on a rig), quick and at its real size; on Android, ARCore's own depth; on the website, WebXR's where the browser offers it.
  - **The marker mat** (**Marker mat (PDF)…** to print): the object on the mat, its cameras found from the mat's markers and its shape carved from the pictures, at its real size, on any device.
  - **In the browser**: COLMAP in WebAssembly, then each picture's depth on the graphics card (WebGPU; slow on a Raspberry Pi, where another computer comes first in the list).
- **Its size:** a depth scan's and the marker mat's are real; COLMAP's is real when the pictures came with an OAK camera's depth, else set with **Set real size**. Each build's dense step is made small enough to fit in half the memory free.

## XR glasses (VITURE)

Made for VITURE's glasses (One, Lite, Pro, Pro 2, Luma, Luma Pro, Luma Cyber, Luma Ultra, Beast), plugged into a computer or an Android phone, and for the Pro Neckband. **Not tried on real glasses yet:** it's checked with stand-ins for them (`npm run check:glasses`).

**Glasses** shows what you're looking at over the whole of their screen, black (see-through) all round: Hand Tracker's picture (*View*, in its settings) and its 3D view, a model in 3D Models, a take in 3D or a video in the Recording Converter, the picture in Plant & Fungus Namer, a rig's camera full screen (👓) in Remote Recording and Cluster, and a call in Cluster Call. The computers' apps put it on the glasses' own screen by themselves; in Chrome or Edge, press **Other screen**.

- **Your head:** a picture is a screen that stays where it is in the room, as big as you like (**+**, **−**), and comes along once you turn away from it. A model *stays in the room*, *turns with your head* to be seen from its sides, or *you're inside it* (a scanned room, at its real size where that's known; **+** and **−** walk). Shake your head, or press **Centre** or `Space`, to have what you're looking at straight ahead again. If it turns the wrong way, **Turns the wrong way?** has you turn, look up and tilt your head, and learns it.
- **Real 3D:** in the glasses' 3D mode (side by side, a screen twice as wide) each eye gets a picture of its own: *3D: auto* notices by itself. **Depth** sets how deep it is. A picture of two lenses side by side (a 3D video, a PlayStation camera) can be given an eye each.
- **Head tracking** is read from the glasses over USB, turning only, in the Windows, Mac, Linux and Android apps, and in Chrome and Edge on the website, which ask which device it is (**Head tracking**). Without it (an iPhone, Safari, Firefox, a page opened by a rig's address), drag, use the arrow keys, or let the glasses hold the screen still themselves. On Linux the `.deb` packages let the apps read the glasses without root. Moving about in the room (Luma Ultra) would need VITURE's own library, which isn't in the apps.
- **The glasses' camera** (Luma Pro, Luma Cyber, Luma Ultra, Beast) is in the computers' camera lists as *VITURE glasses' camera*, for hand tracking, the hand mouse, calls, recording and the rest. Most Android phones give apps no camera that's plugged in, so it isn't in their lists.
- **On an Android phone** that can send its picture out over USB-C, the view goes to the glasses and the phone's own screen becomes its buttons and a pad to drag and pinch on. An iPhone's screen is only mirrored in them.
- **Keys:** `Space` centre, `H` what your head does, `3` real 3D, `+` `−` size, arrows turn, `P` play and pause a video (`,` and `.` 10 seconds back and on), `N` the next camera or model, `M` mute in a call, `Esc` leave.

**On the Pro Neckband** install the Android apps (`.apk`) as on a phone. Their pages fit its low, wide windows, for its hand cursor, a mouse or a keyboard. Its own camera, which it leaves out of the list Android gives apps, is in their camera lists as *Neckband's camera*, once you've allowed the camera (30 pictures a second, and 15 once it's too warm). Its own hand gestures come first: while they use the camera an app can't, and says so; its *Settings* button turns them off (press it twice, or hold it on older software). One app has the camera at a time, the one you opened last, and an app out of view for 5 seconds lets go of it until you're back. Should it not open after one of the neckband's own updates, the page says what Android answered and which software gave the answer: that's what to put in a report. It holds each window still in the room itself, so **Glasses** leaves your head's turns to it there.

## Cluster

**Cluster** (`Cluster-*`, `hand-tracker-cluster_*.deb`; **Cluster ↗** at the top of Hand Tracker) puts your Raspberry Pis, computers and phones in one place over Tailscale: how each one is doing, its camera rig and device settings, its updates, the Pi fixes, its Wi-Fi (and a Pi travel router's), jobs shared across them (finding animals in clips, converting videos, any command, 3D models), Transmission's downloads split between computers and copied to the Pi that keeps them, an FTP link to each device's shared folders (phones' and computers' too), and Hand Tracker's apps a device doesn't have yet. Each device runs Cluster's service; each Pi also serves the page itself in a browser, and hand-tracker.com reaches it through a device with **Use from hand-tracker.com** on. Its **Call** tab is all of [Cluster Call](#cluster-call). See [cluster/README.md](cluster/README.md) for setting it up and what each part does.

## Cluster Call

Video calls between your own devices over Tailscale: the picture and sound go straight between the two (WebRTC: no server in between), and only the ringing goes through each app's own service. It's an app of its own (`ClusterCall-*`, `cluster-call_*.deb`), Cluster's **Call** tab, and a page on hand-tracker.com.

- **Your devices:** each device on Tailscale with Cluster Call shows under *Your devices*; call one and it rings for 45 seconds. On a computer it opens when you log in, with its window hidden, and keeps going from its icon by the clock, so your other devices can always ring it (**Ring when closed**). The Android app rings with the app closed; the iPhone's rings while it's open.
- **On hand-tracker.com:** the page goes through one of your devices with **Use from hand-tracker.com** on (its own HTTPS address on Tailscale; Tailscale's HTTPS certificates must be on for your network), and rings while it's open.
- **Outside Tailscale**, through the meeting point on hand-tracker.com: **Invite someone…** makes a link they open in any browser (or add to their own Cluster Call) to call you as a guest, ringing each of your devices with **Ring for guests** on; you can call a guest while their link is open. **Pair a device…** links one of your own devices without Tailscale, which then calls and is called as any other. Those calls go through Cloudflare's relay when they need to, and a call to a guest leaves out your device's own network addresses.
- **In a call:** **Mute**, **Camera off** and **Hang up**; the *Camera* list includes a rig's own cameras (an OAK camera, a Kinect, a PS4 camera). **Zoom & picture** zooms their camera (they're asked first, each call), yours, or only what you see (pinch, scroll or double-tap), and keeps each picture *Sharp* or *Smooth* when the connection's slow. **Full screen**, and **Picture in picture** over your other apps. The button bar, *Zoom & picture* and your own picture can each be made small (a tab brings it back), and your own picture dragged to any size, kept on that device.

## Motion JSON layout (format_version 2)

```text
{ format_version: 2, frame_rate, duration, recorded_at, image_size: [w, h], display_mirrored,
  coordinate_frame, notes,
  metadata: { contributor, location, task, length, length_s }   (takes from remote recording)
  hands: [ { handedness: "Left" | "Right", frame_rate,
             frames: [ { frame_index, t, joints: [ { name, position, orientation, velocity, acceleration } × 21 ] } ],
             trajectories: { end_effector: [[t, x, y, z]], palm_orientation: [[t, qx, qy, qz, qw]] },
             task_segments: [ { phase, start_frame, end_frame } ] } ] }
```

Files from earlier single-hand versions (with `frames` at the top level) still open in the Recording Converter.

## Build the desktop apps

```bash
npm run dist
```

This writes `dist/HandTracker-<version>-portable.exe`, a single file that runs without installing. For a regular installer with Start-menu shortcuts, use `npm run dist:installer`.

```bash
npm run dist:deb
```

This writes `dist/hand-tracker_<version>_amd64.deb`, the Linux app, with an app-menu entry and icon. Build it on Linux (or in WSL on Windows): the app bundles the ffmpeg that `npm install` downloaded, which is for the computer it ran on.

```bash
npm run dist:mac
npm run dist:mac-x64
```

These write `dist/HandTracker-<version>-mac-arm64.dmg` (Apple silicon) and `dist/HandTracker-<version>-mac-x64.dmg` (Intel Macs). Build them on a Mac with Xcode's command line tools (`xcode-select --install`), which build the hand mouse's input helper (`electron/input-helper-mac.m`) first; `node scripts/build-mac-helper.js` builds just the helper, for running from the source folder with `npm start`. GitHub builds both on every change to main (`.github/workflows/build-apps.yml`).

## Web version

The hosted web version at **https://hand-tracker.pages.dev** is the same bundle the Android app uses (`www/`, built by `scripts/build-web.js`), served over HTTPS so browsers allow the camera.

The website's source is the GitHub repository **[alexandermulholland92/hand-tracker](https://github.com/alexandermulholland92/hand-tracker)**. Every push to `main` builds the site and publishes it (`.github/workflows/deploy-website.yml`). That needs one repository secret, `CLOUDFLARE_API_TOKEN`: a Cloudflare API token with the **Cloudflare Pages: Edit** permission (Cloudflare dashboard → My Profile → API Tokens → Create Token), added under the repository's Settings → Secrets and variables → Actions. Without it, the workflow builds the site but doesn't publish it.

**Cluster Call's meeting point** (for calls with devices outside Tailscale: `cloudflare/call`, a Cloudflare Worker with a Durable Object for each home) is published first when the same token also has Workers' **Admin** role for all Workers (the older name: *Workers Scripts: Edit*; *Editor* can't create a Worker, which the first publish does). The site's Pages Function (`cloudflare/site/functions`) then passes `hand-tracker.com/call/...` on to it. Without that permission the site is published as before, without the meeting point. Its relay's key is two secrets you add to the Worker in Cloudflare's dashboard, `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`, never in the repository.

To publish from this PC instead:

```bash
npm run deploy:web
```

This builds `www/` and uploads it to Cloudflare Pages (project `hand-tracker`) with Cloudflare's `wrangler` tool, updating both https://hand-tracker.pages.dev and the older https://main.hand-tracker.pages.dev address. Each upload also gets its own permanent address (`https://<id>.hand-tracker.pages.dev`), so an earlier version stays reachable. Sign in once first. This asks only for the permission Pages needs, not wrangler's default full access:

```bash
npx wrangler@4 login --scopes account:read user:read pages:write offline_access
```

## iPhone and iPad app

`HandTracker-<version>-ios-unsigned.ipa`, from the [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build) release, is the same app for iPhones and iPads (iOS 15 or later): tracking, recording, motion capture and video export, saved into Files → On My iPhone → Hand Tracker, and shared from there.

**Install it:** it isn't on the App Store, and isn't signed, so a sideloading tool signs it with your own Apple ID as it installs it: [Sideloadly](https://sideloadly.io) (Windows or Mac, with the iPhone plugged in by USB) or [AltStore](https://altstore.io). With a free Apple ID the app works for 7 days, then needs installing again (Sideloadly or AltStore can refresh it); a paid Apple Developer account makes that a year. On the iPhone, allow it once under Settings → General → VPN & Device Management (trust your Apple ID), and turn on Settings → Privacy & Security → Developer Mode if it asks.

**The hand mouse on an iPhone.** iOS lets no app tap inside other apps, and stops an app's camera once another app is in front, so the Android app's hand control of the whole phone can't be made on an iPhone. Instead:

- **Hand browser** (in the app's **Hand mouse** card): type a website (or anything to search for) and tap **Open**. It fills the screen, with the camera in a small window in a corner, and the hand mouse works it: the pointer follows your palm, a quick curl of your index finger taps (a box you tap brings up the keyboard), flick your open hand up or down to swipe the page that way, or curl your index finger and move your hand to drag it (it moves with your hand, like a finger, and glides on if you let go while moving), a quick curl of your middle finger right-clicks, and gesture actions scroll, press keys and type into the box you tapped. The small window moves to the other side when the pointer comes near it, and you can drag it to any corner with a finger. Its buttons: ‹ back a page, ✋ the hand mouse on or off, ⚙ Hand Tracker full screen for its settings (the website stays open; *Back to the website* returns), ✕ close. Any website: YouTube, recipes, maps, your email.
- **Every app on the iPhone:** a computer with Hand Tracker (Windows or Linux, a Raspberry Pi too), or the Android app, can be the iPhone's Bluetooth mouse and keyboard, with that device's camera: see [An iPhone or iPad](#an-iphone-or-ipad). A Mac can work it through iPhone Mirroring.

What the iPhone app doesn't have (each needs the Android app's own native parts, not made for iOS yet): controlling a PC over Wi-Fi, Sentry alerts, OptiTrack Motive's live stream, and the work dashboards.

**Build it:** GitHub builds it on every change to main (`.github/workflows/build-apps.yml`: the iPhone job), and checks it in the iPhone simulator first: launched with `-HTSelfTest`, the app opens a page in its hand browser, checks it fills the screen with the app in a small window that moves out of the pointer's way, swipes the page down and back, and clicks its link with the hand mouse's calls; then turns remote recording on, reaches it as another device would (no key, then the key: its state and a command), and runs its Bluetooth link against the website's end with the right password and a wrong one (the simulator has no Bluetooth: its frames go straight across). On a Mac with Xcode: `node scripts/build-web.js && npx cap sync ios`, then open `ios/App/App.xcodeproj`. The hand browser is `ios/App/App/HandBrowser.swift`; reaching other computers' remote recording, `RemoteLink.swift`; remote recording on the iPhone itself, `RigServer.swift` and `RigBluetooth.swift`.

## Android app

`dist/HandTracker-1.1.0.apk` runs the same app on Android 7.0 or newer, fully offline.

**Its size:** `HandTracker-<version>.apk` is about 43 MB, with only 64-bit phones' native libraries (COLMAP and OpenMVS, for building 3D models on the phone); `HandTracker32-<version>.apk` (about 42 MB) is Hand Tracker for phones and tablets that run only 32-bit apps, offered there by the app's updates and in the Download menu. A few parts are downloaded the first time each is wanted, from the `app-parts-1` pre-release, their checksums checked (`app-parts.js`, `AppParts.java`): the video converter (ffmpeg.wasm), readable text's reader (Tesseract and its English) and far-away hands' body model (MediaPipe Pose); one that couldn't be downloaded (the phone offline) is tried again a minute later. 3D Models' splat trainer (Brush) is downloaded the same way, from the `photogrammetry-tools-android-1` pre-release. `node scripts/make-app-parts.js` makes the parts' zips, listed in `scripts/app-parts.json`; a part whose files here differ from its zip's stays in the APK.

**Install it:**

1. Copy the APK to your phone (USB, Google Drive, email…).
2. Open it from the phone's Files app.
3. If Android asks, allow your file manager to *install unknown apps*.

From a PC with USB debugging turned on, you can use `adb install dist/HandTracker-1.1.0.apk` instead. The first time you start tracking, allow camera access.

**What's different on a phone:**

- **Video** is recorded as **MP4** by the phone's own video encoder, and plays in the gallery and every app. The other formats are converted on the phone with ffmpeg.wasm, which downloads once, about 32 MB. HEVC, AV1 and AVIF use the phone's own encoders, where it has them (a format the phone can't make says so); uncompressed AVI and Y4M are made a stretch at a time and saved in parts, so they never have to fit in memory at once.
- **OptiTrack Motive's live data**, **controlling a PC over Wi-Fi** and **controlling the phone itself** work on the phone too; see [OptiTrack cameras and Motive](#optitrack-cameras-and-motive) and [Control your PC](#control-your-pc).
- **Motion capture** exports all 8 formats, exactly as on the desktop.
- Files are saved to **Documents/Hand Tracker** on the phone. Each saved file has a **Share** button to send it to Photos, Drive, email or another app.
- The screen stays on while the app is open, so tracking and recording aren't interrupted.
- The Recording Converter opens in the same screen, with a *Back to tracker* link.

**Rebuild the APK** (needs Android Studio, which provides Java and the Android SDK):

```bash
npm run android:apk
```

This bundles the web app into `www/`, copies it into the Android project with Capacitor, builds it with Gradle, and writes `dist/HandTracker-<version>.apk`. The first build downloads Gradle and the Android build libraries. It also downloads a Java 21 JDK, because one plugin asks for that exact version. You can also open the `android/` folder in Android Studio.

The APK is signed with Android's standard **debug** key. That's fine for installing on your own devices. **For Google Play**, `npm run android:aab` builds Hand Tracker's app bundle, `dist/HandTracker-<version>-unsigned.aab` (scripts/build-play.js, the *play* flavor: the app without its hidden dashboard features, Capture Sessions and Live Rigs, which Google Play doesn't allow), for you to sign with your own upload key (`jarsigner`) and upload; build it from what's committed. Its listing, the Console's declarations as suggested answers and its pictures are in `play-store/hand-tracker/`, and its privacy policy is the website's `privacy-hand-tracker.html`. As Google Play asks, Accessibility opens only once hand control's notice (what it does with that access) is agreed to, in Hand Tracker as in Hand Mouse. The bundle has its own version code (3 now, set in `android/app/build.gradle`'s *play* flavor), so the APKs you install yourself keep theirs. It builds 3D models on the phone with COLMAP and OpenMVS, for 64- and 32-bit phones, but trains no splats: Google Play lets an app download native code only from Google Play itself, so its Brush trainer downloads nothing (`build-play.js` checks the bundle has no Brush).

## Automated check

```bash
npm run check
```

This launches the app with Chromium's fake camera, playing a generated test pattern with a running clock (`scripts/fake-camera.js`). It simulates two hands, records motion and video, and exports every format. It then verifies each file with an independent reader:

- **BVH** is replayed with forward kinematics and compared bone by bone with the recording.
- **GLB** is played in three.js.
- **C3D** is read directly from the file-format spec.
- **NPZ** is loaded with NumPy (so it needs Python with NumPy).
- **Videos** are decoded with ffmpeg and checked to be the right codec, with sound where the source had it (animated WebP by its structure, since ffmpeg 6.1 can't read it back).

Chromium's built-in fake camera (its generated picture) crashed its capture process now and then when opened, about one start in three on one PC, and every camera check after that failed; one that plays a file never did, so the checks use that (made once with the bundled ffmpeg). If the camera does crash, the run says so and starts again, up to three times in all; a page that stops answering for four minutes fails the run with what Chromium's processes did, instead of waiting forever.

It opens two simulated cameras of one moment together (the second started 1.5 s later) and checks that they sync to within a frame. The saved motion capture must be on one clock, and the converted videos must start on the same moment. A video of something else must get the error, then go through both queues.

It also opens the Recording Converter with new, old and deliberately malicious files, and converts a WMV with sound to all 36 video formats in it. For OptiTrack, it connects to a stand-in Motive (NatNet 4.1, over multicast and unicast), records its stream with motion capture and checks the exported markers' names, rate, axes and scale, and records video with Motive's view below the camera's. It also tracks a part of the screen chosen in the Screen or window picker. Windows will briefly appear on screen while it runs.

There is also a check for the Android code:

```bash
npm run check:android
```

It runs the exact bundle that goes into the APK in a phone-sized window, with a simulated Android file system and share sheet. It records, saves the MP4 and all 7 motion formats through the Android save path, and verifies them with the same readers as above. It converts with ffmpeg.wasm as a phone does: the recording into other formats, an AVI opened for tracking, and a WMV with sound in the Recording Converter into 16 formats, among them HEVC, AV1, AVIF, uncompressed AVI and Y4M. It receives a stand-in Motive's stream over multicast and unicast and records it, controls a stand-in PC over the network after pairing with its code, and starts phone control and drives its control window with simulated hands. It also checks the phone layout, the OCR, Share, and the converter's Back link. The app's own Android plugins (Motive's network stream, the network link to a PC, phone control, saving and sharing) are stood in for by `scripts/fake-capacitor.js` with the same behaviour; they themselves can only be exercised on an actual phone.

And one for OAK camera support, without a camera (GitHub runs it on Linux, on a 64-bit PC and 64-bit ARM):

```bash
node scripts/check-oak.js
```

It runs the real one-time OAK setup into an empty folder (about 150 MB), then checks that it's ready, that depthai can look for cameras, and that the OAK helper streams frames from its simulated camera.

`npm run check -- --only <names>` runs only the checks whose names contain those words (comma separated), with what they need: `--only models`, `plant-namer`, `zoom` or `webcam-settings`, say.

Cluster, Cluster Call and the view for XR glasses have checks of their own:

```bash
npm run check:cluster
npm run check:cluster-call
npm run check:cluster-call-tab
npm run check:glasses
```

The first runs the Cluster app against Cluster's real service with a Pi simulated on this computer (and its phone and browser pages); the second, two devices calling each other with Chromium's test camera and microphone, inside Tailscale and outside it through a stand-in for the meeting point; the third, Cluster Call inside Hand Tracker and Cluster on one computer; the last, every *Glasses* button with stand-in VITURE glasses on the app's USB, as on a computer, a phone and the Pro Neckband. Cluster's service has its own Python checks (`cluster/test_*.py`; see [cluster/README.md](cluster/README.md#checks)).

## Project layout

| File | Purpose |
| --- | --- |
| `hand-tracker.js` | Camera, MediaPipe, smoothing, features, orientation, stall recovery, square crop, pause, far-away focusing, external (OAK) frames |
| `far-hands.js` | Far-away hands: MediaPipe Pose and the square to search around the wrists |
| `pc-control.js` | Hand mouse, gesture actions and the Control your PC card |
| `hid-core.js`, `electron/bt-hid.js`, `electron/bt-hid-win.cs`, `electron/bt-hid-linux.py`, `BtHidPlugin.java` | An iPhone or iPad worked as a Bluetooth mouse and keyboard: the reports, and the Windows, Linux and Android Bluetooth helpers |
| `web-pc.js`, `electron/web-link.js` | The website's hand mouse: this page's pointer, or this computer's through the app |
| `download-menu.js` | The website's Download menu: each app for each device, and how to install it |
| `gestures.js` | Names each hand's gesture from its landmarks (shared by the main window and phone control) |
| `phone-link-protocol.js`, `phone-link-ui.js`, `qr-code.js` | A phone controlling a PC over Wi-Fi: the signed messages, the pairing (with the QR code) on both sides |
| `phone-control.html`, `phone-control.js` | Android: the small window that tracks your hand while controlling the phone itself |
| `multi-camera.js`, `camera-tile.html`, `camera-tile.js` | Several cameras at once, each tracked in its own tile |
| `camera-settings.js` | Each camera's own settings on this computer's pages: under each tile's ⚙ and in the main page's Cameras section |
| `annotate-core.js`, `annotate-ui.js`, `electron/annotate.js` | Annotate: picture quality, Claude's steps, hands in sight, useful footage, the review (Recording Converter) |
| `timing-check.js` | The timing check: how far apart the cameras' timings are, from a flashing beacon |
| `camera-video.js` | One camera's video (with sound), for remote recording's takes |
| `electron/storage.js` | The room left where remote recording saves its takes, and whether the computer has a battery |
| `stage-overlay.js` | What's drawn over the picture (tags, boxes, far-away search area), for the main view and each tile |
| `remote-record-ui.js`, `electron/remote-record.js`, `remote-client.html`, `remote-client.js` | Remote recording: the Record card's part, the small web server, and the remote recording page (served to phones, and shown in the apps) |
| `electron/bluetooth-link.js`, `electron/bluetooth.js`, `electron/bluetooth-helper-linux.py`, `electron/bluetooth-helper-win.cs`, `electron/bluetooth-helper-mac.m`, `bt-link-client.js`, `pi/bluetooth-setup.sh`, `BtNet.java`, `BtLinkPlugin.java`, `BtRigLink.java`, `BtRigProtocol.java` | Remote recording over Bluetooth: the sealed link, the recording side (BlueZ on Linux, WinRT on Windows, CoreBluetooth on a Mac, the Android app's own), the page's side (Web Bluetooth, or the Android app's own), a Pi's setup, and the Android app's use of a Pi's Bluetooth network |
| `electron/wifi.js` | The computer's Wi-Fi through NetworkManager (Linux), for changing it from the remote recording page |
| `pi/hotspot-setup.sh` | A Raspberry Pi's own Wi-Fi hotspot, on whenever it isn't on a Wi-Fi network it knows (or in hotspot mode) |
| `pi/network-tuning.sh` | A Raspberry Pi kept reachable over Tailscale while its network is busy (BBR, Tailscale's packets first), and no IPv6 on its Wi-Fi |
| `pi/restart-setup.sh`, `electron/system-control.js` | Restarting a computer, and its cameras' USB (off and on), from the device settings page |
| `remote.html`, `remote-launcher.js` | The Remote recording page (website and apps): opens a computer's remote recording page by its name; in the apps, each computer's camera previews under its name |
| `hand-mouse.html`, `hand-mouse.js` | Hand Mouse, the app of its own: what your hand controls on each kind of device, with the hand mouse's controls (pc-control.js) |
| `remote-recording.html`, `remote-recording.js` | Remote Recording, the app of its own: Control a rig (remote.html) or Be a rig (index.html?rig=1) |
| `recording-converter.html`, `recording-converter.js` | Recording Converter, the app of its own: its first page on phones, which opens the Recording Converter (viewer.html) |
| `scripts/ios-variant.js` | The iPhone apps of their own (Hand Mouse, Remote Recording, Recording Converter, 3D Models, Plant & Fungus Namer, Cluster and Cluster Call), made from Hand Tracker's (on GitHub's Mac) |
| `motion-video.js` | Draws a recording's playback into a video (WebCodecs and a small WebM writer) |
| `natnet-parse.js` | OptiTrack Motive's NatNet protocol (shared by the desktop and Android apps) |
| `keyboard.html`, `keyboard.js` | The floating keyboard |
| `oak-source.js` | A Luxonis OAK camera as the source: setup dialog, frames into HandTracker |
| `kinect-view.js` | A Kinect's tile: its depth for each part of the picture, the depth's colours, its views, its sound's direction |
| `body-tracker.js`, `body-finder-worker.js` | Bodies as the Kinect gives them (25 joints, hand states, lean) from MediaPipe's pose model and the Kinect's depth |
| `electron/kinect.js`, `electron/kinect-mcap.js` | The Kinect's helper, its microphones through PipeWire, a take's Kinect files and their MCAP file |
| `kinect/` | The Kinect's helpers: `kinect2-helper.cpp` (Linux, libfreenect2; `build-linux.sh`, `libfreenect2.patch`), `KinectHelper.cs` (Windows, Microsoft's SDK); the Kinect for Xbox 360's: `kinect360-helper.cpp` (Linux and Mac, libfreenect; `build-kinect360.sh`), `Kinect360Helper.cs` (Windows, Microsoft's SDK 1.8) |
| `electron/ps4cam.js`, `ps4cam/ps4cam_helper.py` | The PlayStation 4 camera: its firmware sent, both lenses' pictures, their depth and views (with the Python kept for OAK cameras) |
| `oak/` | OAK tracking code from depthai_hand_tracker, and `oak_bridge.py`, which streams its hands and pictures to the app |
| `robot-motion.js` | Two-hand motion capture recorder |
| `motion-export.js` | CSV / BVH / GLB / C3D / TRC / NPZ / MCAP writers (hands and markers) |
| `mcap.js` | MCAP files: a writer and reader, and ROS 2 messages in CDR (zstd chunks with fzstd) |
| `electron/mcap-video.js` | A capture's videos added to its MCAP file, frame by frame (ffmpeg) |
| `motion-import.js` | Reads JSON, CSV, C3D, TRC, BVH, NPZ, GLB and MCAP back in (with a C3D reader built from the format's published description), as hands where they hold Hand Tracker's hands |
| `export-ui.js` | Export panels shared by the main window and the converter |
| `hand-3d.js` | Three.js view of both hands and grippers |
| `video-recorder.js` | Records the camera view (and the 3D and Motive views) with MediaRecorder |
| `video-formats.js` | The 36 video export formats and their ffmpeg settings, and the file types the pickers offer (shared by all three versions) |
| `video-convert.js` | Website and Android: opening and converting videos with ffmpeg.wasm |
| `video-native.js` | Website and Android: HEVC, AV1 and AVIF with the device's own encoders, and uncompressed AVI and Y4M made in parts |
| `multi-video.js` | Several videos at once: tracking them in turn, syncing, and the motion capture queue |
| `video-sync.js` | Lines videos up from the hand movement in them, and puts their motion capture on the shared clock |
| `video-queue.js` | The Recording Converter's export queue (kept in the page's database, shared by the tracker and the converter) |
| `video-origin.js` | Reads a video's metadata to tell a phone's front-camera video (saved mirrored) from its back-camera one |
| `readable-text.js`, `readable-text-worker.js` | Keeps text in the camera picture readable when mirrored |
| `view-zoom.js` | Zooming into a picture on your screen alone (pinch, Ctrl+scroll, double-click, drag): the main view, each tile and remote recording's page |
| `small-picture.js` | Picture in picture: the picture whose settings are being changed, small over the page, dragged and sized |
| `glasses.js`, `glasses-view.js`, `electron/glasses.js` | XR glasses (VITURE): their head tracking over USB, and the view shown in them (on Android with the app's own plugin, `GlassesPlugin.java`) |
| `android/app/src/neckband/assets/neckband-camera.js`, `NeckbandCamera.java` | The camera of VITURE's Pro Neckband, for the Android apps' pages |
| `sentry.js`, `sentry-models.js`, `second-look.js`, `second-look-worker.js`, `object-finder.js`, `object-finder-worker.js`, `electron/ntfy.js` | Sentry mode: movement in each camera's boxes, pets and animals, its second look, alerts (ntfy too), and the models it downloads |
| `baby-monitor.js`, `baby-monitor-worklet.js`, `sound-classifier.js`, `sound-classifier-worker.js` | The baby monitor: loud sound or crying (YAMNet), its clips, listening live and talking back |
| `label-layers.js`, `label-ass.js`, `electron/label-layers.js` | Labels as a layer of their own: a clip's labels kept as subtitle tracks beside its clean picture, and the labelled copy |
| `theremin.js` | Theremin mode: the hands' notes and volume, its sounds, and its sound in recordings |
| `plant-namer.html`, `plant-namer-page.js`, `plant-namer.js`, `plant-namer-worker.js`, `plant-namer-ui.js`, `plant-places.js`, `plant-fungus-namer.html`, `plant-fungus-namer.js` | Plant & Fungus Namer (beta): its page, its model, its worker, its look over a picture, how often each kind is seen in California and North America, and the app's first page |
| `models.html`, `models.js`, `model-*.js`, `3d-models.html`, `3d-models.js`, `soft-3d.js`, `electron/photogrammetry.js`, `electron/model-store.js`, `electron/objectcapture-helper-mac.swift` | 3D Models: the page and the app's first page, the library, opening, viewing, AR and placing, every way of building, depth scans, the marker mat, splats, drawing without WebGL, COLMAP and OpenMVS on a computer, the library shared between the computer apps, and Object Capture on a Mac |
| `cluster.html`, `cluster.js`, `electron/cluster.js`, `cluster/` | Cluster: the page and app, and each device's service (`cluster/node`); see [cluster/README.md](cluster/README.md) |
| `cluster-call.html`, `cluster-call-page.js`, `cluster-call-outside.js`, `electron/cluster-call.js`, `cloudflare/` | Cluster Call: the page, calls outside Tailscale, each computer's own service, and the website's meeting point (a Cloudflare Worker) |
| `screen-modes.js` | Full screen and picture-in-picture over other apps (a call, a camera full screen) |
| `appearance.js`, `theme.css` | The look of every page (Appearance) |
| `app-parts.js` | Android: the parts downloaded the first time each is wanted (the video converter, readable text's reader, far-away hands' body model) |
| `tflite-onnx.js`, `hands-cpu-worker.js` | Without WebGL: MediaPipe's models made ONNX models as they load, and run on the processor |
| `wasm-memory.js` | Memory for the models on a 32-bit page (many an Android phone's, VITURE's neckband's): each what it takes |
| `kinect-source.js` | A Kinect as the main page's camera |
| `app.js`, `index.html` | Main window |
| `viewer.js`, `viewer.html` | Recording Converter |
| `mobile-bridge.js` | Android: saving to Documents/Hand Tracker and sharing (Capacitor plugins), Motive's live data, controlling a PC or the phone |
| `electron/` | Desktop app: secure local file serving, camera permission, save dialogs, ffmpeg export, `.tak` support through Motive (`tak.js`, `tak-convert.ps1`), Motive's live NatNet stream (`natnet.js`), mouse and keyboard input (`input.js`, with `input-helper.ps1` on Windows and `input-helper-mac.m` on a Mac), a phone controlling the PC (`phone-link.js`), and OAK cameras (`oak.js`) |
| `android/`, `capacitor.config.json` | Android app project (Capacitor): permissions, icon, keep-screen-on, and the app's own plugins (Motive's network stream, the network link to a PC, phone control and its accessibility service) |
| `scripts/` | `serve.js` (browser mode), `dist.js` (desktop apps) + `build-mac-helper.js`, `build-web.js` + `build-android.js` (APK build), `check.js`, `check-android.js`, `check-oak.js`, `run-checks.js` (runs them, again if the fake camera crashed), `motion-validators.js`, `video-validators.js`, `natnet-sim.js` (a stand-in Motive for the checks), `fake-camera.js` (the checks' test camera), `fake-capacitor.js`, `simulated-hands.js`, `fixtures/` (automated checks) |

## Limitations

- Depth (z) comes from MediaPipe's single-camera estimate, not a measurement; see the note on scale above.
- A hand held in front of your face is hard for MediaPipe to find, because there's little contrast between skin and skin: an open hand already being tracked usually stays tracked, but a fist or a pointing hand in front of the face often isn't found at all (tested live; lowering MediaPipe's confidence thresholds didn't help and made it mistake the face for a hand). Keep the hand beside your face, or against a contrasting background. When MediaPipe reports the same hand twice it's counted once, and a hand lost for a moment (up to 150 ms) stays on screen so the skeleton and labels don't flicker.
- Task phases (reach / grasp / manipulate / release) come from simple thresholds on finger curl and wrist speed, not a trained classifier.
- BVH joint rotations are reconstructed from joint positions. Twist along a finger bone can't be recovered from landmarks, so fingers bend but never twist.
- Readable-text detection scans about twice a second and waits for three matching scans, so text straightens about a second after it appears, and text that moves quickly can stay mirrored.
- *Black gloves* has been tested on photos of real hands recoloured as black gloves, not yet on real gloves; very shiny gloves with bright highlights may be found less well.
- Syncing finds one offset per video. It doesn't correct for cameras whose clocks run at slightly different speeds, which over a long recording can add up to a frame or two.
- On the website and the Android app, a video is converted in the device's memory, so very large files (roughly over 1 GB) may fail; use the Windows app for those.
- Several cameras at once: each camera has its own tracker, so each runs slower than a single camera would, and a phone or a Raspberry Pi may manage only two.
- Controlling the phone itself and a PC from the phone have been checked with stand-ins for the phone's own parts (its accessibility service, overlay and network); on a real phone, gestures that need precise placement (small buttons) are easier with a larger *Moves* setting.
- Tracking keeps running when the window is covered or minimized (minimized, at a slightly lower frame rate), so the hand mouse keeps working.
- If the graphics driver resets or its process crashes, MediaPipe loses its WebGL context. Hand Tracker notices and starts MediaPipe (and the far-away-hands body model) again, skipping a frame or two, instead of tracking stopping for good. A camera that stops sending frames is reopened the same way.
- Two, Three and Four are checked on simulated hands; unlike the other gestures, they haven't been tuned on photos or a live session yet.

## License

Hand Tracker is licensed under the GNU Affero General Public License v3.0; see [LICENSE](LICENSE). It includes code from [depthai_hand_tracker](https://github.com/geaxgx/depthai_hand_tracker) by geaxgx (MIT licence) and uses Google's MediaPipe (Apache 2.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Built off of code made by Shenlum Teng.
