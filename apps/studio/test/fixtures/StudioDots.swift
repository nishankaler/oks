import Foundation

/// Optical transport only. The pinned Studio request still validates the full
/// nonce and requires Mac approval. Each instance belongs to one request.
public struct StudioDots: Sendable {
    public struct Dot: Sendable {
        public let x, y, r, opacity, glow: Double
    }
    private let visual: String
    private var chunks = [Int: Int]()
    public init(visual: String) { self.visual = visual }

    private struct Point: Sendable {
        var x, y: Double
        init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
    }

    // Every dot has the same radius. Use all 32 positions on the outside
    // orbit for registration, without separate markers or a special origin.
    private static func centers(_ pixels: [UInt8], _ side: Int) -> [Point] {
        var image = pixels
        var queue = [Int]()
        var components = [(Point, Int)]()
        guard let peak = image.max(), peak > 75 else { return [] }
        let cut = UInt8(Int(peak) * 61 / 100)
        let lower = side * side / 14000, upper = side * side / 280
        for i in image.indices where image[i] >= cut {
            image[i] = 0
            queue.removeAll(keepingCapacity: true)
            queue.append(i)
            var x0 = side, y0 = side, x1 = 0, y1 = 0, sx = 0, sy = 0, k = 0
            while k < queue.count {
                let j = queue[k], x = j % side, y = j / side
                k += 1
                x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
                sx += x; sy += y
                for next in [j - side, j + side, j - 1, j + 1] {
                    guard next >= 0, next < image.count, image[next] >= cut else { continue }
                    image[next] = 0
                    queue.append(next)
                }
            }
            let w = x1 - x0 + 1, h = y1 - y0 + 1
            if k >= lower, k <= upper, w * 2 >= h, h * 2 >= w, k * 2 > w * h {
                guard components.count < 200 else { return [] }
                components.append((Point(Double(sx) / Double(k), Double(sy) / Double(k)), k))
            }
        }
        guard components.count >= 72 else { return [] }
        let median = components.map { $0.1 }.sorted()[components.count / 2]
        let points = components.filter { $0.1 * 3 >= median && $0.1 <= median * 3 }.map { $0.0 }
        guard points.count >= 72 else { return [] }
        if points.count == 72 { return points }
        let x = points.map { $0.x }.sorted()[points.count / 2]
        let y = points.map { $0.y }.sorted()[points.count / 2]
        return Array(points.sorted { hypot($0.x - x, $0.y - y) < hypot($1.x - x, $1.y - y) }.prefix(72))
    }

    private static let orbit = (0..<32).map { j in
        let angle = Double(j) * Double.pi / 16
        return Point(0.91 * cos(angle), 0.91 * sin(angle))
    }

    // Fit the inverse perspective map from the full ring. Coordinates
    // are centered and scaled first so small handheld crops remain stable.
    private static func rectify(_ points: [Point]) -> [Point]? {
        guard points.count == 72 else { return nil }
        let x = points.reduce(0.0) { $0 + $1.x } / 72
        let y = points.reduce(0.0) { $0 + $1.y } / 72
        let sorted = points.sorted { hypot($0.x - x, $0.y - y) > hypot($1.x - x, $1.y - y) }
        let scale = hypot(sorted[15].x - x, sorted[15].y - y)
        guard scale > 12 else { return nil }
        let local = sorted.map { Point(($0.x - x) / scale, ($0.y - y) / scale) }
        let ring = local.prefix(32).sorted { atan2($0.y, $0.x) < atan2($1.y, $1.x) }
        var m = Array(repeating: 0.0, count: 8 * 9)
        func add(_ row: [Double]) {
            for i in 0..<8 {
                for j in 0..<9 { m[i * 9 + j] += row[i] * row[j] }
            }
        }
        for (j, p) in ring.enumerated() {
            let q = orbit[j]
            add([p.x, p.y, 1, 0, 0, 0, -q.x * p.x, -q.x * p.y, q.x])
            add([0, 0, 0, p.x, p.y, 1, -q.y * p.x, -q.y * p.y, q.y])
        }
        for k in 0..<8 {
            let pivot = m[k * 9 + k]
            guard pivot > 1e-7 else { return nil }
            for j in k..<9 { m[k * 9 + j] /= pivot }
            for i in 0..<8 where i != k {
                let value = m[i * 9 + k]
                for j in k..<9 { m[i * 9 + j] -= value * m[k * 9 + j] }
            }
        }
        let h = (0..<8).map { m[$0 * 9 + 8] }
        var result: [Point] = []
        for p in ring + local.dropFirst(32) {
            let z = 1 + h[6] * p.x + h[7] * p.y
            guard z > 0.45, z < 1.55 else { return nil }
            let u = (h[0] * p.x + h[1] * p.y + h[2]) / z
            let v = (h[3] * p.x + h[4] * p.y + h[5]) / z
            if result.count < 32 {
                let q = orbit[result.count]
                guard hypot(u - q.x, v - q.y) < 0.036 else { return nil }
            }
            result.append(Point(u, v))
        }
        return Array(result.dropFirst(32))
    }

