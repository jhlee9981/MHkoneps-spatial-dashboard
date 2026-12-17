/**
 * 조달청 공식 공고문·사전규격서 첨부파일(.hwpx / .hwp / .pdf) 원문 입찰참가자격 파서
 * - .hwpx: 외부 라이브러리 없이 Node.js 내장 zlib만으로 ZIP 내 Contents/section*.xml UTF-8 텍스트 직접 추출
 * - .hwp : 외부 라이브러리 없이 순수 Node.js OLE2(CFB) + zlib으로 BodyText/Section* UTF-16LE 텍스트 직접 추출
 * - .pdf : pdf-parse 로 원문 텍스트 추출
 * - 문서 본문의 '입찰참가자격/제안참가자격' 조항(목차 제외)만 정밀 분리하여 실제 기재된 업종코드·업종명 및 직접생산확인 세부품명번호만 추출 (추정/더미 0%)
 */

const zlib = require('zlib');

let pdfParseLib = null;
try {
  pdfParseLib = require('pdf-parse');
} catch {
  pdfParseLib = null;
}

// =========================================================================
// 1. 순수 Node.js 내장 ZIP 해제기 (.hwpx -> Contents/section*.xml UTF-8 추출)
// =========================================================================
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractTextFromHwpxBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return '';

  // Find End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  const searchStart = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return '';

  const cdEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const sections = [];
  let ptr = cdOffset;

  for (let idx = 0; idx < cdEntries && ptr + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;

    const compMethod = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const fileName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!/^Contents\/section\d+\.xml$/i.test(fileName)) continue;
    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);

    let xmlStr = '';
    try {
      if (compMethod === 0) {
        xmlStr = compData.toString('utf8');
      } else if (compMethod === 8) {
        xmlStr = zlib.inflateRawSync(compData).toString('utf8');
      }
    } catch {
      continue;
    }

    if (xmlStr) {
      const plain = decodeXmlEntities(
        xmlStr
          .replace(/<\/(?:hp:p|p)>/gi, '\n')
          .replace(/<hp:lineBreak[^>]*\/>/gi, '\n')
          .replace(/<[^>]+>/g, '')
      );
      sections.push({ name: fileName, text: plain });
    }
  }

  sections.sort((a, b) => a.name.localeCompare(b.name));
  return sections.map(s => s.text).join('\n');
}

