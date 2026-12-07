// Offline TTS renderer (macOS system voices, AVSpeechSynthesizer).
// Writes one audio file per line plus the word marks the synthesizer itself reports
// (word position in the text + byte offset into the audio it produced), so lip-sync
// timing comes from the TTS engine, not from estimation.
//
// Usage (normally run via tools/render-audio.mjs):
//   swift tools/tts/render.swift <lines.json> <outDir> <voice name or identifier> [rate]
//   swift tools/tts/render.swift --list      (list English voices, best quality first)
//
// Note: on macOS 26 the toMarkerCallback of write(_:toBufferCallback:toMarkerCallback:) delivers
// nothing; word marks arrive through the delegate's willSpeak(marker) callback instead, with
// byteSampleOffset counted in BYTES of the output format.

import AVFoundation
import Foundation

struct Line: Codable { let id: String; let text: String }
struct WordMark: Codable { let location: Int; let length: Int; let byteOffset: Int }
struct Result: Codable {
  let id: String; let file: String
  let voiceName: String; let voiceIdentifier: String; let voiceQuality: Int
  let sampleRate: Double; let channels: Int; let bytesPerFrame: Int; let frames: Int64
  let rate: Float
  let words: [WordMark]
}

final class MarkCollector: NSObject, AVSpeechSynthesizerDelegate {
  var marks: [WordMark] = []
  func speechSynthesizer(_ s: AVSpeechSynthesizer, willSpeak marker: AVSpeechSynthesisMarker, utterance: AVSpeechUtterance) {
    if marker.mark == .word {
      marks.append(WordMark(location: marker.textRange.location, length: marker.textRange.length,
                            byteOffset: Int(marker.byteSampleOffset)))
    }
  }
}

let args = CommandLine.arguments
let englishVoices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("en") }

if args.count > 1 && args[1] == "--list" {
  for v in englishVoices.sorted(by: { $0.quality.rawValue > $1.quality.rawValue }) {
    print("\(v.quality.rawValue)\t\(v.language)\t\(v.name)\t\(v.identifier)")
  }
  exit(0)
}
guard args.count >= 4 else {
  FileHandle.standardError.write("usage: render.swift <lines.json> <outDir> <voice> [rate]\n".data(using: .utf8)!)
  exit(2)
}

let lines = try JSONDecoder().decode([Line].self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
let outDir = URL(fileURLWithPath: args[2])
let voiceQuery = args[3]
let rate: Float = args.count > 4 ? Float(args[4])! : AVSpeechUtteranceDefaultSpeechRate

guard let voice = englishVoices.first(where: { $0.identifier == voiceQuery })
                ?? englishVoices.first(where: { $0.name == voiceQuery }) else {
  FileHandle.standardError.write("voice not found: \(voiceQuery) (use --list)\n".data(using: .utf8)!)
  exit(1)
}

let synth = AVSpeechSynthesizer()
let collector = MarkCollector()
synth.delegate = collector
var results: [Result] = []

for line in lines {
  let utterance = AVSpeechUtterance(string: line.text)
  utterance.voice = voice
  utterance.rate = rate
  utterance.preUtteranceDelay = 0
  utterance.postUtteranceDelay = 0

  let url = outDir.appendingPathComponent("\(line.id).raw.caf")
  var file: AVAudioFile? = nil
  var format: AVAudioFormat? = nil
  var done = false
  collector.marks = []

  synth.write(utterance) { buffer in
    guard let pcm = buffer as? AVAudioPCMBuffer else { return }
    if pcm.frameLength == 0 { done = true; return }
    if file == nil {
      format = pcm.format
      file = try! AVAudioFile(forWriting: url, settings: pcm.format.settings,
                              commonFormat: pcm.format.commonFormat, interleaved: pcm.format.isInterleaved)
    }
    try! file!.write(from: pcm)
  }
  while !done { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }

  guard let f = file, let fmt = format else {
    FileHandle.standardError.write("no audio produced for \(line.id)\n".data(using: .utf8)!)
    exit(1)
  }
  let frames = f.length
  file = nil // close
  results.append(Result(id: line.id, file: url.lastPathComponent,
                        voiceName: voice.name, voiceIdentifier: voice.identifier, voiceQuality: voice.quality.rawValue,
                        sampleRate: fmt.sampleRate, channels: Int(fmt.channelCount),
                        bytesPerFrame: Int(fmt.streamDescription.pointee.mBytesPerFrame), frames: frames,
                        rate: rate, words: collector.marks))
}

let enc = JSONEncoder()
enc.outputFormatting = [.prettyPrinted, .sortedKeys]
try enc.encode(results).write(to: outDir.appendingPathComponent("render-raw.json"))
print("rendered \(results.count) lines with \(voice.name) (\(voice.identifier))")
