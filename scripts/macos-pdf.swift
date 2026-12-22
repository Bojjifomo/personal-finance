import Foundation
import PDFKit

// Private pipe from statement-extractor.mjs. Return only page text on success.
// Exit 10 requests an unlock. Exit 12 denotes an unreadable/image-only document.
let input = FileHandle.standardInput.readDataToEndOfFile()
guard let separator = input.firstIndex(of: 10),
      let password = String(data: input[..<separator], encoding: .utf8),
      let document = PDFDocument(data: input[(separator + 1)...]) else {
    exit(12)
}

if document.isEncrypted {
    if document.isLocked {
        guard !password.isEmpty, document.unlock(withPassword: password) else {
            exit(10)
        }
    } else if !password.isEmpty {
        _ = document.unlock(withPassword: password)
    } else {
        _ = document.unlock(withPassword: "")
    }
}

guard document.pageCount > 0 else { exit(12) }

// Real BCA e-Statement PDFs (especially Credit Card) often include trailing
// image-only promo or banner pages. Skip blank pages and only fail if no text exists at all.
var extractedPages = 0
for index in 0..<document.pageCount {
    if let text = document.page(at: index)?.string,
       !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        FileHandle.standardOutput.write(Data((text + "\u{000C}").utf8))
        extractedPages += 1
    }
}

if extractedPages == 0 {
    exit(12)
}
