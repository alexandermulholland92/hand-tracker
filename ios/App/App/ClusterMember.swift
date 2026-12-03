import Capacitor
import Darwin
import Foundation
import UIKit

// ---------- this iPhone in the cluster (the Cluster app: its own switch, at the top of its page) ----------
// While the switch is on and the app is open (an iPhone gives an app no time of its own in the background), the app
// runs the cluster's own service (cluster/node/ht_cluster.py, the same as on the Pis and in the Android app) in its
// own Python: BeeWare's Python 3.13 for iOS, which only the Cluster app has (scripts/ios-variant.js cluster puts
// Python.framework, its standard library and the service's code in it), loaded when it's first needed. So this
// iPhone is one of the cluster's members, with its health and jobs (its Python scripts), listed with the Pis
// (the user, 2026-11-23: "Have phone's able to join the cluster as a member too").
//
// MemberPlugin (cluster.js: window.Capacitor.Plugins.Member, as on Android):
//   start({ seeds: ["pi", ...], name? }) -> status     its switch on (kept: on again when the app opens)
//   stop() -> status
//   status() -> { available, on, running, name, address, port, error }
//   allowTakes() -> status                              (Android's All files access: nothing to allow here)
// The service asks the app for what only the app can tell (its readings: battery, memory, storage, ...), and has it run
// its ffmpeg for a job's conversions (ClusterFFmpeg.framework), with ht_native_call (phonesys.py), a C function whose
// address it's given.

// The app's answers to the service (phonesys.call): JSON in, JSON out.
enum ClusterNative {
    private static let lock = NSLock()
    private static var device: [String: Any] = [:] // (UIKit's readings, from the main thread's last look)

    // UIKit's readings, kept for the service's thread (which mustn't wait on the main thread: that one may be
    // waiting on Python). Called on the main thread.
    static func lookOnMain() {
        let d = UIDevice.current
        d.isBatteryMonitoringEnabled = true
        var state = "unknown"
        switch d.batteryState {
        case .charging: state = "charging"
        case .full: state = "full"
        case .unplugged: state = "unplugged"
        default: break
        }
        let snapshot: [String: Any] = ["level": d.batteryLevel, "state": state, "system": d.systemName + " " + d.systemVersion, "kind": d.model]
        lock.lock()
        device = snapshot
        lock.unlock()
    }

    static func call(_ name: String, _ args: String) -> String {
        let a = (try? JSONSerialization.jsonObject(with: Data(args.utf8))) as? [String: Any] ?? [:]
        var answer: [String: Any]
        do {
            switch name {
            case "readings":
                answer = readings()
            // a job's ffmpeg (phonetools.py), as on Android: no ffprobe here (the jobs ask ffmpeg -i instead)
            case "ffmpeg-start", "ffmpeg-run":
                if a["probe"] as? Bool == true { return json(["ok": false, "error": "No ffprobe on an iPhone."]) }
                let args = (a["args"] as? [Any] ?? []).map { "\($0)" }
                if name == "ffmpeg-start" {
                    let id = try ClusterFFmpeg.shared.start(args)
                    answer = ["id": id]
                } else {
                    answer = try ClusterFFmpeg.shared.runToEnd(args, timeout: (a["timeout"] as? NSNumber)?.doubleValue ?? 60)
                }
            case "ffmpeg-poll":
                answer = ClusterFFmpeg.shared.poll((a["id"] as? NSNumber)?.intValue ?? -1)
            case "ffmpeg-cancel":
                ClusterFFmpeg.shared.cancel((a["id"] as? NSNumber)?.intValue ?? -1)
                answer = ["ok": true]
            // its own Transmission, for the cluster's downloads (downloads.py), as on Android
            case "transmission-start":
                try ClusterTransmission.shared.start(a["config"] as? String ?? "")
                answer = ["ok": true]
            case "transmission-stop":
                ClusterTransmission.shared.stop()
                answer = ["ok": true]
            case "transmission-running":
                answer = ["ok": true, "running": ClusterTransmission.shared.running]
            // a part of a big torrent by pieces, with its own libtorrent (ClusterPieces), as on Android
            case "pieces-available":  // (sets: a part can be a list of pieces, its state/want.txt)
                answer = ["ok": true, "available": ClusterPieces.shared.available, "sets": ClusterPieces.shared.available]
            case "pieces-start":
                try ClusterPieces.shared.start(torrent: a["torrent"] as? String ?? "", folder: a["folder"] as? String ?? "",
                                               first: (a["first"] as? NSNumber)?.intValue ?? 0, end: (a["end"] as? NSNumber)?.intValue ?? 0,
                                               state: a["state"] as? String ?? "", port: (a["port"] as? NSNumber)?.intValue ?? 51416)
                answer = ["ok": true]
            case "pieces-stop":
                ClusterPieces.shared.stop(a["state"] as? String ?? "")
                answer = ["ok": true]
            case "pieces-running":
                answer = ["ok": true, "running": ClusterPieces.shared.running(a["state"] as? String ?? "")]
            case "net":
                answer = netCounters()
            default:
                answer = ["ok": false, "error": "This iPhone can't do that yet (\(name))."]
            }
        } catch {
            answer = ["ok": false, "error": error.localizedDescription]
        }
        return json(answer)
    }

