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

    // The entire field uses one size and brightness.
    private static func centers(_ pixels: [UInt8], _ side: Int) -> [Point] {
        var image = pixels
        var queue = [Int]()
        var components = [(Point, Int)]()
        guard let peak = image.max(), peak > 75 else { return [] }
        let cut = UInt8(Int(peak) * 61 / 100)
        let lower = max(4, side * side / 25500), upper = side * side / 280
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

    // The positions and assignment match scan-dots.cjs. No point is
    // highlighted. The first 13 happen to be on the field's convex hull.
    private static let field: [Point] = [
        Point(0.94345, 0.14913), Point(0.89239, 0.44262), Point(0.57344, 0.77429),
        Point(0.03151, 0.99039), Point(-0.36672, 0.88481), Point(-0.7263, 0.61756),
        Point(-0.97431, 0.23036), Point(-0.93186, -0.12408), Point(-0.72679, -0.53998),
        Point(-0.22164, -0.89919), Point(0.13047, -0.95869), Point(0.45849, -0.863),
        Point(0.89078, -0.45931), Point(0.02928, -0.02389), Point(0.16289, 0.46992),
        Point(-0.43818, 0.15661), Point(0.38984, -0.36777), Point(0.47837, 0.12604),
        Point(-0.28232, -0.39358), Point(-0.23476, 0.4946), Point(0.09324, -0.58535),
        Point(0.70807, -0.15147), Point(-0.55369, -0.18443), Point(0.49056, 0.43351),
        Point(0.24409, 0.76258), Point(-0.41284, -0.65731), Point(-0.0473, 0.71949),
        Point(-0.67503, 0.32987), Point(0.59652, -0.57474), Point(-0.09013, 0.25358),
        Point(-0.01088, -0.32041), Point(-0.25964, -0.08211), Point(0.30097, -0.10027),
        Point(-0.69503, 0.04782), Point(-0.48924, 0.49317), Point(-0.14248, -0.66597),
        Point(0.20992, 0.15499), Point(0.70983, 0.25028), Point(0.35125, -0.62211),
        Point(-0.54208, -0.40606), Point(0.68528, -0.37969), Point(-0.37081, 0.66497),
        Point(0.50719, -0.09907), Point(0.69417, 0.52789), Point(0.19191, -0.28596),
        Point(-0.736, -0.32327), Point(0.21351, -0.77575), Point(-0.34848, 0.33078),
        Point(0.35805, 0.59346), Point(0.71568, 0.05291), Point(0.00909, -0.8011),
        Point(0.31121, 0.31279), Point(-0.04839, 0.44058), Point(-0.12903, 0.07272),
        Point(-0.20226, 0.81249), Point(-0.42897, -0.02218), Point(0.08112, 0.29078),
        Point(-0.87224, 0.08336), Point(-0.36813, -0.22691), Point(-0.11311, -0.47748),
        Point(-0.75296, -0.14809), Point(-0.12511, -0.18065), Point(0.24827, -0.48285),
        Point(0.84021, -0.04643), Point(0.09111, 0.83244), Point(-0.26162, 0.19091),
        Point(0.54248, 0.60523), Point(0.5637, -0.2677), Point(-0.51518, 0.33536),
        Point(0.81318, -0.27929), Point(0.11052, 0.65797), Point(-0.26844, -0.55207),
    ]
    private static let order: [Int] = [
        42, 36, 51, 56, 52, 29, 65, 53, 55, 31, 58, 61, 30, 44, 13, 32, 49, 17,
        37, 23, 48, 14, 70, 26, 19, 47, 68, 15, 33, 60, 22, 18, 71, 59, 20, 62,
        38, 16, 67, 21, 63, 0, 1, 43, 66, 2, 24, 64, 3, 54, 4, 41, 34, 5,
        27, 6, 57, 7, 45, 8, 39, 25, 9, 35, 50, 10, 46, 11, 28, 40, 12, 69,
    ]

    private static func boundary(_ points: [Point]) -> [Point] {
        let sorted = points.sorted { $0.x == $1.x ? $0.y < $1.y : $0.x < $1.x }
        func chain(_ list: [Point]) -> [Point] {
            var result: [Point] = []
            for p in list {
                while result.count >= 2 {
                    let a = result[result.count - 2], b = result[result.count - 1]
                    let cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
                    if cross > 0 { break }
                    result.removeLast()
                }
                result.append(p)
            }
            return Array(result.dropLast())
        }
        return chain(sorted) + chain(Array(sorted.reversed()))
    }

    // Perspective preserves the cyclic order of the boundary. Align that
    // irregular shape, then require a close fit at all 13 vertices.
    private static func rectify(_ points: [Point]) -> [Point]? {
        guard points.count == 72 else { return nil }
        let x = points.reduce(0.0) { $0 + $1.x } / 72
        let y = points.reduce(0.0) { $0 + $1.y } / 72
        let scale = points.map { hypot($0.x - x, $0.y - y) }.max() ?? 0
        guard scale > 12 else { return nil }
        let local = points.map { Point(($0.x - x) / scale, ($0.y - y) / scale) }
        var hull = boundary(local)
        guard hull.count == 13 else { return nil }
        for _ in hull.indices {
            if let result = project(hull, local) { return result }
            hull.append(hull.removeFirst())
        }
        return nil
    }

    private static func project(_ hull: [Point], _ local: [Point]) -> [Point]? {
        var m = Array(repeating: 0.0, count: 8 * 9)
        func add(_ row: [Double]) {
            for i in 0..<8 {
                for j in 0..<9 { m[i * 9 + j] += row[i] * row[j] }
            }
        }
        for (j, p) in hull.enumerated() {
            let q = field[j]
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
        for p in hull + local {
            let z = 1 + h[6] * p.x + h[7] * p.y
            guard z > 0.45, z < 1.55 else { return nil }
            let u = (h[0] * p.x + h[1] * p.y + h[2]) / z
            let v = (h[3] * p.x + h[4] * p.y + h[5]) / z
            if result.count < 13 {
                let q = field[result.count]
                guard hypot(u - q.x, v - q.y) < 0.036 else { return nil }
            }
            result.append(Point(u, v))
        }
        return Array(result.dropFirst(13))
    }

    // Displacement along a different axis per dot carries the bits.
    // Drift across that axis is decorative. Discard uncertain frames.
    private func decode(_ points: [Point]) -> (Int, Int)? {
        var bits = 0
        for i in 13..<53 {
            let center = Self.field[i]
            var nearest: Point?
            for p in points where hypot(p.x - center.x, p.y - center.y) < 0.071 {
                guard nearest == nil else { return nil }
                nearest = p
            }
            guard let p = nearest else { return nil }
            let a = Double(i) * 2.399963229728653
            let offset = (p.x - center.x) * cos(a) + (p.y - center.y) * sin(a)
            guard abs(offset) > 0.011 else { return nil }
            bits = bits * 2 + (offset > 0 ? 1 : 0)
        }
        guard bits >> 35 == 0b10110 else { return nil }
        let index = (bits >> 32) & 7, word = (bits >> 16) & 65535
        var crc = 65535
        for byte in visual.utf8.map(Int.init) + [index, word >> 8, word & 255] {
            crc ^= byte << 8
            for _ in 0..<8 {
                crc = ((crc << 1) ^ ((crc & 32768) == 0 ? 0 : 0x1021)) & 65535
            }
        }
        guard bits & 65535 == crc else { return nil }
        return (index, word)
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
            let start = field[order[i]]
            let target = [152.0, 193.0, 232.0][ring] / 312
            let size = [24.0, 13.0, 8.0][ring] / 312
            let slot = 2 * Double.pi * Double(j) / Double(n)
            let u = start.x + (target * cos(slot) - start.x) * settle
            let v = start.y + (target * sin(slot) - start.y) * settle
            let a = spin + 1.25 * (u * u + v * v - 0.38) * scatter
            return Dot(x: u * cos(a) - v * sin(a), y: u * sin(a) + v * cos(a),
                       r: 0.031 + (size - 0.031) * settle, opacity: 1, glow: 0)
        }
    }
}
