import Foundation

/// Optical transport only. The pinned Studio request still validates the full
/// nonce and requires Mac approval. Each instance belongs to one request.
public struct StudioDots: Sendable {
    public struct Dot: Sendable {
        public let x, y, r, opacity, glow: Double
    }
    private let visual: String
    private var chunks = [Int: String]()
    public init(visual: String) { self.visual = visual }

    private struct Point: Sendable {
        var x, y: Double
        init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
    }

    // Estimate the background and bright cores independently. A small
    // reflection in a corner can outshine the entire pairing pattern.
    private static func thresholds(_ pixels: [UInt8], side: Int, inset: Int = 0) -> [UInt8] {
        var histogram = [Int](repeating: 0, count: 256)
        // Sample one in four pixels for the histogram only.
        // Component extraction below always uses the full resolution.
        var samples = 0
        for y in inset..<(side - inset) {
            var i = y * side + inset
            let end = (y + 1) * side - inset
            while i < end {
                histogram[Int(pixels[i])] += 1
                samples += 1
                i += 4
            }
        }
        func percentileFromTop(_ count: Int) -> Int {
            var remaining = count
            for bin in histogram.indices.reversed() {
                remaining -= histogram[bin]
                if remaining <= 0 { return bin }
            }
            return 0
        }
        let background = percentileFromTop(samples / 2)
        let high = percentileFromTop(samples * 35 / 10_000)
        let range = high - background
        // A light desktop can dominate the median around a small dark
        // window. Meter once inside the centered canvas in that case. Keep
        // all geometry at full resolution and the same three-cut budget.
        if range < 40 && inset == 0 {
            return thresholds(pixels, side: side, inset: side * 5 / 16)
        }
        guard range >= 40 else { return [] }
        let normal = UInt8(background + range * 70 / 100)
        let bright = UInt8(background + range * 90 / 100)
        // In clipped footage even the decorative dots can be almost white.
        // Try at most three cuts. Stop at the first verified half.
        return high == 255 ? [255, bright, normal] : [normal, bright, UInt8(high)]
    }