// =========================================================================
// 1-B. 순수 Node.js 내장 HWP v5 (OLE2/CFB) 파서 (.hwp -> BodyText/Section* 추출)
// =========================================================================
function extractTextFromHwpBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 512) return '';
  if (buf[0] !== 0xd0 || buf[1] !== 0xcf || buf[2] !== 0x11 || buf[3] !== 0xe0) return '';

  try {
    const sectorShift = buf.readUInt16LE(30);
    const miniSectorShift = buf.readUInt16LE(32);
    const sectorSize = 1 << sectorShift;
    const miniSectorSize = 1 << miniSectorShift;
    const firstDirSector = buf.readInt32LE(48);
    const miniCutoff = buf.readUInt32LE(56);
    const firstMiniFatSector = buf.readInt32LE(60);
    const firstDifatSector = buf.readInt32LE(68);
    const numDifatSectors = buf.readUInt32LE(72);

    const sectorOffset = (sec) => (sec + 1) * sectorSize;

    const fatSectors = [];
    for (let i = 0; i < 109; i++) {
      const s = buf.readInt32LE(76 + i * 4);
      if (s >= 0) fatSectors.push(s);
    }
    let difatSec = firstDifatSector;
    for (let d = 0; d < numDifatSectors && difatSec >= 0; d++) {
      const off = sectorOffset(difatSec);
      if (off + sectorSize > buf.length) break;
      const entriesPerSec = sectorSize / 4 - 1;
      for (let i = 0; i < entriesPerSec; i++) {
        const s = buf.readInt32LE(off + i * 4);
        if (s >= 0) fatSectors.push(s);
      }
      difatSec = buf.readInt32LE(off + entriesPerSec * 4);
    }

    const fat = [];
    for (const fsSec of fatSectors) {
      const off = sectorOffset(fsSec);
      for (let i = 0; i < sectorSize / 4 && off + i * 4 + 4 <= buf.length; i++) {
        fat.push(buf.readInt32LE(off + i * 4));
      }
    }

    function readChain(startSec, maxLen = Infinity) {
      const chunks = [];
      let sec = startSec;
      let total = 0;
      const seen = new Set();
      while (sec >= 0 && sec < fat.length && !seen.has(sec) && total < maxLen) {
        seen.add(sec);
        const off = sectorOffset(sec);
        if (off >= buf.length) break;
        const slice = buf.subarray(off, Math.min(off + sectorSize, buf.length));
        chunks.push(slice);
        total += slice.length;
        sec = fat[sec];
      }
      const out = Buffer.concat(chunks);
      return maxLen < Infinity ? out.subarray(0, maxLen) : out;
    }

    const dirBuf = readChain(firstDirSector);
    const entries = [];
    for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
      const nameLen = dirBuf.readUInt16LE(off + 64);
      const type = dirBuf[off + 66];
      if (type === 0 || nameLen < 2 || nameLen > 64) continue;
      const name = dirBuf.subarray(off, off + nameLen - 2).toString('utf16le');
      const startSec = dirBuf.readInt32LE(off + 116);
      const size = dirBuf.readUInt32LE(off + 120);
      entries.push({ name, type, startSec, size });
    }

    const root = entries[0];
    const miniStream = root && root.startSec >= 0 ? readChain(root.startSec, root.size) : Buffer.alloc(0);
    const miniFatBuf = firstMiniFatSector >= 0 ? readChain(firstMiniFatSector) : Buffer.alloc(0);
    const miniFat = [];
    for (let i = 0; i + 4 <= miniFatBuf.length; i += 4) miniFat.push(miniFatBuf.readInt32LE(i));

    function readStream(entry) {
      if (!entry || entry.size === 0) return Buffer.alloc(0);
      if (entry.size < miniCutoff && miniStream.length > 0) {
        const chunks = [];
        let sec = entry.startSec;
        let total = 0;
        const seen = new Set();
        while (sec >= 0 && sec < miniFat.length && !seen.has(sec) && total < entry.size) {
          seen.add(sec);
          const off = sec * miniSectorSize;
          if (off >= miniStream.length) break;
          chunks.push(miniStream.subarray(off, Math.min(off + miniSectorSize, miniStream.length)));
          total += miniSectorSize;
          sec = miniFat[sec];
        }
        return Buffer.concat(chunks).subarray(0, entry.size);
      }
      return readChain(entry.startSec, entry.size);
    }

    const fhEntry = entries.find(e => e.name === 'FileHeader');
    const fhBuf = fhEntry ? readStream(fhEntry) : Buffer.alloc(0);
    const isCompressed = fhBuf.length >= 40 ? (fhBuf.readUInt32LE(36) & 1) === 1 : true;

    const sectionEntries = entries
      .filter(e => /^Section\d+$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const extendedCtrlCodes = new Set([1, 2, 3, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23]);
    const texts = [];
    for (const se of sectionEntries) {
      let raw = readStream(se);
      if (isCompressed) {
        try {
          raw = zlib.inflateRawSync(raw);
        } catch {
          continue;
        }
      }
      let ptr = 0;
      const paraTexts = [];
      while (ptr + 4 <= raw.length) {
        const header = raw.readUInt32LE(ptr);
        ptr += 4;
        const tagId = header & 0x3ff;
        let recSize = (header >>> 20) & 0xfff;
        if (recSize === 0xfff) {
          if (ptr + 4 > raw.length) break;
          recSize = raw.readUInt32LE(ptr);
          ptr += 4;
        }
        if (ptr + recSize > raw.length) break;
        if (tagId === 67) {
          let line = '';
          for (let i = 0; i + 2 <= recSize; i += 2) {
            const code = raw.readUInt16LE(ptr + i);
            if (code === 13 || code === 10) {
              line += '\n';
            } else if (code === 9) {
              line += ' ';
              i += 14;
            } else if (code <= 31) {
              if (extendedCtrlCodes.has(code)) i += 14;
            } else {
              line += String.fromCharCode(code);
            }
          }
          if (line.trim()) paraTexts.push(line.trim());
        }
        ptr += recSize;
      }
      if (paraTexts.length > 0) texts.push(paraTexts.join('\n'));
    }

    return texts.join('\n');
  } catch {
    return '';
  }
}

async function extractTextFromPdfBuffer(buf) {
  if (!pdfParseLib || !Buffer.isBuffer(buf) || buf.length < 100) return '';
  try {
    const parsed = await pdfParseLib(buf);
    return parsed?.text || '';
  } catch {
    return '';
  }
}

