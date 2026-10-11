// macOS diagnostic extraction for supplied recordings. This does not create
// or certify a controlled Wallpaper Engine Native baseline.
// Usage: xcrun swift scene-native-recording-probe.swift <video> <new-output-dir> [absolute-times-csv]
import Foundation
import AVFoundation
import CryptoKit
import ImageIO
import UniformTypeIdentifiers

enum ProbeError: Error { case invalidArguments, outputExists, missingVideo, readFailed, emptyVideo, pngFailed }
let args = CommandLine.arguments
guard args.count == 3 || args.count == 4 else { throw ProbeError.invalidArguments }
let absoluteTimes = args.count == 4
let times = absoluteTimes ? args[3].split(separator: ",").compactMap { Double($0) } : [0.0, 1.0, 5.0, 10.0]
guard !times.isEmpty, times.allSatisfy({ $0.isFinite && $0 >= 0 }) else { throw ProbeError.invalidArguments }
let input = URL(fileURLWithPath: args[1])
let output = URL(fileURLWithPath: args[2], isDirectory: true)
guard !FileManager.default.fileExists(atPath: output.path) else { throw ProbeError.outputExists }
let asset = AVURLAsset(url: input)
guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw ProbeError.missingVideo }
let size = try await track.load(.naturalSize)
let nominalFPS = try await track.load(.nominalFrameRate)
let duration = try await asset.load(.duration)
let reader = try AVAssetReader(asset: asset)
let samples = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
reader.add(samples)
guard reader.startReading() else { throw reader.error ?? ProbeError.readFailed }
var stamps: [Double] = []
while let sample = samples.copyNextSampleBuffer() {
    stamps.append(CMSampleBufferGetPresentationTimeStamp(sample).seconds)
}
guard reader.status == .completed else { throw reader.error ?? ProbeError.readFailed }
stamps = stamps.filter { $0.isFinite }.sorted()
guard let first = stamps.first, let last = stamps.last else { throw ProbeError.emptyVideo }
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.requestedTimeToleranceBefore = .zero
generator.requestedTimeToleranceAfter = .zero
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
var frames: [[String: Any]] = []
var skipped: [Double] = []
for (index, offset) in times.enumerated() {
    let target = absoluteTimes ? offset : first + offset
    guard target <= last else { skipped.append(offset); continue }
    let nearest = stamps.min(by: { abs($0 - target) < abs($1 - target) })!
    let generated = try await generator.image(at: CMTime(seconds: nearest, preferredTimescale: 1_000_000))
    let image = generated.image
    let name = String(format: "frame_%06d.png", index)
    guard let destination = CGImageDestinationCreateWithURL(output.appendingPathComponent(name) as CFURL,
            UTType.png.identifier as CFString, 1, nil) else { throw ProbeError.pngFailed }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { throw ProbeError.pngFailed }
    frames.append([
        "file": name, "requestedSceneSeconds": offset,
        "presentationTimestampSeconds": generated.actualTime.seconds,
        "sceneTimeSeconds": generated.actualTime.seconds - first,
        "nearestContainerPTS": nearest, "width": image.width, "height": image.height,
    ])
}
let file = try FileHandle(forReadingFrom: input)
defer { try? file.close() }
var hasher = SHA256()
while let data = try file.read(upToCount: 1_048_576), !data.isEmpty { hasher.update(data: data) }
let videoHash = hasher.finalize().map { String(format: "%02x", $0) }.joined()
let report: [String: Any] = [
    "formatVersion": 1, "source": input.path, "videoSHA256": videoHash,
    "duration": duration.seconds, "videoResolution": [size.width, size.height],
    "nominalFrameRate": nominalFPS, "sampleCount": stamps.count,
    "firstPTS": first, "lastPTS": last, "frames": frames,
    "timeMode": absoluteTimes ? "absolute-container-time" : "relative-to-first-video-PTS",
    "skippedSceneSeconds": skipped,
    "evidenceStatus": "diagnostic-recording; source package hash, recorder environment and simulation epoch not supplied",
]
let bytes = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
try bytes.write(to: output.appendingPathComponent("probe.json"))
print(output.appendingPathComponent("probe.json").path)
