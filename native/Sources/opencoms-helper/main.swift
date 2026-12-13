// opencoms-helper: macOS-native jobs the Node server can't do well on its own.
//
//   opencoms-helper extract <path> [maxChars]   -> {"text": "...", "source": "pdf|ocr|rich|plain|office|none"}
//   opencoms-helper meta < paths (one per line) -> one JSON object per line:
//                                                 {"path", "dataless", "whereFroms", "contentType"}
//   opencoms-helper trash <path>                 -> {"trashed": "/Users/.../.Trash/name"}
//
// Everything runs locally. Output is JSON on stdout; errors go to stderr with exit code 1.

import AppKit
import Foundation
import PDFKit
import UniformTypeIdentifiers
import Vision

func emit(_ obj: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

// MARK: - Text recognition

func ocr(_ image: CGImage) -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.automaticallyDetectsLanguage = true
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do { try handler.perform([request]) } catch { return "" }
    return (request.results ?? [])
        .compactMap { $0.topCandidates(1).first?.string }
        .joined(separator: "\n")
}

func cgImage(from url: URL) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    // Downscale very large images; OCR does not need 6K pixels.
    let opts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: 2400,
        kCGImageSourceCreateThumbnailWithTransform: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
}

func cgImage(from data: Data) -> CGImage? {
    guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

// MARK: - Extraction

func pdfText(_ url: URL, limit: Int) -> (String, String) {
    guard let doc = PDFDocument(url: url) else { return ("", "none") }
    var text = ""
    var i = 0
    while i < doc.pageCount && text.count < limit {
        text += (doc.page(at: i)?.string ?? "") + "\n"
        i += 1
    }
    if text.trimmingCharacters(in: .whitespacesAndNewlines).count > 20 { return (text, "pdf") }
    // Scanned PDF: render the first page and read it.
    guard let page = doc.page(at: 0) else { return ("", "none") }
    let bounds = page.bounds(for: .mediaBox)
    let scale = 2000 / max(bounds.width, bounds.height, 1)
    let img = page.thumbnail(of: CGSize(width: bounds.width * scale, height: bounds.height * scale), for: .mediaBox)
    guard let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return ("", "none") }
    return (ocr(cg), "ocr")
}

func unzipEntry(_ url: URL, _ entry: String) -> Data? {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
    p.arguments = ["-p", url.path, entry]
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return nil }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return p.terminationStatus == 0 && !data.isEmpty ? data : nil
}

func stripXml(_ data: Data) -> String {
    let s = String(decoding: data, as: UTF8.self)
    return s.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
        .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
}

func extract(_ path: String, max: Int) -> [String: Any] {
    let url = URL(fileURLWithPath: path)
    let ext = url.pathExtension.lowercased()
    let type = UTType(filenameExtension: ext)
    var text = ""
    var source = "none"

    if ext == "pdf" {
        (text, source) = pdfText(url, limit: max)
    } else if let t = type, t.conforms(to: .image) {
        if let img = cgImage(from: url) { text = ocr(img); source = "ocr" }
    } else if ["xlsx", "xlsm"].contains(ext) {
        var parts: [String] = []
        if let wb = unzipEntry(url, "xl/workbook.xml") { parts.append("Sheets: " + stripXml(wb)) }
        if let ss = unzipEntry(url, "xl/sharedStrings.xml") { parts.append(stripXml(ss)) }
        text = parts.joined(separator: "\n"); source = "office"
    } else if ext == "pptx" {
        var parts: [String] = []
        for i in 1...8 { if let s = unzipEntry(url, "ppt/slides/slide\(i).xml") { parts.append(stripXml(s)) } }
        text = parts.joined(separator: "\n"); source = "office"
    } else if ["pages", "numbers", "key"].contains(ext) {
        // iWork files carry a preview image; read it.
        var isDir: ObjCBool = false
        FileManager.default.fileExists(atPath: path, isDirectory: &isDir)
        let data: Data? = isDir.boolValue
            ? (try? Data(contentsOf: url.appendingPathComponent("preview.jpg")))
            : unzipEntry(url, "preview.jpg")
        if let d = data, let img = cgImage(from: d) { text = ocr(img); source = "ocr" }
    } else if ["doc", "docx", "rtf", "rtfd", "odt", "html", "htm", "webarchive", "wordml"].contains(ext) {
        if let attr = try? NSAttributedString(url: url, options: [:], documentAttributes: nil) {
            text = attr.string; source = "rich"
        }
    } else if let t = type, t.conforms(to: .text) || t.conforms(to: .sourceCode) || t.conforms(to: .json) {
        if let h = FileHandle(forReadingAtPath: path) {
            let data = h.readData(ofLength: max * 4)
            text = String(decoding: data, as: UTF8.self); source = "plain"
        }
    }

    let cleaned = text.replacingOccurrences(of: "[ \\t]+", with: " ", options: .regularExpression)
        .replacingOccurrences(of: "\\n{3,}", with: "\n\n", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    return ["text": String(cleaned.prefix(max)), "source": cleaned.isEmpty ? "none" : source]
}

// MARK: - Metadata

let SF_DATALESS: UInt32 = 0x4000_0000

func whereFroms(_ path: String) -> [String] {
    let name = "com.apple.metadata:kMDItemWhereFroms"
    let len = getxattr(path, name, nil, 0, 0, XATTR_NOFOLLOW)
    guard len > 0 else { return [] }
    var buf = [UInt8](repeating: 0, count: len)
    guard getxattr(path, name, &buf, len, 0, XATTR_NOFOLLOW) == len else { return [] }
    let plist = try? PropertyListSerialization.propertyList(from: Data(buf), options: [], format: nil)
    return (plist as? [String]) ?? []
}

func meta(_ path: String) -> [String: Any] {
    var st = stat()
    let dataless = lstat(path, &st) == 0 && (st.st_flags & SF_DATALESS) != 0
    let url = URL(fileURLWithPath: path)
    let ct = (try? url.resourceValues(forKeys: [.contentTypeKey]))?.contentType?.identifier ?? ""
    return ["path": path, "dataless": dataless, "whereFroms": whereFroms(path), "contentType": ct]
}

// MARK: - Main

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: opencoms-helper extract|meta|trash ...") }

switch args[1] {
case "extract":
    guard args.count >= 3 else { fail("extract needs a path") }
    let max = args.count >= 4 ? Int(args[3]) ?? 2000 : 2000
    emit(extract(args[2], max: max))
case "meta":
    while let line = readLine() {
        let p = line.trimmingCharacters(in: .newlines)
        if !p.isEmpty { emit(meta(p)) }
    }
case "trash":
    guard args.count >= 3 else { fail("trash needs a path") }
    var result: NSURL?
    do {
        try FileManager.default.trashItem(at: URL(fileURLWithPath: args[2]), resultingItemURL: &result)
        emit(["trashed": result?.path ?? ""])
    } catch {
        fail("Could not move to Trash: \(error.localizedDescription)")
    }
case "version":
    emit(["version": "2.0.0"])
default:
    fail("unknown command \(args[1])")
}