    // Read only the bright cores. The softer pinpoints carry no data.
    private static func centers(_ pixels: [UInt8], _ side: Int, cut: UInt8) -> [Point] {
        var image = pixels
        var queue = [Int]()
        var components = [(Point, Int)]()
        let lower = max(3, side * side / 33000), upper = side * side / 280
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
                if y > 0 && image[j - side] >= cut { image[j - side] = 0; queue.append(j - side) }
                if y + 1 < side && image[j + side] >= cut { image[j + side] = 0; queue.append(j + side) }
                if x > 0 && image[j - 1] >= cut { image[j - 1] = 0; queue.append(j - 1) }
                if x + 1 < side && image[j + 1] >= cut { image[j + 1] = 0; queue.append(j + 1) }
            }
            let w = x1 - x0 + 1, h = y1 - y0 + 1
            if k >= lower, k <= upper, w * 2 >= h, h * 2 >= w, k * 2 > w * h {
                guard components.count < 200 else { return [] }
                components.append((Point(Double(sx) / Double(k), Double(sy) / Double(k)), k))
            }
        }
        guard components.count >= 72 else { return [] }
        // Even at full saturation a decorative dot has less than half
        // the area of a core. Estimate core size from the larger blobs.
        components.sort { $0.1 > $1.1 }
        let median = components[36].1
        var candidates = components.filter { $0.1 * 3 >= median && $0.1 <= median * 3 }
        guard candidates.count >= 72 else { return [] }
        if candidates.count > 72 {
            candidates.sort { abs($0.1 - median) < abs($1.1 - median) }
        }
        return candidates.prefix(72).map { $0.0 }
    }

    // The positions and assignment match scan-dots.cjs. The first 13 points lie on its convex hull.
    private static let field: [Point] = [
        Point(1.00853, 0.01066), Point(0.85504, 0.44179), Point(0.57243, 0.79623),
        Point(0.19032, 0.9572), Point(-0.40745, 0.90229), Point(-0.76131, 0.62828),
        Point(-0.94867, 0.23178), Point(-0.94613, -0.27587), Point(-0.78016, -0.61981),
        Point(-0.38595, -0.89415), Point(0.13899, -0.98357), Point(0.57581, -0.82611),
        Point(0.88583, -0.47046), Point(0.19128, -0.42587), Point(-0.46833, 0.01318),
        Point(-0.03791, 0.48673), Point(0.48611, 0.00032), Point(-0.27629, -0.44424),
        Point(0.40358, 0.43754), Point(-0.38747, 0.53508), Point(0.5365, -0.43442),
        Point(-0.60754, -0.30629), Point(-0.0783, -0.71842), Point(-0.63278, 0.29239),
        Point(-0.09885, 0.78739), Point(-0.7673, -0.03553), Point(0.73472, -0.15766),
        Point(0.72581, 0.17605), Point(0.27919, -0.70449), Point(0.21281, 0.66461),
        Point(-0.45645, -0.62839), Point(-0.39357, 0.25364), Point(0.48444, 0.22146),
        Point(0.61916, 0.54931), Point(0.49982, -0.21917), Point(-0.0316, -0.46955),
        Point(0.58852, -0.62471), Point(-0.40898, -0.22835), Point(-0.61207, 0.49491),
        Point(0.194, 0.43074), Point(-0.77523, -0.41207), Point(-0.30107, 0.72175),
        Point(-0.52108, 0.71164), Point(0.40451, 0.66763), Point(0.67909, 0.35324),
        Point(0.71514, -0.35525), Point(-0.607, -0.51669), Point(-0.22557, 0.4115),
        Point(-0.28322, -0.71609), Point(0.09001, -0.79806), Point(-0.74742, 0.14611),
        Point(0.35457, -0.5292), Point(0.07652, 0.82202), Point(0.82754, 0.02592),
        Point(0.12482, -0.60294), Point(0.35572, -0.31613), Point(-0.78766, 0.37737),
        Point(-0.15322, 0.60391), Point(-0.60557, -0.12305), Point(-0.75911, -0.2167),
        Point(0.2746, 0.81437), Point(0.01239, 0.64647), Point(-0.44657, -0.43724),
        Point(-0.57406, 0.13874), Point(0.64549, 0.0317), Point(-0.18494, -0.57861),
        Point(0.72966, -0.52207), Point(-0.17667, -0.84942), Point(0.23637, -0.85915),
        Point(-0.47122, 0.4011), Point(0.4439, -0.72948), Point(0.89138, -0.13712),
    ]
    private static let order: [Int] = [
        16, 32, 18, 39, 15, 47, 31, 63, 14, 37, 17, 65, 35, 13, 55, 34, 26, 64,
        44, 43, 29, 52, 61, 57, 19, 69, 23, 50, 58, 59, 21, 62, 48, 22, 49, 54,
        70, 51, 20, 45, 0, 53, 27, 1, 33, 2, 60, 3, 24, 41, 4, 42, 5, 38,
        56, 6, 25, 7, 40, 8, 46, 30, 9, 67, 10, 68, 28, 11, 36, 66, 12, 71,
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

    // At each readable pose, 44 points encode two signs each. Discard
    // ambiguous frames and accept only complete request-scoped halves.
    private func decode(_ points: [Point]) -> (Int, String)? {
        var bytes = [Int](repeating: 0, count: 11)
        for i in 13..<57 {
            let center = Self.field[i]
            var nearest: Point?
            for p in points where hypot(p.x - center.x, p.y - center.y) < 0.073 {
                guard nearest == nil else { return nil }
                nearest = p
            }
            guard let p = nearest else { return nil }
            let a = Double(i) * 2.399963229728653
            let x = p.x - center.x, y = p.y - center.y
            let u = x * cos(a) + y * sin(a), v = y * cos(a) - x * sin(a)
            guard abs(u) > 0.007, abs(v) > 0.007 else { return nil }
            let j = (i - 13) / 4
            bytes[j] = 4 * bytes[j] + (u > 0 ? 2 : 0) + (v > 0 ? 1 : 0)
        }
        guard bytes[0] >> 1 == 0b1011010 else { return nil }
        let index = bytes[0] & 1
        var crc = 65535
        for byte in visual.utf8.map(Int.init) + [index] + Array(bytes[1...8]) {
            crc ^= byte << 8
            for _ in 0..<8 {
                crc = ((crc << 1) ^ ((crc & 32768) == 0 ? 0 : 0x1021)) & 65535
            }
        }
        guard bytes[9] * 256 + bytes[10] == crc else { return nil }
        return (index, bytes[1...8].map { String(format: "%02X", $0) }.joined())
    }

    /// Pass unmirrored, square, row-major luminance. Never persist frames.
    public mutating func read(_ pixels: [UInt8], side: Int) -> String? {
        guard (160...768).contains(side), pixels.count == side * side, visual.utf8.count == 12,
              visual.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) }) else { return nil }
        for cut in Self.thresholds(pixels, side: side) {
            guard let points = Self.rectify(Self.centers(pixels, side, cut: cut)),
                  let (index, word) = decode(points) else { continue }
            chunks[index] = word
            guard let first = chunks[0], let second = chunks[1] else { return nil }
            return "OK1:" + visual + ":" + first + second
        }
        return nil
    }

    // Locally reconstruct the field from the scanned proof. Only an elapsed
    // time crosses the wire with the grant. Never send the pattern back.
    private static func halves(_ proof: String) -> ([Double], [[Int]])? {
        let parts = proof.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "OK1", parts[1].utf8.count == 12,
              parts[2].utf8.count == 32 else { return nil }
        let hex = Array((String(parts[1]) + String(parts[2])).utf8)
        func digit(_ byte: UInt8) -> Int? {
            if byte >= 48 && byte <= 57 { return Int(byte) - 48 }
            if byte >= 65 && byte <= 70 { return Int(byte) - 55 }
            return nil
        }
        var bytes: [Int] = []
        for i in stride(from: 0, to: hex.count, by: 2) {
            guard let a = digit(hex[i]), let b = digit(hex[i+1]) else { return nil }
            bytes.append(a * 16 + b)
        }
        let seed = bytes.prefix(6).map { Double($0) / 255 }
        var frames: [[Int]] = []
        for index in 0..<2 {
            let start = 6 + 8 * index
            let payload = Array(bytes[start..<(start + 8)])
            var crc = 65535
            for byte in parts[1].utf8.map(Int.init) + [index] + payload {
                crc ^= byte << 8
                for _ in 0..<8 {
                    crc = ((crc << 1) ^ ((crc & 32768) == 0 ? 0 : 0x1021)) & 65535
                }
            }
            frames.append([180 + index] + payload + [crc >> 8, crc & 255])
        }
        return (seed, frames)
    }

    private static func center(_ i: Int, _ bytes: [Int]) -> Point {
        let p = field[i]
        guard i >= 13 && i < 57 else { return p }
        let pair = (bytes[(i - 13) / 4] >> (6 - 2 * ((i - 13) % 4))) & 3
        let u = pair & 2 == 0 ? -0.025 : 0.025
        let v = pair & 1 == 0 ? -0.025 : 0.025
        let a = Double(i) * 2.399963229728653
        return Point(p.x + u * cos(a) - v * sin(a), p.y + u * sin(a) + v * cos(a))
    }

    /// Evaluate the live source at each display tick, including during the
    /// spin. The gathering curve starts and ends with zero added velocity.
    public static func reveal(_ elapsedMS: Double, scanMS: Int, proof: String) -> [Dot] {
        guard (0...65000).contains(scanMS), elapsedMS.isFinite,
              let (seed, frames) = halves(proof) else { return [] }
        let ms = min(1300, max(0, elapsedMS))
        let time = Double(scanMS) + ms
        let t = ms / 1300
        let f = t * t * t * (10 + t * (-15 + 6 * t))
        let spin = 2 * Double.pi * t - sin(2 * Double.pi * t)
        let p = time * Double.pi / (1560 + 140 * seed[0])
        let z = (1 - cos(p)) / 2
        let mix = z * z * (3 - 2 * z)
        let bend = pow(sin(p), 4.0)
        let phase = seed[1] * 6.28
        let drift = 0.11 * sin(p * 0.88 + phase)
        let scale = 1 + 0.035 * sin(p * 1.07 + seed[2] * 6.28)
        var points: [Dot] = []
        var cores: [Dot] = []
        points.reserveCapacity(432)
        cores.reserveCapacity(72)
        for i in 0..<72 {
            let ring = i < 16 ? 0 : i < 40 ? 1 : 2
            let n = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
            let slot = 2 * Double.pi * Double(j) / Double(n)
            let target = [152.0, 193.0, 232.0][ring] / 312
            let size = [24.0, 13.0, 8.0][ring] / 312
            let r = 0.026 + 0.002 * cos((Double(i) + 0.5) * 2.399963229728653)
            let first = center(order[i], frames[0]), last = center(order[i], frames[1])
            let x = first.x + (last.x - first.x) * mix
            let y = first.y + (last.y - first.y) * mix
            let angle = atan2(y, x)
            let radius = hypot(x, y)
            let wave = 3 * angle - p * 1.45 + phase
            let theta = angle + drift + bend * (0.56 * (radius - 0.73) + 0.043 * sin(wave))
            let distance = scale * radius + bend * 0.054 * cos(wave + radius * 3)
            let delta = atan2(sin(theta - slot), cos(theta - slot))
            let a = slot + spin + (1 - f) * delta
            let rho = distance + (target - distance) * f
            cores.append(Dot(x: cos(a) * rho, y: sin(a) * rho, r: r + (size - r) * f, opacity: 1, glow: 0))
            if t == 1 { continue }
            let seconds = time / 1000
            for k in 0..<5 {
                let q = Double(i + 72 * k + 1) * 2.399963229728653
                let depth = sin(q * 1.79)
                let offset = 0.43 * sin(q * 2.11) + 0.29 * sin(seconds * (0.67 + 0.19 * depth) + q)
                let radial = 0.205 * sin(q * 1.29 + seconds * (0.76 + 0.33 * depth))
                let d = 0.744 + radial + 0.06 * sin(3 * (slot + offset) - seconds * 1.61 + q)
                let direction = slot + spin + (1 - f) * offset
                let reach = d + (target - d) * f
                let light = 0.43 + 0.085 * depth
                points.append(Dot(x: cos(direction) * reach, y: sin(direction) * reach,
                                  r: 0.0108 + 0.0046 * depth, opacity: light + (1 - light) * f, glow: 0))
            }
        }
        if ms == 0 {
            let raw = cores
            for (j, index) in order.enumerated() { cores[index] = raw[j] }
        }
        return points + cores
    }
}
