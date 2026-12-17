const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const os = require('os');

// 로컬 .env 파일 네이티브 자동 로드 (npm 의존성 없이 표준 라이브러리로 처리)
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  try {
    const envLines = fs.readFileSync(envFile, 'utf-8').split(/\r?\n/);
    envLines.forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const idx = trimmed.indexOf('=');
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    });
  } catch (err) {
    console.warn('.env 로드 중 경고:', err.message);
  }
}

const { fetchKonepsBids, fetchKonepsPreSpecs, fetchBidAttachments, fetchBidJointContract, fetchBidIncentiveRegion, enrichBidsWithQualifications, isCancelledNotice, isReNotice, isValidKeywordMatch, DEFAULT_SERVICE_KEY, DEFAULT_SEARCH_KEYWORDS } = require('./src/konepsClient');
const { loadLiveBids, saveLiveBids, findCrossMatch } = require('./src/liveBidsManager');
const { COMPANY_PROFILE, COMPANY_LICENSES, COMPANY_DIRECT_PRODUCTS, evaluateCompanyEligibility } = require('./src/companyEligibility');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data', 'projects.json');
const RECURRING_FILE = path.join(__dirname, 'data', 'recurring_projects.json');
const PUBLIC_DIR = path.join(__dirname, 'public');


function normalizeBid(b) {
  if (!b) return b;
  b.cntrctCnclsMthdNm = b.cntrctCnclsMthdNm || b.noticeType || '제한경쟁';
  b.stageType = b.stageType || ((/사전|규격/.test(b.bidNtceNm)) ? '사전규격' : '본공고');
  b.industryLimit = '공고서 참고';
  b.directProductLimit = '공고서 참고';
  delete b.matchedLicenses;
  return b;
}

function loadProjects() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const content = fs.readFileSync(DATA_FILE, 'utf-8');
      return JSON.parse(content);
    }
  } catch (err) {
    console.error('데이터 파일 읽기 오류:', err);
  }
  return [];
}

function loadRecurringData() {
  try {
    if (fs.existsSync(RECURRING_FILE)) {
      const content = fs.readFileSync(RECURRING_FILE, 'utf-8');
      return JSON.parse(content);
    }
  } catch (err) {
    console.error('계속사업 데이터 파일 읽기 오류:', err);
  }
  return { summary: {}, families: [] };
}

function saveProjects(projects) {
  try {
    const dir = path.dirname(DATA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(projects, null, 2), 'utf-8');
    return true;
  } catch (err) {
    console.error('데이터 파일 저장 오류:', err);
    return false;
  }
}

// 실시간 라이브 공고 캐시 & 실시간 API 수신기 (모듈 스코프, Single-Flight 패턴)
let cachedLiveBids = null;
let lastLiveFetchTime = 0;
let lastLiveAttemptTime = 0;
let lastLiveFetchError = null;
let liveDataVersion = 0;
const LIVE_CACHE_TTL_MS = 60 * 60 * 1000; // 60분 캐시 (17개 키워드 일일 트래픽 절감 + 수동 즉시갱신 지원)
const LIVE_RETRY_COOLDOWN_MS = 5 * 60 * 1000; // 실패/트래픽 초과 시 5분 뒤 재시도 허용
let inFlightRealtimePromise = null;
let inFlightIncludesApiFetch = false;

function matchesAnyDefaultKeyword(title) {
  if (!title) return false;
  return DEFAULT_SEARCH_KEYWORDS.some(kw => isValidKeywordMatch(title, kw));
}

function filterValidLiveBids(bids) {
  return (bids || []).filter(b => matchesAnyDefaultKeyword(b?.bidNtceNm || ''));
}

function getBaseBidNo(b) {
  return String(b?.bidNtceNo || '').split('-')[0].trim();
}

function getBidOrdNum(b) {
  const ordRaw = b?.bidNtceOrd || (String(b?.bidNtceNo || '').includes('-') ? String(b.bidNtceNo).split('-').pop() : '0');
  const n = parseInt(String(ordRaw).replace(/\D/g, ''), 10);
  return Number.isNaN(n) ? 0 : n;
}

