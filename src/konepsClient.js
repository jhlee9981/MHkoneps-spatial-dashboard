/**
 * 공공데이터포털 조달청 나라장터 입찰공고정보서비스02 OpenAPI 클라이언트
 * 공식 엔드포인트: https://apis.data.go.kr/1230000/ad/BidPublicInfoService02
 * 
 * [조달청 서비스 변경 안내 2026-11 반영]
 * 1. BASE URL: https://apis.data.go.kr/1230000/ad/BidPublicInfoService02 (오퍼레이션별 02 접미사)
 * 2. getBidPblancListInfoAtchFileInfo02: 첨부파일(과업지시서, 공고서, 제안요청서 등) 정보조회 분리 오퍼레이션
 * 3. getBidPblancJntcontrctDutyRgnListInfo02: 공동도급의무지역 및 지역의무공동도급비율 정보조회 분리 오퍼레이션
 * 4. getBidPblancIncntvRgnListInfo02: 가산지역 정보조회 분리 오퍼레이션
 * 5. getBidPblancSubsiCnsttyIndstrytyListInfo02: 부공종 정보조회 분리 오퍼레이션
 */

function normalizeServiceKey(key) {
  const raw = String(key || "").trim();
  if (!raw) return "";
  // 공공데이터포털 Encoding 키(%2B, %2F, %3D 포함)가 들어온 경우 URLSearchParams 이중 인코딩 방지
  if (/%[0-9A-Fa-f]{2}/.test(raw)) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

const DEFAULT_SERVICE_KEY = normalizeServiceKey(process.env.KONEPS_API_KEY || "");
const BASE_ENDPOINT = "https://apis.data.go.kr/1230000/ad/BidPublicInfoService02";
const PRESPEC_BASE_ENDPOINT = "https://apis.data.go.kr/1230000/ao/HrcspSsstndrdInfoService";
const DEFAULT_SEARCH_KEYWORDS = [
  "공간정보", "도로대장", "GIS", "지하시설물", "항공사진", "위성영상",
  "측량", "드론", "BIM",
  "디지털트윈", "국토이용", "지형도면", "기준점", "위치탐사", "지하공간", "지하정보", "부동산종합공부"
];
// OpenAPI 호출 시 띄어쓰기 변형까지 포착하기 위한 검색어 매핑 (예: '디지털트윈' -> '트윈' 조회 후 정규식 검증)
const KEYWORD_API_QUERY_MAP = {
  "디지털트윈": "트윈",
  "디지털 트윈": "트윈"
};
function getApiQueryForKeyword(kw) {
  const trimmed = String(kw || "").trim();
  return KEYWORD_API_QUERY_MAP[trimmed] || trimmed;
}
const { parseBidNoticeQualifications, parsePreSpecDocumentQualifications } = require('./noticeParser');
const { evaluateCompanyEligibility } = require('./companyEligibility');

function isCancelledNotice(item) {
  if (!item) return false;
  if (item.isCancelled === true) return true;
  const kind = String(item.ntceKindNm || "").trim();
  const reason = String(item.chgNtceRsn || "").trim();
  const title = String(item.bidNtceNm || "").trim();
  if (kind.includes("취소")) return true;
  if (/\[?\s*취소\s*공고\s*\]?/.test(reason)) return true;
  if (/^\s*\[?\s*취소\s*공고\s*\]?/.test(title)) return true;
  return false;
}

function isReNotice(item) {
  if (!item) return false;
  if (item.isPreSpec || item.stageType === "사전규격") return false;
  if (item.isReNotice === true) return true;
  const kind = String(item.ntceKindNm || "").trim();
  const reYn = String(item.reNtceYn || "").trim().toUpperCase();
  const title = String(item.bidNtceNm || "").trim();
  if (kind.includes("재공고")) return true;
  if (reYn === "Y") return true;
  if (/재공고/.test(title)) return true;
  return false;
}

function inferCategory(title) {
  const t = title || "";
  if (/디지털\s*트윈|3차원|3D|실감모형|LOD|가상공간|(?:^|[^A-Za-z])BIM(?:[^A-Za-z]|$)/i.test(t)) return "디지털트윈/융합";
  if (/DB|데이터|측량|드론|무인비행|전산화|갱신|구축|수치지도|지적|지형도면|기준점|위치탐사|지하공간|지하정보|지하매설물|지하시설물|도로대장|항공사진|정사영상|위성영상|원격탐사/.test(t)) return "DB/데이터구축";
  if (/유지보수|유지관리|운영|위탁운영|모니터링|헬프데스크/.test(t)) return "유지보수/운영";
  if (/연구|기획|전략|ISP|실태조사|방안|평가|타당성/.test(t)) return "기획/연구/ISP";
  return "시스템/SW구축";
}

function inferOrgType(instName) {
  const name = instName || "";
  if (/부$|처$|청$|원$|국토지리정보원|산림청|해양수산부|국토교통부|국방/.test(name)) return "국가기관";
  if (/특별시$|광역시$|특별자치도$|도$|시$|군$|구$|청사/.test(name)) return "지자체";
  if (/공사$|공단$|진흥원$|정보원$|센터$|기술원$|연구원$|협회$/.test(name)) return "공공기관";
  return "공공기관";
}

function inferKeyThemes(title) {
  const themes = [];
  const map = {
    "공간정보": /공간정보/,
    "도로대장": /도로대장|도로관리|도로시설물/,
    "GIS": /gis|지리정보/i,
    "디지털트윈": /디지털\s*트윈|가상도시/,
    "3D/3차원": /3차원|3D|LOD/,
    "지하시설물": /지하공간|지하정보|지하시설물|지하매설물|위치탐사|상하수도|가스배관/,
    "항공사진": /항공사진|정사영상|공간영상|도화/,
    "위성영상": /위성영상|원격탐사|위성|센서/,
    "측량": /측량|지적측량|공공측량|측지측량|현황측량/,
    "드론": /드론|무인비행|무인항공|UAV/i,
    "BIM": /(^|[^A-Za-z])BIM([^A-Za-z]|$)/i,
    "국토이용/KLIP": /국토이용|KLIP/i,
    "지형도면/기준점": /지형도면|기준점/,
    "부동산종합공부": /부동산종합공부|KRAS/i,
    "지적재조사": /지적|연속지적/,
    "수치지도": /수치지도|국가기본도/,
    "클라우드": /클라우드|네이티브/,
    "자율주행": /자율주행|정밀도로/,
    "스마트시티": /스마트시티|스마트도시/,
    "오픈API/포털": /포털|오픈플랫폼|브이월드|API/,
    "해양/수자원": /해양|수자원|하천|댐/,
    "재난안전": /재난|안전|방재|산불/
  };

  for (const [key, regex] of Object.entries(map)) {
    if (regex.test(title)) {
      themes.push(key);
    }
  }

  if (themes.length === 0) themes.push("공간정보", "GIS");
  return themes;
}

// 7일 단위 날짜 청크 생성기 (조달청 Open API 조회기간 최대 7일 제한 준수)
function generateDateRanges(beginDateStr, endDateStr) {
  const pad = n => String(n).padStart(2, '0');
  const formatDt = (d, isEnd = false) => {
    const y = d.getFullYear();
    const m = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    return `${y}${m}${day}${isEnd ? '2359' : '0000'}`;
  };

  let start, end;
  if (!beginDateStr || !endDateStr) {
    end = new Date();
    start = new Date();
    start.setDate(start.getDate() - 28); // 최근 4주(28일)
  } else {
    const parseDt = s => new Date(
      parseInt(s.substring(0, 4), 10),
      parseInt(s.substring(4, 6), 10) - 1,
      parseInt(s.substring(6, 8), 10)
    );
    start = parseDt(beginDateStr);
    end = parseDt(endDateStr);
  }

  const ranges = [];
  let curr = new Date(start);
  while (curr <= end) {
    let next = new Date(curr);
    next.setDate(next.getDate() + 6); // 7일 범위 (조달청 검색 제한 7일 이내 준수)
    if (next > end) next = new Date(end);

    ranges.push({
      bgn: formatDt(curr, false),
      end: formatDt(next, true)
    });

    curr = new Date(next);
    curr.setDate(curr.getDate() + 1);
  }

  return ranges;
}

function isValidKeywordMatch(title, kw) {
  if (!title || !kw) return false;
  const trimmedKw = String(kw).trim();
  const upperKw = trimmedKw.toUpperCase();
  if (trimmedKw === "디지털트윈" || trimmedKw === "디지털 트윈") {
    // OpenAPI에서 '트윈'으로 폭넓게 조회한 뒤 /디지털\s*트윈/ 정규식으로 띄어쓰기 변형 포착 및 잡음(트윈타워 등) 차단
    return /디지털\s*트윈/i.test(title);
  }
  if (upperKw === "GIS") {
    // DGIST, GIST, LOGIS, REGIST 등 영문 단어 일부 오매칭 제외 (GIS 단독, GISDB, 한글·기호 인접만 허용)
    return /(^|[^A-Za-z])GIS(DB|[^A-Za-z]|$)/i.test(title);
  }
  if (upperKw === "BIM") {
    // 영문 단어 일부 오매칭 제외 (BIM 단독, 한글·숫자·기호 인접만 허용)
    return /(^|[^A-Za-z])BIM([^A-Za-z]|$)/i.test(title);
  }
  if (trimmedKw === "측량") {
    // '예측량', '관측량', '계측량', '실측량', '추측량' 등 '양(量)' 의미 오매칭 제외
    const stripped = String(title).replace(/(?:예|관|계|실|추)측량/g, "");
    return /측량/.test(stripped);
  }
  if (trimmedKw === "기준점") {
    // '기준점수'(평가 점수) 오매칭 제외
    const stripped = String(title).replace(/기준점수/g, "");
    return /기준점/.test(stripped);
  }
  if (trimmedKw === "드론") {
    const stripped = String(title).replace(/(?:하이|스쿼)드론/g, "");
    if (!/드론/.test(stripped)) return false;
    // 공간정보/측량과 무관한 축제·공연·스포츠성 드론 행사 공고 제외 (공간정보·측량·영상 키워드 동반 시 허용)
    const isEntertainmentNoise = /드론\s*(?:라이트\s*쇼|불꽃\s*쇼|불꽃|아트\s*쇼|공연|축제|축구|레이싱|경진\s*대회|체험\s*교실)/.test(stripped);
    const hasSpatialContext = /공간정보|측량|GIS|BIM|정사영상|항공사진|매핑|지적|지도|3D|3차원|디지털\s*트윈|지형도면|기준점|위치탐사|지하공간|지하정보/i.test(stripped);
    return !isEntertainmentNoise || hasSpatialContext;
  }
  return String(title).toLowerCase().includes(trimmedKw.toLowerCase());
}

/**
 * 1. 실시간 공고 목록 조회 (02 오퍼레이션 다중 키워드 병렬 고속 수신)
 */
async function fetchKonepsBids({
  serviceKey = DEFAULT_SERVICE_KEY,
  keyword = null,
  keywords = null,
  beginDate = null,
  endDate = null,
  maxPages = 3
} = {}) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  if (!cleanKey) {
    console.warn('⚠️ KONEPS_API_KEY 환경변수가 설정되지 않아 실시간 OpenAPI 조회를 건너뜁니다.');
    return [];
  }

  // 다중 키워드 정규화 (배열 또는 쉼표 구분 문자열 지원)
  let keywordList = [];
  if (Array.isArray(keywords) && keywords.length > 0) {
    keywordList = keywords;
  } else if (typeof keyword === "string" && keyword.trim()) {
    keywordList = keyword.split(",").map(k => k.trim()).filter(Boolean);
  } else {
    keywordList = [...DEFAULT_SEARCH_KEYWORDS];
  }
  keywordList = Array.from(new Set(keywordList));

  const itemMap = new Map();
  
  // 02 서비스 엔드포인트
  const operations = [
    { op: "getBidPblancListInfoServcPPSSrch02", workType: "일반용역" },
    { op: "getBidPblancListInfoThngPPSSrch02", workType: "물품" },
    { op: "getBidPblancListInfoCnstwkPPSSrch02", workType: "공사" }
  ];

  // 최근 28일 7일 단위 청크
  const chunks = generateDateRanges(beginDate, endDate);
  chunks.reverse(); // 최신 날짜 청크부터 우선 처리

  // 키워드별 소배치(동시 3건 + 250ms 간격 + TPS 429 자동 재시도 + 일일 한도 초과 즉시 중단)
  const flatItems = [];
  const TASK_CONCURRENCY = 3;
  const TASK_DELAY_MS = 250;
  let dailyQuotaHit = false;
  for (const kw of keywordList) {
    if (dailyQuotaHit) break;
    const apiQueryKw = getApiQueryForKeyword(kw);
    const taskSpecs = [];
    for (const { op, workType } of operations) {
      const baseUrl = `${BASE_ENDPOINT}/${op}`;
      for (const chunk of chunks) {
        taskSpecs.push({ baseUrl, workType, chunk });
      }
    }
    for (let i = 0; i < taskSpecs.length; i += TASK_CONCURRENCY) {
      if (dailyQuotaHit) break;
      const batch = taskSpecs.slice(i, i + TASK_CONCURRENCY);
      const batchResults = await Promise.all(batch.map(async ({ baseUrl, workType, chunk }) => {
        const collected = [];
        const pageLimit = Math.max(1, Math.min(5, Number(maxPages) || 1));
        for (let pageNo = 1; pageNo <= pageLimit; pageNo++) {
          if (dailyQuotaHit) break;
          const params = new URLSearchParams({
            serviceKey: cleanKey,
            numOfRows: "100",
            pageNo: String(pageNo),
            inqryDiv: "1",
            inqryBgnDt: chunk.bgn,
            inqryEndDt: chunk.end,
            bidNtceNm: apiQueryKw,
            type: "json"
          });

          const targetUrl = `${baseUrl}?${params.toString()}`;
          const { ok, dailyQuotaExceeded, data } = await fetchJsonWithRetry(targetUrl, 3);
          if (dailyQuotaExceeded) {
            if (!dailyQuotaHit) {
              console.warn("⚠️ 조달청 본공고 OpenAPI 일일 트래픽 한도 초과(코드 22) — 추가 호출 즉시 중단");
            }
            dailyQuotaHit = true;
            break;
          }
          if (!ok || !data) break;
          if (data?.nkoneps?.com?.response?.ResponseError) break;

          const body = data?.response?.body;
          if (!body || !body.items) break;

          const items = Array.isArray(body.items) ? body.items : [body.items];
          items.forEach(item => collected.push({ item, workType, matchedKeyword: kw }));

          const totalCount = Number(body.totalCount || 0);
          if (items.length < 100 || (totalCount > 0 && pageNo * 100 >= totalCount)) {
            break;
          }
          await sleep(TASK_DELAY_MS);
        }
        return collected;
      }));
      flatItems.push(...batchResults.flat());
      if (!dailyQuotaHit && i + TASK_CONCURRENCY < taskSpecs.length) {
        await sleep(TASK_DELAY_MS);
      }
    }
  }

  for (const { item, workType, matchedKeyword } of flatItems) {
    if (!isValidKeywordMatch(item.bidNtceNm || "", matchedKeyword)) {
      continue;
    }
    const fullNo = `${item.bidNtceNo || ""}-${item.bidNtceOrd || "000"}`;
    if (itemMap.has(fullNo)) {
      const existing = itemMap.get(fullNo);
      if (matchedKeyword && !existing.searchKeywords.includes(matchedKeyword)) {
        existing.searchKeywords.push(matchedKeyword);
      }
      continue;
    }

    const budget = Number(item.asignBdgtAmt || item.presmptPrce || 0);
    const noticeDt = item.bidNtceDt ? `${item.bidNtceDt.substring(0, 10)} ${item.bidNtceDt.substring(11, 19)}` : "";
    const closeDt = item.bidClseDt ? `${item.bidClseDt.substring(0, 10)} ${item.bidClseDt.substring(11, 19)}` : "";
    const openDt = item.opengDt ? `${item.opengDt.substring(0, 10)} ${item.opengDt.substring(11, 19)}` : "";

    const proj = {
      bidNtceNo: fullNo,
      bidNtceOrd: item.bidNtceOrd || "000",
      ntceKindNm: item.ntceKindNm || "등록공고",
      reNtceYn: item.reNtceYn || "",
      chgNtceRsn: item.chgNtceRsn || "",
      isCancelled: isCancelledNotice(item),
      bidNtceNm: item.bidNtceNm || "",
      ntceInsttNm: item.ntceInsttNm || "조달청",
      dminsttNm: item.dminsttNm || item.ntceInsttNm || "",
      orgType: inferOrgType(item.dminsttNm || item.ntceInsttNm),
      category: inferCategory(item.bidNtceNm),
      workType: workType,
      noticeType: item.cntrctCnclsMthdNm || "제한경쟁",
      awardMethod: item.sucsfbidMthdNm || "협상에 의한 계약",
      assignBdgtAmt: budget,
      presmptPrce: Number(item.presmptPrce || Math.round(budget / 1.1)),
      bsisAmt: Number(item.bsisAmount || 0),
      bidNtceDt: noticeDt,
      bidClseDt: closeDt,
      opengDt: openDt,
      bidPrcsTypeNm: "입찰공고중",
      bidNtceDtlUrl: item.bidNtceDtlUrl ? item.bidNtceDtlUrl.replace(':8081', '') : `https://www.g2b.go.kr#PNPE027_01?bidPbancNo=${item.bidNtceNo}&bidPbancOrd=${item.bidNtceOrd || '000'}`,
      isSuccessBidded: false,
      succBidAmt: null,
      succBidCorp: null,
      bidRate: null,
      isUnder500M: budget < 500000000,
      budgetTier: budget < 50000000 ? "5천만 미만" : (budget < 100000000 ? "5천만~1억" : (budget < 300000000 ? "1억~3억" : (budget < 500000000 ? "3억~5억" : "5억 이상"))),
      keyThemes: inferKeyThemes(item.bidNtceNm),
      searchKeywords: matchedKeyword ? [matchedKeyword] : [],
      // 조달청 OpenAPI 공식 입찰자격 기본 내장 필드
      indstrytyLmtYn: item.indstrytyLmtYn || "",
      prdctClsfcLmtYn: item.prdctClsfcLmtYn || "",
      purchsObjPrdctList: item.purchsObjPrdctList || "",
      arsltCmptYn: item.arsltCmptYn || "",
      bidPrtcptLmtYn: item.bidPrtcptLmtYn || "",
      cmmnSpldmdCorpRgnLmtYn: item.cmmnSpldmdCorpRgnLmtYn || "",
      cmmnSpldmdMethdNm: item.cmmnSpldmdMethdNm || "",
      rgnLmtBidLocplcJdgmBssNm: item.rgnLmtBidLocplcJdgmBssNm || "",
      jntcontrctDutyRgnNm1: item.jntcontrctDutyRgnNm1 || "",
      rgnDutyJntcontrctRt: item.rgnDutyJntcontrctRt || "",
      pubPrcrmntClsfcNo: item.pubPrcrmntClsfcNo || "",
      pubPrcrmntClsfcNm: item.pubPrcrmntClsfcNm || "",
      techAbltEvlRt: item.techAbltEvlRt || "",
      bidPrceEvlRt: item.bidPrceEvlRt || "",
      bfSpecRgstNo: item.bfSpecRgstNo || "",
      stageType: isReNotice(item) ? "재공고" : "본공고",
      isReNotice: isReNotice(item),
      isPreSpec: false,
      summary: `${item.dminsttNm || item.ntceInsttNm}에서 발주한 ${item.bidNtceNm} 실제 조달청 나라장터 공고입니다.`
    };
    itemMap.set(fullNo, proj);
  }

  const allItems = Array.from(itemMap.values());
  // 최신 공고순 정렬
  allItems.sort((a, b) => (b.bidNtceDt || "").localeCompare(a.bidNtceDt || ""));
  return allItems;
}

