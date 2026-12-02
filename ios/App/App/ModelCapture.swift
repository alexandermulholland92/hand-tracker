// ModelCapture.swift: 3D Models on the iPhone and iPad (the user, 2026-12-02: "See models in AR" with Quick Look, and
// "Build on the phone itself" with Apple's Object Capture):
//
//   ModelAR: show({ usdz (base64: model-ar.js's), name }) -> {}
//     the model in AR Quick Look, standing in the room at its real size (its scaling turned off)
//   ObjectCapture: available() -> { ok, why }
//     capture({}) -> { pack (base64: model-ar.js's "HTPK" layout), size: [x, y, z] (m), pictures }
//     Apple's guided Object Capture (iOS 17 and later, on an iPhone or iPad with LiDAR): its own screen goes round the
//     object with you, then the model is made on the device (PhotogrammetrySession), in metres, and handed back as plain
//     meshes (its USDZ read with Model I/O: positions, normals, picture places, triangles and its colour picture), which
//     3D Models makes a GLB of.

import Capacitor
import Foundation
import ModelIO
import QuickLook
import ARKit
import SwiftUI
import UIKit
#if canImport(RealityKit)
import RealityKit
#endif

// ---------- AR Quick Look ----------
@objc(ModelARPlugin)
public class ModelARPlugin: CAPPlugin, CAPBridgedPlugin, QLPreviewControllerDataSource {
    public let identifier = "ModelARPlugin"
    public let jsName = "ModelAR"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
    ]
    private var file: URL?

    @objc func show(_ call: CAPPluginCall) {
        guard let packed = call.getString("usdz"), let data = Data(base64Encoded: packed) else {
            call.reject("No model.")
            return
        }
        let name = (call.getString("name") ?? "model").components(separatedBy: CharacterSet(charactersIn: "/\\:")).joined(separator: "_")
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ar", isDirectory: true)
        do {
            try? FileManager.default.removeItem(at: dir)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent("\(name.isEmpty ? "model" : name).usdz")
            try data.write(to: url)
            file = url
        } catch {
            call.reject("The model couldn't be kept for AR: \(error.localizedDescription)")
            return
        }
        DispatchQueue.main.async {
            let preview = QLPreviewController()
            preview.dataSource = self
            self.bridge?.viewController?.present(preview, animated: true)
            call.resolve()
        }
    }

    public func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
        return file == nil ? 0 : 1
    }

    public func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        let item = ARQuickLookPreviewItem(fileAt: file!)
        item.allowsContentScaling = false // (its real size)
        return item
    }
}

// ---------- Object Capture ----------
@objc(ObjectCapturePlugin)
public class ObjectCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ObjectCapturePlugin"
    public let jsName = "ObjectCapture"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "capture", returnType: CAPPluginReturnPromise),
    ]

    @objc func available(_ call: CAPPluginCall) {
        if #available(iOS 17.0, *) {
            #if canImport(RealityKit) && !targetEnvironment(simulator)
            // (ObjectCaptureSession belongs to the main thread: asked there)
            DispatchQueue.main.async {
                if ObjectCaptureSession.isSupported {
                    call.resolve(["ok": true])
                } else {
                    call.resolve(["ok": false, "why": "Object Capture needs an iPhone or iPad with LiDAR (a Pro model)."])
                }
            }
            #else
            call.resolve(["ok": false, "why": "Object Capture needs an iPhone or iPad with LiDAR (a Pro model)."])
            #endif
        } else {
            call.resolve(["ok": false, "why": "Object Capture needs iOS 17 or later."])
        }
    }

    @objc func capture(_ call: CAPPluginCall) {
        #if canImport(RealityKit) && !targetEnvironment(simulator)
        if #available(iOS 17.0, *) {
            DispatchQueue.main.async {
                guard ObjectCaptureSession.isSupported, let host = self.bridge?.viewController else {
                    call.reject("Object Capture needs an iPhone or iPad with LiDAR (a Pro model) and iOS 17.")
                    return
                }
                let model = CaptureModel()
                let screen = UIHostingController(rootView: CaptureScreen(model: model))
                screen.modalPresentationStyle = .fullScreen
                model.done = { result in
                    screen.dismiss(animated: true) {
                        switch result {
                        case .success(let out): call.resolve(out)
                        case .failure(let e): call.reject(e.localizedDescription)
                        }
                    }
                }
                host.present(screen, animated: true) { model.begin() }
            }
            return
        }
        #endif
        call.reject("Object Capture needs an iPhone or iPad with LiDAR (a Pro model) and iOS 17.")
    }
}

