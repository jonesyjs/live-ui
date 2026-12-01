// vpio: duplex audio through macOS Voice Processing I/O (the echo cancelling FaceTime uses).
//
// stdout: echo-cancelled microphone audio, 16 kHz mono signed 16-bit little-endian PCM.
// stdin:  framed messages from the bot:
//           'A' + UInt32 LE length + PCM (24 kHz mono s16le)  -> play it
//           'F' + UInt32 LE 0                                 -> flush (stop what's queued: barge-in)
// The bot's voice is played through the same voice-processing unit, so macOS removes it from the mic.
import AVFoundation
import Foundation

let inRate: Double = 16000
let debug = ProcessInfo.processInfo.environment["VPIO_DEBUG"] != nil
let outRate: Double = 24000
setvbuf(stdout, nil, _IONBF, 0)
func log(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }

let engine = AVAudioEngine()
let input = engine.inputNode
let output = engine.outputNode
_ = engine.mainMixerNode
do {
    try input.setVoiceProcessingEnabled(true)   // turns on echo cancelling for input and output
    if !output.isVoiceProcessingEnabled { try output.setVoiceProcessingEnabled(true) }
} catch {
    log("vpio: cannot enable voice processing: \(error)")
    exit(2)
}
input.isVoiceProcessingAGCEnabled = true
input.isVoiceProcessingBypassed = false
if #available(macOS 14.0, *) {
    // Don't duck the bot's own audio; keep it at normal volume.
    input.voiceProcessingOtherAudioDuckingConfiguration =
        AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
}

// Playback: bot audio -> player -> main mixer -> output (through the voice-processing unit)
let player = AVAudioPlayerNode()
let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: outRate, channels: 1, interleaved: false)!
engine.attach(player)
engine.connect(player, to: engine.mainMixerNode, format: playFormat)
engine.connect(engine.mainMixerNode, to: output, format: nil)
engine.prepare()

// Capture: mic (already echo-cancelled) -> 16 kHz mono Int16 -> stdout
let micFormat = input.outputFormat(forBus: 0)
let monoIn = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: micFormat.sampleRate, channels: 1, interleaved: false)!
let outFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: inRate, channels: 1, interleaved: true)!
let converter = AVAudioConverter(from: monoIn, to: outFmt)!
log("vpio: mic \(micFormat.sampleRate) Hz x\(micFormat.channelCount) ch")

input.installTap(onBus: 0, bufferSize: 1024, format: micFormat) { buf, _ in
    // take channel 0 (voice processing can report several channels)
    guard let ch0 = buf.floatChannelData?[0] else { return }
    let n = Int(buf.frameLength)
    if debug {
        var parts: [String] = []
        for c in 0..<Int(buf.format.channelCount) {
            let d = buf.floatChannelData![c]; var acc: Float = 0
            for i in 0..<n { acc += d[i]*d[i] }
            parts.append(String(format: "%.4f", (acc/Float(n)).squareRoot()))
        }
        log("ch " + parts.joined(separator: " "))
    }
    guard let mono = AVAudioPCMBuffer(pcmFormat: monoIn, frameCapacity: AVAudioFrameCount(n)) else { return }
    mono.frameLength = AVAudioFrameCount(n)
    mono.floatChannelData![0].update(from: ch0, count: n)
    let cap = AVAudioFrameCount(Double(n) * inRate / micFormat.sampleRate + 32)
    guard let out = AVAudioPCMBuffer(pcmFormat: outFmt, frameCapacity: cap) else { return }
    var fed = false
    var err: NSError?
    converter.convert(to: out, error: &err) { _, status in
        if fed { status.pointee = .noDataNow; return nil }
        fed = true; status.pointee = .haveData; return mono
    }
    if err == nil, out.frameLength > 0, let p = out.int16ChannelData?[0] {
        FileHandle.standardOutput.write(Data(bytes: p, count: Int(out.frameLength) * 2))
    }
}

do { try engine.start() } catch { log("vpio: engine start failed: \(error)"); exit(3) }
player.play()
log("vpio: ready")

// stdin reader: framed audio / flush
let stdinHandle = FileHandle.standardInput
func readExactly(_ n: Int) -> Data? {
    var d = Data()
    while d.count < n {
        let chunk = stdinHandle.readData(ofLength: n - d.count)
        if chunk.isEmpty { return nil }
        d.append(chunk)
    }
    return d
}
let q = DispatchQueue(label: "stdin")
q.async {
    while true {
        guard let head = readExactly(5) else { exit(0) }
        let kind = head[0]
        let len = Int(head[1]) | Int(head[2]) << 8 | Int(head[3]) << 16 | Int(head[4]) << 24
        let body = len > 0 ? (readExactly(len) ?? Data()) : Data()
        if kind == UInt8(ascii: "F") {
            player.stop(); player.play()
            continue
        }
        let frames = body.count / 2
        guard frames > 0, let pb = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(frames)) else { continue }
        pb.frameLength = AVAudioFrameCount(frames)
        body.withUnsafeBytes { raw in
            let s = raw.bindMemory(to: Int16.self)
            let f = pb.floatChannelData![0]
            for i in 0..<frames { f[i] = Float(Int16(littleEndian: s[i])) / 32768.0 }
        }
        player.scheduleBuffer(pb, completionHandler: nil)
    }
}
RunLoop.main.run()
