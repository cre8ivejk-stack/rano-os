// 라노 OS 회의 받아쓰기 보조 프로그램 (맥 전용, macOS 26 이상).
// 맥에 들어 있는 받아쓰기(SpeechAnalyzer)로 소리를 글로 바꾼다. 소리는 이 맥 밖으로 나가지 않는다.
//
// 쓰는 법
//   rano-transcribe --check [--locale ko-KR]   받아쓰기를 쓸 수 있는지 확인(필요하면 언어 자료를 내려받음)
//   rano-transcribe --file 소리파일 [--locale]   소리 파일 하나를 받아씀(시험용)
//   rano-transcribe [--locale ko-KR]            표준 입력으로 16kHz·한 채널·16비트 소리를 받아 받아씀. 입력이 닫히면 마무리
// 결과는 표준 출력에 한 줄에 하나씩 JSON 으로 낸다.
//   {"type":"status","state":"downloading"|"ready"}
//   {"type":"text","final":true|false,"start":초,"end":초,"text":"..."}  (확정 글에는 "words":[{"start","end","text"}] 도 붙음)
//   {"type":"error","code":"...","message":"..."}
//   {"type":"done"}
import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj),
    let line = String(data: data, encoding: .utf8)
  else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func fail(_ code: String, _ message: String, _ status: Int32) -> Never {
  emit(["type": "error", "code": code, "message": message])
  exit(status)
}

/// 낱말마다의 시각. 시각이 없는 조각(빈칸·문장 부호)은 앞 낱말에 붙인다
func words(_ text: AttributedString) -> [[String: Any]] {
  var out: [[String: Any]] = []
  for run in text.runs {
    let piece = String(text[run.range].characters)
    if let t = run.audioTimeRange {
      out.append(["start": t.start.seconds, "end": t.end.seconds, "text": piece])
    } else if let last = out.last, let before = last["text"] as? String {
      out[out.count - 1]["text"] = before + piece
    }
  }
  return out
}

@main
struct RanoTranscribe {
  static func main() async {
    var localeId = "ko-KR"
    var filePath: String?
    var checkOnly = false
    var args = Array(CommandLine.arguments.dropFirst())
    while !args.isEmpty {
      let a = args.removeFirst()
      switch a {
      case "--check": checkOnly = true
      case "--locale": if !args.isEmpty { localeId = args.removeFirst() }
      case "--file": if !args.isEmpty { filePath = args.removeFirst() }
      default: break
      }
    }

    guard SpeechTranscriber.isAvailable else {
      fail("unavailable", "이 맥에서는 맥 안 받아쓰기를 쓸 수 없어요.", 2)
    }
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: localeId)) else {
      fail("locale", "맥 안 받아쓰기가 이 언어(\(localeId))를 지원하지 않아요.", 3)
    }
    let transcriber = SpeechTranscriber(
      locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults],
      attributeOptions: [.audioTimeRange])

    do {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        emit(["type": "status", "state": "downloading"])
        try await request.downloadAndInstall()
      }
    } catch {
      fail("assets", "받아쓰기 언어 자료를 준비하지 못했어요: \(error.localizedDescription)", 4)
    }
    if checkOnly {
      emit(["type": "status", "state": "ready"])
      emit(["type": "done"])
      exit(0)
    }

    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let results = Task {
      do {
        for try await r in transcriber.results {
          let text = String(r.text.characters)
          var line: [String: Any] = [
            "type": "text", "final": r.isFinal, "start": r.range.start.seconds,
            "end": r.range.end.seconds, "text": text,
          ]
          if r.isFinal { line["words"] = words(r.text) }
          emit(line)
        }
      } catch {
        emit(["type": "error", "code": "results", "message": error.localizedDescription])
      }
    }

    do {
      if let filePath {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: filePath))
        emit(["type": "status", "state": "ready"])
        if let last = try await analyzer.analyzeSequence(from: file) {
          try await analyzer.finalizeAndFinish(through: last)
        } else {
          await analyzer.cancelAndFinishNow()
        }
      } else {
        try await streamStdin(analyzer: analyzer, transcriber: transcriber)
      }
    } catch {
      fail("analyze", "받아쓰는 중 문제가 생겼어요: \(error.localizedDescription)", 5)
    }
    await results.value
    emit(["type": "done"])
    exit(0)
  }

  static func streamStdin(analyzer: SpeechAnalyzer, transcriber: SpeechTranscriber) async throws {
    guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
      fail("format", "받아쓰기에 맞는 소리 형식을 찾지 못했어요.", 6)
    }
    guard
      let source = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
      let converter = AVAudioConverter(from: source, to: target)
    else {
      fail("format", "소리 형식을 바꿀 준비를 하지 못했어요.", 6)
    }
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    try await analyzer.start(inputSequence: stream)
    emit(["type": "status", "state": "ready"])

    // 표준 입력은 막히는 읽기라 따로 돌린다. 입력이 닫히면(빈 데이터) 끝.
    let reader = Task.detached {
      var leftover = Data()
      let handle = FileHandle.standardInput
      while true {
        let chunk = handle.availableData
        if chunk.isEmpty { break }
        leftover.append(chunk)
        let usable = leftover.count - (leftover.count % 2)
        if usable == 0 { continue }
        let bytes = leftover.prefix(usable)
        leftover = Data(leftover.dropFirst(usable))
        let frames = AVAudioFrameCount(usable / 2)
        guard let input = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: frames) else { continue }
        input.frameLength = frames
        bytes.withUnsafeBytes { raw in
          if let dst = input.int16ChannelData?[0], let src = raw.baseAddress {
            memcpy(dst, src, usable)
          }
        }
        let ratio = target.sampleRate / source.sampleRate
        let capacity = AVAudioFrameCount(Double(frames) * ratio) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { continue }
        var given = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
          if given {
            status.pointee = .noDataNow
            return nil
          }
          given = true
          status.pointee = .haveData
          return input
        }
        if error == nil && output.frameLength > 0 {
          continuation.yield(AnalyzerInput(buffer: output))
        }
      }
      continuation.finish()
    }
    await reader.value
    try await analyzer.finalizeAndFinishThroughEndOfInput()
  }
}
