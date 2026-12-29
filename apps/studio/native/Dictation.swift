import Foundation
import AVFoundation
import Speech

// Signed 16 kHz mono samples arrive over stdin. Audio stays in memory.
@main
struct Dictation {
    static func main() async {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            do {
                try await transcribe()
                return
            } catch {
                exit(1)
            }
        }
        #endif
        exit(2)
    }

    #if compiler(>=6.2)
    @available(macOS 26.0, *)
    static func transcribe() async throws {
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current),
              await DictationTranscriber.installedLocales.contains(locale) else { exit(2) }
        let module = DictationTranscriber(locale: locale, preset: .longDictation)
        let analyzer = SpeechAnalyzer(modules: [module])
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let frames = AVAudioFrameCount(data.count / 2)
        guard frames > 0,
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
              let channel = buffer.int16ChannelData?[0] else { exit(1) }
        buffer.frameLength = frames
        data.copyBytes(to: UnsafeMutableRawBufferPointer(start: channel, count: data.count))
        let input = AsyncStream<AnalyzerInput> { stream in
            stream.yield(AnalyzerInput(buffer: buffer))
            stream.finish()
        }
        let transcript = Task {
            var text = ""
            for try await result in module.results {
                text += String(result.text.characters)
            }
            return text
        }
        try await analyzer.start(inputSequence: input)
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        print(try await transcript.value)
    }
    #endif
}
