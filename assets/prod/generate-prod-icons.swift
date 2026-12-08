// Synara icon generator for the Stable, Canary and dev flavors.
// Source: the "Intelligence" mark (four petals) from the Synara logo Figma file.
// Run from the repository root: swift assets/prod/generate-prod-icons.swift
// Beta keeps its own generator in assets/beta.
import AppKit
import CoreGraphics
import Foundation

let root = FileManager.default.currentDirectoryPath
let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

func cg(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: a)
}

// Petal outlines and gradients in the Figma 512 frame; the mark spans 64...448.
struct Petal {
  let d: String
  let start: CGPoint
  let end: CGPoint
  let from: UInt32
  let to: UInt32
}

let petals: [Petal] = [
  Petal(d: "M64 170.667C64 110.933 110.933 64 170.667 64H234.667C248.889 64 256 71.1111 256 85.3333V104.533C256 183.467 183.467 247.467 104.533 247.467H85.3333C71.1111 247.467 64 240.356 64 226.133V170.667Z",
        start: CGPoint(x: 64, y: 64), end: CGPoint(x: 171.665, y: 251.787), from: 0xFFFFFF, to: 0xE4DFFF),
  Petal(d: "M288 85.3333C288 71.1111 295.111 64 309.333 64H349.867C405.333 64 448 108.8 448 164.267V209.067C448 221.867 441.6 228.267 428.8 228.267H392.533C330.667 228.267 288 185.6 288 123.733V85.3333Z",
        start: CGPoint(x: 288, y: 228.267), end: CGPoint(x: 452.21, y: 68.3221), from: 0xE4DFFF, to: 0x7955ED),
  Petal(d: "M64 302.933C64 290.133 70.4 283.733 83.2 283.733H119.467C181.333 283.733 224 326.4 224 388.267V426.667C224 440.889 216.889 448 202.667 448H162.133C106.667 448 64 403.2 64 347.733V302.933Z",
        start: CGPoint(x: 64, y: 448), end: CGPoint(x: 228.21, y: 288.055), from: 0x7955ED, to: 0xE4DFFF),
  Petal(d: "M448 341.333C448 401.067 401.067 448 341.333 448H277.333C263.111 448 256 440.889 256 426.667V407.467C256 328.533 328.533 264.533 407.467 264.533H426.667C440.889 264.533 448 271.644 448 285.867V341.333Z",
        start: CGPoint(x: 256, y: 448), end: CGPoint(x: 439.277, y: 256.198), from: 0xFFFFFF, to: 0xB4A5F5),
]

func parsePath(_ d: String) -> CGPath {
  let path = CGMutablePath()
  var cmds: [(Character, [CGFloat])] = []
  var current: Character? = nil
  var nums: [CGFloat] = []
  var token = ""
  func flushToken() { if !token.isEmpty { nums.append(CGFloat(Double(token)!)); token = "" } }
  for ch in d {
    if ch.isLetter {
      flushToken()
      if let c = current { cmds.append((c, nums)) }
      current = ch; nums = []
    } else if ch == "," || ch == " " { flushToken() } else { token.append(ch) }
  }
  flushToken()
  if let c = current { cmds.append((c, nums)) }
  var last = CGPoint.zero
  var start = CGPoint.zero
  for (cmd, a) in cmds {
    switch cmd {
    case "M": last = CGPoint(x: a[0], y: a[1]); start = last; path.move(to: last)
    case "L": last = CGPoint(x: a[0], y: a[1]); path.addLine(to: last)
    case "H": last = CGPoint(x: a[0], y: last.y); path.addLine(to: last)
    case "V": last = CGPoint(x: last.x, y: a[0]); path.addLine(to: last)
    case "C":
      let to = CGPoint(x: a[4], y: a[5])
      path.addCurve(to: to, control1: CGPoint(x: a[0], y: a[1]), control2: CGPoint(x: a[2], y: a[3])); last = to
    case "Z": path.closeSubpath(); last = start
    default: fatalError("unsupported path command \(cmd)")
    }
  }
  return path
}