    static func json(_ answer: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: answer)) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }

    // Its model, memory, battery, storage, how long it's been on and its cores (phonesys.readings): what Android
    // gives too, but its temperature and Wi-Fi strength, which an iPhone doesn't tell an app.
    static func readings() -> [String: Any] {
        lock.lock()
        let d = device
        lock.unlock()
        var r: [String: Any] = [:]
        var u = utsname()
        uname(&u)
        let machine = withUnsafePointer(to: &u.machine) { $0.withMemoryRebound(to: CChar.self, capacity: 256) { String(cString: $0) } }
        r["model"] = "\(d["kind"] as? String ?? "iPhone") \(machine) (\(d["system"] as? String ?? "iOS"))"
        r["cores"] = ProcessInfo.processInfo.activeProcessorCount
        r["memory"] = ["total": ProcessInfo.processInfo.physicalMemory, "available": availableMemory()]
        if let level = d["level"] as? Float, level >= 0 {
            let state = d["state"] as? String ?? "unknown"
            r["battery"] = ["level": Int((level * 100).rounded()), "plugged": state == "charging" || state == "full", "charging": state == "charging"]
        }
        r["thermal"] = ProcessInfo.processInfo.thermalState.rawValue
        if let fs = try? FileManager.default.attributesOfFileSystem(forPath: NSHomeDirectory()),
           let total = (fs[.systemSize] as? NSNumber)?.int64Value, let free = (fs[.systemFreeSize] as? NSNumber)?.int64Value {
            r["drives"] = [["mount": "phone", "total": total, "free": free]]
        }
        r["uptime"] = Int(ProcessInfo.processInfo.systemUptime)
        return r
    }

    // The memory free or freeable now (free and inactive pages), as the Pis' health counts it.
    private static func availableMemory() -> UInt64 {
        var stats = vm_statistics64()
        var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &stats) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count) }
        }
        guard result == KERN_SUCCESS else { return 0 }
        return (UInt64(stats.free_count) + UInt64(stats.inactive_count)) * UInt64(getpagesize())
    }

    // What this iPhone's networks have received and sent (bytes, all but its loopback), as the downloads' traffic graph
    // counts it (downloads.py); no Wi-Fi speed, which an iPhone doesn't tell an app. Its counters are 32-bit: counted on
    // here, per network, past each wrap (and from 0 again for a network that came back); a network that turns up later
    // (Tailscale's, say) counted from then.
    private static var netSeen: [String: (rx: UInt32, tx: UInt32)] = [:]
    private static var netTotal: (rx: UInt64, tx: UInt64) = (0, 0)
    private static var netLooked = false
    static func netCounters() -> [String: Any] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return ["ok": false, "error": "No networks."] }
        defer { freeifaddrs(list) }
        func grew(_ now: UInt32, _ before: UInt32) -> UInt64 {
            if now >= before { return UInt64(now - before) }
            return before > 0xC000_0000 ? UInt64(now &- before) : UInt64(now)
        }
        lock.lock()
        defer { lock.unlock() }
        var p: UnsafeMutablePointer<ifaddrs>? = first
        while let a = p {
            p = a.pointee.ifa_next
            guard let sa = a.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_LINK), let raw = a.pointee.ifa_data else { continue }
            let name = String(cString: a.pointee.ifa_name)
            if name.hasPrefix("lo") { continue }
            let d = raw.assumingMemoryBound(to: if_data.self).pointee
            let rx = d.ifi_ibytes, tx = d.ifi_obytes
            if let seen = netSeen[name] {
                netTotal.rx &+= grew(rx, seen.rx)
                netTotal.tx &+= grew(tx, seen.tx)
            } else if !netLooked {
                netTotal.rx &+= UInt64(rx)
                netTotal.tx &+= UInt64(tx)
            }
            netSeen[name] = (rx, tx)
        }
        netLooked = true
        return ["ok": true, "rx": netTotal.rx, "tx": netTotal.tx]
    }

    // This iPhone's Tailscale address (100.64.0.0/10, on the VPN's interface), or "" without Tailscale on.
    static func tailscaleAddress() -> String {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return "" }
        defer { freeifaddrs(list) }
        var found = ""
        var p: UnsafeMutablePointer<ifaddrs>? = first
        while let a = p {
            if let sa = a.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET) {
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let ip = String(cString: host)
                    let parts = ip.split(separator: ".").compactMap { Int($0) }
                    if parts.count == 4, parts[0] == 100, (64...127).contains(parts[1]) {
                        found = ip
                        break
                    }
                }
            }
            p = a.pointee.ifa_next
        }
        return found
    }
}

