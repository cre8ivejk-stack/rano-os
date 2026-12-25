// 남에게 보낼 회의록 (회의 탭): 앱 안에서만 뜻이 있는 표시(시각·자료 번호·메모)를 빼고 글·PDF·워드로 만든다.
import { crc32 } from 'node:zlib';
import type { Meeting } from '../../shared/types.js';
import type { ShotImage } from './meetingStore.js';

type Block = { kind: 'head' | 'item' | 'text'; text: string; deep?: boolean };

/** 회의록 글 → 제목·줄. 비어 있는 칸은 뺀다 */
export function shareBlocks(minutes: string, keepShots = false): Block[] {
  const out: Block[] = [];
  for (const raw of minutes.split('\n')) {
    let line = raw.replace(/\[(?:\d+:)?\d{1,2}:\d{2}[^\]]*\]/g, ' ').replace(/\(메모\)/g, ' ').replace(/\*\*/g, '');
    line = keepShots ? line.replace(/\[(자료[^\]]*)\]/g, '($1)') : line.replace(/\[자료[^\]]*\]/g, ' ');
    line = line.replace(/(담당|기한)\s*[:：]\s*확인\s*필요/g, '$1: 미정').replace(/(\S)\s+/g, '$1 ').trimEnd();
    if (!line.trim()) continue;
    const head = /^\s*#{1,4}\s+(.+)$/.exec(line);
    const item = /^(\s*)(?:[-*]|\d+[.)])\s+(.+)$/.exec(line);
    if (head) out.push({ kind: 'head', text: head[1].trim() });
    else if (item) out.push({ kind: 'item', text: item[2].trim(), ...(item[1].length >= 2 ? { deep: true } : {}) });
    else out.push({ kind: 'text', text: line.trim() });
  }
  const full = out.filter((b) => !/^없음[.。]?$/.test(b.text));
  return full.filter((b, i) => b.kind !== 'head' || (full[i + 1] && full[i + 1].kind !== 'head'));
}

function headLines(m: Meeting): string[] {
  const when = new Date(m.startedAt ?? m.createdAt).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' });
  return [`일시: ${when}`, ...(m.attendees.trim() ? [`참석자: ${m.attendees.trim()}`] : [])];
}