function mergeLiveBidRecords(diskBids, freshBids, freshPreSpecs = []) {
  const map = new Map();

  // 1단계: 기존 캐시 및 신규 수신 데이터에서 '취소공고'가 확인된 기본 공고번호(baseNo) 수집
  const cancelledBaseNos = new Set();
  [...(diskBids || []), ...(freshBids || [])].forEach(b => {
    if (!b || b.isPreSpec || b.stageType === '사전규격') return;
    if (isCancelledNotice(b)) {
      const baseNo = getBaseBidNo(b);
      if (baseNo) cancelledBaseNos.add(baseNo);
    }
  });

  // 2단계: 취소되지 않은 기존 디스크 공고 적재
  filterValidLiveBids(diskBids).forEach(b => {
    const isPre = !!(b.isPreSpec || b.stageType === '사전규격');
    if (!isPre) {
      const baseNo = getBaseBidNo(b);
      if (!baseNo || cancelledBaseNos.has(baseNo) || isCancelledNotice(b)) return;
    }
    map.set(b.bidNtceNo, b);
  });

  // 3단계: 신규 본공고 병합 (취소공고는 원공고 포함 전체 제외)
  filterValidLiveBids(freshBids).forEach(b => {
    const baseNo = getBaseBidNo(b);
    if (!baseNo || cancelledBaseNos.has(baseNo) || isCancelledNotice(b)) return;
    const prev = map.get(b.bidNtceNo) || {};
    const mergedKws = Array.from(new Set([...(prev.searchKeywords || []), ...(b.searchKeywords || [])]));
    const merged = {
      ...prev,
      ...b,
      ntceKindNm: b.ntceKindNm || prev.ntceKindNm || '등록공고',
      reNtceYn: b.reNtceYn !== undefined ? b.reNtceYn : (prev.reNtceYn || ''),
      chgNtceRsn: b.chgNtceRsn !== undefined ? b.chgNtceRsn : (prev.chgNtceRsn || ''),
      isCancelled: false,
      stageType: isReNotice(b) ? '재공고' : '본공고',
      isReNotice: isReNotice(b),
      isPreSpec: false,
      searchKeywords: mergedKws
    };
    // 이미 조회 완료된 공식 입찰자격 정보 보존 (중복 호출 방지)
    if (prev.qualificationFetched) {
      merged.prtcptPsblRgns = prev.prtcptPsblRgns || [];
      merged.regionLimitYn = prev.regionLimitYn || (merged.prtcptPsblRgns.length > 0 ? 'Y' : 'N');
      merged.regionLimitLabel = prev.regionLimitLabel || (merged.prtcptPsblRgns.length > 0 ? '투찰제한' : '제한없음');
      merged.licenseLimits = prev.licenseLimits || [];
      merged.licenseLimitGroups = prev.licenseLimitGroups || {};
      merged.licenseSource = prev.licenseSource || (merged.licenseLimits.length > 0 ? 'koneps_api' : 'none');
      if (prev.noticeSourceFile) merged.noticeSourceFile = prev.noticeSourceFile;
      if (prev.docDirectProducts) merged.docDirectProducts = prev.docDirectProducts;
      if (prev.docEnterpriseSizeLimit) merged.docEnterpriseSizeLimit = prev.docEnterpriseSizeLimit;
      if (prev.docQualificationChecked) merged.docQualificationChecked = true;
      merged.qualificationFetched = true;
      merged.qualificationFetchedAt = prev.qualificationFetchedAt;
    }
    map.set(b.bidNtceNo, merged);
  });

  // 4단계: 동일 기본 공고번호(변경공고 000 -> 001 -> 002)는 최신 차수 1건만 유지
  const mainByBase = new Map();
  for (const [k, item] of Array.from(map.entries())) {
    if (item.isPreSpec || item.stageType === '사전규격') continue;
    const baseNo = getBaseBidNo(item);
    if (!baseNo || cancelledBaseNos.has(baseNo)) {
      map.delete(k);
      continue;
    }
    if (!mainByBase.has(baseNo)) mainByBase.set(baseNo, []);
    mainByBase.get(baseNo).push({ key: k, item });
  }

  for (const [, group] of mainByBase.entries()) {
    if (group.length <= 1) continue;
    // 차수(bidNtceOrd) 내림차순, 같으면 공고일시 최신순
    group.sort((a, b) => {
      const ordDiff = getBidOrdNum(b.item) - getBidOrdNum(a.item);
      if (ordDiff !== 0) return ordDiff;
      return (b.item.bidNtceDt || '').localeCompare(a.item.bidNtceDt || '');
    });
    const winner = group[0].item;
    const allKws = new Set(winner.searchKeywords || []);
    for (let i = 1; i < group.length; i++) {
      (group[i].item.searchKeywords || []).forEach(kw => allKws.add(kw));
      map.delete(group[i].key);
    }
    winner.searchKeywords = Array.from(allKws);
  }

  // 본공고로 이미 전환된 사전규격등록번호(bfSpecRgstNo) 집합 생성 -> 중복 표출 원천 방지
  const convertedPreSpecNos = new Set();
  for (const item of map.values()) {
    if (!item.isPreSpec && item.stageType !== '사전규격' && item.bfSpecRgstNo) {
      convertedPreSpecNos.add(String(item.bfSpecRgstNo).trim());
    }
  }

  // 기존 디스크에 남아있던 사전규격 중 본공고 전환 완료 건 정리
  for (const [k, item] of Array.from(map.entries())) {
    if ((item.isPreSpec || item.stageType === '사전규격') && convertedPreSpecNos.has(String(item.bfSpecRgstNo || item.bidNtceNo).trim())) {
      map.delete(k);
    }
  }

  // 최신 미전환 사전규격 병합 (기존 규격서 분석 캐시 보존)
  filterValidLiveBids(freshPreSpecs).forEach(ps => {
    const regNo = String(ps.bfSpecRgstNo || ps.bidNtceNo).trim();
    if (!regNo || convertedPreSpecNos.has(regNo)) return;
    const prev = map.get(regNo) || {};
    const mergedKws = Array.from(new Set([...(prev.searchKeywords || []), ...(ps.searchKeywords || [])]));
    const mergedPs = { ...prev, ...ps, stageType: '사전규격', isPreSpec: true, searchKeywords: mergedKws };
    if (prev.specDocParsed) {
      mergedPs.specDocParsed = true;
      mergedPs.specDocParsedAt = prev.specDocParsedAt;
      mergedPs.licenseLimits = prev.licenseLimits || [];
      mergedPs.licenseLimitGroups = prev.licenseLimitGroups || {};
      mergedPs.docDirectProducts = prev.docDirectProducts || [];
      mergedPs.licenseSource = prev.licenseSource || (mergedPs.licenseLimits.length > 0 ? 'spec_doc' : 'prespec_none');
      if (prev.noticeSourceFile) mergedPs.noticeSourceFile = prev.noticeSourceFile;
      if (prev.regionRestrictedInDoc) mergedPs.regionRestrictedInDoc = true;
      if (prev.docEnterpriseSizeLimit) mergedPs.docEnterpriseSizeLimit = prev.docEnterpriseSizeLimit;
      if (Array.isArray(prev.specDocFiles) && prev.specDocFiles.length > 0 && Array.isArray(mergedPs.specDocFiles)) {
        mergedPs.specDocFiles = mergedPs.specDocFiles.map((f, idx) => ({
          ...f,
          realFileName: f.realFileName || prev.specDocFiles[idx]?.realFileName || ''
        }));
      }
    }
    map.set(regNo, mergedPs);
  });

  return Array.from(map.values()).sort((a, b) => (b.bidNtceDt || '').localeCompare(a.bidNtceDt || ''));
}