// The app's ffmpeg (ClusterFFmpeg.framework: FFmpeg 8.0 with x264, scripts/build-ffmpeg-ios.sh; only the Cluster app
// has it), loaded once it's first needed: one run at a time, in order (its tool keeps its state in globals: each run
// starts afresh, ios/ffmpeg/ht_ffmpeg.c). Each run's log and progress (ffmpeg's own -progress) go into files of its
// own, read as it's asked how it's doing.
final class ClusterFFmpeg {
    static let shared = ClusterFFmpeg()
    private typealias InitFn = @convention(c) () -> Int32
    private typealias RunFn = @convention(c) (Int32, UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?, UnsafePointer<CChar>?) -> Int32
    private typealias CancelFn = @convention(c) () -> Void

    final class Run {
        let log: URL
        let progress: URL
        var logAt: UInt64 = 0
        var done = false
        var code = -1
        var cancelled = false
        let finished = DispatchSemaphore(value: 0)
        init(_ id: Int) {
            let tmp = FileManager.default.temporaryDirectory
            log = tmp.appendingPathComponent("ffmpeg-\(id).log")
            progress = tmp.appendingPathComponent("ffmpeg-\(id).progress")
        }
    }

    private var runFn: RunFn?
    private var cancelFn: CancelFn?
    private let queue = DispatchQueue(label: "cluster-ffmpeg")
    private let lock = NSLock()
    private var nextId = 1
    private var runs: [Int: Run] = [:]
    private var current = 0

    var path: String { Bundle.main.bundlePath + "/Frameworks/ClusterFFmpeg.framework/ClusterFFmpeg" }
    var available: Bool { FileManager.default.fileExists(atPath: path) }

    private func load() throws {
        if runFn != nil { return }
        guard let h = dlopen(path, RTLD_NOW) else {
            throw NSError(domain: "Cluster", code: 4, userInfo: [NSLocalizedDescriptionKey: "This app's ffmpeg didn't load: " + (dlerror().map { String(cString: $0) } ?? "?")])
        }
        guard let i = dlsym(h, "ht_ffmpeg_init"), let r = dlsym(h, "ht_ffmpeg_run"), let c = dlsym(h, "ht_ffmpeg_cancel"),
              unsafeBitCast(i, to: InitFn.self)() >= 0 else {
            throw NSError(domain: "Cluster", code: 5, userInfo: [NSLocalizedDescriptionKey: "This app's ffmpeg isn't as expected."])
        }
        runFn = unsafeBitCast(r, to: RunFn.self)
        cancelFn = unsafeBitCast(c, to: CancelFn.self)
    }

