# PDFEditor

A PDF editor for macOS and Windows. It reads the fonts inside your file, finds the text, and lets you keep typing in the same font.

**[Download the latest release](https://github.com/cemtelliagaoglu/PDFEditor/releases/latest)**

![Editing a line of text in its own font](docs/editing.png)

## Features

- **Edit:** change text in its own font, size and colour; paragraphs reflow. Add text, pictures and links. Find and replace. Watermark, background, header and footer, page numbers, Bates numbers, overlay.
- **Sign:** create, rename, edit and delete signatures. Draw, type, or load a photo and the paper becomes transparent. Digital signatures with a certificate, and checking them.
- **Comment:** highlight, underline, strike, notes, text, drawing, shapes, measuring, stamps, attachments.
- **Forms:** fill in, create fields, import and export data, flatten.
- **Pages:** reorder by dragging, rotate, insert, duplicate, delete, extract, split, combine, mix, crop, resize, several pages per sheet, halve, flip, straighten.
- **Convert:** to Word, Excel, PowerPoint, images, HTML, text, Markdown and CSV. From images, Office files, HTML, text and web pages. OCR in 19 languages.
- **Protect:** passwords and permissions (AES-256), real redaction, removal of hidden information.
- **More:** compare two versions, batch workflows, compress, grayscale, repair, bookmarks, layers, presentation, read aloud, day/sepia/night.
- **AI (optional):** summarise, translate, explain, proofread and ask questions, with your own Anthropic API key.

Files stay on your computer. The app uses the network in three cases: OCR language data on first use, a web page you ask it to convert, and the AI section, which sends the document's text to Anthropic after asking you.

## How the font matching works

1. Letters the embedded font already contains are drawn with that font.
2. Missing letters come from the same font if it is installed on your computer.
3. Otherwise the closest similar font is used, and the app tells you.

## Known limits

- The apps are not signed with a paid certificate, so [the system warns on first start](docs/release-notes.md).
- Typing right-to-left and complex scripts (Arabic, Hebrew, Hindi) is not shaped correctly.
- Older Office formats need [LibreOffice](https://www.libreoffice.org/) installed. Without it, docx, xlsx and pptx import with simple layout.
- Signature checking tests integrity, not whether the issuer is on a trust list.
- No cloud sync, mobile apps or sending documents out for signature: these need a server.

## Development

Node 22 or newer.

```sh
npm install
npm start
npm test               # engine
npm run test:ui        # drives the real app
npm run test:commands  # runs every command once
npm run dist           # installers for this system
```

`src/engine` is the PDF engine, in its own process, on top of [MuPDF](https://mupdf.com/). `src/ui` is the window, plain JavaScript without a build step. Pushing a `v*` tag builds and publishes a release.

## Licence

[AGPL-3.0-or-later](LICENSE), required by MuPDF. A closed-source product based on this code needs a commercial MuPDF licence from Artifex.