/**
 * 2. [신규 02 오퍼레이션] getBidPblancListInfoAtchFileInfo02 (첨부파일정보조회)
 * 과업지시서, 제안요청서, 공고서 원문 다운로드 URL 추출
 */
async function fetchBidAttachments({ bidNtceNo, bidNtceOrd = "000", serviceKey = DEFAULT_SERVICE_KEY }) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  const cleanNo = (bidNtceNo || "").split("-")[0];
  const cleanOrd = (bidNtceOrd || "000").split("-").pop();

  const url = `${BASE_ENDPOINT}/getBidPblancListInfoAtchFileInfo02?` + new URLSearchParams({
    serviceKey: cleanKey,
    inqryDiv: "2",
    bidNtceNo: cleanNo,
    bidNtceOrd: cleanOrd,
    type: "json",
    numOfRows: "20",
    pageNo: "1"
  }).toString();

  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    const text = await res.text();
    const data = JSON.parse(text);
    const body = data?.response?.body;
    if (!body || !body.items) return [];

    const items = Array.isArray(body.items) ? body.items : [body.items];
    return items.map(item => ({
      sno: item.atchSno,
      docType: item.atchDocDivNm || "첨부파일",
      fileName: item.atchFileNm || "첨부파일",
      fileUrl: item.atchFileUrl || "",
      noticeDt: item.ntceNticeDt || ""
    }));
  } catch (err) {
    console.error(`fetchBidAttachments error for ${bidNtceNo}:`, err.message);
    return [];
  }
}