    func start(_ args: [String]) throws -> Int {
        lock.lock()
        defer { lock.unlock() }
        try load()
        guard let run = runFn else { throw NSError(domain: "Cluster", code: 6, userInfo: [NSLocalizedDescriptionKey: "No ffmpeg."]) }
        let id = nextId
        nextId += 1
        let r = Run(id)
        FileManager.default.createFile(atPath: r.log.path, contents: nil)
        runs[id] = r
        // (its progress for the jobs' watch, phonetools.FfmpegProc: never asks anything of stdin)
        let argv = ["ffmpeg", "-nostdin", "-progress", "file:" + r.progress.path, "-nostats"] + args
        queue.async { [self] in
            lock.lock()
            let go = !r.cancelled
            if go { current = id }
            lock.unlock()
            var code: Int32 = 255
            if go {
                var cargs: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) }
                cargs.append(nil)
                code = r.log.path.withCString { logPath in
                    cargs.withUnsafeMutableBufferPointer { run(Int32(argv.count), $0.baseAddress, logPath) }
                }
                for p in cargs { free(p) }
            }
            lock.lock()
            r.done = true
            r.code = Int(code)
            if current == id { current = 0 }
            lock.unlock()
            r.finished.signal()
        }
        return id
    }

    // Its log since the last ask, its progress (time: ms of the output done) and, once it's done, its exit code.
    func poll(_ id: Int) -> [String: Any] {
        lock.lock()
        let found = runs[id]
        let done = found?.done ?? false
        let code = found?.code ?? -1
        lock.unlock()
        guard let r = found else { return ["ok": false, "error": "No such ffmpeg run."] }
        var out: [String: Any] = [:]
        if let h = try? FileHandle(forReadingFrom: r.log) {
            try? h.seek(toOffset: r.logAt)
            if let data = try? h.readToEnd(), !data.isEmpty {
                r.logAt += UInt64(data.count)
                out["log"] = String(decoding: data, as: UTF8.self)
            }
            try? h.close()
        }
        if let text = try? String(contentsOf: r.progress, encoding: .utf8),
           let line = text.split(separator: "\n").last(where: { $0.hasPrefix("out_time_us=") }),
           let us = Int64(line.dropFirst("out_time_us=".count)), us >= 0 {
            out["time"] = us / 1000
        }
        if done {
            out["done"] = true
            out["code"] = code
            lock.lock()
            runs[id] = nil
            lock.unlock()
            try? FileManager.default.removeItem(at: r.log)
            try? FileManager.default.removeItem(at: r.progress)
        }
        return out
    }

    func cancel(_ id: Int) {
        lock.lock()
        defer { lock.unlock() }
        guard let r = runs[id] else { return }
        r.cancelled = true
        if current == id { cancelFn?() }
    }

    // A run to its end (phonetools.run: ffmpeg -i, say): its exit code and all it said.
    func runToEnd(_ args: [String], timeout: Double) throws -> [String: Any] {
        let id = try start(args)
        lock.lock()
        let r = runs[id]
        lock.unlock()
        guard let run = r else { return ["ok": false, "error": "No such ffmpeg run."] }
        if run.finished.wait(timeout: .now() + timeout) == .timedOut {
            cancel(id)
            _ = run.finished.wait(timeout: .now() + 15)
        }
        let a = poll(id)
        return ["code": a["code"] as? Int ?? 255, "log": a["log"] as? String ?? "", "output": ""]
    }

    // The build's simulator check only: x264 twice in a row (the second run starting afresh), the result read back,
    // and a run's progress as the jobs ask for it.
    static func selfTest() -> [String: Any] {
        guard shared.available else { return ["available": false] }
        var out: [String: Any] = ["available": true]
        let tmp = FileManager.default.temporaryDirectory
        let raw = tmp.appendingPathComponent("selftest.gray"), one = tmp.appendingPathComponent("selftest-1.mp4")
        let two = tmp.appendingPathComponent("selftest-2.mp4"), three = tmp.appendingPathComponent("selftest-3.mp4")
        var frames = Data(count: 64 * 64 * 30)
        for i in 0..<frames.count { frames[i] = UInt8((i * 7 + i / 4096 * 13) & 0xff) }
        try? frames.write(to: raw)
        func size(_ u: URL) -> Int { ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? NSNumber)?.intValue ?? 0 }
        func run(_ args: [String]) -> [String: Any] {
            let a = (try? JSONSerialization.jsonObject(with: Data(ClusterNative.call("ffmpeg-run", ClusterNative.json(["args": args, "timeout": 120])).utf8))) as? [String: Any] ?? [:]
            return a
        }
        let r1 = run(["-f", "rawvideo", "-pix_fmt", "gray", "-s", "64x64", "-r", "10", "-i", raw.path, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", one.path])
        let r2 = run(["-i", one.path, "-vf", "scale=32:32", "-c:v", "libx264", "-crf", "30", "-y", two.path])
        let r3 = run(["-i", two.path])
        out["runs"] = [["code": r1["code"] ?? -1, "bytes": size(one)], ["code": r2["code"] ?? -1, "bytes": size(two)],
                       ["code": r3["code"] ?? -1, "said": String((r3["log"] as? String ?? "").suffix(300))]]
        if (r1["code"] as? Int) != 0 { out["log1"] = String((r1["log"] as? String ?? "").suffix(1500)) }
        // (its progress, as the jobs follow a run)
        var polled = -1, code = -1
        if let id = try? shared.start(["-i", one.path, "-c:v", "libx264", "-preset", "veryfast", "-y", three.path]) {
            for _ in 0..<600 {
                let a = shared.poll(id)
                if let t = a["time"] as? Int64 { polled = max(polled, Int(t)) }
                if a["done"] as? Bool == true {
                    code = a["code"] as? Int ?? -1
                    break
                }
                Thread.sleep(forTimeInterval: 0.2)
            }
        }
        out["polled"] = ["time": polled, "code": code, "bytes": size(three)]
        let said = r3["log"] as? String ?? ""
        out["ok"] = (r1["code"] as? Int) == 0 && size(one) > 0 && (r2["code"] as? Int) == 0 && size(two) > 0
            && said.contains("Duration:") && said.contains("h264") && code == 0 && size(three) > 0 && polled > 0
        return out
    }
}

// The app's own Transmission (ClusterTransmission.framework: libtransmission 4.1.4 with curl and mbedTLS,
// scripts/build-transmission-ios.sh; only the Cluster app has it), loaded once it's first needed: the cluster's downloads
// on this iPhone (downloads.py), its settings in the folder it's given (written by the service), its remote control on
// 127.0.0.1 as on the Pis.
final class ClusterTransmission {
    static let shared = ClusterTransmission()
    private typealias StartFn = @convention(c) (UnsafePointer<CChar>?, UnsafePointer<CChar>?, UnsafeMutablePointer<CChar>?, Int32) -> Int32
    private typealias StopFn = @convention(c) () -> Void
    private typealias RunningFn = @convention(c) () -> Int32

    private let lock = NSLock()
    private var startFn: StartFn?
    private var stopFn: StopFn?
    private var runningFn: RunningFn?

    var path: String { Bundle.main.bundlePath + "/Frameworks/ClusterTransmission.framework/ClusterTransmission" }

