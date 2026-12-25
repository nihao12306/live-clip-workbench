import Foundation
import Vision
import CoreImage
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Usage: person-cutout-darwin <input> <output.png> [strokePx=16] [beautyStrength=0.65]
let args = CommandLine.arguments
guard args.count >= 3 else {
    fputs("Usage: person-cutout-darwin <input> <output.png> [strokePx] [beautyStrength]\n", stderr)
    exit(1)
}
let inputPath = args[1]
let outputPath = args[2]
let strokePx: CGFloat = args.count >= 4 ? CGFloat(Double(args[3]) ?? 16.0) : 16.0
let beautyStrength: CGFloat = args.count >= 5 ? max(0.0, min(1.0, CGFloat(Double(args[4]) ?? 0.65))) : 0.65

let inputUrl = URL(fileURLWithPath: inputPath)
guard let ciOriginal = CIImage(contentsOf: inputUrl) else {
    fputs("Failed to load input image: \(inputPath)\n", stderr)
    exit(2)
}

let extent = ciOriginal.extent
let ciContext = CIContext(options: [.useSoftwareRenderer: false])
let imgW = Int(extent.width)
let imgH = Int(extent.height)

// 1. Run Apple Vision accurate person segmentation + face landmarks in one pass
let segRequest = VNGeneratePersonSegmentationRequest()
segRequest.qualityLevel = .accurate
segRequest.outputPixelFormat = kCVPixelFormatType_OneComponent8

let faceRequest = VNDetectFaceLandmarksRequest()

let handler = VNImageRequestHandler(ciImage: ciOriginal, options: [:])
do {
    var reqs: [VNRequest] = [segRequest]
    if beautyStrength > 0.01 {
        reqs.append(faceRequest)
    }
    try handler.perform(reqs)
} catch {
    fputs("Vision processing failed: \(error)\n", stderr)
    exit(3)
}

guard let segObs = segRequest.results?.first as? VNPixelBufferObservation else {
    fputs("No person segmentation result returned\n", stderr)
    exit(4)
}

// Helper: convert normalized Vision face-landmark point to CGContext (bottom-left origin)
func landmarkPointsInImage(_ region: VNFaceLandmarkRegion2D?, faceBox: CGRect, w: CGFloat, h: CGFloat) -> [CGPoint] {
    guard let region = region, region.pointCount > 0 else { return [] }
    return region.normalizedPoints.map { pt in
        let nx = faceBox.origin.x + pt.x * faceBox.size.width
        let ny = faceBox.origin.y + pt.y * faceBox.size.height
        return CGPoint(x: nx * w, y: ny * h)
    }
}

func fillPolygon(_ ctx: CGContext, _ pts: [CGPoint], expandScale: CGFloat = 1.0) {
    guard pts.count >= 3 else { return }
    var cx: CGFloat = 0
    var cy: CGFloat = 0
    for p in pts { cx += p.x; cy += p.y }
    cx /= CGFloat(pts.count)
    cy /= CGFloat(pts.count)

    ctx.beginPath()
    for (i, p) in pts.enumerated() {
        let ep = CGPoint(x: cx + (p.x - cx) * expandScale, y: cy + (p.y - cy) * expandScale)
        if i == 0 { ctx.move(to: ep) } else { ctx.addLine(to: ep) }
    }
    ctx.closePath()
    ctx.fillPath()
}