async function extractNoticeText(buf, fileName = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 32) return '';
  if (/\.(?:xlsx|xls|csv|zip|png|jpg|jpeg|gif)$/i.test(fileName)) return '';

  if (/\.hwpx$/i.test(fileName)) {
    return extractTextFromHwpxBuffer(buf);
  }
  if (/\.hwp$/i.test(fileName)) {
    return extractTextFromHwpBuffer(buf);
  }
  if (/\.pdf$/i.test(fileName)) {
    return await extractTextFromPdfBuffer(buf);
  }
  // Magic bytes fallback
  if (buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    return extractTextFromHwpBuffer(buf);
  }
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    return extractTextFromHwpxBuffer(buf);
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') {
    return await extractTextFromPdfBuffer(buf);
  }
  return '';
}

// =========================================================================
// 2. 공고문 원문에서 '입찰참가자격' 조항 정밀 분리
// =========================================================================
function extractQualificationSection(fullText) {
  if (!fullText) return '';
  const norm = String(fullText).replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ');

  // '입찰참가자격' / '입찰 참가자격' / '견적제출 참가자격' / '참가자격' 헤더 위치 탐색
  const startRegexes = [
    /(?:^|\n)\s*(?:\d+\.|[가-하]\.|[①-⑮]|[IVX]+\.)?\s*(?:입찰\s*참가\s*자격|견적\s*제출\s*참가\s*자격|입찰\s*참가자격\s*및\s*제한)/,
    /입찰\s*참가\s*자격\s*[:：]/,
    /참가\s*자격\s*[:：]/
  ];

  let startIdx = -1;
  for (const re of startRegexes) {
    const m = norm.match(re);
    if (m && typeof m.index === 'number') {
      startIdx = m.index;
      break;
    }
  }

  if (startIdx === -1) {
    // 헤더가 특이한 경우 전체 텍스트 앞 6000자 내에서 제한 탐색
    return norm.slice(0, 6000);
  }

  const afterStart = norm.slice(startIdx);
  // 다음 대제목(공동수급/하도급/현장설명/입찰보증금/예정가격/낙찰자/입찰의 무효/제안서)에서 종료
  const endRe = /\n\s*\d+\.\s*(?:하도급|현장\s*설명|입찰\s*보증금|예정\s*가격|낙찰자|입찰의\s*무효|입찰\s*무효|제안서\s*(?:발표|평가|제출)|사업\s*설명|청렴계약|국민건강보험|안전\s*및\s*보건|계약\s*체결|입찰\s*전\s*유의)/;
  const endMatch = afterStart.slice(30).match(endRe);
  if (endMatch && typeof endMatch.index === 'number') {
    return afterStart.slice(0, Math.min(3500, 30 + endMatch.index));
  }
  return afterStart.slice(0, 3000);
}