    private func load() throws {
        lock.lock()
        defer { lock.unlock() }
        if startFn != nil { return }
        guard FileManager.default.fileExists(atPath: path) else {
            throw NSError(domain: "Cluster", code: 7, userInfo: [NSLocalizedDescriptionKey: "This app has no Transmission of its own."])
        }
        guard let h = dlopen(path, RTLD_NOW) else {
            throw NSError(domain: "Cluster", code: 8, userInfo: [NSLocalizedDescriptionKey: "This app's Transmission didn't load: " + (dlerror().map { String(cString: $0) } ?? "?")])
        }
        guard let s = dlsym(h, "ht_tr_start"), let t = dlsym(h, "ht_tr_stop"), let r = dlsym(h, "ht_tr_running") else {
            throw NSError(domain: "Cluster", code: 9, userInfo: [NSLocalizedDescriptionKey: "This app's Transmission isn't as expected."])
        }
        startFn = unsafeBitCast(s, to: StartFn.self)
        stopFn = unsafeBitCast(t, to: StopFn.self)
        runningFn = unsafeBitCast(r, to: RunningFn.self)
    }

    // (its trackers' HTTPS checked against Apple's root certificates, ios-variant.js's, as the app's Python's is)
    func start(_ config: String) throws {
        try load()
        guard let start = startFn, !config.isEmpty else { throw NSError(domain: "Cluster", code: 10, userInfo: [NSLocalizedDescriptionKey: "No settings folder."]) }
        var err = [CChar](repeating: 0, count: 512)
        let size = Int32(err.count)
        let ca = Bundle.main.bundlePath + "/python/cacert.pem"
        let rc = config.withCString { c in ca.withCString { a in start(c, a, &err, size) } }
        if rc != 0 {
            throw NSError(domain: "Cluster", code: 11, userInfo: [NSLocalizedDescriptionKey: String(cString: err)])
        }
    }

    func stop() {
        guard (try? load()) != nil, let stop = stopFn else { return }
        stop()
    }

    var running: Bool {
        guard (try? load()) != nil, let running = runningFn else { return false }
        return running() != 0
    }
}

// The app's own libtorrent (ClusterPieces.framework: libtorrent 2.0.16 and the part-runner both phone apps share,
// cluster/pieces-native, scripts/build-libtorrent-ios.sh; only the Cluster app has it), loaded once it's first needed:
// a part of a big download by pieces (downloads.py), as pieces.py on a Pi, each part named by its state folder.
final class ClusterPieces {
    static let shared = ClusterPieces()
    private typealias StartFn = @convention(c) (UnsafePointer<CChar>?, UnsafePointer<CChar>?, Int32, Int32, UnsafePointer<CChar>?, Int32, UnsafeMutablePointer<CChar>?, Int32) -> Int32
    private typealias StopFn = @convention(c) (UnsafePointer<CChar>?) -> Void
    private typealias RunningFn = @convention(c) (UnsafePointer<CChar>?) -> Int32

    private let lock = NSLock()
    private var startFn: StartFn?
    private var stopFn: StopFn?
    private var runningFn: RunningFn?

    var path: String { Bundle.main.bundlePath + "/Frameworks/ClusterPieces.framework/ClusterPieces" }
    var available: Bool { (try? load()) != nil }

    private func load() throws {
        lock.lock()
        defer { lock.unlock() }
        if startFn != nil { return }
        guard FileManager.default.fileExists(atPath: path) else {
            throw NSError(domain: "Cluster", code: 12, userInfo: [NSLocalizedDescriptionKey: "This app has no libtorrent of its own."])
        }
        guard let h = dlopen(path, RTLD_NOW) else {
            throw NSError(domain: "Cluster", code: 13, userInfo: [NSLocalizedDescriptionKey: "This app's libtorrent didn't load: " + (dlerror().map { String(cString: $0) } ?? "?")])
        }
        guard let s = dlsym(h, "ht_pc_start"), let t = dlsym(h, "ht_pc_stop"), let r = dlsym(h, "ht_pc_running") else {
            throw NSError(domain: "Cluster", code: 14, userInfo: [NSLocalizedDescriptionKey: "This app's libtorrent isn't as expected."])
        }
        startFn = unsafeBitCast(s, to: StartFn.self)
        stopFn = unsafeBitCast(t, to: StopFn.self)
        runningFn = unsafeBitCast(r, to: RunningFn.self)
    }

    func start(torrent: String, folder: String, first: Int, end: Int, state: String, port: Int) throws {
        try load()
        guard let start = startFn, !torrent.isEmpty, !folder.isEmpty, !state.isEmpty else {
            throw NSError(domain: "Cluster", code: 15, userInfo: [NSLocalizedDescriptionKey: "Which torrent, folder and state folder?"])
        }
        var err = [CChar](repeating: 0, count: 512)
        let size = Int32(err.count)
        let rc = torrent.withCString { t in folder.withCString { f in state.withCString { s in start(t, f, Int32(first), Int32(end), s, Int32(port), &err, size) } } }
        if rc != 0 {
            throw NSError(domain: "Cluster", code: 16, userInfo: [NSLocalizedDescriptionKey: String(cString: err)])
        }
    }

    func stop(_ state: String) {
        guard (try? load()) != nil, let stop = stopFn else { return }
        state.withCString { stop($0) }
    }