// 2. Apply natural studio face beauty retouching (skin smoothing + even brightening + under-eye lift)
//    while protecting eyes, glasses, eyebrows, lips, and hair crispness!
var ciInput = ciOriginal
if beautyStrength > 0.01, let faces = faceRequest.results, !faces.isEmpty {
    let graySpace = CGColorSpaceCreateDeviceGray()
    var skinMaskBytes = [UInt8](repeating: 0, count: imgW * imgH)
    var detailMaskBytes = [UInt8](repeating: 0, count: imgW * imgH)

    if let skinCtx = CGContext(
        data: &skinMaskBytes,
        width: imgW,
        height: imgH,
        bitsPerComponent: 8,
        bytesPerRow: imgW,
        space: graySpace,
        bitmapInfo: CGImageAlphaInfo.none.rawValue
    ), let detailCtx = CGContext(
        data: &detailMaskBytes,
        width: imgW,
        height: imgH,
        bitsPerComponent: 8,
        bytesPerRow: imgW,
        space: graySpace,
        bitmapInfo: CGImageAlphaInfo.none.rawValue
    ) {
        let fw = CGFloat(imgW)
        let fh = CGFloat(imgH)
        var maxFaceWidth: CGFloat = 120

        for face in faces {
            let box = face.boundingBox
            let facePixelW = box.width * fw
            let facePixelH = box.height * fh
            if facePixelW > maxFaceWidth { maxFaceWidth = facePixelW }

            // Draw facial skin oval (slightly expanded up for forehead & down for chin/neck)
            skinCtx.setFillColor(gray: 1.0, alpha: 1.0)
            if let contour = face.landmarks?.faceContour, contour.pointCount >= 5 {
                var poly = landmarkPointsInImage(contour, faceBox: box, w: fw, h: fh)
                // Close top forehead arc gracefully above eyebrows
                let firstPt = poly.first!
                let lastPt = poly.last!
                let midTopX = (firstPt.x + lastPt.x) * 0.5
                let topY = min(fh - 2, max(firstPt.y, lastPt.y) + facePixelH * 0.34)
                let leftTemple = CGPoint(x: firstPt.x + facePixelW * 0.06, y: topY - facePixelH * 0.06)
                let centerForehead = CGPoint(x: midTopX, y: topY)
                let rightTemple = CGPoint(x: lastPt.x - facePixelW * 0.06, y: topY - facePixelH * 0.06)
                poly.append(rightTemple)
                poly.append(centerForehead)
                poly.append(leftTemple)
                fillPolygon(skinCtx, poly, expandScale: 1.02)

                // Soft neck oval directly under chin
                let chinX = (box.origin.x + box.width * 0.5) * fw
                let chinY = box.origin.y * fh
                let neckRect = CGRect(
                    x: chinX - facePixelW * 0.28,
                    y: max(0, chinY - facePixelH * 0.24),
                    width: facePixelW * 0.56,
                    height: facePixelH * 0.30
                )
                skinCtx.fillEllipse(in: neckRect)
            } else {
                let faceRect = CGRect(
                    x: box.origin.x * fw,
                    y: box.origin.y * fh,
                    width: facePixelW,
                    height: facePixelH * 1.12
                )
                skinCtx.fillEllipse(in: faceRect)
            }

            // Cut out eyes (with generous margin for eyelashes & glasses), eyebrows, and lips so they stay sharp!
            skinCtx.setFillColor(gray: 0.0, alpha: 1.0)
            detailCtx.setFillColor(gray: 1.0, alpha: 1.0)
            if let lm = face.landmarks {
                let lEye = landmarkPointsInImage(lm.leftEye, faceBox: box, w: fw, h: fh)
                let rEye = landmarkPointsInImage(lm.rightEye, faceBox: box, w: fw, h: fh)
                let lBrow = landmarkPointsInImage(lm.leftEyebrow, faceBox: box, w: fw, h: fh)
                let rBrow = landmarkPointsInImage(lm.rightEyebrow, faceBox: box, w: fw, h: fh)
                let lips = landmarkPointsInImage(lm.outerLips, faceBox: box, w: fw, h: fh)

                fillPolygon(skinCtx, lEye, expandScale: 1.55)
                fillPolygon(skinCtx, rEye, expandScale: 1.55)
                fillPolygon(skinCtx, lBrow, expandScale: 1.35)
                fillPolygon(skinCtx, rBrow, expandScale: 1.35)
                fillPolygon(skinCtx, lips, expandScale: 1.18)

                fillPolygon(detailCtx, lEye, expandScale: 1.45)
                fillPolygon(detailCtx, rEye, expandScale: 1.45)
                fillPolygon(detailCtx, lBrow, expandScale: 1.25)
                fillPolygon(detailCtx, rBrow, expandScale: 1.25)
                fillPolygon(detailCtx, lips, expandScale: 1.10)
            }
        }

        if let skinCg = skinCtx.makeImage(), let detailCg = detailCtx.makeImage() {
            let featherRadius = max(10.0, min(28.0, maxFaceWidth * 0.055))
            let skinCiMask = CIImage(cgImage: skinCg)
                .clampedToExtent()
                .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: featherRadius])
                .cropped(to: extent)
                .applyingFilter("CIColorClamp")

            let detailCiMask = CIImage(cgImage: detailCg)
                .clampedToExtent()
                .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 4.0])
                .cropped(to: extent)
                .applyingFilter("CIColorClamp")

            // 1. Subtle overall studio exposure lift on whole portrait so face/neck/hands stay cohesive
            let studioBase = ciOriginal
                .applyingFilter("CIExposureAdjust", parameters: [
                    kCIInputEVKey: 0.16 * beautyStrength,
                ])
                .applyingFilter("CIHighlightShadowAdjust", parameters: [
                    "inputShadowAmount": 0.22 * beautyStrength,
                    "inputHighlightAmount": 0.94,
                ])
                .cropped(to: extent)

            // 2. Blemish removal (median + noise reduction) + studio skin smoothing
            let medianClean = studioBase
                .applyingFilter("CIMedianFilter")
                .applyingFilter("CINoiseReduction", parameters: [
                    "inputNoiseLevel": 0.075 * beautyStrength,
                    "inputSharpness": 0.12,
                ])
                .cropped(to: extent)

            let blurRadius = max(5.5, min(14.0, maxFaceWidth * 0.028 * beautyStrength))
            let softSkin = medianClean
                .clampedToExtent()
                .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: blurRadius])
                .cropped(to: extent)

            // Frequency-preserving skin blend: smooths pores, acne & unevenness while keeping natural face contour
            let smoothMixAlpha = min(0.76, 0.72 * beautyStrength)
            let smoothAlphaMask = CIImage(color: CIColor(red: smoothMixAlpha, green: smoothMixAlpha, blue: smoothMixAlpha, alpha: 1))
                .cropped(to: extent)
            let smoothed = softSkin
                .applyingFilter("CIBlendWithMask", parameters: [
                    kCIInputBackgroundImageKey: medianClean,
                    kCIInputMaskImageKey: smoothAlphaMask,
                ])
                .cropped(to: extent)

            // 3. Natural studio whitening + under-eye/nasolabial shadow lift + even cool-ivory tone
            let lifted = smoothed
                .applyingFilter("CIExposureAdjust", parameters: [
                    kCIInputEVKey: 0.28 * beautyStrength,
                ])
                .applyingFilter("CIHighlightShadowAdjust", parameters: [
                    "inputShadowAmount": 0.45 * beautyStrength,
                    "inputHighlightAmount": 0.86,
                ])
                .applyingFilter("CIColorControls", parameters: [
                    kCIInputBrightnessKey: 0.045 * beautyStrength,
                    kCIInputContrastKey: 1.0 + 0.035 * beautyStrength,
                    kCIInputSaturationKey: 1.0 - 0.11 * beautyStrength,
                ])
                .cropped(to: extent)

            // 4. Composite beauty skin onto studio-lifted portrait
            let withSkin = lifted
                .applyingFilter("CIBlendWithMask", parameters: [
                    kCIInputBackgroundImageKey: studioBase,
                    kCIInputMaskImageKey: skinCiMask,
                ])
                .cropped(to: extent)

            // 5. Gently crisp up eyes, glasses, eyebrows & lips so facial features sparkle
            let crisped = withSkin
                .applyingFilter("CISharpenLuminance", parameters: [
                    kCIInputSharpnessKey: 0.38 * beautyStrength,
                ])
                .cropped(to: extent)

            ciInput = crisped
                .applyingFilter("CIBlendWithMask", parameters: [
                    kCIInputBackgroundImageKey: withSkin,
                    kCIInputMaskImageKey: detailCiMask,
                ])
                .cropped(to: extent)
        }
    }
}

