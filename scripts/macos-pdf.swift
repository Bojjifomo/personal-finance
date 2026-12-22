import Foundation
import PDFKit

// Private pipe from statement-extractor.mjs. Return only page text on success.
// Exit 10 requests an unlock. Exit 12 denotes an unreadable document.
let input = FileHandle.standardInput.readDataToEndOfFile()
guard let separator = input.firstIndex(of: 10),
      let password = String(data: input[..<separator], encoding: .utf8),
      let document = PDFDocument(data: input[(separator + 1)...]) else {
    exit(12)
}
if document.isLocked {
    guard !password.isEmpty, document.unlock(withPassword: password) else {
        exit(10)
    }
}
guard document.pageCount > 0 else { exit(12) }
for index in 0..<document.pageCount {
    guard let text = document.page(at: index)?.string,
          !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        exit(12)
    }
    FileHandle.standardOutput.write(Data((text + "\u{000C}").utf8))
}
