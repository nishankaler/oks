import Foundation
@main struct CheckStudioDots {
    static func main() throws {
        let folder = URL(fileURLWithPath: CommandLine.arguments[1])
        let expected = try String(contentsOf: folder.appendingPathComponent("fixture.txt"), encoding: .utf8)
        let data = try Data(contentsOf: folder.appendingPathComponent("frames.raw"))
        let visual = String(expected.split(separator: ":")[1])
        let size = 320 * 320
        precondition(!data.isEmpty && data.count % size == 0)
        var decoder = StudioDots(visual: visual)
        var wrong = StudioDots(visual: visual == "000000000000" ? "111111111111" : "000000000000")
        var first: Int?
        for i in 0..<data.count/size {
            let pixels = Array(data[i*size..<(i+1)*size])
            if let result = decoder.read(pixels, side: 320) {
                precondition(result == expected)
                if first == nil { first = i+1 }
            }
            precondition(wrong.read(pixels, side: 320) == nil)
        }
        guard let count = first else { print("Incomplete optical capture"); exit(1) }
        print("Decoded desktop animation in", count, "samples. Wrong request rejected.")
        let points = StudioDots.reveal(1300, scanMS: 3870, proof: expected)
        precondition(points.count == 72 && points.allSatisfy { $0.opacity == 1 && $0.glow == 0 })
    }
}