let rawMask = CIImage(cvPixelBuffer: segObs.pixelBuffer)
let scaleX = extent.width / rawMask.extent.width
let scaleY = extent.height / rawMask.extent.height
let scaledMask = rawMask
    .transformed(by: CGAffineTransform(scaleX: scaleX, y: scaleY))
    .cropped(to: extent)

// Render mask to 8-bit grayscale buffer so we can cleanly fill any interior holes
// (e.g. microphone stand or dark buttons inside the torso) while keeping outer silhouette crisp.
let mw = Int(extent.width)
let mh = Int(extent.height)
guard let cgMaskRaw = ciContext.createCGImage(scaledMask, from: extent) else {
    fputs("Failed to render mask\n", stderr)
    exit(5)
}
var maskBytes = [UInt8](repeating: 0, count: mw * mh)
let graySpace = CGColorSpaceCreateDeviceGray()
guard let mCtx = CGContext(
    data: &maskBytes,
    width: mw,
    height: mh,
    bitsPerComponent: 8,
    bytesPerRow: mw,
    space: graySpace,
    bitmapInfo: CGImageAlphaInfo.none.rawValue
) else {
    fputs("Failed to create mask context\n", stderr)
    exit(6)
}
mCtx.draw(cgMaskRaw, in: CGRect(x: 0, y: 0, width: mw, height: mh))

// Flood-fill exterior background from top, left, and right borders (threshold < 90).
var visited = [Bool](repeating: false, count: mw * mh)
var queue = [Int]()
queue.reserveCapacity(mw * mh / 4)

@inline(__always)
func tryEnqueue(_ x: Int, _ y: Int) {
    let idx = y * mw + x
    if !visited[idx] && maskBytes[idx] < 90 {
        visited[idx] = true
        queue.append(idx)
    }
}

for x in 0..<mw { tryEnqueue(x, 0) }
for y in 0..<mh {
    tryEnqueue(0, y)
    tryEnqueue(mw - 1, y)
}

var head = 0
while head < queue.count {
    let idx = queue[head]
    head += 1
    let x = idx % mw
    let y = idx / mw
    if x > 0 { tryEnqueue(x - 1, y) }
    if x + 1 < mw { tryEnqueue(x + 1, y) }
    if y > 0 { tryEnqueue(x, y - 1) }
    if y + 1 < mh { tryEnqueue(x, y + 1) }
}