enum MarkStyle { case gradient, white, black }
enum Background { case dark, white, image(String) }
enum Shape {
  case full        // edge-to-edge square
  case macTile     // macOS legacy dock tile: 824pt rounded square inset 100pt, soft shadow
  case rounded     // rounded square filling the canvas (favicons, Windows)
}

struct Spec {
  let shape: Shape
  let background: Background
  let mark: MarkStyle
  // Mark edge as a fraction of the tile edge.
  let markFraction: CGFloat
}

func drawMark(_ ctx: CGContext, in rect: CGRect, style: MarkStyle) {
  let s = rect.width / 384
  let t = CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: s, y: s).translatedBy(x: -64, y: -64)
  for petal in petals {
    var tt = t
    guard let p = parsePath(petal.d).copy(using: &tt) else { continue }
    ctx.saveGState()
    ctx.addPath(p)
    switch style {
    case .white: ctx.setFillColor(cg(0xFFFFFF)); ctx.fillPath()
    case .black: ctx.setFillColor(cg(0x000000)); ctx.fillPath()
    case .gradient:
      ctx.clip()
      let g = CGGradient(colorsSpace: sRGB, colors: [cg(petal.from), cg(petal.to)] as CFArray, locations: [0, 1])!
      ctx.drawLinearGradient(g, start: petal.start.applying(t), end: petal.end.applying(t), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    }
    ctx.restoreGState()
  }
}

func render(_ spec: Spec, size: Int) -> CGImage {
  let ss = size < 64 ? 4 : 2
  let px = size * ss
  let D = CGFloat(size)
  let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.translateBy(x: 0, y: CGFloat(px)); ctx.scaleBy(x: 1, y: -1); ctx.scaleBy(x: CGFloat(ss), y: CGFloat(ss))
  ctx.clear(CGRect(x: 0, y: 0, width: D, height: D))

  let tileRect: CGRect
  let tilePath: CGPath
  switch spec.shape {
  case .full:
    tileRect = CGRect(x: 0, y: 0, width: D, height: D)
    tilePath = CGPath(rect: tileRect, transform: nil)
  case .macTile:
    tileRect = CGRect(x: D * 100 / 1024, y: D * 100 / 1024, width: D * 824 / 1024, height: D * 824 / 1024)
    tilePath = CGPath(roundedRect: tileRect, cornerWidth: D * 185 / 1024, cornerHeight: D * 185 / 1024, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: D * 10 / 1024), blur: D * 28 / 1024, color: cg(0x000000, 0.22))
    ctx.addPath(tilePath); ctx.setFillColor(cg(0x0B0B10)); ctx.fillPath()
    ctx.restoreGState()
  case .rounded:
    tileRect = CGRect(x: 0, y: 0, width: D, height: D)
    tilePath = CGPath(roundedRect: tileRect, cornerWidth: D * 0.22, cornerHeight: D * 0.22, transform: nil)
  }

  ctx.saveGState()
  ctx.addPath(tilePath); ctx.clip()
  switch spec.background {
  case .dark:
    // A faint lift at the top keeps the tile from reading as a hole in the Dock.
    let g = CGGradient(colorsSpace: sRGB, colors: [cg(0x17161F), cg(0x0B0B10)] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(g, start: CGPoint(x: 0, y: tileRect.minY), end: CGPoint(x: 0, y: tileRect.maxY), options: [])
  case .white:
    ctx.setFillColor(cg(0xFFFFFF)); ctx.fill(tileRect)
  case .image(let path):
    let image = NSImage(contentsOfFile: root + "/" + path)!.cgImage(forProposedRect: nil, context: nil, hints: nil)!
    ctx.saveGState()
    ctx.translateBy(x: 0, y: tileRect.maxY + tileRect.minY); ctx.scaleBy(x: 1, y: -1)
    ctx.draw(image, in: tileRect)
    ctx.restoreGState()
  }
  if case .macTile = spec.shape, case .dark = spec.background {
    ctx.addPath(tilePath); ctx.setStrokeColor(cg(0xFFFFFF, 0.1)); ctx.setLineWidth(D * 3 / 1024); ctx.strokePath()
  }
  ctx.restoreGState()

  let m = tileRect.width * spec.markFraction
  drawMark(ctx, in: CGRect(x: tileRect.midX - m / 2, y: tileRect.midY - m / 2, width: m, height: m), style: spec.mark)
  return ctx.makeImage()!
}