    func running(_ state: String) -> Bool {
        guard (try? load()) != nil, let running = runningFn else { return false }
        return state.withCString { running($0) } != 0
    }
}

// The service's way in (phonesys.py, by ctypes, at the addresses it's given): an answer as a C string it frees.
let htNativeCall: @convention(c) (UnsafePointer<CChar>?, UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? = { name, args in
    let n = name.map { String(cString: $0) } ?? ""
    let a = args.map { String(cString: $0) } ?? "{}"
    return strdup(ClusterNative.call(n, a))
}
let htNativeFree: @convention(c) (UnsafeMutableRawPointer?) -> Void = { p in
    free(p)
}

// The app's Python (Python.framework, loaded once it's needed), on a thread of its own that runs the service each
// time the switch is turned on (htmember.run, which returns once htmember.stop is called).
final class ClusterPython {
    static let shared = ClusterPython()
    private typealias VoidFn = @convention(c) () -> Void
    private typealias RunFn = @convention(c) (UnsafePointer<CChar>) -> Int32
    private typealias SaveFn = @convention(c) () -> OpaquePointer?
    private typealias EnsureFn = @convention(c) () -> Int32
    private typealias ReleaseFn = @convention(c) (Int32) -> Void

    private var handle: UnsafeMutableRawPointer?
    private var runString: RunFn?
    private var gilEnsure: EnsureFn?
    private var gilRelease: ReleaseFn?
    private let lock = NSLock()
    private let wake = DispatchSemaphore(value: 0)
    private let initialized = DispatchGroup() // (left once Python has started, on its thread)
    private var thread: Thread?
    private var wanted = false
    private(set) var running = false
    private(set) var lastError = ""

    var bundle: String { Bundle.main.bundlePath }
    var available: Bool { FileManager.default.fileExists(atPath: bundle + "/Frameworks/Python.framework/Python") && FileManager.default.fileExists(atPath: bundle + "/cluster-node/htmember.py") }
    static var settingsFile: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("cluster-member.json")
    }

    private func load() throws -> () -> Void {
        guard let h = dlopen(bundle + "/Frameworks/Python.framework/Python", RTLD_NOW | RTLD_GLOBAL) else {
            throw NSError(domain: "Cluster", code: 1, userInfo: [NSLocalizedDescriptionKey: "Python didn't load: " + (dlerror().map { String(cString: $0) } ?? "?")])
        }
        func symbol(_ name: String) throws -> UnsafeMutableRawPointer {
            guard let s = dlsym(h, name) else {
                throw NSError(domain: "Cluster", code: 2, userInfo: [NSLocalizedDescriptionKey: "Python has no \(name)."])
            }
            return s
        }
        let initialize = unsafeBitCast(try symbol("Py_Initialize"), to: VoidFn.self)
        let save = unsafeBitCast(try symbol("PyEval_SaveThread"), to: SaveFn.self)
        runString = unsafeBitCast(try symbol("PyRun_SimpleString"), to: RunFn.self)
        gilEnsure = unsafeBitCast(try symbol("PyGILState_Ensure"), to: EnsureFn.self)
        gilRelease = unsafeBitCast(try symbol("PyGILState_Release"), to: ReleaseFn.self)
        handle = h
        // (Py_Initialize, then the lock on Python let go: each run, and each stop, takes it as it needs it)
        return { initialize(); _ = save() }
    }

    // The service started with these settings (written for htmember to read: Python's environment is only read
    // once, as it starts).
    func start(_ settings: [String: Any]) throws {
        lock.lock()
        defer { lock.unlock() }
        let data = try JSONSerialization.data(withJSONObject: settings)
        try data.write(to: Self.settingsFile, options: .atomic)
        try startThread()
        wanted = true
        lastError = ""
        wake.signal()
    }

    // Python's own thread, started once (lock held): Python started on it, then its loop.
    private func startThread() throws {
        if thread != nil { return }
        let begin = try load()
        setenv("PYTHONHOME", bundle + "/python", 1)
        setenv("PYTHONPATH", bundle + "/cluster-node", 1)
        setenv("PYTHONDONTWRITEBYTECODE", "1", 1)
        setenv("PYTHONUNBUFFERED", "1", 1)
        setenv("PYTHONUTF8", "1", 1)
        setenv("NO_COLOR", "1", 1)
        // (its HTTPS, a job's model from GitHub, say: Apple's root certificates, which ios-variant.js puts in the app; an
        // iPhone gives an app's own OpenSSL none)
        setenv("SSL_CERT_FILE", bundle + "/python/cacert.pem", 1)
        let started = initialized
        started.enter()
        let t = Thread { [weak self] in
            begin()
            started.leave()
            self?.loop()
        }
        t.name = "cluster-python"
        t.stackSize = 16 << 20
        thread = t
        t.start()
    }

    // Python code run once, beside the service (the build's simulator check: phonecheck.py), on a thread of its own
    // with Python's stack; Python started first if it isn't yet. -> PyRun_SimpleString's answer (0: it ran to its end)
    func runScript(_ code: String) throws -> Int32 {
        lock.lock()
        do {
            try startThread()
        } catch {
            lock.unlock()
            throw error
        }
        lock.unlock()
        initialized.wait()
        guard let ensure = gilEnsure, let release = gilRelease, let run = runString else { return -1 }
        final class Answer { var code: Int32 = -1 }
        let answer = Answer()
        let done = DispatchSemaphore(value: 0)
        let t = Thread {
            let g = ensure()
            answer.code = code.withCString { run($0) }
            release(g)
            done.signal()
        }
        t.name = "cluster-python-script"
        t.stackSize = 16 << 20
        t.start()
        done.wait()
        return answer.code
    }

    private func loop() {
        let code = """
        import json, os, sys
        c = json.load(open(os.path.join(os.environ["HOME"], "Library", "Application Support", "cluster-member.json"), encoding="utf-8"))
        if c["code"] not in sys.path:
            sys.path.insert(0, c["code"])
        import htmember
        htmember.run(c["code"], json.dumps(c["env"]))
        """
        while true {
            wake.wait()
            lock.lock()
            let go = wanted && !running
            if go { running = true }
            lock.unlock()
            if !go { continue }
            guard let ensure = gilEnsure, let release = gilRelease, let run = runString else { break }
            let g = ensure()
            let rc = code.withCString { run($0) }
            release(g)
            lock.lock()
            running = false
            wanted = false
            if rc != 0 { lastError = "The cluster's service stopped with an error (the app's log says why)." }
            lock.unlock()
        }
    }

    func stop() {
        lock.lock()
        wanted = false
        let on = running
        lock.unlock()
        guard on, let ensure = gilEnsure, let release = gilRelease, let run = runString else { return }
        DispatchQueue.global().async {
            let g = ensure()
            _ = "import htmember\nhtmember.stop()\n".withCString { run($0) }
            release(g)
        }
    }
}

