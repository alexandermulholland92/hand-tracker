# Cluster

Your Raspberry Pis in one place, over Tailscale: how each one is doing, its camera rig, its updates
and its jobs. Each Pi runs Cluster's service (`node/`). The **Cluster** app shows them all.
It's an app of its own, built from Hand Tracker's code, on page `cluster.html`:
- **Windows, Mac and Linux:** `scripts/dist.js --app cluster`.
- **Android:** the `cluster` flavor, and `Cluster32-*.apk` (built with `-Pcluster32`) for phones and
  tablets that run only 32-bit apps, which update themselves from it.
- **iPhone:** `scripts/ios-variant.js … cluster`.

The phones reach the Pis through the app's own Cluster plugin, `ClusterPlugin.java` on Android and
`RemoteLink.swift` on the iPhone (Tailscale has to be on). A phone finds the Pis by asking the
ones it knows; the first time, it asks the one called `pi`, or one named under **Add a Pi**. On a
phone, a job's results come as one zip in Downloads (the Files app on an iPhone).

**Its Call tab** is all of Cluster Call (calls between your own devices: see the main
[README](../README.md#cluster-call)). On a camera rig's card (**Camera rigs** tab), its ⚙ opens that
device's own settings page from Remote Recording inside the card, and **⚙ Close** closes it.

**Phones as members:** **This phone in the cluster** (the switch at the top of the Cluster app on a
phone) runs Cluster's own service in the app (its own Python), so the phone is a member like a Pi,
listed with them, with its health, jobs and downloads. On Android: conversions with FFmpegKit, the
animal model with ONNX Runtime, Python scripts and shell commands, and downloads with its own
Transmission and libtorrent; its recordings are shared with Android's *All files access*. An iPhone's
Cluster app does the same with its own Python, ffmpeg, ONNX Runtime and Transmission. Each phone has
its own key, given to the Pis, so a phone is reached through a Pi.

**In a browser:** each Pi serves the same page itself, at `http://pi:47830/` (any Pi's name or
Tailscale address, port 47830). It works in any browser on a phone or computer signed in to your
Tailscale, and does everything the app does.
- **Who gets in:** your own Tailscale account only, as with the app. Anyone else, and anything not
  on Tailscale, is turned away.
- **Through one Pi:** the page asks the Pi it came from. That Pi passes the page's requests for the
  other Pis on to them (`X-HT-Cluster-To`), but only to Pis on your Tailscale.
- **A job's results** come as one zip, saved in the browser's downloads through a one-time link
  (`/api/ticket`, then `/api/download`). The link works once, for two minutes, from that device.
- **Kept safe from other websites:** another site's page can't use the service, because the page's
  requests carry the app's header and only the Pi's own page can send that. The page never opens
  inside another site's page either (`frame-ancestors 'none'`).
- **Where the page's files come from:** `cluster.html` and the few files it loads, copied beside
  the service in `web/` by its update. The first update to a version that serves the page is done by
  the root helper from before it, so the service then has its new root helper fetch them for its own
  version (`ht-cluster-root page`).

**On hand-tracker.com:** `hand-tracker.com/cluster.html`, in a browser on a device of your Tailscale
account, works as the app does, through one device with **Use from hand-tracker.com** on (the
`web.py` module, below): that device opens an HTTPS address of its own on Tailscale,
`https://<its Tailscale name>:47835`, and the others are reached through it. The page remembers the
link that module shows, or takes its address typed in.

**Hand Tracker ↗** at the top: on a computer or phone, the Hand Tracker app started there, or brought
up where it's open (Windows: the file it was last opened from, else the newest copy in Downloads, on
the desktop or beside Cluster; Linux: its .deb's program; Mac and the phones: by its ID or link name).
Where it isn't on the device yet, Cluster offers it: a computer's download, Android's install from
the latest build, an iPhone's download to put on with AltStore. In a browser it opens the website's
Hand Tracker page. Hand Tracker's own Cluster page has none.

**This phone's apps** (phones only), from GitHub's **Latest build**, the release the Pis update from:
- **Android:** Cluster and this phone's other Hand Tracker apps (Hand Tracker, Hand Mouse, Remote
  Recording, Recording Converter) update by themselves.
  - **When:** a look every 10 minutes, on Wi-Fi (a build is over 200 MB), as often as Android lets it, even
    while Cluster is closed (`AppUpdateJob.java`); the page also looks every 10 minutes while it's open.
    Each look reads the latest build's tag from GitHub's git server, and asks GitHub's API (60 an hour
    for the whole home network) only for a build the phone hasn't seen yet. Cluster updates itself only
    while it isn't open.
  - **Not while the phone records:** nothing updates while it's recording or saving a take (cameras
    on alone don't hold it). Hand Tracker and Remote Recording say so (the page every 30 seconds
    meanwhile, `remote-record-ui.js`; `AppStateProvider.java`, which only Hand Tracker's own apps may
    ask).
  - **Update** does it now, and **Install** puts on an app that isn't on the phone yet.
  - A notice at the top names the apps that have a newer build.
  - Each APK is checked against GitHub's size and SHA-256, then installed through Android's
    PackageInstaller (`AppUpdates.java`, `AppUpdatePlugin.java`). With **Update**, Cluster updates
    itself last, and closes then.
  - **Android asks first:** once to allow Cluster to install apps, and before it updates an app it
    didn't install itself, or installs one. Until then, those apps wait for **Update**, with a
    notification once for each build. From Android 12, an app Cluster installed updates without
    asking after that.
  - **A copy from Google Play** is left alone: it's signed with another key, so none of GitHub's builds
    can go over it, and Google Play updates it. To have GitHub's Hand Tracker instead, uninstall it first.
  - Each app's build is in its manifest (`com.handtracker.build`, the GitHub commit it was made from;
    `android/app/build.gradle`). An app from before that shows as "an older build".