func pngData(_ image: CGImage, size: Int, opaque: Bool = false) -> Data {
  let info = opaque ? CGImageAlphaInfo.noneSkipLast.rawValue : CGImageAlphaInfo.premultipliedLast.rawValue
  let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB, bitmapInfo: info)!
  ctx.interpolationQuality = .high
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
  let data = NSMutableData()
  let dest = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
  CGImageDestinationFinalize(dest)
  return data as Data
}

func write(_ data: Data, _ path: String) {
  try! data.write(to: URL(fileURLWithPath: root + "/" + path))
  print("wrote \(path)")
}

func png(_ spec: Spec, _ size: Int, _ path: String, opaque: Bool = false) {
  write(pngData(render(spec, size: size), size: size, opaque: opaque), path)
}

// ICO with PNG-compressed entries (Windows Vista+ and every browser read these).
func ico(_ spec: Spec, sizes: [Int], _ path: String) {
  let images = sizes.map { pngData(render(spec, size: $0), size: $0) }
  var out = Data()
  func u16(_ v: Int) { var x = UInt16(v).littleEndian; out.append(Data(bytes: &x, count: 2)) }
  func u32(_ v: Int) { var x = UInt32(v).littleEndian; out.append(Data(bytes: &x, count: 4)) }
  u16(0); u16(1); u16(sizes.count)
  var offset = 6 + 16 * sizes.count
  for (size, data) in zip(sizes, images) {
    out.append(UInt8(size >= 256 ? 0 : size)); out.append(UInt8(size >= 256 ? 0 : size))
    out.append(0); out.append(0); u16(1); u16(32); u32(data.count); u32(offset)
    offset += data.count
  }
  for data in images { out.append(data) }
  write(out, path)
}

// The main app icon: the black mark on white. The Dark choice keeps the white mark on near-black.
let mainFull = Spec(shape: .full, background: .white, mark: .black, markFraction: 0.56)
let mainTile = Spec(shape: .macTile, background: .white, mark: .black, markFraction: 0.56)
let monoTile = Spec(shape: .macTile, background: .dark, mark: .white, markFraction: 0.56)
let photoTile = Spec(shape: .macTile, background: .image("assets/prod/Synara-Custom.icon/Assets/background.png"), mark: .white, markFraction: 0.56)
let mainRounded = Spec(shape: .rounded, background: .white, mark: .black, markFraction: 0.62)
let photoRounded = Spec(shape: .rounded, background: .image("assets/prod/Synara-Custom.icon/Assets/background.png"), mark: .white, markFraction: 0.62)
// Favicons are read at 16-32px, so the mark fills more of the tile.
let favicon = Spec(shape: .rounded, background: .white, mark: .black, markFraction: 0.74)