    // A dot's displacement from its orbit encodes one bit. Frames in
    // transition are ignored. The prefix locates the start in every rotation.
    private func decode(_ points: [Point]) -> (Int, Int)? {
        var samples: [(Int, Double, Int)] = []
        for p in points {
            let d = hypot(p.x, p.y)
            let n = d < 0.48 ? 16 : 24
            let offset = d - (n == 16 ? 0.34 : 0.62)
            guard abs(offset) >= 0.016, abs(offset) < 0.077 else { return nil }
            let angle = atan2(p.y, p.x) / (2 * Double.pi)
            samples.append((n, angle, offset > 0 ? 1 : 0))
        }
        rotations: for start in 0..<32 {
            var bits = 0, occupied = 0
            for (n, angle, bit) in samples {
                let slot = (angle + 2 - Double(start) / 32) * Double(n)
                guard abs(slot.rounded() - slot) < 0.19 else { continue rotations }
                let j = Int(slot.rounded()) % n + (n == 16 ? 0 : 16)
                let flag = 1 << (39 - j)
                guard occupied & flag == 0 else { continue rotations }
                occupied |= flag
                if bit == 1 { bits |= flag }
            }
            guard bits >> 35 == 0b10110 else { continue }
            let index = (bits >> 32) & 7, word = (bits >> 16) & 65535
            var crc = 65535
            for byte in visual.utf8.map(Int.init) + [index, word >> 8, word & 255] {
                crc ^= byte << 8
                for _ in 0..<8 {
                    crc = ((crc << 1) ^ ((crc & 32768) == 0 ? 0 : 0x1021)) & 65535
                }
            }
            if bits & 65535 == crc { return (index, word) }
        }
        return nil
    }

    /// Pass unmirrored, square, row-major luminance. Never persist frames.
    public mutating func read(_ pixels: [UInt8], side: Int) -> String? {
        guard (160...768).contains(side), pixels.count == side * side, visual.utf8.count == 12,
              visual.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) }),
              let points = Self.rectify(Self.centers(pixels, side)),
              let (index, word) = decode(points) else { return nil }
        chunks[index] = word
        guard chunks.count == 8 else { return nil }
        let nonce = (0..<8).map { String(format: "%04X", chunks[$0]!) }.joined()
        return "OK1:" + visual + ":" + nonce
    }

    /// Same normalized coordinates and absolute timeline as the Mac sheet.
    public static func reveal(_ elapsedMS: Double) -> [Dot] {
        func ease(_ value: Double) -> Double {
            let t = max(0, min(1, value))
            return t * t * t * (10 + t * (-15 + 6 * t))
        }
        let t = max(0, min(1, elapsedMS / 1300))
        let settle = ease((t - 0.54) / 0.46)
        let scatter = ease((t - 0.20) / 0.35) * (1 - settle)
        let spin = 2 * Double.pi * t - sin(2 * Double.pi * t)
        return (0..<72).map { i in
            let ring = i < 16 ? 0 : i < 40 ? 1 : 2
            let n = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
            let from = [0.34, 0.62, 0.91][ring]
            let target = [152.0, 193.0, 232.0][ring] / 312
            let size = [24.0, 13.0, 8.0][ring] / 312
            let offset = sin((Double(i) + 0.5) * 2.399963229728653)
            let rho = from + 0.102 * offset * scatter + (target - from) * settle
            let twist = (0.17 * offset + [0.92, -0.34, -0.88][ring]) * scatter
            let angle = 2 * Double.pi * Double(j) / Double(n) + spin + twist
            return Dot(x: cos(angle) * rho, y: sin(angle) * rho,
                       r: 0.034 + (size - 0.034) * settle, opacity: 1, glow: 0)
        }
    }
}