struct CaptureError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

#if canImport(RealityKit) && !targetEnvironment(simulator)
// The capture and the model made from it: its own screen's state.
@available(iOS 17.0, *)
@MainActor
final class CaptureModel: ObservableObject {
    let session = ObjectCaptureSession()
    @Published var note = "Getting ready…"
    @Published var making = false
    @Published var progress: Double = 0
    var done: ((Result<[String: Any], Error>) -> Void)?
    private var folder: URL?
    private var finished = false

    func begin() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("object-capture-\(UUID().uuidString)", isDirectory: true)
        let images = root.appendingPathComponent("images", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: images, withIntermediateDirectories: true)
        } catch {
            finish(.failure(CaptureError(message: "Object Capture couldn't keep its pictures: \(error.localizedDescription)")))
            return
        }
        folder = root
        var configuration = ObjectCaptureSession.Configuration()
        configuration.checkpointDirectory = root.appendingPathComponent("checkpoint", isDirectory: true)
        session.start(imagesDirectory: images, configuration: configuration)
        note = "Point at the object, on a table, with space around it."
        Task { await watch() }
    }

    // Its state as it changes: what to say, and the model made once the pictures are all in.
    private func watch() async {
        for await state in session.stateUpdates {
            switch state {
            case .ready: note = "Point at the object, then press Continue."
            case .detecting: note = "Adjust the box round the object, then press Start."
            case .capturing: note = "Go slowly all the way round it, keeping it in view; press Finish when you're round."
            case .finishing: note = "Finishing the pictures…"
            case .completed:
                Task { await make() }
                return
            case .failed(let error):
                finish(.failure(CaptureError(message: "Object Capture stopped: \(error.localizedDescription)")))
                return
            default: break
            }
        }
    }

    // The button's one step forward
    func next() {
        switch session.state {
        case .ready: _ = session.startDetecting()
        case .detecting: session.startCapturing()
        case .capturing: session.finish()
        default: break
        }
    }

    var nextTitle: String? {
        switch session.state {
        case .ready: return "Continue"
        case .detecting: return "Start"
        case .capturing: return "Finish"
        default: return nil
        }
    }

    func cancel() {
        if !making { session.cancel() }
        finish(.failure(CaptureError(message: "Stopped.")))
    }

    // The model made on this device, in metres, read back as plain meshes for 3D Models.
    private func make() async {
        guard let root = folder else { return }
        making = true
        note = "Making the model on this iPhone…"
        let images = root.appendingPathComponent("images", isDirectory: true)
        let output = root.appendingPathComponent("model.usdz")
        do {
            let pictures = (try? FileManager.default.contentsOfDirectory(atPath: images.path).count) ?? 0
            let reconstruction = try PhotogrammetrySession(input: images, configuration: PhotogrammetrySession.Configuration())
            try reconstruction.process(requests: [.modelFile(url: output, detail: .reduced)])
            for try await out in reconstruction.outputs {
                switch out {
                case .requestProgress(_, let fraction):
                    progress = fraction
                    note = "Making the model on this iPhone: \(Int(fraction * 100))%"
                case .requestError(_, let error):
                    throw error
                case .processingCancelled:
                    throw CaptureError(message: "Stopped.")
                default: break
                }
            }
            let packed = try ModelPack.fromUSDZ(output)
            finish(.success(["pack": packed.bytes.base64EncodedString(), "size": packed.size, "pictures": pictures]))
        } catch {
            finish(.failure(CaptureError(message: "The model couldn't be made: \(error.localizedDescription)")))
        }
    }

    private func finish(_ result: Result<[String: Any], Error>) {
        if finished { return }
        finished = true
        if let root = folder { try? FileManager.default.removeItem(at: root) }
        done?(result)
    }
}

