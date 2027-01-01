export function syntheticDrawing(label = 'S202 DEMO DRAWING', {angle = 0, rotate = 0, pages = 1, text = true} = {}) {
  const fontId = 3 + pages * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + Array.from({length: pages}, (_, i) => (3 + i * 2) + ' 0 R').join(' ') + '] /Count ' + pages + ' >>'
  ];
  for (let i = 0; i < pages; i++) {
    const matrix = angle === 90 ? '0 1 -1 0 600 64' : '1 0 0 1 64 524';
    const commands = '0.15 0.29 0.43 RG 2 w 42 42 700 510 re S\n' +
      '0.88 0.92 0.96 RG 1 w 110 130 550 300 re S 110 230 m 660 230 l S 300 130 m 300 430 l S\n' +
      (text ? 'BT /F1 19 Tf ' + matrix + ' Tm (' + label + ' - PAGE ' + (i + 1) + ') Tj ET\n' +
        'BT /F1 13 Tf ' + (angle ? '0 1 -1 0 500 64' : '1 0 0 1 88 87') + ' Tm (SYNTHETIC FLOOR PLAN ONLY) Tj ET\n' : '');
    objects.push('<< /Type /Page /Parent 2 0 R /Rotate ' + rotate + ' /MediaBox [0 0 792 612]' +
      ' /Resources << /Font << /F1 ' + fontId + ' 0 R >> >> /Contents ' + (4 + i * 2) + ' 0 R >>');
    objects.push('<< /Length ' + Buffer.byteLength(commands) + ' >>\nstream\n' + commands + 'endstream');
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let body = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(body + 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' +
    offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' +
    Buffer.byteLength(body) + '\n%%EOF\n');
}