// =========================================================================
// 3. '입찰참가자격' 조항에서 공식 업종코드·업종명 및 직접생산확인 세부품명 추출
// =========================================================================
const OFFICIAL_LICENSE_PATTERNS = [
  // 측량업
  { code: '5021', name: '측량업(측지측량업)', shortName: '측지측량업', re: /측지\s*측량업|업종\s*코드\s*[:：]?\s*5021\b|\(\s*5021\s*\)/ },
  { code: '5022', name: '측량업(지적측량업)', shortName: '지적측량업', re: /지적\s*측량업|업종\s*코드\s*[:：]?\s*5022\b|\(\s*5022\s*\)/ },
  { code: '5023', name: '측량업(기타-공공측량업)', shortName: '공공측량업', permitted: '[측량업(측지측량업)/5021]', re: /공공\s*측량업|업종\s*코드\s*[:：]?\s*5023\b|\(\s*5023\s*\)/ },
  { code: '5024', name: '측량업(기타-일반측량업)', shortName: '일반측량업', permitted: '[측량업(측지측량업)/5021]', re: /일반\s*측량업|업종\s*코드\s*[:：]?\s*5024\b|\(\s*5024\s*\)/ },
  { code: '5026', name: '측량업(기타-항공촬영업)', shortName: '항공촬영업', re: /항공\s*촬영업|업종\s*코드\s*[:：]?\s*5026\b|\(\s*5026\s*\)/ },
  { code: '5027', name: '측량업(기타-공간영상도화업)', shortName: '공간영상도화업', re: /공간\s*영상\s*도화업|업종\s*코드\s*[:：]?\s*5027\b|\(\s*5027\s*\)/ },
  { code: '5028', name: '측량업(기타-영상처리업)', shortName: '영상처리업', re: /영상\s*처리업|업종\s*코드\s*[:：]?\s*5028\b|\(\s*5028\s*\)/ },
  { code: '5029', name: '측량업(기타-수치지도제작업)', shortName: '수치지도제작업', re: /수치\s*지도\s*제작업|업종\s*코드\s*[:：]?\s*5029\b|\(\s*5029\s*\)/ },
  { code: '5031', name: '측량업(기타-지하시설물측량업)', shortName: '지하시설물측량업', re: /지하\s*시설물\s*측량업|업종\s*코드\s*[:：]?\s*5031\b|\(\s*5031\s*\)/ },
  // SW사업자
  { code: '1468', name: '소프트웨어사업자(컴퓨터관련서비스사업)', shortName: '컴퓨터관련서비스사업', re: /컴퓨터\s*관련\s*서비스\s*사업|업종\s*코드\s*[:：]?\s*1468\b|\(\s*1468\s*\)/ },
  { code: '1426', name: '소프트웨어사업자(패키지소프트웨어개발·공급사업)', shortName: '패키지SW개발·공급', re: /패키지\s*소프트웨어\s*개발|업종\s*코드\s*[:：]?\s*1426\b|\(\s*1426\s*\)/ },
  { code: '1469', name: '소프트웨어사업자(디지털콘텐츠개발서비스사업)', shortName: '디지털콘텐츠개발', re: /디지털\s*콘텐츠\s*개발\s*서비스|업종\s*코드\s*[:：]?\s*1469\b|\(\s*1469\s*\)/ },
  { code: '1470', name: '소프트웨어사업자(데이터베이스제작및검색서비스사업)', shortName: 'DB제작·검색서비스', re: /데이터베이스\s*제작\s*및\s*검색|업종\s*코드\s*[:：]?\s*1470\b|\(\s*1470\s*\)/ },
  // 학술·연구용역
  { code: '1169', name: '학술.연구용역', shortName: '학술·연구용역', re: /학술[·.\s]*연구\s*용역|업종\s*코드\s*[:：]?\s*1169\b|\(\s*1169\s*\)/ },
  // 타 분야 필수 업종 (미보유 판별용)
  { code: '0036', name: '정보통신공사업', shortName: '정보통신공사업', re: /정보통신\s*공사업|업종\s*코드\s*[:：]?\s*0036\b|\(\s*0036\s*\)/ },
  { code: '6146', name: '정보시스템 감리법인', shortName: '정보시스템 감리법인', re: /정보시스템\s*감리\s*법인|업종\s*코드\s*[:：]?\s*6146\b/ },
  { code: '3588', name: '엔지니어링사업(토질·지질)', shortName: '토질·지질', re: /지하안전\s*평가\s*전문기관|토질[·,\s]*지질|업종\s*코드\s*[:：]?\s*3588\b/ },
  { code: '3578', name: '엔지니어링사업(상하수도)', shortName: '엔지니어링(상하수도)', re: /엔지니어링\s*사업[^.\n]{0,30}상하수도|업종\s*코드\s*[:：]?\s*3578\b/ },
  { code: '0013', name: '상하수도설비공사업', shortName: '상하수도설비공사업', re: /상하수도\s*설비\s*공사업|업종\s*코드\s*[:：]?\s*0013\b/ },
  { code: '4990', name: '실내건축공사업', shortName: '실내건축공사업', re: /실내\s*건축\s*공사업|업종\s*코드\s*[:：]?\s*4990\b/ },
  { code: '1172', name: '근로자파견사업', shortName: '근로자파견사업', re: /근로자\s*파견\s*사업|업종\s*코드\s*[:：]?\s*1172\b|\(\s*1172\s*\)/ },
  { code: '0037', name: '전기공사업', shortName: '전기공사업', re: /전기\s*공사업|업종\s*코드\s*[:：]?\s*0037\b/ },
  // 항공·드론사업
  { code: '1259', name: '항공기사용사업', shortName: '항공기사용사업', re: /항공기\s*사용\s*사업|업종\s*코드\s*[:：]?\s*1259\b|\(\s*1259\s*\)/ },
  { code: '6039', name: '초경량비행장치사용사업', shortName: '초경량비행장치사용사업', re: /초경량\s*비행장치\s*사용\s*사업|업종\s*코드\s*[:：]?\s*6039\b|\(\s*6039\s*\)/ }
];

const DIRECT_PRODUCT_NAMES = {
  '8115169901': '공간정보DB구축서비스',
  '8111159901': '정보시스템개발서비스',
  '8111189901': '정보시스템유지관리서비스',
  '8111229901': '소프트웨어유지및지원서비스',
  '8111159801': '패키지소프트웨어개발및도입서비스',
  '8111181101': '운영위탁서비스',
  '8115160401': '지도작성서비스',
  '8115160201': '측량서비스'
};