// Icon Composer sources: a flat dark background layer and a transparent glyph layer.
func glyphLayer(_ style: MarkStyle) -> Data {
  let size = 1024
  let ctx = CGContext(data: nil, width: size * 2, height: size * 2, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.translateBy(x: 0, y: CGFloat(size * 2)); ctx.scaleBy(x: 1, y: -1); ctx.scaleBy(x: 2, y: 2)
  let m: CGFloat = 1024 * 0.56
  drawMark(ctx, in: CGRect(x: 512 - m / 2, y: 512 - m / 2, width: m, height: m), style: style)
  return pngData(ctx.makeImage()!, size: size)
}
write(pngData(render(Spec(shape: .full, background: .white, mark: .black, markFraction: 0), size: 1024), size: 1024, opaque: true),
      "assets/prod/Synara.icon/Assets/background.png")
write(glyphLayer(.black), "assets/prod/Synara.icon/Assets/glyph.png")
write(glyphLayer(.white), "assets/prod/Synara-Dark.icon/Assets/glyph.png")
write(glyphLayer(.white), "assets/prod/Synara-Custom.icon/Assets/glyph.png")

// Desktop sources the build stages per flavor (scripts/lib/brand-assets.ts).
png(mainFull, 1024, "assets/prod/black-macos-1024.png")
png(mainTile, 1024, "assets/prod/black-macos-legacy-1024.png")
png(mainFull, 1024, "assets/prod/black-universal-1024.png")
png(mainFull, 1024, "assets/prod/black-ios-1024.png", opaque: true)
ico(mainRounded, sizes: [16, 24, 32, 48, 64, 128, 256], "assets/prod/synara-black-windows.ico")
ico(favicon, sizes: [16, 32, 48], "assets/prod/synara-black-web-favicon.ico")
png(favicon, 16, "assets/prod/synara-black-web-favicon-16x16.png")
png(favicon, 32, "assets/prod/synara-black-web-favicon-32x32.png")
png(mainFull, 180, "assets/prod/synara-black-web-apple-touch-180.png", opaque: true)

// Dev builds share the production artwork.
png(mainFull, 1024, "assets/dev/blueprint-macos-1024.png")
png(mainFull, 1024, "assets/dev/blueprint-universal-1024.png")
png(mainFull, 1024, "assets/dev/blueprint-ios-1024.png", opaque: true)
ico(mainRounded, sizes: [16, 24, 32, 48, 64, 128, 256], "assets/dev/blueprint-windows.ico")
ico(favicon, sizes: [16, 32, 48], "assets/dev/blueprint-web-favicon.ico")
png(favicon, 16, "assets/dev/blueprint-web-favicon-16x16.png")
png(favicon, 32, "assets/dev/blueprint-web-favicon-32x32.png")
png(mainFull, 180, "assets/dev/blueprint-web-apple-touch-180.png", opaque: true)

// Committed desktop resources (used unpackaged and by the app-icon preference).
png(mainFull, 1024, "apps/desktop/resources/icon.png")
png(mainTile, 1024, "apps/desktop/resources/dock-icon.png")
png(monoTile, 1024, "apps/desktop/resources/dock-icon-dark.png")
png(photoTile, 1024, "apps/desktop/resources/app-icon-macos.png")
png(photoTile, 1024, "apps/desktop/resources/app-icon-linux.png")
ico(photoRounded, sizes: [16, 24, 32, 48, 64, 128, 256], "apps/desktop/resources/app-icon-windows.ico")
ico(mainRounded, sizes: [16, 24, 32, 48, 64, 128, 256], "apps/desktop/resources/icon.ico")
png(mainFull, 1024, "apps/desktop/resources/synara.png")
// The DMG window uses the previous 512px edge-to-edge rounded tile.
png(Spec(shape: .rounded, background: .white, mark: .black, markFraction: 0.54), 512, "apps/desktop/resources/dmgly/assets/app-icon.png")

// Web app.
png(mainTile, 256, "apps/web/public/app-icons/default.png")
png(monoTile, 256, "apps/web/public/app-icons/dark.png")
png(photoTile, 256, "apps/web/public/app-icons/icon-group-600-macos.png")
ico(favicon, sizes: [16, 32, 48], "apps/web/public/favicon.ico")
png(favicon, 16, "apps/web/public/favicon-16x16.png")
png(favicon, 32, "apps/web/public/favicon-32x32.png")
png(mainFull, 180, "apps/web/public/apple-touch-icon.png", opaque: true)
png(mainFull, 1024, "apps/web/public/synara.png")

// Marketing and profile sites.
png(mainFull, 2048, "apps/marketing/public/synara-icon.png")
png(mainFull, 256, "apps/marketing/src/app/icon.png")
png(mainFull, 180, "apps/marketing/src/app/apple-icon.png", opaque: true)
png(mainFull, 180, "apps/profiles/src/app/apple-icon.png", opaque: true)
ico(favicon, sizes: [16, 32, 48], "apps/profiles/public/favicon.ico")