/** 메일·메신저에 붙일 글 */
export function shareText(m: Meeting): string {
  const body = shareBlocks(m.minutes?.text ?? '').map((b) => (b.kind === 'head' ? `\n■ ${b.text}` : b.kind === 'item' ? `${b.deep ? '  ' : ''}- ${b.text}` : b.text));
  return [m.title, ...headLines(m), ...body].join('\n').trim();
}

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** PDF 로 찍을 화면. 스크립트 없이 글과 그림만 */
export function shareHtml(m: Meeting, shots: ShotImage[]): string {
  const rows: string[] = [];
  let list = false;
  for (const b of shareBlocks(m.minutes?.text ?? '', shots.length > 0)) {
    if ((b.kind === 'item') !== list) rows.push(list ? '</ul>' : '<ul>');
    list = b.kind === 'item';
    rows.push(b.kind === 'head' ? `<h2>${esc(b.text)}</h2>` : b.kind === 'item' ? `<li${b.deep ? ' class="deep"' : ''}>${esc(b.text)}</li>` : `<p>${esc(b.text)}</p>`);
  }
  if (list) rows.push('</ul>');
  const pics = shots.map((x) => `<figure><img src="data:${x.mime};base64,${x.data}"><figcaption>자료 ${x.n}</figcaption></figure>`);
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(m.title)}</title><style>
body{font-family:-apple-system,"Apple SD Gothic Neo",sans-serif;font-size:11pt;line-height:1.6;color:#222;margin:0}
h1{font-size:18pt;margin:0 0 6pt}h2{font-size:12.5pt;margin:16pt 0 4pt;border-bottom:1px solid #ccc;padding-bottom:2pt;break-after:avoid}
.meta{color:#666;font-size:10pt;margin:0}ul{margin:0;padding-left:16pt}li{margin:2pt 0}.deep{margin-left:14pt}
figure{margin:12pt 0;break-inside:avoid}img{box-sizing:border-box;max-width:100%;max-height:220mm;border:1px solid #ddd}figcaption{color:#666;font-size:9.5pt}
</style></head><body><h1>${esc(m.title)}</h1>${headLines(m).map((x) => `<p class="meta">${esc(x)}</p>`).join('')}${rows.join('')}${pics.length ? `<h2>회의 자료</h2>${pics.join('')}` : ''}</body></html>`;
}

/** 그림의 가로·세로(픽셀) */
export function imageSize(mime: string, b: Buffer): { w: number; h: number } {
  if (mime === 'image/png' && b.length > 24) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
    const k = b[i + 1];
    if (k >= 0xc0 && k <= 0xcf && k !== 0xc4 && k !== 0xc8 && k !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
  }
  return { w: 1600, h: 900 };
}

/** 압축하지 않는 zip 한 벌(워드 파일의 겉 포장) */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf-8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2); // 이름은 UTF-8
    common.writeUInt16LE(0x21, 8); // 1980-01-01
    common.writeUInt32LE(crc32(f.data), 10);
    common.writeUInt32LE(f.data.length, 14);
    common.writeUInt32LE(f.data.length, 18);
    common.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), common, name, f.data);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, name);
    at += 30 + name.length + f.data.length;
  }
  const dir = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

const FONT = '<w:rFonts w:ascii="맑은 고딕" w:hAnsi="맑은 고딕" w:eastAsia="맑은 고딕"/>';
function para(text: string, o: { size?: number; bold?: boolean; color?: string; indent?: number; before?: number; keep?: boolean } = {}): string {
  const ppr = `<w:pPr>${o.keep ? '<w:keepNext/>' : ''}<w:spacing w:before="${o.before ?? 0}" w:after="60"/>${o.indent ? `<w:ind w:left="${o.indent}" w:hanging="200"/>` : ''}</w:pPr>`;
  return `<w:p>${ppr}<w:r><w:rPr>${FONT}${o.bold ? '<w:b/>' : ''}${o.color ? `<w:color w:val="${o.color}"/>` : ''}<w:sz w:val="${o.size ?? 21}"/></w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
}

/** 워드 파일 */
export function shareDocx(m: Meeting, shots: ShotImage[]): Buffer {
  const pics = shots.map((x, i) => {
    const data = Buffer.from(x.data, 'base64');
    const s = imageSize(x.mime, data);
    const k = Math.min(5_700_000 / s.w, 7_600_000 / s.h, 9525); // 종이 폭 안, 원래 크기보다 키우지 않음(단위 EMU)
    return { n: x.n, id: `rId${i + 1}`, i: i + 1, data, ext: x.mime === 'image/png' ? 'png' : 'jpg', cx: Math.round(s.w * k), cy: Math.round(s.h * k) };
  });
  const body = [
    para(m.title, { size: 34, bold: true }),
    ...headLines(m).map((x) => para(x, { size: 19, color: '666666' })),
    ...shareBlocks(m.minutes?.text ?? '', shots.length > 0).map((b) => (b.kind === 'head' ? para(b.text, { size: 25, bold: true, before: 280, keep: true }) : b.kind === 'item' ? para(`• ${b.text}`, { indent: b.deep ? 700 : 300 }) : para(b.text))),
    ...(pics.length ? [para('회의 자료', { size: 25, bold: true, before: 280, keep: true })] : []),
    ...pics.flatMap((p) => [
      `<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${p.cx}" cy="${p.cy}"/><wp:docPr id="${p.i}" name="자료 ${p.n}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${p.i}" name="자료 ${p.n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${p.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${p.cx}" cy="${p.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
      para(`자료 ${p.n}`, { size: 18, color: '666666' }),
    ]),
  ].join('');
  const x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const text = (name: string, s: string) => ({ name, data: Buffer.from(x + s, 'utf-8') });
  return zip([
    text('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    text('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`),
    text('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1200" w:bottom="1200" w:left="1200" w:header="600" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`),
    text('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pics.map((p) => `<Relationship Id="${p.id}" Type="${rel}/image" Target="media/${p.i}.${p.ext}"/>`).join('')}</Relationships>`),
    ...pics.map((p) => ({ name: `word/media/${p.i}.${p.ext}`, data: p.data })),
  ]);
}

/** 저장할 파일 이름 */
export function fileName(m: Meeting, ext: string): string {
  const d = new Date(m.startedAt ?? m.createdAt);
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${m.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '회의'} 회의록 ${day}.${ext}`;
}