/**
 * 문서(공고문·제안요청서) 내 모든 '참가자격' 조항 구간 수집 (목차/벌칙 문장 자동 회피)
 */
function extractAllQualificationSections(fullText) {
  if (!fullText) return '';
  const norm = String(fullText).replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ');
  const endRe = /\n\s*(?:\d+\.|[가-하]\.|[ⅠⅡⅢⅣⅤ]+\.)\s*(?:하도급|현장\s*설명|입찰\s*보증금|예정\s*가격|낙찰자\s*선정|입찰의\s*무효|입찰\s*무효|제안서\s*(?:발표|평가|제출|작성)|사업\s*설명|청렴계약|국민건강보험|안전\s*및\s*보건|계약\s*체결|입찰\s*전\s*유의|협상\s*절차|보안\s*대책)/;

  const chunks = [];
  const hitRe = /(?:입찰\s*참가\s*자격|제안\s*참가\s*자격|견적\s*제출\s*참가\s*자격|참가\s*자격|사업자\s*선정\s*자격)/g;
  let m;
  let lastEnd = -1;

  while ((m = hitRe.exec(norm)) !== null) {
    const idx = m.index;
    if (idx < lastEnd) continue;
    // 부정당업자/벌칙 문장 ("입찰참가자격을 제한함/제한받") 건너뛰기
    const next20 = norm.slice(idx, idx + 35);
    if (/참가\s*자격[을를]?\s*제한/.test(next20)) continue;

    // 목차 라인(뒤에 바로 페이지 숫자와 다음 목차 항목이 이어지는 경우) 건너뛰기
    const lineEnd = norm.indexOf('\n', idx);
    const sameLine = norm.slice(idx, lineEnd === -1 ? idx + 80 : Math.min(lineEnd, idx + 80)).trim();
    if (/(?:참가\s*자격|자격)[^\n]{0,15}\s+\d{1,3}\s*$/.test(sameLine)) {
      const nextLineStart = lineEnd === -1 ? norm.length : lineEnd + 1;
      const nextLine = norm.slice(nextLineStart, nextLineStart + 80);
      if (/\d{1,3}\s*(?:\n|$)/.test(nextLine.split('\n')[0])) continue;
    }

    const after = norm.slice(idx);
    const endMatch = after.slice(30).match(endRe);
    const len = endMatch && typeof endMatch.index === 'number'
      ? Math.min(3500, 30 + endMatch.index)
      : 2800;
    const snippet = after.slice(0, len);
    chunks.push(snippet);
    lastEnd = idx + Math.min(len, 1800);
  }

  if (chunks.length > 0) {
    return chunks.join('\n\n');
  }
  return extractQualificationSection(norm);
}