function parseKstDate(dtStr) {
  if (!dtStr) return null;
  const s = String(dtStr).trim().replace(' ', 'T');
  const withTz = /([Zz]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}+09:00`;
  const d = new Date(withTz);
  return isNaN(d.getTime()) ? null : d;
}

function runRealtimeRefreshTask({ includeApiFetch = true, sourceLabel = '실시간' } = {}) {
  let promise = null;
  promise = (async () => {
    // 마이크로태스크 양보로 inFlightRealtimePromise = promise 할당 완료 후 본문·finally 실행 보장 (TDZ 크래시 원천 방지)
    await Promise.resolve();
    lastLiveAttemptTime = Date.now();
    try {
      let merged = (cachedLiveBids && cachedLiveBids.length > 0)
        ? cachedLiveBids
        : filterValidLiveBids(loadLiveBids());

      let freshBidsCount = 0;
      let freshPreSpecsCount = 0;
      if (includeApiFetch) {
        if (!DEFAULT_SERVICE_KEY) {
          lastLiveFetchError = 'KONEPS_API_KEY 환경변수가 설정되지 않았습니다.';
          console.warn(`⚠️ [${sourceLabel}] ${lastLiveFetchError}`);
        } else {
          console.log(`🌐 [${sourceLabel}] 조달청 OpenAPI 실시간 본공고 + 사전규격 동시 호출 중 (키워드: ${DEFAULT_SEARCH_KEYWORDS.join(', ')})...`);
          const [freshBids, freshPreSpecs] = await Promise.all([
            fetchKonepsBids({ keywords: DEFAULT_SEARCH_KEYWORDS }),
            fetchKonepsPreSpecs({ keywords: DEFAULT_SEARCH_KEYWORDS })
          ]);
          freshBidsCount = (freshBids || []).length;
          freshPreSpecsCount = (freshPreSpecs || []).length;
          if (freshBidsCount > 0 || freshPreSpecsCount > 0) {
            merged = mergeLiveBidRecords(loadLiveBids(), freshBids || [], freshPreSpecs || []);
            lastLiveFetchError = null;
          } else {
            lastLiveFetchError = '조달청 OpenAPI 응답 0건 (인증키 유효성 또는 네트워크 확인 필요)';
            console.warn(`⚠️ [${sourceLabel}] ${lastLiveFetchError}`);
          }
        }
      }

      const apiSucceeded = !includeApiFetch || freshBidsCount > 0 || freshPreSpecsCount > 0;
      if (apiSucceeded) {
        await enrichBidsWithQualifications(merged, { concurrency: 3, delayMs: 350 });
        saveLiveBids(merged);
        cachedLiveBids = merged;
        lastLiveFetchTime = Date.now();
        liveDataVersion += 1;
        console.log(`✅ [${sourceLabel}] 조달청 OpenAPI 갱신 완료: 본공고 ${freshBidsCount}건, 사전규격 ${freshPreSpecsCount}건 (누적 ${merged.length}건, v${liveDataVersion})`);
      } else {
        cachedLiveBids = merged;
      }
      return merged;
    } catch (err) {
      lastLiveFetchError = err.message;
      console.error(`[${sourceLabel}] OpenAPI 갱신 오류:`, err.message);
      return cachedLiveBids || filterValidLiveBids(loadLiveBids());
    } finally {
      if (inFlightRealtimePromise === promise) {
        inFlightRealtimePromise = null;
        inFlightIncludesApiFetch = false;
      }
    }
  })();

  inFlightRealtimePromise = promise;
  inFlightIncludesApiFetch = includeApiFetch;
  return promise;
}

async function getLiveBidsRealtime(force = false) {
  if (!cachedLiveBids || cachedLiveBids.length === 0) {
    cachedLiveBids = filterValidLiveBids(loadLiveBids());
  }

  const nowMs = Date.now();
  const isExpired = (nowMs - lastLiveFetchTime) > LIVE_CACHE_TTL_MS;
  const inRetryCooldown = Boolean(lastLiveFetchError) && ((nowMs - lastLiveAttemptTime) < LIVE_RETRY_COOLDOWN_MS);
  const hasMissingQuals = cachedLiveBids.some(b =>
    (b.isPreSpec || b.stageType === '사전규격') ? !b.specDocParsed : !b.qualificationFetched
  );

  // 1. force=true 인 경우: 동시 호출 시 스킵하지 않고 진행 중인 갱신을 대기하거나 즉시 전체 재수신
  if (force) {
    if (inFlightRealtimePromise) {
      const hadApiFetch = inFlightIncludesApiFetch;
      await inFlightRealtimePromise;
      if (hadApiFetch) {
        return cachedLiveBids || filterValidLiveBids(loadLiveBids());
      }
      // 직전 작업이 자격 보강 전용이었다면 전체 API 강제 재수신 이어서 실행
    }
    return await runRealtimeRefreshTask({ includeApiFetch: true, sourceLabel: '강제 즉시 갱신' });
  }

  // 2. 캐시가 유효하고 강제 갱신이 아니며 자격 정보도 모두 채워진 경우 즉시 반환 (0ms)
  if (!isExpired && !hasMissingQuals && cachedLiveBids && cachedLiveBids.length > 0) {
    return cachedLiveBids;
  }

  // 3. 강제 갱신이 아니고 이미 캐시가 있는 경우: 즉시 캐시 반환 후 백그라운드 비동기 갱신 + 자격 보강 (프론트는 isRefreshing 플래그로 자동 재조회)
  if (cachedLiveBids && cachedLiveBids.length > 0) {
    if (!DEFAULT_SERVICE_KEY && isExpired && !hasMissingQuals) {
      lastLiveFetchError = 'KONEPS_API_KEY 환경변수가 설정되지 않았습니다.';
      return cachedLiveBids;
    }
    if (!inFlightRealtimePromise && !inRetryCooldown) {
      runRealtimeRefreshTask({ includeApiFetch: isExpired && Boolean(DEFAULT_SERVICE_KEY), sourceLabel: '백그라운드 비동기' });
    }
    return cachedLiveBids;
  }

  // 4. 캐시가 완전히 비어있는 최초 호출: 동기 대기 후 반환
  if (inFlightRealtimePromise) {
    return await inFlightRealtimePromise;
  }
  return await runRealtimeRefreshTask({ includeApiFetch: true, sourceLabel: '초기 동기 수신' });
}

function getLocalIpv4List() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ name, ip: net.address });
      }
    }
  }
  return ips;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // API 라우팅 (항상 최신 응답 보장을 위해 캐시 금지 헤더 명시)
  if (pathname.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // 1. GET /api/info
    if (pathname === '/api/info' && method === 'GET') {
      const projects = loadProjects();
      const localIps = getLocalIpv4List();
      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        recordCount: projects.length,
        port: PORT,
        localIps,
        primaryIp: localIps.length > 0 ? localIps[0].ip : 'localhost',
        dateRange: "2024-01-01 ~ 2026-11-24 (3개년 전체)",
        keyword: "공간정보 (3개년 전체)",
        cloudUrl: "https://mh-dev.onrender.com/"
      }));
      return;
    }

    // 2. GET /api/recurring (과거 3개년 계속사업 분석 데이터)
    if (pathname === '/api/recurring' && method === 'GET') {
      const recData = loadRecurringData();
      let families = [...(recData.families || [])];
      const query = parsedUrl.query;

      // 1. 유형 필터 (전체, locked, churn, high_growth, early_2027)
      if (query.filter === 'locked') {
        families = families.filter(f => f.isIncumbentLocked);
      } else if (query.filter === 'churn') {
        families = families.filter(f => f.winnerChangeCount > 0);
      } else if (query.filter === 'high_growth') {
        families = families.filter(f => f.budgetGrowthRate >= 10.0);
      } else if (query.filter === 'early_2027') {
        families = families.filter(f => 
          f.expectedNextNoticeDate.startsWith('2027.01') || 
          f.expectedNextNoticeDate.startsWith('2027.02') || 
          f.expectedNextNoticeDate.startsWith('2027.03')
        );
      }

      // 2. 카테고리 필터
      if (query.category && query.category !== '전체') {
        families = families.filter(f => f.category === query.category);
      }

      // 3. 예산 구간 필터
      if (query.tier === '5억 이상') {
        families = families.filter(f => !f.isUnder500M);
      } else if (query.tier && query.tier !== '전체') {
        families = families.filter(f => f.budgetTier === query.tier);
      }

      // 4. 검색어 필터 (사업명, 지자체/기관, 수주업체, 과업키워드)
      if (query.q) {
        const qLower = query.q.toLowerCase().trim();
        families = families.filter(f =>
          (f.familyName && f.familyName.toLowerCase().includes(qLower)) ||
          (f.agency && f.agency.toLowerCase().includes(qLower)) ||
          (f.incumbentCompany && f.incumbentCompany.toLowerCase().includes(qLower)) ||
          (f.strategicAction && f.strategicAction.toLowerCase().includes(qLower))
        );
      }

      // 5. 정렬 (budget_desc, budget_asc, growth_desc, next_date)
      const sort = query.sort || 'growth_desc';
      if (sort === 'budget_desc') {
        families.sort((a, b) => b.total3YrBudget - a.total3YrBudget);
      } else if (sort === 'budget_asc') {
        families.sort((a, b) => a.total3YrBudget - b.total3YrBudget);
      } else if (sort === 'growth_desc') {
        families.sort((a, b) => b.budgetGrowthRate - a.budgetGrowthRate);
      } else if (sort === 'next_date') {
        families.sort((a, b) => a.expectedNextNoticeDate.localeCompare(b.expectedNextNoticeDate));
      }

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        summary: recData.summary || {},
        total: families.length,
        data: families
      }));
      return;
    }

    // 2-2. GET /api/bids/live (현재 접수 중 실시간 OpenAPI 공고)
    if (pathname === '/api/bids/live' && method === 'GET') {
      const query = parsedUrl.query;
      const force = query.force === 'true';
      const rawBids = await getLiveBidsRealtime(force);
      const projects = loadProjects();
      const recData = loadRecurringData();
      const recFamilies = recData.families || [];
      const now = new Date(); // 현재 실시간 시각 기준

      let bids = rawBids.filter(b => !isCancelledNotice(b)).map(b => {
        const isPreSpec = !!(b.isPreSpec || b.stageType === '사전규격');
        // 실시간 마감 판정 (bidClseDt 우선, 협상계약 등 미기재 시 opengDt 폴백)
        const effectiveCloseDt = b.bidClseDt || b.opengDt || '';
        let dday = null;
        let isClosed = false;
        let ddayText = isPreSpec ? '규격공개' : '접수중';
        if (effectiveCloseDt) {
          const closeDate = parseKstDate(effectiveCloseDt);
          if (closeDate) {
            const diffMs = closeDate - now;
            if (diffMs < 0) {
              isClosed = true;
              dday = Math.floor(diffMs / (1000 * 60 * 60 * 24));
              ddayText = isPreSpec ? '의견마감' : '마감';
            } else {
              const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
              dday = diffDays;
              if (diffDays === 0) ddayText = '오늘 마감 (D-Day)';
              else ddayText = `D-${diffDays}`;
            }
          }
        }

        const crossMatch = findCrossMatch(b, projects, recFamilies);
        const derivedKws = Array.from(new Set([
          ...(Array.isArray(b.searchKeywords) ? b.searchKeywords.filter(kw => isValidKeywordMatch(b.bidNtceNm || '', kw)) : []),
          ...DEFAULT_SEARCH_KEYWORDS.filter(kw => isValidKeywordMatch(b.bidNtceNm || '', kw))
        ]));
        const prtcptPsblRgns = Array.isArray(b.prtcptPsblRgns) ? b.prtcptPsblRgns : [];
        const licenseLimits = Array.isArray(b.licenseLimits) ? b.licenseLimits : [];
        const docDps = Array.isArray(b.docDirectProducts) ? b.docDirectProducts : [];

        const isRe = !isPreSpec && isReNotice(b);
        const enrichedBid = {
          ...b,
          cntrctCnclsMthdNm: b.cntrctCnclsMthdNm || b.noticeType || (isPreSpec ? '사전규격공개' : '제한경쟁'),
          stageType: isPreSpec ? '사전규격' : (isRe ? '재공고' : '본공고'),
          isReNotice: isRe,
          isPreSpec,
          industryLimit: licenseLimits.length > 0 ? licenseLimits.map(l => l.rawName).join(', ') : (isPreSpec ? '규격서 미기재' : '공고서참조'),
          directProductLimit: docDps.length > 0 ? docDps.map(d => `${d.name}(${d.code})`).join(', ') : (isPreSpec ? '규격서 미기재' : (b.prdctClsfcLmtYn === 'Y' ? '있음 (공고서참조)' : (b.prdctClsfcLmtYn === 'N' ? '없음' : '공고서참조'))),
          prtcptPsblRgns,
          regionLimitYn: b.regionLimitYn || (prtcptPsblRgns.length > 0 ? 'Y' : 'N'),
          regionLimitLabel: isPreSpec ? '사전규격' : (b.regionLimitLabel || (prtcptPsblRgns.length > 0 ? '투찰제한' : '제한없음')),
          licenseLimits,
          licenseLimitGroups: b.licenseLimitGroups || {},
          licenseSource: b.licenseSource || (isPreSpec ? 'prespec_none' : (licenseLimits.length > 0 ? 'koneps_api' : 'none')),
          noticeSourceFile: b.noticeSourceFile || null,
          docDirectProducts: docDps,
          docEnterpriseSizeLimit: b.docEnterpriseSizeLimit || null,
          specDocFiles: Array.isArray(b.specDocFiles) ? b.specDocFiles : [],
          specDocParsed: !!b.specDocParsed,
          qualificationFetched: !!b.qualificationFetched,
          searchKeywords: derivedKws,
          effectiveCloseDt,
          isClosed,
          dday,
          ddayText,
          crossMatch
        };
        enrichedBid.companyEligibility = evaluateCompanyEligibility(enrichedBid);
        return enrichedBid;
      });

      // 1. 예산 구간 필터 (전체 사업 기본 표출)
      if (query.tier && query.tier !== '전체') {
        bids = bids.filter(b => b.budgetTier === query.tier);
      }

      // 3. 카테고리 필터
      if (query.category && query.category !== '전체') {
        bids = bids.filter(b => b.category === query.category);
      }

      // 4. 계약방식 필터
      if (query.noticeType && query.noticeType !== '전체') {
        bids = bids.filter(b => (b.noticeType || "").includes(query.noticeType) || (b.awardMethod || "").includes(query.noticeType));
      }

      // 5. 퀵 필터 (dday3, small, single_corp, matched)
      if (query.quickFilter === 'dday3') {
        bids = bids.filter(b => typeof b.dday === 'number' && b.dday >= 0 && b.dday <= 3);
      } else if (query.quickFilter === 'small') {
        bids = bids.filter(b => (b.assignBdgtAmt || 0) < 50000000);
      } else if (query.quickFilter === 'single_corp') {
        bids = bids.filter(b => (b.assignBdgtAmt || 0) >= 100000000 && (b.assignBdgtAmt || 0) <= 300000000);
      } else if (query.quickFilter === 'matched') {
        bids = bids.filter(b => b.crossMatch && b.crossMatch.matched);
      }

      // 6. 검색어 필터 (띄어쓰기 무시 정규화 포함)
      if (query.q) {
        const qLower = query.q.toLowerCase().trim();
        const qNoSpace = qLower.replace(/\s+/g, '');
        const matchText = (v) => {
          if (!v) return false;
          const s = String(v).toLowerCase();
          return s.includes(qLower) || (qNoSpace.length >= 2 && s.replace(/\s+/g, '').includes(qNoSpace));
        };
        bids = bids.filter(b =>
          matchText(b.bidNtceNm) ||
          matchText(b.dminsttNm) ||
          matchText(b.ntceInsttNm) ||
          matchText(b.bidNtceNo)
        );
      }

      // 7. 정렬
      const sort = query.sort || 'dday_asc';
      if (sort === 'budget_desc') {
        bids.sort((a, b) => (b.assignBdgtAmt || 0) - (a.assignBdgtAmt || 0));
      } else if (sort === 'budget_asc') {
        bids.sort((a, b) => (a.assignBdgtAmt || 0) - (b.assignBdgtAmt || 0));
      } else if (sort === 'newest') {
        bids.sort((a, b) => (b.bidNtceDt || "").localeCompare(a.bidNtceDt || ""));
      } else {
        // dday_asc: 마감 임박순
        bids.sort((a, b) => {
          const dayA = typeof a.dday === 'number' && a.dday >= 0 ? a.dday : 999;
          const dayB = typeof b.dday === 'number' && b.dday >= 0 ? b.dday : 999;
          return dayA - dayB;
        });
      }

      const totalBudget = bids.reduce((s, b) => s + (b.assignBdgtAmt || b.presmptPrce || 0), 0);
      const dday3Count = rawBids.filter(b => {
        const closeDate = parseKstDate(b.bidClseDt || '');
        if (!closeDate) return false;
        const diffDays = Math.ceil((closeDate - now) / (1000 * 60 * 60 * 24));
        return diffDays >= 0 && diffDays <= 3;
      }).length;
      const smallCount = rawBids.filter(b => (b.assignBdgtAmt || 0) < 50000000).length;

      const eligibilitySummary = {
        total: bids.length,
        eligible: bids.filter(b => b.companyEligibility?.status === 'eligible').length,
        eligibleNationwide: bids.filter(b => b.companyEligibility?.status === 'eligible' && b.companyEligibility.regionStatus === 'ok_nationwide').length,
        eligibleGyeonggi: bids.filter(b => b.companyEligibility?.status === 'eligible' && (b.companyEligibility.regionStatus === 'ok_sido' || b.companyEligibility.regionStatus === 'ok_sigungu')).length,
        partialJoint: bids.filter(b => b.companyEligibility?.status === 'partial_joint').length,
        checkDoc: bids.filter(b => b.companyEligibility?.status === 'check_doc').length,
        ineligible: bids.filter(b => b.companyEligibility?.status === 'ineligible').length,
        ineligibleRegion: bids.filter(b => b.companyEligibility?.status === 'ineligible' && b.companyEligibility.ineligibleType === 'region').length,
        ineligibleLicense: bids.filter(b => b.companyEligibility?.status === 'ineligible' && b.companyEligibility.ineligibleType === 'license').length,
        ineligibleEnterpriseSize: bids.filter(b => b.companyEligibility?.status === 'ineligible' && b.companyEligibility.ineligibleType === 'enterprise_size').length
      };

      const stageSummary = {
        total: bids.length,
        mainCount: bids.filter(b => b.stageType === '본공고').length,
        reNoticeCount: bids.filter(b => b.stageType === '재공고').length,
        preSpecCount: bids.filter(b => b.stageType === '사전규격').length
      };

      const activeLiveCount = bids.filter(b => !b.isClosed).length;
      const closedLiveCount = bids.filter(b => b.isClosed).length;

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        total: bids.length,
        summary: {
          totalLiveCount: bids.length,
          activeLiveCount,
          closedLiveCount,
          totalLiveBudget: totalBudget,
          dday3Count,
          smallCount,
          searchKeywords: DEFAULT_SEARCH_KEYWORDS,
          stageSummary,
          companyProfile: COMPANY_PROFILE,
          eligibilitySummary,
          companyLicenses: COMPANY_LICENSES,
          companyDirectProducts: COMPANY_DIRECT_PRODUCTS,
          lastUpdated: lastLiveFetchTime ? new Date(lastLiveFetchTime).toISOString() : null,
          isRefreshing: Boolean(inFlightRealtimePromise),
          isStale: Boolean(inFlightRealtimePromise) || ((Date.now() - lastLiveFetchTime) > LIVE_CACHE_TTL_MS),
          dataVersion: liveDataVersion,
          konepsApiKeyConfigured: Boolean(DEFAULT_SERVICE_KEY),
          lastFetchError: lastLiveFetchError,
          isLiveRealtime: true
        },
        data: bids
      }));
      return;
    }

    // 2-3. POST /api/bids/refresh (OpenAPI 실시간 공고 갱신)
    if (pathname === '/api/bids/refresh' && method === 'POST') {
      let bodyStr = '';
      req.on('data', chunk => { bodyStr += chunk; });
      req.on('end', async () => {
        try {
          const body = JSON.parse(bodyStr || '{}');
          const serviceKey = body.serviceKey || DEFAULT_SERVICE_KEY;
          if (!serviceKey) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, message: '공공데이터포털 일반 인증키(serviceKey)가 필요합니다.' }));
            return;
          }

          if (inFlightRealtimePromise) {
            await inFlightRealtimePromise;
          }

          const [fetched, fetchedPreSpecs] = await Promise.all([
            fetchKonepsBids({
              serviceKey,
              keyword: body.keyword || DEFAULT_SEARCH_KEYWORDS.join(','),
              beginDate: body.beginDate || null,
              endDate: body.endDate || null,
              maxPages: parseInt(body.maxPages, 10) || 3
            }),
            fetchKonepsPreSpecs({
              serviceKey,
              keyword: body.keyword || DEFAULT_SEARCH_KEYWORDS.join(','),
              beginDate: body.beginDate || null,
              endDate: body.endDate || null
            })
          ]);

          const prevCount = filterValidLiveBids(loadLiveBids()).length;
          const merged = mergeLiveBidRecords(loadLiveBids(), fetched, fetchedPreSpecs);
          await enrichBidsWithQualifications(merged, { serviceKey, concurrency: 3, delayMs: 350 });
          const newCount = merged.length - prevCount;
          saveLiveBids(merged);
          cachedLiveBids = merged;
          lastLiveFetchTime = Date.now();
          liveDataVersion += 1;

          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            message: `조달청 실시간 갱신 완료: 본공고 ${fetched.length}건 + 사전규격 ${fetchedPreSpecs.length}건 수신, 누적 ${merged.length}건 (신규 ${Math.max(0, newCount)}건)`,
            newCount: Math.max(0, newCount),
            total: merged.length
          }));
        } catch (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ success: false, message: err.message }));
        }
      });
      return;
    }

    // 2-4. GET /api/bids/cross-match (특정 실시간 공고 크로스 매칭 상세)
    if (pathname === '/api/bids/cross-match' && method === 'GET') {
      const bidNo = parsedUrl.query.bidNo;
      const rawBids = loadLiveBids();
      const target = rawBids.find(b => b.bidNtceNo === bidNo);
      if (!target) {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, message: '해당 공고를 찾을 수 없습니다.' }));
        return;
      }

      const projects = loadProjects();
      const recData = loadRecurringData();
      const crossMatch = findCrossMatch(target, projects, recData.families || []);

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        bid: target,
        crossMatch
      }));
      return;
    }

    // 2-5. GET /api/bids/attachments (조달청 02 첨부파일 정보조회: 과업지시서, 공고서 등)
    if (pathname === '/api/bids/attachments' && method === 'GET') {
      const bidNtceNo = parsedUrl.query.bidNtceNo;
      const bidNtceOrd = parsedUrl.query.bidNtceOrd || '000';
      if (!bidNtceNo) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, message: 'bidNtceNo 파라미터가 필요합니다.' }));
        return;
      }

      try {
        const atchFiles = await fetchBidAttachments({
          bidNtceNo,
          bidNtceOrd,
          serviceKey: parsedUrl.query.serviceKey || DEFAULT_SERVICE_KEY
        });

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          bidNtceNo,
          bidNtceOrd,
          total: atchFiles.length,
          data: atchFiles
        }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ success: false, message: err.message }));
      }
      return;
    }

    // 2-6. GET /api/bids/joint-contract (조달청 02 공동도급의무지역 정보조회)
    if (pathname === '/api/bids/joint-contract' && method === 'GET') {
      const bidNtceNo = parsedUrl.query.bidNtceNo;
      const bidNtceOrd = parsedUrl.query.bidNtceOrd || '000';
      if (!bidNtceNo) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, message: 'bidNtceNo 파라미터가 필요합니다.' }));
        return;
      }

      try {
        const jointInfo = await fetchBidJointContract({
          bidNtceNo,
          bidNtceOrd,
          serviceKey: parsedUrl.query.serviceKey || DEFAULT_SERVICE_KEY
        });

        const incentiveInfo = await fetchBidIncentiveRegion({
          bidNtceNo,
          bidNtceOrd,
          serviceKey: parsedUrl.query.serviceKey || DEFAULT_SERVICE_KEY
        });

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          bidNtceNo,
          bidNtceOrd,
          jointContract: jointInfo,
          incentiveRegion: incentiveInfo
        }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ success: false, message: err.message }));
      }
      return;
    }

    // 3. GET /api/projects
    if (pathname === '/api/projects' && method === 'GET') {
      let projects = loadProjects();
      const query = parsedUrl.query;

      // 연도 필터 (2024, 2025, 2026, 전체)
      if (query.year && query.year !== '전체' && query.year !== 'all') {
        const yr = Number(query.year);
        projects = projects.filter(p => p.year === yr);
      }

      // 검색어 필터
      if (query.q) {
        const qLower = query.q.toLowerCase().trim();
        projects = projects.filter(p => 
          (p.bidNtceNm && p.bidNtceNm.toLowerCase().includes(qLower)) ||
          (p.dminsttNm && p.dminsttNm.toLowerCase().includes(qLower)) ||
          (p.ntceInsttNm && p.ntceInsttNm.toLowerCase().includes(qLower)) ||
          (p.bidNtceNo && p.bidNtceNo.includes(qLower))
        );
      }

      // 카테고리 필터
      if (query.category && query.category !== '전체') {
        projects = projects.filter(p => p.category === query.category);
      }

      // 기관 유형 필터
      if (query.orgType && query.orgType !== '전체') {
        projects = projects.filter(p => p.orgType === query.orgType);
      }

      // 월별 필터
      if (query.month && query.month !== '전체') {
        projects = projects.filter(p => p.bidNtceDt && p.bidNtceDt.startsWith(query.month));
      }

      // 계약방법 필터
      if (query.contractMethod && query.contractMethod !== '전체') {
        projects = projects.filter(p => p.cntrctCnclsMthdNm === query.contractMethod);
      }

      // 세분화된 예산 구간 필터
      if (query.budgetRange && query.budgetRange !== '전체') {
        if (query.budgetRange === '5천만 미만') projects = projects.filter(p => p.assignBdgtAmt < 50000000);
        else if (query.budgetRange === '5천만 ~ 1억') projects = projects.filter(p => p.assignBdgtAmt >= 50000000 && p.assignBdgtAmt < 100000000);
        else if (query.budgetRange === '1억 ~ 3억') projects = projects.filter(p => p.assignBdgtAmt >= 100000000 && p.assignBdgtAmt < 300000000);
        else if (query.budgetRange === '3억 ~ 5억') projects = projects.filter(p => p.assignBdgtAmt >= 300000000 && p.assignBdgtAmt < 500000000);
        else if (query.budgetRange === '5억 이상') projects = projects.filter(p => p.assignBdgtAmt >= 500000000);
      }

      // 정렬
      const sort = query.sort || 'date_desc';
      if (sort === 'budget_desc') projects.sort((a, b) => (b.assignBdgtAmt || 0) - (a.assignBdgtAmt || 0));
      else if (sort === 'budget_asc') projects.sort((a, b) => (a.assignBdgtAmt || 0) - (b.assignBdgtAmt || 0));
      else if (sort === 'date_asc') projects.sort((a, b) => new Date(a.bidNtceDt) - new Date(b.bidNtceDt));
      else projects.sort((a, b) => new Date(b.bidNtceDt) - new Date(a.bidNtceDt));

      // 페이지네이션
      const page = parseInt(query.page, 10) || 1;
      const limit = parseInt(query.limit, 10) || 20;
      const totalCount = projects.length;
      const totalPages = Math.ceil(totalCount / limit);
      const startIndex = (page - 1) * limit;
      const paginatedItems = projects.slice(startIndex, startIndex + limit);

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        total: totalCount,
        page,
        limit,
        totalPages,
        data: paginatedItems
      }));
      return;
    }

    // 4. POST /api/koneps/sync (OpenAPI 실시간 연동)
    if (pathname === '/api/koneps/sync' && method === 'POST') {
      let bodyStr = '';
      req.on('data', chunk => { bodyStr += chunk; });
      req.on('end', async () => {
        try {
          const body = JSON.parse(bodyStr || '{}');
          const serviceKey = body.serviceKey || DEFAULT_SERVICE_KEY;
          if (!serviceKey) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, message: '서버 환경변수(KONEPS_API_KEY) 또는 입력된 serviceKey가 필요합니다.' }));
            return;
          }

          const fetched = await fetchKonepsBids({
            serviceKey,
            keyword: body.keyword || DEFAULT_SEARCH_KEYWORDS.join(','),
            beginDate: body.beginDate || null,
            endDate: body.endDate || null,
            maxPages: parseInt(body.maxPages, 10) || 3
          });

          const current = loadProjects();
          const existingMap = new Map();
          current.forEach(p => existingMap.set(p.bidNtceNo, p));

          let newCount = 0;
          fetched.forEach(item => {
            if (!existingMap.has(item.bidNtceNo)) {
              newCount++;
            }
            existingMap.set(item.bidNtceNo, item);
          });

          const updatedList = Array.from(existingMap.values());
          saveProjects(updatedList);

          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            message: `나라장터 실시간 동기화 완료: ${fetched.length}건 수신 (신규 ${newCount}건 추가)`,
            totalRecords: updatedList.length,
            newCount
          }));
        } catch (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ success: false, message: err.message }));
        }
      });
      return;
    }

    // 5. POST /api/projects/import
    if (pathname === '/api/projects/import' && method === 'POST') {
      let bodyStr = '';
      req.on('data', chunk => { bodyStr += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(bodyStr);
          const items = Array.isArray(payload) ? payload : (payload.items || []);
          if (items.length === 0) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, message: '업로드할 데이터가 없습니다.' }));
            return;
          }

          const current = loadProjects();
          const existingMap = new Map();
          current.forEach(p => existingMap.set(p.bidNtceNo, p));
          items.forEach(p => existingMap.set(p.bidNtceNo || String(Date.now() + Math.random()), p));

          const merged = Array.from(existingMap.values());
          saveProjects(merged);

          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            message: `${items.length}건 데이터 성공적으로 저장`,
            totalRecords: merged.length
          }));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, message: 'JSON 파싱 오류: ' + err.message }));
        }
      });
      return;
    }

    // 6. POST /api/projects/reset
    if (pathname === '/api/projects/reset' && method === 'POST') {
      const { execSync } = require('child_process');
      const pyExe = 'C:\\Users\\Admin\\AppData\\Local\\Python\\bin\\python.exe';
      const scriptPath = path.join(__dirname, 'scripts', 'build_all_three_years_data.py');
      try {
        execSync(`"${pyExe}" "${scriptPath}"`, { stdio: 'inherit' });
      } catch (e) {
        console.error('데이터 재생성 오류:', e);
      }
      const refreshed = loadProjects();
      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        message: '조달청 나라장터 공식 3개년 실측 데이터(총 419건)로 복원되었습니다.',
        totalRecords: refreshed.length
      }));
      return;
    }

    // 7. POST /api/recurring/reset
    if (pathname === '/api/recurring/reset' && method === 'POST') {
      const { execSync } = require('child_process');
      const pyExe = 'C:\\Users\\Admin\\AppData\\Local\\Python\\bin\\python.exe';
      const scriptPath = path.join(__dirname, 'scripts', 'build_all_three_years_data.py');
      try {
        execSync(`"${pyExe}" "${scriptPath}"`, { stdio: 'inherit' });
      } catch (e) {
        console.error('계속사업 데이터 재생성 오류:', e);
      }
      const recData = loadRecurringData();
      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        message: '조달청 3개년 실측 계속사업 93개 패밀리로 복원되었습니다.',
        totalRecords: (recData.families || []).length
      }));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ success: false, message: '존재하지 않는 API 엔드포인트입니다.' }));
    return;
  }

  // 정적 파일 서빙 (확장자별 Cache-Control + ETag 재검증 지원)
  const safeRelPath = path.normalize(pathname === '/' ? 'index.html' : pathname).replace(/^(\.\.[\/\\])+/, '');
  const resolvedPath = path.resolve(PUBLIC_DIR, safeRelPath.replace(/^[\/\\]+/, ''));
  const filePath = resolvedPath.startsWith(PUBLIC_DIR) ? resolvedPath : path.join(PUBLIC_DIR, 'index.html');

  const serveStaticFile = (targetPath, fallbackOnNotFound = true) => {
    const targetExt = path.extname(targetPath).toLowerCase();
    const targetMime = MIME_TYPES[targetExt] || 'application/octet-stream';

    fs.stat(targetPath, (statErr, stats) => {
      if (statErr || !stats.isFile()) {
        if (fallbackOnNotFound && (!statErr || statErr.code === 'ENOENT')) {
          return serveStaticFile(path.join(PUBLIC_DIR, 'index.html'), false);
        }
        const statusCode = (statErr && statErr.code === 'ENOENT') ? 404 : 500;
        res.writeHead(statusCode, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(statusCode === 404 ? '404 Not Found' : `서버 오류: ${statErr?.code || 'UNKNOWN'}`);
        return;
      }

      const etag = `W/"${stats.size}-${Math.floor(stats.mtimeMs).toString(16)}"`;
      const isHtml = targetExt === '.html';
      const isCodeAsset = targetExt === '.js' || targetExt === '.css' || targetExt === '.json';

      const headers = {
        'Content-Type': targetMime,
        'ETag': etag,
        'Last-Modified': stats.mtime.toUTCString()
      };

      if (isHtml) {
        headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
        headers['Pragma'] = 'no-cache';
        headers['Expires'] = '0';
      } else if (isCodeAsset) {
        // 배포 즉시 최신 JS/CSS 반영을 위해 매 요청 ETag 재검증 (변경 없을 시 304 반환)
        headers['Cache-Control'] = 'no-cache, must-revalidate';
      } else {
        headers['Cache-Control'] = 'public, max-age=86400';
      }

      if (!isHtml && req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }

      fs.readFile(targetPath, (readErr, content) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(`서버 오류: ${readErr.code}`);
          return;
        }
        res.writeHead(200, headers);
        res.end(content);
      });
    });
  };

  serveStaticFile(filePath, true);
});

server.listen(PORT, '0.0.0.0', () => {
  const localIps = getLocalIpv4List();
  console.log(`=======================================================`);
  console.log(`🚀 2026 공간정보 사업 분석 웹 서버 가동`);
  console.log(`-------------------------------------------------------`);
  console.log(`💻 PC 브라우저 접속:     http://localhost:${PORT}`);
  console.log(`🌐 클라우드 배포 주소:   https://mh-dev.onrender.com/`);
  localIps.forEach(net => {
    console.log(`📱 모바일 기기 접속:    http://${net.ip}:${PORT}  (${net.name})`);
  });
  console.log(`=======================================================`);
});
