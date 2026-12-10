/**
 * Build a valid PDF with many text pages, for the Dec 10 2026 event-loop test.
 *
 * The repo's story-document fixtures are small (15-37 pages) and pdf.js caches
 * a parsed document, so a parse finishes in tens of milliseconds. The incident
 * was a *burst* of parses on the main thread; a synthetic 600-page document
 * makes one parse long enough to measure the difference between the in-thread
 * call and the worker.
 *
 * Minimal PDF 1.4: catalog, page tree, one Helvetica font, and per page a
 * content stream of numbered text lines. All bytes are ASCII/Latin-1, so the
 * xref offsets are byte lengths.
 */
export function makeManyPagePdf(pageCount = 600, linesPerPage = 45): Uint8Array {
  const escape = (line: string) => line.replace(/[\\()]/g, "\\$&");
  const objects: string[] = [];
  const pageIds: number[] = [];
  const contentIds: number[] = [];
  let nextId = 4; // 1 catalog, 2 page tree, 3 font
  for (let page = 0; page < pageCount; page += 1) {
    pageIds.push(nextId++);
    contentIds.push(nextId++);
  }
  const kids = pageIds.map((id) => `${id} 0 R`).join(" ");

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  for (let page = 0; page < pageCount; page += 1) {
    const lines: string[] = [];
    for (let line = 0; line < linesPerPage; line += 1) {
      lines.push(
        `Page ${page + 1} line ${line + 1}: the council packet records item ${page * linesPerPage + line + 1} of the agenda.`,
      );
    }
    const content = `BT /F1 9 Tf 40 780 Td 15 TL ${lines
      .map((line) => `(${escape(line)}) Tj T*`)
      .join(" ")} ET`;
    objects[contentIds[page]!] =
      `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
    objects[pageIds[page]!] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentIds[page]} 0 R >>`;
  }

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < nextId; id += 1) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${nextId}\n0000000000 65535 f \n`;
  for (let id = 1; id < nextId; id += 1) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${nextId} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
