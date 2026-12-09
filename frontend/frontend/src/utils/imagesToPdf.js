// Builds one PDF from several photographed pages, in the browser, with no library.
//
// Each page is drawn onto a canvas (scaled down if very large), saved as a JPEG and placed on its own A4-or-smaller
// page. The JPEG bytes are written in hexadecimal (ASCIIHexDecode), so the file is plain text apart from nothing at all:
// that keeps the server's script check (which looks for "/JS", "/JavaScript" and "/Launch" anywhere in the file) from
// ever matching by chance inside image data.

const A4 = { width: 595, height: 842 };
const MAX_SIDE = 2200;

async function toJpeg(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d');

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  if (bitmap.close) bitmap.close();

  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));

  if (!blob) throw new Error('A page could not be converted. Try taking the photo again.');

  return { width, height, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

const HEX = '0123456789ABCDEF';

function toHex(bytes) {
  const out = new Array(bytes.length * 2 + 1);

  for (let i = 0; i < bytes.length; i += 1) {
    out[i * 2] = HEX[bytes[i] >> 4];
    out[i * 2 + 1] = HEX[bytes[i] & 15];
  }

  out[bytes.length * 2] = '>';

  return out.join('');
}

// files: image Files in page order. Returns a PDF File.
export async function imagesToPdf(files, name = 'scan.pdf') {
  if (!files.length) throw new Error('Add at least one page first.');

  const pages = [];

  for (const file of files) pages.push(await toJpeg(file));

  const parts = [];
  const offsets = [];
  let length = 0;

  const push = text => {
    parts.push(text);
    length += text.length; // every character written is ASCII, so characters equal bytes
  };
  const object = (number, body) => {
    offsets[number] = length;
    push(`${number} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${3 + index * 3} 0 R`).join(' ')}] >>`);

  pages.forEach((page, index) => {
    const fit = Math.min(A4.width / page.width, A4.height / page.height);
    const width = Math.round(page.width * fit);
    const height = Math.round(page.height * fit);
    const pageNumber = 3 + index * 3;
    const hex = toHex(page.bytes);
    const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;

    object(pageNumber, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${pageNumber + 2} 0 R >> >> /Contents ${pageNumber + 1} 0 R >>`);
    object(pageNumber + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    object(pageNumber + 2, `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${hex.length} >>\nstream\n${hex}\nendstream`);
  });

  const size = 3 + pages.length * 3;
  const xrefAt = length;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;

  for (let number = 1; number < size; number += 1) xref += `${String(offsets[number]).padStart(10, '0')} 00000 n \n`;

  push(`${xref}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return new File([parts.join('')], name, { type: 'application/pdf' });
}
