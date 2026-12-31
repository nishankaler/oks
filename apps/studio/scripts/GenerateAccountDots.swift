// Run from apps/studio, pointing at the current iOS checkout:
//   mkdir -p build
//   swiftc /path/to/openkey-ios/Shared/AgentContour.swift scripts/GenerateAccountDots.swift -o build/account-dots
//   build/account-dots > src/account-dots.mjs
@main
struct GenerateAccountDots {
    // One thousandth of a unit in a 230-unit viewBox.
    static func number(_ value: Double) -> String {
        let units = Int((value * 1000).rounded())
        return units % 1000 == 0 ? String(units / 1000) : String(Double(units) / 1000)
    }

    static func main() {
        let mark = DotFormation.mark
        print("""
        // Generated from Shared/AgentContour.swift. See scripts/GenerateAccountDots.swift.
        // The two opposite inner dots are reserved for the eyes.
        // prettier-ignore
        const mark = [
        """)
        for dot in mark {
            print("  [\(number(dot.x)), \(number(dot.y)), \(number(dot.radius))],")
        }
        print("""
        ]

        // All outlines share the same 70 dot weights, opacities and starting positions.
        export const eyeRadius = \(number(DotFormation.eyeRadius))
        const weights = [
        """)
        for (count, radius, opacity) in DotFormation.weights {
            print("  [\(count), \(number(radius)), \(number(opacity))],")
        }
        print("""
        ]
        const radii = weights.flatMap(([count, radius]) => Array(count).fill(radius))
        const alpha = weights.flatMap(([count, , opacity]) => Array(count).fill(opacity))

        function formation(spacing, eyes, points) {
          const dots = points.map(([x, y], i) => [x, y, radii[i]])
          return { spacing, eyes, origins: mark, dots, alpha }
        }

        // prettier-ignore
        export const formations = new Map([
        """)
        for outline in Outline.allCases {
            let pose = DotFormation(shape: outline, time: 0, phase: 0, response: 0)
            print("  ['\(outline.rawValue)', formation(\(number(pose.eyeX)), \(number(pose.eyeY)), [")
            var line = ""
            for i in mark.indices {
                let dot = pose.dot(i)
                let row = "[\(number(dot.x)),\(number(dot.y))],"
                if line.count + row.count > 102 {
                    print("    " + line)
                    line = ""
                }
                line += row
            }
            print("    " + line)
            print("  ])],")
        }
        print("])")
    }
}