/**
 * 3. [신규 02 오퍼레이션] getBidPblancJntcontrctDutyRgnListInfo02 (공동도급의무지역 정보조회)
 * 지역의무공동도급비율 및 공동도급의무지역명 조회
 */
async function fetchBidJointContract({ bidNtceNo, bidNtceOrd = "000", serviceKey = DEFAULT_SERVICE_KEY }) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  const cleanNo = (bidNtceNo || "").split("-")[0];
  const cleanOrd = (bidNtceOrd || "000").split("-").pop();

  const url = `${BASE_ENDPOINT}/getBidPblancJntcontrctDutyRgnListInfo02?` + new URLSearchParams({
    serviceKey: cleanKey,
    inqryDiv: "2",
    bidNtceNo: cleanNo,
    bidNtceOrd: cleanOrd,
    type: "json",
    numOfRows: "10",
    pageNo: "1"
  }).toString();

  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    const text = await res.text();
    const data = JSON.parse(text);
    const body = data?.response?.body;
    if (!body || !body.items) return [];

    const items = Array.isArray(body.items) ? body.items : [body.items];
    return items.map(item => ({
      dutyRgnNm: item.jntcontrctDutyRgnNm || "",
      dutyRate: item.rgnDutyJntcontrctRt || ""
    }));
  } catch (err) {
    console.error(`fetchBidJointContract error for ${bidNtceNo}:`, err.message);
    return [];
  }
}

