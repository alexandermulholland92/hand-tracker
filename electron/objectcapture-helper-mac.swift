// objectcapture-helper-mac: Apple's Object Capture on a Mac (RealityKit's PhotogrammetrySession, macOS 12 and later;
// the user, 2026-12-02: building on Macs with Apple's Object Capture). A model made from a folder of pictures, written
// as OBJ with its MTL and pictures into a folder (photogrammetry.js reads them as OpenMVS's), its progress as JSON lines.
//   objectcapture-helper-mac --check                               -> {"ok":true} or {"ok":false,"why":"..."}
//   objectcapture-helper-mac <pictures folder> <out folder> [reduced|medium|full]
//        -> {"progress":0.42} ... then {"done":true,"seconds":123} or {"error":"..."}
// Built by scripts/build-mac-helper.js (swiftc, for Apple silicon and Intel Macs in one file).

import Foundation
import RealityKit

func say(_ fields: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: fields), let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

@main
struct ObjectCaptureHelper {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        guard #available(macOS 12.0, *) else {
            say(["ok": false, "why": "Object Capture needs macOS 12 or later."])
            exit(1)
        }
        if args.first == "--check" {
            // (macOS 13 and later can ask whether this Mac can run it; on macOS 12 a Mac that can't says so when it builds)
            var supported = true
            if #available(macOS 13.0, *) { supported = PhotogrammetrySession.isSupported }
            if supported {
                say(["ok": true])
            } else {
                say(["ok": false, "why": "This Mac can't run Object Capture (it needs Apple silicon, or an Intel Mac with a 4 GB AMD graphics card)."])
            }
            exit(0)
        }
        guard args.count >= 2 else {
            say(["error": "usage: objectcapture-helper-mac <pictures folder> <out folder> [reduced|medium|full]"])
            exit(2)
        }
        let input = URL(fileURLWithPath: args[0], isDirectory: true)
        let output = URL(fileURLWithPath: args[1], isDirectory: true)
        let detail: PhotogrammetrySession.Request.Detail
        switch args.count > 2 ? args[2] : "medium" {
        case "reduced": detail = .reduced
        case "full": detail = .full
        default: detail = .medium
        }
        let started = Date()
        do {
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            var configuration = PhotogrammetrySession.Configuration()
            configuration.featureSensitivity = .normal
            configuration.sampleOrdering = .sequential // (filmed going round: each picture beside the last)
            let session = try PhotogrammetrySession(input: input, configuration: configuration)
            // (a folder: RealityKit writes the model there as OBJ, with its MTL and pictures)
            try session.process(requests: [.modelFile(url: output, detail: detail)])
            for try await out in session.outputs {
                switch out {
                case .requestProgress(_, let fraction):
                    say(["progress": fraction])
                case .requestError(_, let error):
                    say(["error": error.localizedDescription])
                    exit(1)
                case .processingCancelled:
                    say(["error": "Stopped."])
                    exit(1)
                case .processingComplete:
                    say(["done": true, "seconds": Int(Date().timeIntervalSince(started))])
                    exit(0)
                default:
                    break
                }
            }
            say(["done": true, "seconds": Int(Date().timeIntervalSince(started))])
        } catch {
            say(["error": error.localizedDescription])
            exit(1)
        }
    }
}
