// Draws the OpenComs app icon: a tidy stack of folders on the app's green, following
// Apple's macOS icon grid (824 pt rounded tile inside a 1024 pt canvas).
//
//   swift scripts/make-icon.swift <out.iconset>
//   iconutil -c icns <out.iconset>
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AppIcon.iconset")
try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

func color(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: a)
}

/// A folder outline: body with a tab on the upper left. Origin at bottom-left of the body.
func folderPath(x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat, r: CGFloat) -> CGPath {
    let tabW = w * 0.38, tabH = h * 0.16
    let p = CGMutablePath()
    p.move(to: CGPoint(x: x + r, y: y))
    p.addLine(to: CGPoint(x: x + w - r, y: y))
    p.addQuadCurve(to: CGPoint(x: x + w, y: y + r), control: CGPoint(x: x + w, y: y))
    p.addLine(to: CGPoint(x: x + w, y: y + h - r))
    p.addQuadCurve(to: CGPoint(x: x + w - r, y: y + h), control: CGPoint(x: x + w, y: y + h))
    p.addLine(to: CGPoint(x: x + tabW + tabH * 0.9, y: y + h))
    p.addLine(to: CGPoint(x: x + tabW, y: y + h + tabH))
    p.addLine(to: CGPoint(x: x + r, y: y + h + tabH))
    p.addQuadCurve(to: CGPoint(x: x, y: y + h + tabH - r), control: CGPoint(x: x, y: y + h + tabH))
    p.addLine(to: CGPoint(x: x, y: y + r))
    p.addQuadCurve(to: CGPoint(x: x + r, y: y), control: CGPoint(x: x, y: y))
    p.closeSubpath()
    return p
}

func draw(size: Int) -> Data {
    let s = CGFloat(size) / 1024
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.scaleBy(x: s, y: s)

    // Tile with a soft drop shadow.
    let tile = CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: color(0x000000, 0.28))
    ctx.addPath(tile)
    ctx.setFillColor(color(0x2f6f5e))
    ctx.fillPath()
    ctx.restoreGState()

    // Vertical gradient inside the tile.
    ctx.saveGState()
    ctx.addPath(tile)
    ctx.clip()
    let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
                          colors: [color(0x4f9a80), color(0x245a4b)] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(grad, start: CGPoint(x: 512, y: 924), end: CGPoint(x: 512, y: 100), options: [])

    // Three folders, back to front, each a little lower and brighter: "neatly filed".
    let layers: [(dy: CGFloat, alpha: CGFloat)] = [(150, 0.35), (75, 0.6), (0, 1)]
    for (i, l) in layers.enumerated() {
        let w: CGFloat = 520 - CGFloat(2 - i) * 40
        let x = 512 - w / 2
        let path = folderPath(x: x, y: 250 + l.dy, w: w, h: 330, r: 34)
        ctx.saveGState()
        if i == 2 { ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 18, color: color(0x0b2a22, 0.35)) }
        ctx.addPath(path)
        ctx.setFillColor(color(0xffffff, l.alpha))
        ctx.fillPath()
        ctx.restoreGState()
    }
    // A check mark on the front folder.
    let check = CGMutablePath()
    check.move(to: CGPoint(x: 432, y: 418))
    check.addLine(to: CGPoint(x: 492, y: 360))
    check.addLine(to: CGPoint(x: 600, y: 470))
    ctx.addPath(check)
    ctx.setStrokeColor(color(0x2f6f5e))
    ctx.setLineWidth(46)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.strokePath()
    ctx.restoreGState()

    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .png, properties: [:])!
}

for base in [16, 32, 128, 256, 512] {
    try! draw(size: base).write(to: out.appendingPathComponent("icon_\(base)x\(base).png"))
    try! draw(size: base * 2).write(to: out.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
}
print(out.path)
