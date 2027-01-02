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
    private static let samples: [Point] = (0..<68).map { i in
        let (count, offset, radius): (Int, Int, Double) =
            i < 12 ? (12, 0, 0.32) : i < 36 ? (24, 12, 0.60) : (32, 36, 0.89)
        let a = (Double(i - offset) + 0.5) * 2 * Double.pi / Double(count)
        return Point(0.5 + radius * cos(a) / 1.56, 0.5 + radius * sin(a) / 1.56)
    }

    // Four large beacons define the perspective transform. Keep a small
    // candidate list so a bright reflection outside the mark can be ignored.
    private static func anchors(_ pixels: [UInt8], _ side: Int) -> [Point] {
        var image = pixels
        var queue = [Int]()
        var components = [(Point, Int)]()
        guard let peak = image.max(), peak > 75 else { return [] }
        let cut = UInt8(Int(peak) * 61 / 100)
        let lower = side * side / 2400, upper = side * side / 64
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
                components.append((Point(Double(sx) / Double(k), Double(sy) / Double(k)), k))
            }
        }
        return components.sorted { $0.1 > $1.1 }.prefix(7).map { $0.0 }
    }

    // Compare the areas of neighboring white dots. A ring of samples
    // between their two radii remains legible without blinking or color.
    private static let rim: [Point] = (0..<12).map { i in
        let angle = Double(i) * Double.pi / 6
        return Point(cos(angle) * 0.037 / 1.56, sin(angle) * 0.037 / 1.56)
    }

    private func decode(_ p: [Point], _ image: [UInt8], _ side: Int) -> (Int, Int)? {
        let a = p[0], b = p[1], c = p[2], d = p[3]
        let xx = b.x - c.x, xy = d.x - c.x, yx = b.y - c.y, yy = d.y - c.y
        let dx = a.x - b.x + c.x - d.x, dy = a.y - b.y + c.y - d.y
        let det = xx * yy - xy * yx
        guard abs(det) > Double(side * side) * 0.045 else { return nil }
        let g = (dx * yy - xy * dy) / det, h = (xx * dy - dx * yx) / det
        guard abs(g) < 0.45, abs(h) < 0.45 else { return nil }
        let u = b.x - a.x + g * b.x, v = d.x - a.x + h * d.x
        let s = b.y - a.y + g * b.y, t = d.y - a.y + h * d.y
        func area(_ center: Point) -> Int? {
            var total = 0
            for offset in Self.rim {
                let px = center.x + offset.x, py = center.y + offset.y
                let z = 1 + g * px + h * py
                guard z > 0.25 else { return nil }
                let x = Int(((a.x + u * px + v * py) / z).rounded())
                let y = Int(((a.y + s * px + t * py) / z).rounded())
                guard x >= 0, x < side, y >= 0, y < side else { return nil }
                total += Int(image[y * side + x])
            }
            return total / Self.rim.count
        }
        var bits = 0
        for i in stride(from: 0, to: 68, by: 2) {
            guard let first = area(Self.samples[i]), let second = area(Self.samples[i+1]),
                  abs(first - second) >= 25 else { return nil }
            bits = bits * 2 + (first > second ? 1 : 0)
        }
        let index = bits >> 31, word = (bits >> 15) & 65535
        var crc = 65535
        for byte in visual.utf8.map(Int.init) + [index, word >> 8, word & 255] {
            crc ^= byte << 8
            for _ in 0..<8 {
                crc = ((crc << 1) ^ ((crc & 32768) == 0 ? 0 : 0x1021)) & 65535
            }
        }
        guard (bits & 32767) == (crc & 32767) else { return nil }
        return (index, word)
    }

    /// Pass an unmirrored, square, row-major 8-bit luminance crop. Never
    /// retain frames or share candidates across different pairing sessions.
    public mutating func read(_ pixels: [UInt8], side: Int) -> String? {
        guard (160...768).contains(side), pixels.count == side * side, visual.utf8.count == 12,
              visual.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) }) else { return nil }
        let points = Self.anchors(pixels, side)
        guard points.count >= 4 else { return nil }
        for i in 3..<points.count {
            for j in 2..<i {
                for k in 1..<j {
                    for m in 0..<k {
                        var p = [points[m], points[k], points[j], points[i]]
                        let x = p.reduce(0.0) { $0 + $1.x } / 4
                        let y = p.reduce(0.0) { $0 + $1.y } / 4
                        p.sort { atan2($0.y - y, $0.x - x) < atan2($1.y - y, $1.x - x) }
                        for _ in 0..<4 {
                            if let (index, word) = decode(p, pixels, side) {
                                chunks[index] = word
                                guard chunks.count == 8 else { return nil }
                                let nonce = (0..<8).map { String(format: "%04X", chunks[$0]!) }.joined()
                                return "OK1:" + visual + ":" + nonce
                            }
                            p.append(p.removeFirst())
                        }
                    }
                }
            }
        }
        return nil
    }

    /// Same normalized coordinates and absolute timeline as the Mac sheet.
    public static func reveal(_ elapsedMS: Double) -> [Dot] {
        (0..<72).map { i in
            let ring = i < 16 ? 0 : i < 40 ? 1 : 2
            let n = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
            let q = j / (n / 4), slot = j % (n / 4)
            let donor = slot == 0
            let startRing = donor ? ring + 1 : ring
            let startCount = [12.0, 24, 32, 4][startRing]
            let k = [0, 2, 3, 0][startRing] + slot
            let from = Double(q) * Double.pi / 2 + (Double(k) + 0.5) * 2 * Double.pi / startCount
            let to = 2 * Double.pi * Double(j) / Double(n)
            let t = min(1, max(0, elapsedMS / 1300))
            let f = t * t * t * (10 + t * (-15 + 6 * t))
            let source = [0.32, 0.60, 0.89, 0.78 * sqrt(2.0)][startRing]
            let target = [152.0, 193.0, 232.0][ring] / 312
            let rho = source + f * (target - source)
            let angle = from + f * (to - from)
            let size = [24.0, 13.0, 8.0][ring] / 312
            let initial = startRing == 3 ? 0.078 : 0.0402
            return Dot(x: cos(angle) * rho, y: sin(angle) * rho,
                       r: initial + (size - initial) * f, opacity: 1, glow: 0)
        }
    }
}