/**
 * 4. [신규 02 오퍼레이션] getBidPblancIncntvRgnListInfo02 (가산지역 정보조회)
 */
async function fetchBidIncentiveRegion({ bidNtceNo, bidNtceOrd = "000", serviceKey = DEFAULT_SERVICE_KEY }) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  const cleanNo = (bidNtceNo || "").split("-")[0];
  const cleanOrd = (bidNtceOrd || "000").split("-").pop();

  const url = `${BASE_ENDPOINT}/getBidPblancIncntvRgnListInfo02?` + new URLSearchParams({
    serviceKey: cleanKey,
    inqryDiv: "2",
    bidNtceNo: cleanNo,
    bidNtceOrd: cleanOrd,
    type: "json",
    numOfRows: "10",
    pageNo: "1"
  }).toString();

  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    const text = await res.text();
    const data = JSON.parse(text);
    const body = data?.response?.body;
    if (!body || !body.items) return [];

    const items = Array.isArray(body.items) ? body.items : [body.items];
    return items.map(item => ({
      incentiveRgnNm: item.incntvRgnNm || ""
    }));
  } catch (err) {
    console.error(`fetchBidIncentiveRegion error for ${bidNtceNo}:`, err.message);
    return [];
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, maxRetries = 2) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        signal: AbortSignal.timeout(10000)
      });
      const text = await res.text();
      // 코드 22 (일일 트래픽 초과)는 재시도해도 해소되지 않으므로 즉시 중단
      if (text.includes("LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR") || text.includes('"returnReasonCode": "22"') || text.includes('"returnReasonCode":"22"')) {
        return { ok: false, rateLimited: true, dailyQuotaExceeded: true, data: null };
      }
      if (res.status === 429 || text.includes("LIMITED_NUMBER_OF_SERVICE_REQUESTS_PER_SECOND")) {
        if (attempt < maxRetries) {
          await sleep(1100 * (attempt + 1) + Math.floor(Math.random() * 400));
          continue;
        }
        return { ok: false, rateLimited: true, dailyQuotaExceeded: false, data: null };
      }
      const data = JSON.parse(text);
      const headerCode = data?.response?.header?.resultCode;
      if (headerCode && headerCode !== "00") {
        return { ok: false, rateLimited: false, dailyQuotaExceeded: false, data };
      }
      const errCode = String(data?.OpenAPI_ServiceResponse?.cmmMsgHeader?.returnReasonCode || "");
      if (errCode === "22") {
        return { ok: false, rateLimited: true, dailyQuotaExceeded: true, data };
      }
      if (data?.OpenAPI_ServiceResponse) {
        if (attempt < maxRetries) {
          await sleep(1100 * (attempt + 1) + Math.floor(Math.random() * 400));
          continue;
        }
        return { ok: false, rateLimited: true, dailyQuotaExceeded: false, data };
      }
      return { ok: true, rateLimited: false, dailyQuotaExceeded: false, data };
    } catch (err) {
      if (attempt < maxRetries) {
        await sleep(600 * (attempt + 1));
        continue;
      }
      return { ok: false, rateLimited: false, dailyQuotaExceeded: false, data: null };
    }
  }
  return { ok: false, rateLimited: false, dailyQuotaExceeded: false, data: null };
}