@available(iOS 17.0, *)
struct CaptureScreen: View {
    @ObservedObject var model: CaptureModel

    var body: some View {
        ZStack {
            if model.making {
                Color.black.ignoresSafeArea()
                VStack(spacing: 16) {
                    ProgressView(value: model.progress).padding(.horizontal, 40)
                    Text(model.note).foregroundColor(.white).multilineTextAlignment(.center).padding(.horizontal, 24)
                }
            } else {
                ObjectCaptureView(session: model.session).ignoresSafeArea()
            }
            VStack {
                HStack {
                    Spacer()
                    Button("Cancel") { model.cancel() }
                        .padding(10).background(Color.black.opacity(0.6)).foregroundColor(.white).cornerRadius(10)
                }
                .padding()
                Spacer()
                if !model.making {
                    Text(model.note).foregroundColor(.white).multilineTextAlignment(.center)
                        .padding(12).background(Color.black.opacity(0.55)).cornerRadius(10).padding(.horizontal, 16)
                    if let title = model.nextTitle {
                        Button(title) { model.next() }
                            .font(.headline).padding(.horizontal, 28).padding(.vertical, 12)
                            .background(Color.red).foregroundColor(.white).cornerRadius(24).padding(.bottom, 30)
                    }
                }
            }
        }
    }
}
#endif

// ---------- A model's plain meshes (model-ar.js's "HTPK" layout) from a USDZ, with Model I/O ----------
enum ModelPack {
    struct Packed {
        let bytes: Data
        let size: [Double]
    }

