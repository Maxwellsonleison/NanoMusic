import Foundation
import AVFoundation
import CoreVideo
let output = URL(fileURLWithPath: CommandLine.arguments[1])
try? FileManager.default.removeItem(at: output)
let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 320, AVVideoHeightKey: 180])
let adapter = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB, kCVPixelBufferWidthKey as String: 320, kCVPixelBufferHeightKey as String: 180])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
for i in 0..<24 {
 while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.005) }
 var pixel: CVPixelBuffer?; CVPixelBufferCreate(kCFAllocatorDefault,320,180,kCVPixelFormatType_32ARGB,nil,&pixel)
 let buffer=pixel!;CVPixelBufferLockBaseAddress(buffer,[])
 let row=CVPixelBufferGetBytesPerRow(buffer), pointer=CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
 for y in 0..<180 { for x in 0..<320 {let offset=y*row+x*4;pointer[offset]=255;pointer[offset+1]=UInt8(20+x/5+i);pointer[offset+2]=UInt8(24+y/5);pointer[offset+3]=UInt8(65+(x+y)/8)} }
 CVPixelBufferUnlockBaseAddress(buffer,[]);adapter.append(buffer,withPresentationTime:CMTime(value:Int64(i),timescale:12))
}
input.markAsFinished();let semaphore=DispatchSemaphore(value:0);writer.finishWriting{semaphore.signal()};semaphore.wait();if writer.status != .completed {fatalError(String(describing:writer.error))}