@objc(MemberPlugin)
public class MemberPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MemberPlugin"
    public let jsName = "Member"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "allowTakes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "selfTestFfmpeg", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "selfTestAnimals", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "selfTestDownloads", returnType: CAPPluginReturnPromise),
    ]
    static let PORT = 47830
    static let NAME = "^[A-Za-z0-9][A-Za-z0-9 _.+'-]{0,39}$"
    static let SEED = "^[A-Za-z0-9.:\\[\\]-]{1,100}$"
    private let saved = UserDefaults.standard
    private var timer: Timer?
    private var port = PORT
    private var selfTest: Bool { ProcessInfo.processInfo.arguments.contains("-HTSelfTest") }

    override public func load() {
        // (on again as the app opens, if it was on)
        if saved.bool(forKey: "member.on"), ClusterPython.shared.available, !selfTest {
            DispatchQueue.main.async { try? self.begin(seeds: self.saved.stringArray(forKey: "member.seeds") ?? [], test: nil) }
        }
    }

    private var name: String { saved.string(forKey: "member.name") ?? "iPhone" }

    private func status() -> [String: Any] {
        let py = ClusterPython.shared
        return ["available": py.available, "on": saved.bool(forKey: "member.on") || py.running, "running": py.running, "name": name,
                "address": ClusterNative.tailscaleAddress(), "port": port, "error": py.lastError, "platform": "ios"]
    }

    private func begin(seeds: [String], test: [String: Any]?) throws {
        guard ClusterPython.shared.available else {
            throw NSError(domain: "Cluster", code: 3, userInfo: [NSLocalizedDescriptionKey: "This app has no Python of its own (only the Cluster app has it)."])
        }
        // (UIKit's readings on the main thread, now and every 10 s while it's on: Capacitor calls plugins on its own)
        DispatchQueue.main.async {
            ClusterNative.lookOnMain()
            if self.timer == nil {
                self.timer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { _ in ClusterNative.lookOnMain() }
            }
        }
        let state = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("cluster-state")
        try? FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
        port = (test?["port"] as? NSNumber)?.intValue ?? Self.PORT
        var env: [String: String] = [
            "HT_CLUSTER_NAME": name, "HT_CLUSTER_TS_IP": ClusterNative.tailscaleAddress(),
            "HT_CLUSTER_SEEDS": seeds.joined(separator: ","), "HT_CLUSTER_STATE": state.path, "HT_CLUSTER_PORT": String(port),
        ]
        for (key, value) in Self.appEnv() { env[key] = value }
        if test != nil { env["HT_CLUSTER_SIMULATE"] = "1" } // (the build's simulator check only: see start)
        try ClusterPython.shared.start(["code": Bundle.main.bundlePath + "/cluster-node", "env": env])
    }

    // What the service's Python is told of the app itself: this platform, its two functions' addresses (phonesys.py)
    // and its ONNX Runtime (phonetools.py: the animal model's jobs).
    static func appEnv() -> [String: String] {
        return [
            "HT_CLUSTER_PLATFORM": "ios",
            "HT_CLUSTER_NATIVE_CALL": String(UInt(bitPattern: unsafeBitCast(htNativeCall, to: Int.self))),
            "HT_CLUSTER_NATIVE_FREE": String(UInt(bitPattern: unsafeBitCast(htNativeFree, to: Int.self))),
            "HT_CLUSTER_ORT": Bundle.main.bundlePath + "/Frameworks/ClusterORT.framework/ClusterORT",
            // (this app's own folder, the one the Files app shows: what it shares over FTP, modules/ftp.py)
            "HT_CLUSTER_PHONE_FILES": FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].path,
        ]
    }

    @objc func start(_ call: CAPPluginCall) {
        if let n = call.getString("name"), n.range(of: Self.NAME, options: .regularExpression) != nil { saved.set(n, forKey: "member.name") }
        var seeds = (call.getArray("seeds") ?? []).compactMap { $0 as? String }.filter { $0.range(of: Self.SEED, options: .regularExpression) != nil }
        seeds = Array(seeds.prefix(32))
        // (the build's simulator check, launched with -HTSelfTest: its own port beside the simulated Pi's, and the
        // service simulating its Tailscale, as the checks' phones do; never otherwise)
        let test: [String: Any]? = selfTest ? call.getObject("selfTest").map { o in o.mapValues { $0 as Any } } : nil
        if test == nil {
            if !seeds.isEmpty { saved.set(seeds, forKey: "member.seeds") }
            saved.set(true, forKey: "member.on")
        }
        do {
            try begin(seeds: seeds.isEmpty ? (saved.stringArray(forKey: "member.seeds") ?? []) : seeds, test: test)
            call.resolve(status())
        } catch {
            call.reject("This iPhone couldn't join: " + error.localizedDescription)
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        saved.set(false, forKey: "member.on")
        ClusterPython.shared.stop()
        DispatchQueue.main.async {
            self.timer?.invalidate()
            self.timer = nil
        }
        call.resolve(status())
    }

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(status())
    }

    @objc func allowTakes(_ call: CAPPluginCall) {
        call.resolve(status())
    }

    // The build's simulator check only (launched with -HTSelfTest): the app's ffmpeg, as a job's conversions use it.
    @objc func selfTestFfmpeg(_ call: CAPPluginCall) {
        guard selfTest else { return call.reject("Only in the build's check.") }
        DispatchQueue.global().async {
            call.resolve(ClusterFFmpeg.selfTest())
        }
    }

    // The build's simulator check only: the animal model's tools, as its jobs use them (cluster/node/phonecheck.py's
    // animals, in the app's Python: NumPy, Pillow, HTTPS, its ONNX Runtime and the model's own script).
    @objc func selfTestAnimals(_ call: CAPPluginCall) {
        pythonCheck(call, "animals", needs: "ClusterORT")
    }

    // The build's simulator check only: its own Transmission, as the cluster's downloads use it (phonecheck.py's downloads).
    @objc func selfTestDownloads(_ call: CAPPluginCall) {
        pythonCheck(call, "downloads", needs: "ClusterTransmission")
    }

    // One of phonecheck.py's checks, run in the app's Python where the app has what it checks: its answer.
    private func pythonCheck(_ call: CAPPluginCall, _ check: String, needs framework: String) {
        guard selfTest else { return call.reject("Only in the build's check.") }
        let bundle = Bundle.main.bundlePath
        guard ClusterPython.shared.available, FileManager.default.fileExists(atPath: "\(bundle)/Frameworks/\(framework).framework/\(framework)") else {
            return call.resolve(["available": false])
        }
        DispatchQueue.global().async {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("selftest-" + check)
            let result = dir.appendingPathComponent("result.json")
            try? FileManager.default.removeItem(at: dir)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var answer: [String: Any] = ["available": true, "ok": false]
            do {
                // (what it's to do, in a file it reads: Python's environment was read as it started)
                let settings: [String: Any] = ["code": bundle + "/cluster-node", "check": check, "work": dir.path, "result": result.path,
                                               "env": MemberPlugin.appEnv()]
                let file = ClusterPython.settingsFile.deletingLastPathComponent().appendingPathComponent("cluster-selftest.json")
                try JSONSerialization.data(withJSONObject: settings).write(to: file, options: .atomic)
                let code = """
                import json, os, sys
                c = json.load(open(os.path.join(os.environ["HOME"], "Library", "Application Support", "cluster-selftest.json"), encoding="utf-8"))
                os.environ.update(c["env"])
                if c["code"] not in sys.path:
                    sys.path.insert(0, c["code"])
                import phonecheck
                r = getattr(phonecheck, c["check"])(c["work"])
                with open(c["result"], "w", encoding="utf-8") as f:
                    json.dump(r, f)
                """
                let rc = try ClusterPython.shared.runScript(code)
                if let data = try? Data(contentsOf: result), let r = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    answer = r
                    answer["available"] = true
                } else {
                    answer["error"] = "It left no answer (Python: \(rc); the app's log says why)."
                }
            } catch {
                answer["error"] = error.localizedDescription
            }
            call.resolve(answer)
        }
    }
}