    static func fromUSDZ(_ url: URL) throws -> Packed {
        let asset = MDLAsset(url: url)
        asset.loadTextures()
        var meshes: [(MDLMesh, simd_float4x4)] = []
        func visit(_ o: MDLObject) {
            if let m = o as? MDLMesh { meshes.append((m, MDLTransform.globalTransform(with: o, atTime: 0))) }
            for c in o.children.objects { visit(c) }
        }
        for i in 0..<asset.count { visit(asset.object(at: i)) }
        if meshes.isEmpty { throw CaptureError(message: "The model came out empty.") }
        var body = Data()
        func put(_ d: Data) -> [String: Int] {
            let at = body.count
            body.append(d)
            let pad = (4 - body.count % 4) % 4
            if pad > 0 { body.append(Data(count: pad)) }
            return ["at": at, "bytes": d.count]
        }
        var parts: [[String: Any]] = []
        var lo = SIMD3<Float>(repeating: .greatestFiniteMagnitude), hi = SIMD3<Float>(repeating: -.greatestFiniteMagnitude)
        for (mesh, transform) in meshes {
            if mesh.vertexAttributeData(forAttributeNamed: MDLVertexAttributeNormal, as: .float3) == nil {
                mesh.addNormals(withAttributeNamed: MDLVertexAttributeNormal, creaseThreshold: 0.5)
            }
            guard let pos = mesh.vertexAttributeData(forAttributeNamed: MDLVertexAttributePosition, as: .float3),
                  let nor = mesh.vertexAttributeData(forAttributeNamed: MDLVertexAttributeNormal, as: .float3) else { continue }
            let uv = mesh.vertexAttributeData(forAttributeNamed: MDLVertexAttributeTextureCoordinate, as: .float2)
            let n = mesh.vertexCount
            var positions = [Float](), normals = [Float](), uvs = [Float]()
            positions.reserveCapacity(n * 3)
            normals.reserveCapacity(n * 3)
            let normalMatrix = simd_float3x3(SIMD3(transform.columns.0.x, transform.columns.0.y, transform.columns.0.z),
                                             SIMD3(transform.columns.1.x, transform.columns.1.y, transform.columns.1.z),
                                             SIMD3(transform.columns.2.x, transform.columns.2.y, transform.columns.2.z))
            for i in 0..<n {
                let p = pos.dataStart.advanced(by: i * pos.stride).assumingMemoryBound(to: Float.self)
                let w = transform * SIMD4<Float>(p[0], p[1], p[2], 1)
                positions += [w.x, w.y, w.z]
                lo = simd_min(lo, SIMD3(w.x, w.y, w.z))
                hi = simd_max(hi, SIMD3(w.x, w.y, w.z))
                let q = nor.dataStart.advanced(by: i * nor.stride).assumingMemoryBound(to: Float.self)
                let m = simd_normalize(normalMatrix * SIMD3<Float>(q[0], q[1], q[2]))
                normals += [m.x, m.y, m.z]
                if let uv = uv {
                    let t = uv.dataStart.advanced(by: i * uv.stride).assumingMemoryBound(to: Float.self)
                    uvs += [t[0], 1 - t[1]] // (pictures' rows downwards, as glTF's)
                }
            }
            var indices = [UInt32]()
            var picture: Data?
            for case let sub as MDLSubmesh in mesh.submeshes ?? [] where sub.geometryType == .triangles {
                let raw = sub.indexBuffer.map().bytes
                for k in 0..<sub.indexCount {
                    switch sub.indexType {
                    case .uInt32: indices.append(raw.advanced(by: k * 4).assumingMemoryBound(to: UInt32.self).pointee)
                    case .uInt16: indices.append(UInt32(raw.advanced(by: k * 2).assumingMemoryBound(to: UInt16.self).pointee))
                    default: indices.append(UInt32(raw.advanced(by: k).assumingMemoryBound(to: UInt8.self).pointee))
                    }
                }
                if picture == nil, let base = sub.material?.property(with: .baseColor), base.type == .texture,
                   let texture = base.textureSamplerValue?.texture, let image = texture.imageFromTexture()?.takeUnretainedValue() {
                    picture = UIImage(cgImage: image).jpegData(compressionQuality: 0.9)
                }
            }
            if indices.isEmpty { continue }
            var part: [String: Any] = [
                "vertices": n,
                "triangles": indices.count / 3,
                "positions": put(positions.withUnsafeBufferPointer { Data(buffer: $0) }),
                "normals": put(normals.withUnsafeBufferPointer { Data(buffer: $0) }),
                "indices": put(indices.withUnsafeBufferPointer { Data(buffer: $0) }),
                "colour": [1, 1, 1, 1],
            ]
            part["uvs"] = uvs.isEmpty || picture == nil ? NSNull() : put(uvs.withUnsafeBufferPointer { Data(buffer: $0) })
            part["colours"] = NSNull()
            if let picture = picture, !uvs.isEmpty {
                var t: [String: Any] = put(picture)
                t["type"] = "image/jpeg"
                part["texture"] = t
            } else {
                part["texture"] = NSNull()
            }
            parts.append(part)
        }
        if parts.isEmpty { throw CaptureError(message: "The model came out without a surface.") }
        let size = [Double(hi.x - lo.x), Double(hi.y - lo.y), Double(hi.z - lo.z)]
        let head = try JSONSerialization.data(withJSONObject: ["meshes": parts, "size": size, "guessed": false])
        var out = Data("HTPK".utf8)
        var length = UInt32(head.count).littleEndian
        out.append(Data(bytes: &length, count: 4))
        out.append(head)
        out.append(body)
        return Packed(bytes: out, size: size)
    }
}