- **iPhone:** an app can't install apps there, so only a notice that a newer build is out (one with
  Cluster's iPhone app in it). Installing it stays with AltServer. The page knows its own build
  from the meta tag `scripts/build-web.js` writes.

## Putting a Pi in

You need Raspberry Pi OS (64-bit) with Tailscale installed and logged in to your account. Then, on the
Pi, from your own account (not root):

```bash
curl -fsSL https://raw.githubusercontent.com/alexandermulholland92/hand-tracker/main/cluster/setup.sh | sudo bash
```

The Pi shows in the Cluster app within a minute. To take it out again, unplug it and press
**Forget** in the app, or remove the service:

```bash
curl -fsSL https://raw.githubusercontent.com/alexandermulholland92/hand-tracker/main/cluster/setup.sh | sudo bash -s -- --remove
```

Pis come and go freely. A Pi that's unplugged, out of battery or off the Wi-Fi stays in the app,
faded, until it's back.

## Putting a Windows PC in

A Windows PC can be a member too, beside the Pis: it takes conversions (**Convert videos** and
**Convert for every device**) and the animal model's jobs, at a priority of its own. It needs
Tailscale logged in to your account and Python 3. In the repository's folder:

```powershell
python cluster/node/windows/setup.py --python <the Python to run it with> --tools-python <a Python onnxruntime has wheels for>
```