/**
 * 5. [공식 02 오퍼레이션] getBidPblancListInfoPrtcptPsblRgn02 (참가가능지역 정보조회)
 */
async function fetchBidPrtcptPsblRgn({ bidNtceNo, bidNtceOrd = "000", serviceKey = DEFAULT_SERVICE_KEY }) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  if (!cleanKey) return { ok: false, regions: [] };
  const cleanNo = (bidNtceNo || "").split("-")[0];
  const cleanOrd = (bidNtceOrd || "000").split("-").pop();

  const url = `${BASE_ENDPOINT}/getBidPblancListInfoPrtcptPsblRgn02?` + new URLSearchParams({
    serviceKey: cleanKey,
    inqryDiv: "2",
    bidNtceNo: cleanNo,
    bidNtceOrd: cleanOrd,
    type: "json",
    numOfRows: "50",
    pageNo: "1"
  }).toString();

  const { ok, data } = await fetchJsonWithRetry(url, 2);
  if (!ok) return { ok: false, regions: [] };
  const body = data?.response?.body;
  if (!body || !body.items) return { ok: true, regions: [] };

  const items = Array.isArray(body.items) ? body.items : [body.items];
  return {
    ok: true,
    regions: Array.from(new Set(items.map(item => (item.prtcptPsblRgnNm || "").trim()).filter(Boolean)))
  };
}

/**
 * 6. [공식 02 오퍼레이션] getBidPblancListInfoLicenseLimit02 (면허제한 정보조회)
 */
