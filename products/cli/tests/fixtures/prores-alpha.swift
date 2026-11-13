import Foundation
import AVFoundation
import CoreVideo

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

guard CommandLine.arguments.count == 2 else { fail("Usage: prores-alpha movie.mov") }
let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
guard let track = asset.tracks(withMediaType: .video).first else { fail("No video track") }
let reader: AVAssetReader
do { reader = try AVAssetReader(asset: asset) }
catch { fail("Could not create native video reader") }
let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
])
guard reader.canAdd(output) else { fail("Native video reader rejected BGRA output") }
reader.add(output)
guard reader.startReading(),
      let sample = output.copyNextSampleBuffer(),
      let pixels = CMSampleBufferGetImageBuffer(sample) else {
    fail("Native video reader did not return a frame")
}
guard CVPixelBufferGetPixelFormatType(pixels) == kCVPixelFormatType_32BGRA,
      CVPixelBufferLockBaseAddress(pixels, .readOnly) == kCVReturnSuccess,
      let base = CVPixelBufferGetBaseAddress(pixels) else {
    fail("Native video reader did not return accessible BGRA pixels")
}
defer {
    CVPixelBufferUnlockBaseAddress(pixels, .readOnly)
    reader.cancelReading()
}
let width = CVPixelBufferGetWidth(pixels)
let height = CVPixelBufferGetHeight(pixels)
let stride = CVPixelBufferGetBytesPerRow(pixels)
let bytes = base.assumingMemoryBound(to: UInt8.self)
var minimum: UInt8 = 255
var maximum: UInt8 = 0
var transparent = 0
for y in 0..<height {
    for x in 0..<width {
        let alpha = bytes[y * stride + x * 4 + 3]
        minimum = min(minimum, alpha)
        maximum = max(maximum, alpha)
        if alpha == 0 { transparent += 1 }
    }
}

// Shared export fixtures use the fixed coordinates; center and bottom-right
// also make the probe useful for independent dimensions and alpha extremes.
let coordinates = [(0, 0), (12, 12), (40, 12), (12, 36), (width / 2, height / 2), (width - 1, height - 1)]
var samples: [[String: Any]] = []
var seen = Set<String>()
for (x, y) in coordinates where x >= 0 && y >= 0 && x < width && y < height {
    guard seen.insert("\(x),\(y)").inserted else { continue }
    let i = y * stride + x * 4
    samples.append(["x": x, "y": y, "rgba": [bytes[i + 2], bytes[i + 1], bytes[i], bytes[i + 3]]])
}
let report: [String: Any] = [
    "width": width, "height": height, "minAlpha": minimum, "maxAlpha": maximum,
    "transparent": transparent, "pixels": samples
]
do {
    let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
} catch { fail("Could not encode native pixel report") }