- **Where it lives:** `%USERPROFILE%\Cluster`: the service for GitHub's latest build (checked
  file by file, as a Pi's own update does), its settings, and the jobs' files. Not in AppData: a
  program run from inside a packaged (MSIX) app writes to AppData in that app's own private copy,
  which nothing else sees (not WSL, nor Windows at sign-in). A PC set up before has it in
  `%LOCALAPPDATA%\Cluster` (or `%LOCALAPPDATA%\Pi Cluster`, before the rename), used as it is until
  `setup.py` runs again, which moves it (all but `Cluster-Linux`'s disk, which WSL keeps where it is)
  and makes its Startup shortcut again.
- **When it runs:** from now on, and at each sign-in (a shortcut in the Startup folder; no
  administrator needed). Its launcher (`node/windows/launcher.py`) starts it again whenever it ends,
  as systemd does on a Pi, so it updates itself the same way.
- **Its jobs' priority:** Low, Below normal (at first), Normal, Above normal or High, chosen in the
  app, and changed for a job that's already running too. **Take jobs** turns it on or off. It takes
  no command jobs (written for a Pi's Linux).
- **ffmpeg:** the one on the path, else a build in Documents (`--ffmpeg` to name one).
- **Windows Firewall:** the Python it runs with needs leave to answer on a private network
  (Tailscale's is one), or Windows asks the first time.
- **A Pi's shared folders as drives:** `--drive P=\\<the Pi>\home\<you>\Downloads` (as many as you
  like), with Windows' Client for NFS turned on (Windows Features). Its launcher connects them at
  sign-in, and again every few minutes if one's missing. While that Pi is slow or away, anything
  that looks at those drives waits for it.
- **Transmission:** run in a Linux of its own under WSL, `Cluster-Linux` (WSL first: as
  administrator, `wsl --install --no-distribution`). `setup.py --linux` downloads Debian 13 (the
  Pis' release, its SHA-256 checked against Docker's official image's manifest) into
  `%USERPROFILE%\Cluster\linux` and installs the Pis' own `transmission-daemon` and the NFS
  client in it. Then it's a place Transmission can run like any Pi (**Can run Transmission**; it never
  keeps Transmission's files): `node/windows/transmission.sh` mounts the home's folders at their own
  paths and runs it there, in the foreground of the `wsl.exe` the service starts (which keeps that
  Linux up, through the service's own restarts too). WSL's connections reach the home from ports
  above 1023, which the home's share turns away, so the service passes them on from below 1024 (its
  NFS relay, on Windows' side of WSL's network only). The home reaches Transmission at this PC's
  Tailscale address, passed on to WSL's. Its speed limits are Transmission's own (no nft here). A PC
  that was asleep stops it at once on waking, in case the home started it elsewhere meanwhile.
- **Not on Windows:** the Pi fixes, and Hand Tracker's and the system's updates (its Hand Tracker
  isn't Cluster's to put in).
- **Taking it out:** `python cluster/node/windows/setup.py --remove` (its folder stays).

## Modules

Every module can be turned on or off for each Pi in the app (under ⚙), and has its own settings
for that Pi.

- **Health** (`modules/health.py`): reports
  - processor use and temperature, memory and drives
  - Wi-Fi signal and band
  - the supply voltage, and the firmware's under-voltage and heat flags
  - power: wall or battery. A PiSugar reports this through pisugar-server; otherwise the Pi's
    **Power** setting says.
- **Camera rig** (`modules/rig.py`): the Pi's Hand Tracker, reached through its remote recording
  server. It shows:
  - the build, cameras, recording and Sentry
  - **Start** and **Restart** Hand Tracker
  - Sentry on and off
- **Updates** (`modules/updates.py`): keeps the Pi up to date by itself. Each part has its own
  switch and its own "now" button.
  - **Hand Tracker:** the newest build from GitHub's
    [Latest build](https://github.com/alexandermulholland92/hand-tracker/releases/tag/latest-build),
    within about 2 minutes of it coming out (its tag on GitHub's git server is looked at every minute;
    GitHub's API is asked then, and once an hour). An idle Pi tries it first; the others put it in as
    soon as that Pi's check passes. It waits while Hand Tracker is recording or saving a take.
    Afterwards Hand Tracker restarts, and Sentry comes back on if it was on.
  - **This service:** main's newest commit's `cluster/node`, looked for every minute (GitHub's git
    server: no limit used up) and put in at once on every device, without waiting for a build. The new
    version is started once first (`--selftest`) and only put in use if it starts; the service then
    restarts itself.
  - **Raspberry Pi OS:** apt's updates (never removing a package), checked every 6 hours. These also
    wait while Hand Tracker records. If they need a restart, the app says so with **Restart this
    Pi**; the Pi is never restarted by itself.

- **Fixes** (`modules/fixes.py`): the Raspberry Pi fixes in `pi/`, put on a Pi from the app. Each
  has its own switch for each Pi (under ⚙). They're all off on a Pi until switched on there; one
  that's already on a Pi (put in by hand) shows on, and isn't run again until a newer build changes
  its script.
  - **Wi-Fi recovery** (`pi/wifi-watchdog.sh`): the Wi-Fi chip's driver reloaded when the chip
    locks up, and the Pi restarted if that doesn't bring it back. While the router passes nothing
    over IPv4 (or hands out no addresses), IPv6 is switched on for its network, so the Pi stays
    online over IPv6 (Tailscale through its relays), and off again once IPv4 works. When the router
    answers but nothing gets through it to the internet (nor Tailscale) for a minute (looked at every
    15 seconds), the network is joined again (then after 10 minutes, half an hour, and hourly while
    that lasts). On a travel router (a USB Wi-Fi adapter as the way out: see **Wi-Fi** below) it looks
    after the adapter instead: a stuck adapter, "connected" with nothing getting through (its router,
    the rest of its network and the internet all silent), is taken off its USB port and put back after
    two looks (at most every five minutes), and the Pi isn't restarted for it.
  - **Tailscale recovery** (`pi/tailscale-watchdog.sh`): Tailscale started again when it stays
    offline although the Pi has a network (over IPv4 or IPv6), but not while nothing gets through to
    the internet at all (restarting it can't help then).
  - **Network tuning** (`pi/network-tuning.sh`): the Wi-Fi rejoin fix (no IPv6 in the saved Wi-Fi
    networks, except while Wi-Fi recovery has it on for one), BBR, and Tailscale's packets first on Wi-Fi.
  - **Freeze restart + kept logs** (`pi/freeze-restart.sh`): the Pi restarted when it freezes for
    30 seconds, 10 seconds after a kernel panic, or when something stays stuck in the kernel for 2
    minutes (a drive or a driver that stopped answering: the watchdog misses that, as systemd still
    answers it), and its log kept on its drive.
  - **USB power** (`pi/usb-current.sh`): a Raspberry Pi 5 that didn't find a 5 A supply (its
    "power to peripherals will be restricted": 0.6 A for its USB ports then) treated as if it had one.
    It uses two of Raspberry Pi's own settings: `usb_max_current_enable=1` in config.txt for the USB
    ports' 1.6 A, and `PSU_MAX_CURRENT=5000` in the bootloader's settings (its EEPROM, through
    `rpi-eeprom-config`) for no warning, which config.txt's setting alone leaves. Both take effect when
    the Pi restarts; until then, a warning says so. Use it only with a supply that can give that much:
    on a weaker one, USB devices drawing more can make the Pi lose power. Keep its power steady while
    it restarts. The Pi's line also shows the supply the Pi takes it has.
  - **Wi-Fi at each start** (`pi/wifi-autoconnect.sh`): the network the Pi was last on set to join by
    itself again at each start, and joined if the Pi isn't on it (only that one, so a network switched
    off on purpose stays off; a hotspot is never touched).
  - **Drive reset at restart** (`pi/drive-reset.sh`): the NVMe drive given back as after power-on at
    each restart or power-off, for a drive the bootloader can't read after a restart.
  - **microSD fallback** (`pi/sd-fallback.sh`): the boot files kept on a microSD card in the Pi, which
    the bootloader uses when it can't read the NVMe drive.
  - **On** puts the fix in, and puts it in again when a newer build changes its script. **Off**
    takes it away. Neither happens while Hand Tracker records or saves a take, or while another
    update is going on (it waits for that). A fix that didn't go in is tried again an hour later, or
    at once with **Try the fixes again**.
  - **Test the Wi-Fi recovery** (where it's on): the Wi-Fi driver reloaded once, 20 seconds later
    (the Pi is off the Wi-Fi for about half a minute), and how it went.
  - The scripts come with the service's own update (into its `fixes/` folder, checked against
    GitHub's list of the build's files), and the root helper runs them.

- **Jobs** (`modules/jobs.py`): work shared out across the Pis, managed on the app's **Jobs** tab.
  - **Where the list lives:** one Pi keeps the job list and the jobs' files (`~/ht-cluster-jobs/`;
    the app asks which Pi). Each Pi that takes jobs asks it for work, one file at a time, and sends
    back what it made.
  - **Kinds of job:**
    - **Find animals in clips:** each clip is cut to a picture every few seconds (1 by default),
      with the app's model's boxes on it (or a model file sent with the job). The result is laid
      out the way the label check pages read it (`images/train`, `labels-proposed/train`). There is
      also a list of the kinds in each clip and when (`clips/<clip>.json`; `finds.json` and
      `animals.json` for the whole job). It runs in a Python the Pi makes for it the first time
      (`~/.local/share/ht-cluster/jobs-env`: ONNX Runtime, NumPy, Pillow), through
      `node/jobs_animals.py`.
    - **Convert videos:** to any of the Recording Converter's formats, with its own ffmpeg settings.
    - **A command for each file:** `{in}` is the file, `{out}` the folder whose contents come back,
      and `{name}` / `{file}` its name without and with its ending.
    - **Any command or script, across the cluster** (`run`): a command line, or a script file sent
      with the job, run either **once on each chosen member** (each one's results in a folder of its
      name), or **split over a list**: files, lines of text, or the numbers 1 to N, each part done by
      whichever member is free (in a numbered folder). In a command line, `{input}` is the line or
      number, `{i}` / `{n}` the part's place and how many there are, and `{member}` the member
      running it, besides `{in}`, `{out}`, `{name}` and `{file}`. A script gets the file, line or
      number as `$1`, and all of them as `IN`, `OUT`, `NAME`, `INPUT`, `INDEX`, `COUNT` and
      `MEMBER`; it runs by its `#!` line, else by its ending (bash, python3, node, perl), only on
      members that have that language. What it prints shows on the job's card (**What it printed**;
      its end, where it's long: its `log.txt`, in the results, has more). The Pis and a Windows PC (in its Cluster-Linux) run them as
      their own user. **As root** only with the **cluster password**: set once from the Jobs tab
      (**Cluster password…**) on every member, each of which keeps only a salted check of it (its
      root helper's `cluster-password`, readable by root alone) and runs root jobs through its root
      helper (`run-as-root`), which checks the password itself. The password goes with the job in
      memory only, never into the job list or a log; the Pi keeping the list asks for it again if it
      restarts meanwhile.
    - **A copy every device plays** (`playable`, made by **Convert for every device** below): each
      file with its own plan, put beside its video as it comes back, never over a file.
    - **A 3D model** (`model`, sent by 3D Models' **Build a model…** when it builds through Cluster):
      its pictures built with COLMAP and OpenMVS, only by a member that has them (and says so).
  - **Files for a job:** recordings on any Pi (a Pi works on its own recordings first, so they
    don't cross the Wi-Fi; another takes them if it isn't taking jobs), files sent from the
    computer, or a folder on the Pi that keeps the list. The results stay on that Pi, and the app
    saves them to the computer. A job can be kept to the Pi each file is on ("here").
  - **Files in turns, as fast as the Pi keeping the list can go:** a Pi downloading a file from
    another, or sending back what it made, first asks the Pi that keeps the list for its turn and
    waits in line (its summary says so). Its own files need no turn.
    - **Staggered, then together:** a new link starts at most every 15 seconds, then runs beside
      the others.
    - **One more** while every 4 MB piece comes in within 20 seconds and the total speed grew with
      the last link let in. **As many as now** when another link would only share the same speed.
    - **One fewer** when a piece takes over 25 seconds: that Pi is straining.
    - **One at a time** while Transmission's turtle is on (someone's watching on Jellyfin, or a device is
      on the home's own network).
    - Each Pi says how fast its pieces go every 15 seconds; a turn not said again for 45 seconds goes
      to the next in line. The Pi keeping the list says how fast files are moving in its summary.
  - **A stall on the Wi-Fi isn't the file's fault:** a piece that doesn't come through is tried
    again, up to 6 times, waiting longer each time (5 to 30 seconds). A file that still can't be
    moved goes back on the list, and is marked failed only after 3 rounds.
  - **A Pi keeps its file while the Pi keeping the list doesn't answer** (its Wi-Fi may just be full):
    it says how it's going every 20 seconds, and only a Pi not heard from for 10 minutes has its file
    put back on the list (failed after 3 rounds).
  - **Failed conversions go first:** a conversion whose try didn't work goes straight back in line,
    ahead of every waiting video in any job (the one put back longest ago first). One that fails for
    good (its tries used up, or the conversion itself failed) comes back so by itself 3 more times,
    then stays failed; **Try again**, or the look a day later, gives it one more round, first. The
    animal model's jobs and commands are as before.
  - **Each Pi's switches:**
    - **Take jobs**
    - **while its cameras run** (off by default)
    - **on battery** (off by default; never under 25 %)
    - **high priority**
    - **Keep the job list here**
  - **Priority:** a job runs at low priority on two of the four cores. At high priority (the Pi's
    switch, or the job's own) it uses all the cores, ahead of everything else, so the cameras may
    stutter. A Pi that gets too hot (80 °C), short of memory, or whose cameras start (when they
    mustn't) pauses its job. If it's still paused after 5 minutes, it hands the job back for
    another Pi.

- **Convert for every device** (`modules/autoconvert.py`, off by default; on the Pi that keeps the
  job list): every video in `~/Videos` that some device would make Jellyfin convert while it plays
  gets a copy every device plays as it is, `<name> - converted.mp4` beside it (H.264 8-bit up to
  1080p, AAC stereo, its text subtitles); the original stays. It looks every 30 minutes (or at once:
  **Look for new videos now**), looks into a video once nothing has been written to it for 10
  minutes, and puts what's new in jobs, old formats first. Each kind has a switch:
  - **Old picture formats** (Xvid, DivX, MPEG-2, WMV, VP9, AV1, 10-bit H.264): re-encoded (on).
  - **HEVC / H.265:** re-encoded (off; hours a video).
  - **4K and bigger:** made 1080p, HDR's colours made SDR's (off; slowest).
  - **Sound only:** the picture copied, the sound made AAC, by that Pi alone (off).
  A video that failed is tried again a day later, first in line (or at once: **Try the failed ones again**).
  Names with "sample" in them are left alone, and picture subtitles (PGS, DVD) stay in the original.

- **Apps** (`modules/apps.py`): apps the cluster runs on whichever Pi is free, shown on the app's
  **Transmission** tab. The first is Transmission.
  - **Where its files live:** one Pi keeps its torrents, settings and files (its "Transmission's
    files and settings are here" switch; the app asks which).
  - **Where it runs:** on any Pi with "Can run Transmission" on that's free, that home first. A Pi
    isn't free while it records, gets too hot, runs short of memory or its battery runs low. When
    its Pi stops being free, or goes quiet, it moves on; it can also be moved by hand.
  - **On another Pi:** the home's folders are shared over NFS (only to Tailscale's addresses) and
    mounted there at their own paths, for Transmission alone, so every torrent keeps its folder. A
    shared folder deleted from the home isn't shared any more (within a minute; Transmission carries
    on as it is), and one that torrents save into is shared again once it's there.
  - **Its old address:** the home still answers there (port 9092, the window app's, from Tailscale
    and the home network) and passes it on.
  - **Its speeds:** its speed limits (the turtle's when on) are kept on that Pi's Wi-Fi by Linux.
  - **Its turtle while a device is on the home's own network** (its hotspot: see **Wi-Fi** below): it goes
    on within seconds of a device joining, and off a minute after the last one has left. One turned on by
    hand, or by the Jellyfin turtle, isn't turned off as they leave; turned off by hand while they're
    there, it stays off till they've all left. The devices are listed under the turtle's button, and with
    the Pi's Wi-Fi, by the names they gave as they joined, each with an **Ignore** toggle: an ignored
    device doesn't turn it on. "Transmission's turtle while a device is on its own network", in the Pi's
    settings, turns this off.
  - **Moving in:** "Move the torrents in" copies the Transmission window app's torrents (their
    folders and progress) and settings into it; "Give them back" undoes it.
  - **New downloads:** they go into a folder you choose in your home, and a folder not shared yet
    is shared then.
  - **Amount sent and ratio:** each torrent's line has what it has sent and its ratio (that over its
    size). Both count what every computer that downloaded it, or a part of it, sent too, from
    2026-12-23 on (what was sent for a download before then wasn't kept); under its Traffic, how much
    of it was theirs. The Transmission tab's first line has the all-time ratio: all its Transmission
    has sent over all it has received since it was set up, torrents removed since then too.
  - **Each torrent** has a drop-down with its speeds on it (0 too). Inside it:
    - what the torrent has received and sent in all, and its peers;
    - **Ask for more peers**: its trackers asked now;
    - while it waits, its place in the queue (**Top**, **Up**, **Down**, **Bottom**);
    - its traffic over 1 hour, 24 hours or 7 days. The home reads every torrent's speeds every 10
      seconds, and keeps a reading a minute for 7 days
      (`~/.local/state/ht-cluster/transmission-traffic.jsonl`).
  - **Files**, a drop-down beside it: the torrent's files in one list, each by its path, with its size,
    how far it has got and its priority (**High**, **Normal**, **Low** or **Don't download**), set one
    at a time or all at once (**Set all**). A torrent split between computers just now has its
    changes sent to their parts too.
  - **How many at once:** how many torrents download and seed at once (a queue each, on or off), and
    how many peers Transmission takes, in all and for each torrent. Also **Ask for more peers (every
    torrent)**.
  - **A stuck Transmission started again:** when its downloading torrents have had no peers for 20
    minutes and all their trackers fail to connect (as after the Wi-Fi drops), it's started again; not
    again within the hour, and given up after 3 restarts that didn't help, until something downloads.
    Never while the internet itself is away, for a torrent nobody shares, while any download has a
    peer, or with only seeding torrents.
  - **Trackers asked one torrent after another:** after each start, the torrents waiting to seed are
    started one by one over half an hour, instead of ten at the same moment every half hour, and the
    first ones are asked again one by one. So their trackers are asked a few at a time from then on
    too, not in bursts: at each burst, a home router had got slow for a minute or two.
  - **On the Pis:** Debian's `transmission-daemon` runs as your account (`ht-cluster-transmission`,
    started by the root helper), with its settings in `~/.local/share/ht-cluster/transmission`.

- **Downloads** (`modules/downloads.py`): torrents downloaded by any computer in the cluster on its own
  disk, copied as they go to the Pi that keeps Transmission's files (the home), on the **Transmission** tab.
  - **Where a new download goes**, chosen each time (**Download it on**): the home (its Transmission,
    as before), a computer by name, or **the computer with the most free network**: the least busy
    network right now (what its own Wi-Fi or Ethernet received and sent over the last minute), among
    those free with room for it on their disk. The home is one of them: then it goes straight into
    its Transmission (and networks within 50 KB/s of the home's count as as free: the home is
    chosen then, as nothing has to be copied).
  - **Split between computers**, if chosen: **by files** (each computer's Transmission downloads only
    its own files: the biggest first, each to the one with the least so far), or **by pieces** for
    one big file (pieces.py with libtorrent on each computer, as Transmission can't choose pieces).
    A magnet link's file list is fetched first, on one computer.
  - **Which computers:** a checkbox for each (the home too), on **Split it between computers** when
    adding one and on **Split between computers** in the Transmission list. Each free one is ticked at
    first; one that can't take a share now is greyed out, with why (busy, not answering, no
    libtorrent, short of room); each ticked one shows its share. As many as are ticked: no limit.
    Each takes as much; one short of room for that much is left out, unless its **Allow downloads on
    low storage** is on (its Downloads settings on the Devices tab, for all its downloads): it takes
    what fills it down to 1 GB free, and the others share the rest.
  - **A torrent the home's Transmission has begun** can be split too: **Split between computers** on
    its card in the Transmission list. The home's Transmission pauses it and keeps what it has; only
    the pieces it's still missing (of the files it wants) are shared out, about as many to each
    computer free with libtorrent that takes a list of pieces (its part's `want.txt`: pieces.py, and
    the phones' Cluster apps as updated), at least two of them. Each part is copied into the
    Transmission's own files on the home, then its Transmission checks them and goes on, seeding it
    once it has all of it.
  - **A download on one other computer** can be split too, the same way: its computer stops and copies
    what it has to the home, and the pieces it hasn't got are shared out by pieces between the
    computers ticked.
  - **Within the home Transmission's presets, as one shared total:** every download on other
    computers, split or whole on one computer, keeps with the home's own torrents to its speed limits
    (the turtle's while it's on), its peers in all (a split's peers for each torrent shared between its
    computers) and its queues, how many download and seed at once (one waiting its place is paused on
    its computers, still copying what it has to the home); uTP as the home has it.
  - **Ask for more peers:** each download on other computers has its own button, and **Ask for more
    peers (every torrent)** reaches them too; each computer asks its trackers for its part.
  - **Stop splitting** (a split as it was added, or one the home's Transmission began): the
    computers stop downloading it and copy the pieces they have to the home, one at a time; then its
    Transmission checks them and downloads the rest. Their parts are deleted once copied. Until then,
    **Keep splitting** has the computers go on with their own shares after all, as before it was
    stopped (what was copied meanwhile isn't copied again), and **Stop copying** keeps what's copied
    so far and deletes the rest.
  - **A slow computer helped:** one done with its own share takes over part of what one still
    downloading has left, where that one has more than 2 minutes left at its speed (watched for 30
    seconds first): pieces it hasn't begun (by pieces) or whole files it hasn't begun (by files), as
    much as makes the two finish about together. Each part's list has a version its computer says
    back, so a part counts as downloaded only once its computer has it as it is now. Its line says
    what was taken over.
  - **Its card** says how much all its computers have downloaded so far, of its size (the files it
    downloads), and each computer's line how much of its own share.
  - **Pause** (any download on other computers, split or not): **Pause downloading and copying**,
    or **Pause downloading, keep copying to** the home: what they've finished is still copied.
  - **Files**: each download on other computers has the same drop-down. A file's priority goes to the
    device downloading it: its own Transmission's priority (a file not downloaded, not wanted there),
    or, for a part by pieces, its pieces' priorities (`prio.txt` beside the part: each piece takes its
    files' highest; one only in files not downloaded isn't fetched). How far each file has got comes
    from those devices while the list is open. A file whose part is all copied already keeps its
    priority. A file not downloaded is left out on the home, whose Transmission takes the
    torrent over with the same priorities.
  - **The home takes a share of a split too**, either kind, whenever it's free with room (for its
    share, and all of the download, which ends up on it): as the other computers do, with its own
    Transmission or pieces.py in its own `~/ht-cluster-downloads` (left out of **Choose a folder**),
    its part then put in place on it in turn, nothing sent. It's never left out for another computer.
  - **Once it's copied to the home**, chosen each time too: the home **takes it over** (its
    Transmission checks its copy and seeds it; once it has all of it, the computers' copies are
    deleted), or the computers **keep seeding it** (the home has its copy, which it doesn't seed);
    **Let the home take it over** hands it over later.
  - **Each computer's own Transmission** (its address 127.0.0.1:9094, peers on 51415): started while
    it has any of these, stopped 5 minutes after the last. Few peers at most (40 in all, 20 a torrent,
    2 downloading at once: the home router hung at 200), within the shared total above; DHT and local
    peer discovery off, as on the home, and no write cache (each piece on its disk as it's finished, to be copied then). Its
    downloads are in `~/ht-cluster-downloads` (a Pi) or
    `%USERPROFILE%\Cluster\downloads` (the PC, in its Linux), each in a folder of its own.
  - **Copying to the home:** one computer at a time (the home's Wi-Fi), in turns: each part in turn,
    the one whose last turn was longest ago first, sends the pieces it has finished that the home
    hasn't, in batches of up to 64 MB, for up to 5 minutes while another computer waits (else as long
    as it has pieces to send), then 10 seconds with nothing copied before the next turn. Nothing is
    copied while the home's Transmission has its turtle on (someone's watching on Jellyfin, or a device is on
    the home's own network). Pieces go as they're finished (said by its computer at two words
    in a row), while it still downloads, whether it's split or on one other computer. A turn begins
    slowly (256 KB/s, twice that every 15 seconds, full speed after a minute) and goes over one connection kept open, in pieces of
    about 5 seconds' worth (1 to 8 MB), each tried again after a stall; a turn that stops goes on from
    where it got to. **Copies to pi from the other computers: at most** (the Transmission tab's
    settings) keeps every turn to a speed (256 KB/s to 10 MB/s; no limit at first). The home checks
    each piece against the torrent once all of it is there, while the next comes in, and asks again a while later for
    one that came wrong (waiting twice as long each time; after 4 times it's kept as it came, for its
    Transmission to get again as it takes it over). Files arrive as `<name>.part`, renamed once every
    part is there. The home never overwrites a file it has: such a
    download is refused, or stops, saying so.
  - **When a computer downloads:** its **Downloads** on; not while it records (**Download while its
    cameras run** off), is too hot or short of memory, or is on battery (**Download on battery**
    off; never under 30 %): its downloads wait, paused, meanwhile, and so does its copying.
  - **How:** each computer says how it is to the home every 3 seconds, and at once when you tap
    something on its downloads (free or not, its room, how
    busy its network is, its torrents); the home answers with what it should have (each torrent,
    which of its files, paused or not, its turn to copy) and what to remove.
  - **On the Pis:** its Transmission runs as your account (`ht-cluster-own-transmission`, started by
    the root helper), with its settings in `~/.local/share/ht-cluster/own-transmission`. On the PC:
    in Cluster-Linux, through `node/windows/transmission.sh own-start`. **Get libtorrent** (under
    each computer's Downloads, the home's too) puts Debian's `python3-libtorrent` there, for
    splitting by pieces.

- **FTP link (phones and computers)** (`modules/ftp.py`): a device's shared folders, opened in the
  Cluster app on a phone or a computer (in that device's card, in its FTP link module).
  - **What it shares:** the folders the Pi already shares on the network (its NFS exports: those the
    PC has as drives), and those its **Share …** switches add (your whole home, Downloads, Videos and
    more; shared over NFS too, to Tailscale's addresses only), each at the top by its name. With your
    whole home shared, nothing whose name starts with a dot is shown or reachable (over NFS, each
    folder in it that isn't hidden goes as a share of its own).
  - **Who:** only over Tailscale. A phone logs in with its name and its own key; a computer's Cluster
    app asks the device for a login (only your own devices may) and gets one for its own Tailscale
    address alone, for a while. A phone or computer can list, fetch and send files and make folders,
    never delete or rename anything. FTP itself is plain text, but Tailscale encrypts it on the way.
  - **Computers share too:** a Windows PC of the cluster shares its folders the same way (FTP only, no
    NFS; hidden there also means Windows' hidden or system files).
  - **Phones share too:** the same server in the Cluster app's own Python, sharing what its switches
    say: on Android the phone's whole storage, Downloads, its photos and videos, Hand Tracker's takes,
    Music and Documents (once *All files access* is on for the app); on an iPhone the Cluster app's own
    folder (in the Files app), only while the app is open. Everyone logs in to a phone with a login it
    gives, asked for through a Pi.
  - **Get the FTP server** puts pyftpdlib in: Debian's `python3-pyftpdlib` on a Pi (by the root
    helper), pyftpdlib from PyPI on a Windows PC. Until then the module says so.

- **Wi-Fi** (`modules/wifi.py`): the network the device is on, and its own network (`pi/hotspot-setup.sh`'s
  hotspot, `HandTracker-<its name>`), with its band, **5 GHz** (channel 36) or **2.4 GHz** (channel 6),
  chosen here and kept in the hotspot's own settings. A Pi set up before keeps its 2.4 GHz, a travel
  router starts on 5 GHz, and only a change made here changes it. While its own network is on, it's
  started again on the new band (the phones and computers on it are off it for a few seconds and join
  again by themselves), and put back on the old one if it doesn't start.
  - **A travel router** (`sudo bash pi/hotspot-setup.sh --travel`, with a USB Wi-Fi adapter): the
    adapter is on the house's network and the Pi's own Wi-Fi is its own network beside it all the
    time, sharing the house's; both are shown, with how many devices are on its own. The adapter keeps
    the house's network on 5 GHz where it sees it there (2.4 GHz is left to Bluetooth), even when it's
    saved again from the desktop's Wi-Fi menu. When the router doesn't answer on 5 GHz, gives no address
    there, or its devices don't find each other there any more, the adapter is on its 2.4 GHz within
    about 20 seconds (a minute and a half for an address, a few minutes for the last), and 5 GHz is
    tried again half an hour later (then an hour, two, and every four); its own network stays on all
    the while. This part comes with the hotspot's own script, not with the service's updates: on a Pi set
    up before, `sudo bash pi/hotspot-setup.sh --update`. Wi-Fi recovery, network tuning, Transmission's speed caps
    (`pi/download-cap.sh`) and Health look after the adapter. Elsewhere the device's Wi-Fi is one or the other: on a network, or
    its own network when it's on none it knows.
  - **Who's on its own network** turns Transmission's turtle on, on the Pi that keeps Transmission's files:
    see **Its turtle** above.

- **Hand Tracker's apps** (`modules/installs.py`): which of the project's apps are on the device (Hand
  Tracker, Hand Mouse, Remote Recording, Recording Converter, 3D Models, Plant & Fungus Namer, Sign Reader,
  Recipe Builder, Cluster and Cluster Call), and which version. On a Pi, **Install** puts one in: the latest build's `.deb` for its processor,
  checked against GitHub's size and SHA-256 and put in by the root helper, one at a time, waiting
  while Hand Tracker records. A Windows PC can't put them in for you (its apps are single files, run
  where they're saved), so it lists the ones not seen on it, to get from hand-tracker.com's Download
  menu.

- **Use from hand-tracker.com** (`modules/web.py`, off unless switched on, on each device): the device
  opens an HTTPS address of its own on Tailscale, `https://<its Tailscale name>:47835`, with
  Tailscale's certificate for that name, so hand-tracker.com's Cluster page (and Cluster Call's) works
  through it. Two things first, once each: Tailscale's HTTPS certificates turned on for your network
  (its admin console: DNS, HTTPS Certificates), and on a Pi the service's user let ask for its
  certificate (`sudo tailscale set --operator=<user>`). Until then its warning says which.

A new module is a new file in `node/modules/` (what it needs is described in `node/ht_cluster.py`).
It reaches every Pi with the service's own updates. The app shows a module it doesn't know yet
too: its summary, its warnings, its buttons and its settings.

## How it fits together

- **The service** (`node/ht_cluster.py`, port 47830): runs as your account's own systemd service
  (`systemctl --user status ht-cluster`) and starts at boot.
  - It answers only your own Tailscale account (checked with `tailscale whois`).
  - Requests from the Pi itself can only read, not change anything.
  - Every request must carry the app's header and name the Pi in its Host. Another site's page can't
    send either; only the Cluster page the Pi serves itself sends the header (see **In a
    browser** above).
  - What each Pi was set to, and what happened lately: `~/.local/state/ht-cluster/`.
- **The root helper** (`node/ht-cluster-root`, installed as `/usr/local/sbin/ht-cluster-root`): the
  few jobs that need root. Those are installing Hand Tracker, the system's updates and the
  service's own update, restarting the Pi, Transmission's jobs, and putting the Pi fixes in or
  taking them away.
  - sudo lets your account run it, and nothing else, without a password
    (`/etc/sudoers.d/ht-cluster`).
  - It takes no file or address from the service. It downloads what it installs itself and checks
    it against GitHub: the size and SHA-256 of the `.deb`, and the service's files (with the Pi
    fixes and the Cluster page) against the commit's file list.
  - Its log: `/var/log/ht-cluster-root.log`.
- **On a Windows PC:** the same service (`node/winsys.py` gives it Windows' own readings), run by its
  launcher from `%USERPROFILE%\Cluster\versions\<commit>` (`current.txt` names the one in use).
  The root helper's Windows part runs as you and does only the service's own update and the page.
- **The app** (`electron/cluster.js`): finds the Pis among the Linux and Windows computers on this
  computer's Tailscale network (this one too), and asks each one's service.
- **The page in a browser** (`cluster.js`, browser mode): asks the Pi that served it, which lists
  the other Pis on its Tailscale and passes requests on to them.

## Checks

```bash
python3 cluster/test_cluster.py
```

This checks the service against stand-ins for Hand Tracker, GitHub and the root helper, and the
page in a browser: served by the Pi, requests passed on to a second Pi, and one-time download links.
Its Wi-Fi's rules too: the band switch, and Transmission's turtle while a device is on its own network.

```bash
python3 cluster/test_jobs.py
```

This checks the jobs with two Pis simulated on this computer. The animal model's part also needs
`HT_TEST_ANIMALS_PY`, a Python with ONNX Runtime, NumPy and Pillow, and `HT_TEST_MODEL`, the app's
`animals8.onnx`. Convert for every device's part needs ffprobe (`HT_TEST_FFPROBE`, else on the path
or beside ffmpeg).

```bash
python3 cluster/test_apps.py
```

This checks Transmission moving in, moving between two simulated Pis, its old address, new
downloads and giving the torrents back, with a stand-in Transmission and root helper.

```bash
python3 cluster/test_downloads.py
```

This checks downloads on other computers with three simulated (the home and two others): the most
free network chosen, a download copied to the home and taken over there, splitting by files and by
pieces (and a magnet link's file list first), a torrent the home's Transmission began split by the
pieces it's missing, the home's own share of each split (none while it records), the computers
ticked, shares on low storage, a slow computer helped (by pieces and by files), a split stopped
partway (copied, then the home's Transmission goes on) or kept on with after all, keeping on
seeding then handing over,
pausing (with copying going on, or not), recording, removing, and what's refused; downloads on
other computers within the home Transmission's presets as one shared total, **Ask for more peers**
for them, a download on one other computer split, and copying's turns and warm-up. Its stand-in Transmissions and pieces.py "download" from
a folder at a steady pace.

```bash
python3 cluster/test_phones.py
```

This checks phones as members, with pi, an Android phone and an iPhone simulated: each phone's key,
pi passing requests on to it, the modules a phone runs, a conversion and a Python script run on a
phone, and the FTP link to pi's shared folders (with pyftpdlib: `HT_TEST_PYFTPDLIB`, else it's
skipped).

```bash
python3 cluster/test_unstick.py
```

This checks the stuck Transmission's restart, with Transmission's answers, the internet and the
clock stood in for.

```bash
python3 cluster/test_in_turn.py
```

This checks that the torrents ask their trackers one after another after a start, with Transmission
and the clock stood in for.

```bash
npm run check:cluster
```

This checks the app with a Pi simulated on this computer.