async function fetchBidLicenseLimit({ bidNtceNo, bidNtceOrd = "000", serviceKey = DEFAULT_SERVICE_KEY }) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  if (!cleanKey) return { ok: false, list: [], groups: {} };
  const cleanNo = (bidNtceNo || "").split("-")[0];
  const cleanOrd = (bidNtceOrd || "000").split("-").pop();

  const url = `${BASE_ENDPOINT}/getBidPblancListInfoLicenseLimit02?` + new URLSearchParams({
    serviceKey: cleanKey,
    inqryDiv: "2",
    bidNtceNo: cleanNo,
    bidNtceOrd: cleanOrd,
    type: "json",
    numOfRows: "50",
    pageNo: "1"
  }).toString();

  const { ok, data } = await fetchJsonWithRetry(url, 2);
  if (!ok) return { ok: false, list: [], groups: {} };
  const body = data?.response?.body;
  if (!body || !body.items) return { ok: true, list: [], groups: {} };

  const items = Array.isArray(body.items) ? body.items : [body.items];
  const groups = {};
  const dedupMap = new Map();

  items.forEach(item => {
    const rawName = (item.lcnsLmtNm || "").trim();
    if (!rawName) return;
    const grpNo = String(item.lmtGrpNo || "1");
    const permitted = (item.permsnIndstrytyList || "").trim();

    // "소프트웨어사업자(컴퓨터관련서비스사업)/1468" -> name, code 분리
    const slashIdx = rawName.lastIndexOf("/");
    const nameOnly = slashIdx > 0 ? rawName.substring(0, slashIdx).trim() : rawName;
    const code = slashIdx > 0 ? rawName.substring(slashIdx + 1).trim() : "";

    // 짧은 표시명 생성 (괄호 내부 핵심명 우선 추출)
    let shortName = nameOnly;
    const parenMatch = nameOnly.match(/\((?:기타-)?([^)]+)\)/);
    if (parenMatch && parenMatch[1]) {
      shortName = parenMatch[1].trim();
    }

    const entry = { rawName, name: nameOnly, shortName, code, permitted };
    if (!groups[grpNo]) groups[grpNo] = [];
    if (!groups[grpNo].some(x => x.rawName === rawName)) {
      groups[grpNo].push(entry);
    }

    if (!dedupMap.has(rawName)) {
      dedupMap.set(rawName, { ...entry, groups: [grpNo] });
    } else {
      const ex = dedupMap.get(rawName);
      if (!ex.groups.includes(grpNo)) ex.groups.push(grpNo);
      if (permitted && !ex.permitted) ex.permitted = permitted;
    }
  });

  return {
    ok: true,
    list: Array.from(dedupMap.values()),
    groups
  };
}

/**
 * 7. 공고 배열에 조달청 공식 입찰자격(참가가능지역 + 면허제한) 증분 보강
 *    - 공공데이터포털 초당 요청제한(TPS 429)을 준수하기 위해 소배치(3건) + 350ms 간격 + 자동 재시도 적용
 *    - 성공(ok=true)한 건만 qualificationFetched=true로 확정하여 누락 원천 방지
 */
async function enrichBidsWithQualifications(bids = [], {
  serviceKey = DEFAULT_SERVICE_KEY,
  concurrency = 3,
  delayMs = 350,
  force = false
} = {}) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  if (!cleanKey || !Array.isArray(bids) || bids.length === 0) return bids;

  const mainTargets = bids.filter(b => !(b.isPreSpec || b.stageType === "사전규격") && (force || !b.qualificationFetched));
  const preSpecTargets = bids.filter(b => (b.isPreSpec || b.stageType === "사전규격") && (force || !b.specDocParsed));
  if (mainTargets.length === 0 && preSpecTargets.length === 0) return bids;

  if (mainTargets.length > 0) {
    console.log(`🔎 조달청 공식 입찰자격(지역·업종제한) 증분 조회 시작: 대상 ${mainTargets.length}건 / 전체 ${bids.length}건`);
    const t0 = Date.now();
    let successCount = 0;

    for (let i = 0; i < mainTargets.length; i += concurrency) {
      const batch = mainTargets.slice(i, i + concurrency);
      await Promise.all(batch.map(async b => {
        const [rgnRes, licRes] = await Promise.all([
          fetchBidPrtcptPsblRgn({ bidNtceNo: b.bidNtceNo, bidNtceOrd: b.bidNtceOrd || "000", serviceKey: cleanKey }),
          fetchBidLicenseLimit({ bidNtceNo: b.bidNtceNo, bidNtceOrd: b.bidNtceOrd || "000", serviceKey: cleanKey })
        ]);

        if (rgnRes.ok && licRes.ok) {
          const rgns = rgnRes.regions || [];
          b.prtcptPsblRgns = rgns;
          b.regionLimitYn = rgns.length > 0 ? "Y" : "N";
          b.regionLimitLabel = rgns.length > 0 ? "투찰제한" : "제한없음";
          b.licenseLimits = licRes.list || [];
          b.licenseLimitGroups = licRes.groups || {};
          b.licenseSource = b.licenseLimits.length > 0 ? "koneps_api" : "none";

          // 1) 전산 업종코드가 비어있는 경우: 공식 공고문 첨부파일 원문에서 업종·직생·기업규모 파싱 보강
          // 2) 전산 업종코드가 있더라도 지역·업종을 충족(지원 가능 후보)하는 경우: 공고문 원문에서 '소기업·소상공인 한정' 여부 보강 확인
          const needsNoticeDocForLicenses = b.licenseLimits.length === 0;
          const needsNoticeDocForEnterpriseSize =
            !needsNoticeDocForLicenses &&
            evaluateCompanyEligibility({ ...b, qualificationFetched: true }).status === 'eligible';

          if (needsNoticeDocForLicenses || needsNoticeDocForEnterpriseSize) {
            const docRes = await parseBidNoticeQualifications(b, { fetchBidAttachments, serviceKey: cleanKey });
            b.docQualificationChecked = true;
            if (docRes && docRes.parsed) {
              b.noticeSourceFile = docRes.sourceFile || null;
              if (needsNoticeDocForLicenses && docRes.licenses && docRes.licenses.length > 0) {
                b.licenseLimits = docRes.licenses;
                b.licenseLimitGroups = docRes.groups || {};
                b.licenseSource = "notice_doc";
              }
              if (docRes.directProducts && docRes.directProducts.length > 0) {
                b.docDirectProducts = docRes.directProducts;
              }
              if (docRes.enterpriseSizeLimit) {
                b.docEnterpriseSizeLimit = docRes.enterpriseSizeLimit;
              }
              if (needsNoticeDocForLicenses && docRes.regionRestrictedInDoc) {
                b.regionRestrictedInDoc = true;
              }
            }
          }

          b.qualificationFetched = true;
          b.qualificationFetchedAt = new Date().toISOString();
          successCount++;
        }
      }));

      if (i + concurrency < mainTargets.length && delayMs > 0) {
        await sleep(delayMs);
      }
    }

    console.log(`✅ 조달청 공식 입찰자격 조회 완료: 성공 ${successCount}/${mainTargets.length}건 (${Date.now() - t0}ms)`);
  }

  // 사전규격 첨부 규격서/제안요청서(.hwp/.hwpx/.pdf) 원문 업종·직생 증분 분석
  if (preSpecTargets.length > 0) {
    console.log(`📄 사전규격 첨부파일 업종·직생 분석 시작: 대상 ${preSpecTargets.length}건`);
    const tPre = Date.now();
    let extractedCount = 0;

    for (let i = 0; i < preSpecTargets.length; i += 3) {
      const batch = preSpecTargets.slice(i, i + 3);
      await Promise.all(batch.map(async b => {
        try {
          const docRes = await parsePreSpecDocumentQualifications(b);
          b.licenseLimits = (docRes && docRes.licenses) ? docRes.licenses : [];
          b.licenseLimitGroups = (docRes && docRes.groups) ? docRes.groups : {};
          b.docDirectProducts = (docRes && docRes.directProducts) ? docRes.directProducts : [];
          b.noticeSourceFile = (docRes && docRes.sourceFile) ? docRes.sourceFile : null;
          b.regionRestrictedInDoc = Boolean(docRes && docRes.regionRestrictedInDoc);
          b.docEnterpriseSizeLimit = (docRes && docRes.enterpriseSizeLimit) ? docRes.enterpriseSizeLimit : null;
          b.licenseSource = (b.licenseLimits.length > 0 || b.docDirectProducts.length > 0) ? "spec_doc" : "prespec_none";
          b.specDocParsed = true;
          b.specDocParsedAt = new Date().toISOString();
          b.qualificationFetched = true;
          if (b.licenseLimits.length > 0 || b.docDirectProducts.length > 0) extractedCount++;
        } catch {
          b.specDocParsed = true;
          b.specDocParsedAt = new Date().toISOString();
          b.licenseSource = "prespec_none";
        }
      }));
    }

    console.log(`✅ 사전규격 첨부파일 분석 완료: 업종/직생 추출 ${extractedCount}/${preSpecTargets.length}건 (${Date.now() - tPre}ms)`);
  }

  return bids;
}