for i in 0..<(mw * mh) {
    if !visited[i] && maskBytes[i] < 245 {
        maskBytes[i] = 255
    }
}

guard let filledMaskProvider = CGDataProvider(data: Data(maskBytes) as CFData),
      let cgFilledMask = CGImage(
        width: mw,
        height: mh,
        bitsPerComponent: 8,
        bitsPerPixel: 8,
        bytesPerRow: mw,
        space: graySpace,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
        provider: filledMaskProvider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
      ) else {
    fputs("Failed to rebuild filled mask\n", stderr)
    exit(7)
}

let filledCiMask = CIImage(cgImage: cgFilledMask).cropped(to: extent)

// 3. Crisp clamped person mask (0..1 grayscale) with tiny feather for natural hair edges
let cleanMask = filledCiMask
    .applyingFilter("CIColorControls", parameters: [
        kCIInputContrastKey: 1.6,
        kCIInputBrightnessKey: -0.05
    ])
    .applyingFilter("CIColorClamp")
    .cropped(to: extent)

// 4. Dilated smooth pure-white outer sticker stroke mask (0..1 grayscale)
let dilatedMask = cleanMask
    .applyingFilter("CIMorphologyMaximum", parameters: [
        kCIInputRadiusKey: strokePx
    ])
    .applyingFilter("CIGaussianBlur", parameters: [
        kCIInputRadiusKey: 2.2
    ])
    .applyingFilter("CIColorControls", parameters: [
        kCIInputContrastKey: 8.5,
        kCIInputBrightnessKey: -0.22
    ])
    .applyingFilter("CIColorClamp")
    .cropped(to: extent)

// 5. Composite using CIBlendWithMask (preserves 100% true retouched person colors!)
let whiteCanvas = CIImage(color: CIColor(red: 1, green: 1, blue: 1, alpha: 1)).cropped(to: extent)
let transparentCanvas = CIImage(color: CIColor(red: 0, green: 0, blue: 0, alpha: 0)).cropped(to: extent)

let whiteStrokeLayer = whiteCanvas.applyingFilter("CIBlendWithMask", parameters: [
    kCIInputBackgroundImageKey: transparentCanvas,
    kCIInputMaskImageKey: dilatedMask
]).cropped(to: extent)

let personLayer = ciInput.applyingFilter("CIBlendWithMask", parameters: [
    kCIInputBackgroundImageKey: transparentCanvas,
    kCIInputMaskImageKey: cleanMask
]).cropped(to: extent)

let composited = personLayer.composited(over: whiteStrokeLayer).cropped(to: extent)

// 6. Render full RGBA and tight-crop around person + white outline
guard let cgFull = ciContext.createCGImage(composited, from: extent) else {
    fputs("Failed to render CGImage\n", stderr)
    exit(8)
}

let w = cgFull.width
let h = cgFull.height
var rgba = [UInt8](repeating: 0, count: w * h * 4)
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let bmpCtx = CGContext(
    data: &rgba,
    width: w,
    height: h,
    bitsPerComponent: 8,
    bytesPerRow: w * 4,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("Failed to create bitmap context\n", stderr)
    exit(9)
}
bmpCtx.draw(cgFull, in: CGRect(x: 0, y: 0, width: w, height: h))

var minX = w, maxX = 0, minY = h, maxY = 0
for y in 0..<h {
    let rowOffset = y * w * 4
    for x in 0..<w {
        if rgba[rowOffset + x * 4 + 3] > 20 {
            if x < minX { minX = x }
            if x > maxX { maxX = x }
            if y < minY { minY = y }
            if y > maxY { maxY = y }
        }
    }
}

let pad = 4
let cropRect: CGRect
if maxX > minX && maxY > minY {
    let cx = max(0, minX - pad)
    let cy = max(0, minY - pad)
    let cw = min(w - cx, (maxX - minX + 1) + pad * 2)
    let ch = min(h - cy, (maxY - minY + 1) + pad)
    cropRect = CGRect(x: cx, y: cy, width: cw, height: ch)
} else {
    cropRect = CGRect(x: 0, y: 0, width: w, height: h)
}

guard let cgCropped = cgFull.cropping(to: cropRect) else {
    fputs("Failed to crop CGImage\n", stderr)
    exit(10)
}

let outputUrl = URL(fileURLWithPath: outputPath)
guard let dest = CGImageDestinationCreateWithURL(outputUrl as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    fputs("Failed to create PNG destination\n", stderr)
    exit(11)
}
CGImageDestinationAddImage(dest, cgCropped, nil)
if !CGImageDestinationFinalize(dest) {
    fputs("Failed to write PNG\n", stderr)
    exit(12)
}
print("OK \(cgCropped.width)x\(cgCropped.height) beauty=\(beautyStrength)")