function parseQualificationsFromText(fullText) {
  const section = extractAllQualificationSections(fullText);
  if (!section) return null;

  // 줄바꿈으로 쪼개진 한글 단어 복원 (예: "측\n량업(기타-수치지도제작업)" -> "측량업(기타-수치지도제작업)")
  const compact = section.replace(/([가-힣0-9()·-])\n([가-힣0-9()·-])/g, '$1$2');

  const foundLicenses = [];
  const seenCodes = new Set();

  for (const pat of OFFICIAL_LICENSE_PATTERNS) {
    if (pat.re.test(compact)) {
      if (!seenCodes.has(pat.code)) {
        seenCodes.add(pat.code);
        foundLicenses.push({
          rawName: `${pat.name}/${pat.code}`,
          name: pat.name,
          shortName: pat.shortName,
          code: pat.code,
          permitted: pat.permitted || '',
          groups: ['1'],
          source: 'notice_doc'
        });
      }
    }
  }

  // '측지측량업(5021)'과 '공공측량업(5023)'이 '또는'으로 병기된 경우 조합 1/2로 정확히 분리
  let groups = {};
  const has5021 = foundLicenses.some(l => l.code === '5021');
  const has5023 = foundLicenses.some(l => l.code === '5023');
  if (has5021 && has5023 && /또는/.test(compact)) {
    const common = foundLicenses.filter(l => l.code !== '5021' && l.code !== '5023');
    groups['1'] = [foundLicenses.find(l => l.code === '5021'), ...common];
    groups['2'] = [foundLicenses.find(l => l.code === '5023'), ...common];
  } else if (foundLicenses.length > 0) {
    groups['1'] = [...foundLicenses];
  }

  // 직접생산확인증명서 10자리 세부품명번호 추출
  const directProducts = [];
  const seenDp = new Set();
  const dpMatches = compact.match(/\b(8[01]\d{8})\b/g) || [];
  dpMatches.forEach(code => {
    if (!seenDp.has(code)) {
      seenDp.add(code);
      directProducts.push({
        code,
        name: DIRECT_PRODUCT_NAMES[code] || `세부품명(${code})`
      });
    }
  });

  // 지역제한 문구 확인 (전산에 지역이 누락된 경우 보조 확인용)
  const regionRestrictedInDoc = /(?:주된\s*영업소의?\s*소재지|본사\s*소재지)[^.\n]{0,60}(?:두|있어야|소재한)/.test(compact);

  // 기업규모 제한 문구 확인 (소기업·소상공인 한정 vs 중소기업 제한) - PDF 줄바꿈 분절 대응을 위해 공백 정규화
  const flat = compact.replace(/\s+/g, ' ');
  // '중·소기업', '중소기업', '중기업, 소기업' 등 중기업 포함 표현은 소기업 한정 오매칭 방지를 위해 치환 후 판별
  const withoutSmeCompound = flat
    .replace(/중\s*[·ㆍ•∙‧・.,/\-]\s*소기업/g, '중소기업')
    .replace(/중기업\s*(?:[·ㆍ•∙‧・.,/\-]|및|또는)\s*소기업/g, '중소기업')
    .replace(/중소기업/g, 'SME_TERM');

  const isStrictSmallEnterprise =
    /(?:따른|의한)\s*소기업(?:자)?(?:\s*[,·ㆍ•∙‧・/]|\s*또는|\s*및|\s*\()/.test(withoutSmeCompound) ||
    /(?:^|[\s(「『'"])소기업(?:자)?\s*(?:또는|및|,)\s*(?:「[^」]{0,35}」[^.]{0,25})?소상공인/.test(withoutSmeCompound) ||
    /소기업\s*[·ㆍ•∙‧・/]\s*소상공인\s*(?:제한|한정|간\s*(?:제한\s*)?경쟁|으로\s*제한|만\s*참가|대상)/.test(withoutSmeCompound) ||
    /소기업\s*\(\s*소상공인\s*포함\s*\)/.test(withoutSmeCompound) ||
    /(?:국가계약법|국가를\s*당사자로\s*하는\s*계약에\s*관한\s*법률)\s*시행령\s*제21조제1항제10호/.test(flat);

  const isGeneralSme =
    /중소기업자\s*간\s*(?:제한\s*)?경쟁|중\s*[·ㆍ•∙‧・.,/\-]?\s*소기업자|중(?:기업\s*(?:[·ㆍ•∙‧・.,/\-]|및|또는)|[·ㆍ•∙‧・.,/\-])?\s*소기업\s*(?:[·ㆍ•∙‧・.,/\-]|및|또는)\s*소상공인\s*확인서|중소기업\s*(?:\(소상공인\)\s*)?확인서|중소기업\s*(?:또는|및)\s*소상공인/.test(flat);

  let enterpriseSizeLimit = null;
  if (isStrictSmallEnterprise) {
    enterpriseSizeLimit = {
      type: 'small_enterprise',
      label: '소기업·소상공인 제한',
      detail: '소기업·소상공인 한정 입찰 (자사 중기업 참여 불가)'
    };
  } else if (isGeneralSme) {
    enterpriseSizeLimit = {
      type: 'sme',
      label: '중소기업 제한',
      detail: '중소기업(중기업·소기업·소상공인) 확인서 요건 — 자사 중기업 확인서 보유 충족'
    };
  }

  return {
    licenses: foundLicenses,
    groups,
    directProducts,
    regionRestrictedInDoc,
    enterpriseSizeLimit,
    excerpt: compact.slice(0, 600).trim()
  };
}

function parseContentDispositionFilename(cd) {
  if (!cd) return '';
  const mStar = cd.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (mStar) {
    try { return decodeURIComponent(mStar[1].replace(/^["']|["']$/g, '')); } catch {}
  }
  const mPlain = cd.match(/filename\s*=\s*["']?([^;"'\r\n]+)["']?/i);
  if (mPlain) {
    try { return decodeURIComponent(mPlain[1]); } catch { return mPlain[1]; }
  }
  return '';
}

/**
 * 단일 공고의 첨부파일을 우선순위(1: 공고문 -> 2: 제안요청서/규격서 -> 3: 과업지시서)로 탐색해 입찰참가자격 원문 파싱
 * - 1순위 공고문에서 업종이 추출되지 않으면 제안요청서·과업지시서까지 자동 폴백 탐색
 */
async function parseBidNoticeQualifications(bid, { fetchBidAttachments, serviceKey }) {
  const cleanNo = (bid.bidNtceNo || '').split('-')[0];
  const cleanOrd = bid.bidNtceOrd || '000';

  let files = await fetchBidAttachments({ bidNtceNo: cleanNo, bidNtceOrd: cleanOrd, serviceKey });
  // 정정공고(001 등)에 첨부파일이 비어있으면 원공고(000) 첨부파일 폴백 조회
  if ((!files || files.length === 0) && cleanOrd !== '000') {
    files = await fetchBidAttachments({ bidNtceNo: cleanNo, bidNtceOrd: '000', serviceKey });
  }
  if (!files || files.length === 0) {
    return { parsed: false, sourceFile: null, licenses: [], groups: {}, directProducts: [], enterpriseSizeLimit: null };
  }

  const extRank = (name = '') => {
    if (/\.hwpx$/i.test(name)) return 0;
    if (/\.pdf$/i.test(name)) return 1;
    if (/\.hwp$/i.test(name)) return 2;
    return 9;
  };
  const docRank = (f) => {
    const dt = String(f.docType || '');
    const fn = String(f.fileName || '');
    if ((dt.includes('공고') || fn.includes('공고')) && !/특수조건|일반조건|과업/.test(fn)) return 0;
    if (/제안\s*요청서|설계\s*지침서|규격서|RFP/i.test(fn + ' ' + dt)) return 1;
    if (/과업\s*지시서|과업\s*내용서|과업/.test(fn + ' ' + dt)) return 2;
    return 3;
  };

  // 지원 확장자(.hwpx/.pdf/.hwp)만 추리고 우선순위 정렬 + 동일 베이스 파일명 중복 제거(예: 공고문.pdf와 공고문.hwp)
  const sorted = files
    .filter(f => f && f.fileUrl && extRank(f.fileName || '') < 9)
    .sort((a, b) => (docRank(a) - docRank(b)) || (extRank(a.fileName) - extRank(b.fileName)));

  const orderedTargets = [];
  const seenBase = new Set();
  for (const f of sorted) {
    const base = String(f.fileName || '').replace(/\.(hwpx|pdf|hwp)$/i, '').trim().toLowerCase();
    if (base && seenBase.has(base)) continue;
    if (base) seenBase.add(base);
    orderedTargets.push(f);
  }

  if (orderedTargets.length === 0) {
    return { parsed: false, sourceFile: null, licenses: [], groups: {}, directProducts: [], enterpriseSizeLimit: null };
  }

  const licMap = new Map();
  const dpMap = new Map();
  let mergedGroups = {};
  let primarySourceFile = null;
  let licenseSourceFile = null;
  let anyRegionNote = false;
  let enterpriseSizeLimit = null;
  let parsedAny = false;

  for (const f of orderedTargets.slice(0, 4)) {
    try {
      const res = await fetch(f.fileUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(12000)
      });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 15 * 1024 * 1024) continue;

      const text = await extractNoticeText(buf, f.fileName);
      if (!text || text.trim().length < 30) continue;

      const result = parseQualificationsFromText(text);
      if (!result) continue;
      parsedAny = true;
      if (!primarySourceFile) primarySourceFile = f.fileName;

      if (result.regionRestrictedInDoc) anyRegionNote = true;
      if (result.enterpriseSizeLimit) {
        // 소기업 제한이 더 구체적이므로 우선 유지
        if (!enterpriseSizeLimit || result.enterpriseSizeLimit.type === 'small_enterprise') {
          enterpriseSizeLimit = result.enterpriseSizeLimit;
        }
      }

      (result.directProducts || []).forEach(d => {
        if (!dpMap.has(d.code)) dpMap.set(d.code, d);
      });

      if (result.licenses && result.licenses.length > 0) {
        if (!licenseSourceFile) licenseSourceFile = f.fileName;
        result.licenses.forEach(l => {
          if (!licMap.has(l.code)) licMap.set(l.code, l);
        });
        if (result.groups && Object.keys(result.groups).length > Object.keys(mergedGroups).length) {
          mergedGroups = result.groups;
        }
      }

      // 공고문(0순위) 또는 제안요청서(1순위)에서 업종을 찾았으면 불필요한 후속 다운로드 중단
      if (licMap.size > 0) break;
    } catch {
      continue;
    }
  }

  const licenses = Array.from(licMap.values());
  const directProducts = Array.from(dpMap.values());

  if (licenses.length > 0 && Object.keys(mergedGroups).length === 0) {
    mergedGroups = { '1': [...licenses] };
  }

  return {
    parsed: parsedAny,
    sourceFile: licenseSourceFile || primarySourceFile || orderedTargets[0].fileName,
    licenses,
    groups: mergedGroups,
    directProducts,
    regionRestrictedInDoc: anyRegionNote,
    enterpriseSizeLimit
  };
}

/**
 * 사전규격 첨부 규격서/제안요청서(specDocFiles: .hwp / .hwpx / .pdf) 원문에서 업종·직생 추출
 */
async function parsePreSpecDocumentQualifications(bid) {
  const specFiles = Array.isArray(bid?.specDocFiles) ? bid.specDocFiles : [];
  if (specFiles.length === 0) {
    return { parsed: false, sourceFile: null, licenses: [], groups: {}, directProducts: [] };
  }

  const licMap = new Map();
  const dpMap = new Map();
  let mergedGroups = {};
  let matchedSourceFile = null;
  let anyRegionNote = false;
  let enterpriseSizeLimit = null;
  let parsedAnyFile = false;

  for (const f of specFiles.slice(0, 3)) {
    const fileUrl = f.fileUrl || f.url;
    if (!fileUrl) continue;
    try {
      const res = await fetch(fileUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) continue;

      const cdName = parseContentDispositionFilename(res.headers.get('content-disposition') || '');
      const realName = cdName || f.fileName || f.name || '';
      if (realName && !f.realFileName) {
        f.realFileName = realName;
      }

      if (/\.(?:xlsx|xls|csv|zip|png|jpg|jpeg|gif)$/i.test(realName)) continue;

      const buf = Buffer.from(await res.arrayBuffer());
      // 15MB 초과는 메모리 보호를 위해 스킵
      if (buf.length > 15 * 1024 * 1024) continue;

      const text = await extractNoticeText(buf, realName);
      if (!text || text.trim().length < 50) continue;
      parsedAnyFile = true;

      const result = parseQualificationsFromText(text);
      if (!result) continue;

      if (result.regionRestrictedInDoc) anyRegionNote = true;
      if (result.enterpriseSizeLimit) {
        if (!enterpriseSizeLimit || result.enterpriseSizeLimit.type === 'small_enterprise') {
          enterpriseSizeLimit = result.enterpriseSizeLimit;
        }
      }

      const hasHits = (result.licenses && result.licenses.length > 0) || (result.directProducts && result.directProducts.length > 0);
      if (hasHits && !matchedSourceFile) {
        matchedSourceFile = realName || f.fileName || '규격서 첨부파일';
      }

      (result.licenses || []).forEach(l => {
        if (!licMap.has(l.code)) {
          licMap.set(l.code, { ...l, source: 'spec_doc' });
        }
      });
      (result.directProducts || []).forEach(d => {
        if (!dpMap.has(d.code)) {
          dpMap.set(d.code, d);
        }
      });

      if (result.groups && Object.keys(result.groups).length > Object.keys(mergedGroups).length) {
        mergedGroups = result.groups;
      }
    } catch {
      continue;
    }
  }

  const licenses = Array.from(licMap.values());
  const directProducts = Array.from(dpMap.values());

  if (licenses.length > 0 && Object.keys(mergedGroups).length === 0) {
    mergedGroups = { '1': [...licenses] };
  } else if (licenses.length > 0) {
    // 그룹에 누락된 추가 추출 코드가 있으면 그룹별로 병합 보정
    const inGroupCodes = new Set(Object.values(mergedGroups).flat().map(x => x.code));
    const extras = licenses.filter(l => !inGroupCodes.has(l.code));
    if (extras.length > 0) {
      Object.keys(mergedGroups).forEach(gk => {
        mergedGroups[gk] = [...mergedGroups[gk], ...extras];
      });
    }
  }

  return {
    parsed: parsedAnyFile,
    sourceFile: matchedSourceFile,
    licenses,
    groups: mergedGroups,
    directProducts,
    regionRestrictedInDoc: anyRegionNote,
    enterpriseSizeLimit
  };
}

module.exports = {
  extractTextFromHwpxBuffer,
  extractTextFromHwpBuffer,
  extractTextFromPdfBuffer,
  extractNoticeText,
  extractQualificationSection,
  extractAllQualificationSections,
  parseQualificationsFromText,
  parseBidNoticeQualifications,
  parsePreSpecDocumentQualifications
};