/**
 * 8. [공식 오퍼레이션] HrcspSsstndrdInfoService (조달청 나라장터 사전규격정보서비스)
 *    - 엔드포인트: https://apis.data.go.kr/1230000/ao/HrcspSsstndrdInfoService
 *    - 인증키는 서버 환경변수(KONEPS_API_KEY)에서만 사용하며 로그/응답에 절대 노출하지 않음
 *    - bidNtceNoList가 있는 건(이미 본공고 전환 완료)은 중복 방지를 위해 제외하고 미전환 사전규격만 반환
 */
async function fetchKonepsPreSpecs({
  serviceKey = DEFAULT_SERVICE_KEY,
  keyword = null,
  keywords = null,
  beginDate = null,
  endDate = null,
  daysBack = 21
} = {}) {
  const cleanKey = normalizeServiceKey(serviceKey || DEFAULT_SERVICE_KEY);
  if (!cleanKey) {
    return [];
  }

  let keywordList = [];
  if (Array.isArray(keywords) && keywords.length > 0) {
    keywordList = keywords;
  } else if (typeof keyword === "string" && keyword.trim()) {
    keywordList = keyword.split(",").map(k => k.trim()).filter(Boolean);
  } else {
    keywordList = [...DEFAULT_SEARCH_KEYWORDS];
  }
  keywordList = Array.from(new Set(keywordList));

  // 최근 daysBack일(기본 21일) 7일 단위 청크 생성
  let chunks = [];
  if (!beginDate || !endDate) {
    const pad = n => String(n).padStart(2, '0');
    const endDt = new Date();
    const startDt = new Date();
    startDt.setDate(startDt.getDate() - daysBack);
    const bStr = `${startDt.getFullYear()}${pad(startDt.getMonth() + 1)}${pad(startDt.getDate())}0000`;
    const eStr = `${endDt.getFullYear()}${pad(endDt.getMonth() + 1)}${pad(endDt.getDate())}2359`;
    chunks = generateDateRanges(bStr, eStr);
  } else {
    chunks = generateDateRanges(beginDate, endDate);
  }
  chunks.reverse();

  const operations = [
    { op: "getPublicPrcureThngInfoServcPPSSrch", workType: "일반용역" },
    { op: "getPublicPrcureThngInfoThngPPSSrch", workType: "물품" },
    { op: "getPublicPrcureThngInfoCnstwkPPSSrch", workType: "공사" }
  ];

  const flatItems = [];
  const PRE_CONCURRENCY = 3;
  const PRE_DELAY_MS = 200;
  let preDailyQuotaHit = false;
  for (const kw of keywordList) {
    if (preDailyQuotaHit) break;
    const apiQueryKw = getApiQueryForKeyword(kw);
    const taskSpecs = [];
    for (const { op, workType } of operations) {
      const baseUrl = `${PRESPEC_BASE_ENDPOINT}/${op}`;
      for (const chunk of chunks) {
        taskSpecs.push({ baseUrl, workType, chunk });
      }
    }
    for (let i = 0; i < taskSpecs.length; i += PRE_CONCURRENCY) {
      if (preDailyQuotaHit) break;
      const batch = taskSpecs.slice(i, i + PRE_CONCURRENCY);
      const batchResults = await Promise.all(batch.map(async ({ baseUrl, workType, chunk }) => {
        if (preDailyQuotaHit) return [];
        const params = new URLSearchParams({
          serviceKey: cleanKey,
          numOfRows: "100",
          pageNo: "1",
          inqryDiv: "1",
          inqryBgnDt: chunk.bgn,
          inqryEndDt: chunk.end,
          prdctClsfcNoNm: apiQueryKw,
          type: "json"
        });
        const targetUrl = `${baseUrl}?${params.toString()}`;
        const { ok, dailyQuotaExceeded, data } = await fetchJsonWithRetry(targetUrl, 2);
        if (dailyQuotaExceeded) {
          if (!preDailyQuotaHit) {
            console.warn("⚠️ 조달청 사전규격 OpenAPI 일일 트래픽 한도 초과(코드 22) — 추가 호출 즉시 중단");
          }
          preDailyQuotaHit = true;
          return [];
        }
        if (!ok || !data) return [];
        const body = data?.response?.body;
        if (!body || !body.items) return [];
        const items = Array.isArray(body.items) ? body.items : [body.items];
        return items.map(item => ({ item, workType, matchedKeyword: kw }));
      }));
      flatItems.push(...batchResults.flat());
      if (!preDailyQuotaHit && i + PRE_CONCURRENCY < taskSpecs.length) {
        await sleep(PRE_DELAY_MS);
      }
    }
  }

  const itemMap = new Map();
  for (const { item, workType, matchedKeyword } of flatItems) {
    const regNo = (item.bfSpecRgstNo || "").trim();
    if (!regNo) continue;
    const title = (item.prdctClsfcNoNm || "").trim();
    if (!isValidKeywordMatch(title, matchedKeyword)) continue;

    // 이미 본공고로 전환된 사전규격(bidNtceNoList 존재)은 중복 방지를 위해 제외
    if (item.bidNtceNoList && String(item.bidNtceNoList).trim().length > 0) {
      continue;
    }

    if (itemMap.has(regNo)) {
      const existing = itemMap.get(regNo);
      if (matchedKeyword && !existing.searchKeywords.includes(matchedKeyword)) {
        existing.searchKeywords.push(matchedKeyword);
      }
      continue;
    }

    const budget = Number(item.asignBdgtAmt || 0);
    const rcptDt = (item.rcptDt || item.rgstDt || "").trim();
    const closeDt = (item.opninRgstClseDt || "").trim();
    const dminstt = (item.rlDminsttNm || item.orderInsttNm || "").trim();
    const orderInstt = (item.orderInsttNm || dminstt || "조달청").trim();

    // 규격문서 첨부파일 URL 1~5 추출
    const specDocFiles = [];
    for (let i = 1; i <= 5; i++) {
      const u = (item[`specDocFileUrl${i}`] || "").trim();
      if (u) {
        specDocFiles.push({
          sno: String(i),
          docType: "사전규격서",
          fileName: `${title} - 규격서 첨부파일 ${i}`,
          fileUrl: u,
          noticeDt: rcptDt.substring(0, 16)
        });
      }
    }

    const ofclInfo = [item.ofclNm, item.ofclTelNo].filter(Boolean).join(" / ");
    const proj = {
      bidNtceNo: regNo,
      bidNtceOrd: "000",
      bfSpecRgstNo: regNo,
      refNo: item.refNo || "",
      bidNtceNm: title,
      ntceInsttNm: orderInstt,
      dminsttNm: dminstt,
      orgType: inferOrgType(dminstt || orderInstt),
      category: inferCategory(title),
      workType: item.bsnsDivNm || workType,
      stageType: "사전규격",
      isPreSpec: true,
      noticeType: "사전규격공개",
      cntrctCnclsMthdNm: "사전규격공개",
      awardMethod: item.swBizObjYn === "Y" ? "본공고 시 확정 (SW사업대상)" : "본공고 시 확정",
      assignBdgtAmt: budget,
      presmptPrce: Math.round(budget / 1.1),
      bsisAmt: 0,
      bidNtceDt: rcptDt,
      bidClseDt: closeDt,
      opengDt: "",
      bidPrcsTypeNm: "사전규격공개",
      bidNtceDtlUrl: "https://www.g2b.go.kr",
      isSuccessBidded: false,
      succBidAmt: null,
      succBidCorp: null,
      bidRate: null,
      isUnder500M: budget < 500000000,
      budgetTier: budget < 50000000 ? "5천만 미만" : (budget < 100000000 ? "5천만~1억" : (budget < 300000000 ? "1억~3억" : (budget < 500000000 ? "3억~5억" : "5억 이상"))),
      keyThemes: inferKeyThemes(title),
      searchKeywords: matchedKeyword ? [matchedKeyword] : [],
      ofclNm: item.ofclNm || "",
      ofclTelNo: item.ofclTelNo || "",
      swBizObjYn: item.swBizObjYn || "",
      dlvrTmlmtDt: item.dlvrTmlmtDt || "",
      dlvrDaynum: item.dlvrDaynum || "",
      specDocFiles,
      prtcptPsblRgns: [],
      regionLimitYn: "",
      regionLimitLabel: "사전규격",
      licenseLimits: [],
      licenseLimitGroups: {},
      docDirectProducts: [],
      licenseSource: "prespec",
      specDocParsed: false,
      qualificationFetched: true,
      summary: `${dminstt}에서 사전규격 공개 중인 ${title}입니다.` + (ofclInfo ? ` (담당: ${ofclInfo})` : "")
    };
    itemMap.set(regNo, proj);
  }

  const allPreSpecs = Array.from(itemMap.values());
  allPreSpecs.sort((a, b) => (b.bidNtceDt || "").localeCompare(a.bidNtceDt || ""));
  return allPreSpecs;
}

module.exports = {
  fetchKonepsBids,
  fetchKonepsPreSpecs,
  fetchBidAttachments,
  fetchBidJointContract,
  fetchBidIncentiveRegion,
  fetchBidPrtcptPsblRgn,
  fetchBidLicenseLimit,
  enrichBidsWithQualifications,
  isCancelledNotice,
  isReNotice,
  isValidKeywordMatch,
  inferCategory,
  inferOrgType,
  inferKeyThemes,
  DEFAULT_SERVICE_KEY,
  DEFAULT_SEARCH_KEYWORDS,
  BASE_ENDPOINT,
  PRESPEC_BASE_ENDPOINT
};
