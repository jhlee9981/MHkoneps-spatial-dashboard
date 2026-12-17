/**
 * 2026 나라장터 공간정보 사업 전체 분석 스크립트
 */

// 전역 상태
let allProjects = [];
let recurringData = null;
let recurringFilteredFamilies = [];
let currentRecurringQuickFilter = 'all';
let serverInfo = { primaryIp: 'localhost', port: 3000 };
let currentTab = 'projects';
let currentFilters = {
  q: '',
  category: '전체',
  budgetRange: '전체',
  year: 'all',
  stage: '전체', // '전체', '본공고', '사전규격'
  contractMethod: '전체', // '전체', '제한경쟁', '수의계약', '일반/협상'
  bookmarkOnly: false,
  sort: 'date_desc'
};
let pagination = {
  page: 1,
  limit: 15
};
let viewMode = window.innerWidth < 768 ? 'card' : 'table';
let bookmarks = new Set(JSON.parse(localStorage.getItem('koneps_spatial_bookmarks') || '[]'));
let selectedProject = null;
let projectViewSource = 'live'; // 'live', 'past', 'all'
let liveBidsData = [];

function normalizeBid(b) {
  if (!b) return b;
  b.cntrctCnclsMthdNm = b.cntrctCnclsMthdNm || b.noticeType || '제한경쟁';
  const isPre = !!(b.isPreSpec || b.stageType === '사전규격');
  const isRe = !isPre && !!(b.isReNotice || (b.ntceKindNm && b.ntceKindNm.includes('재공고')) || b.reNtceYn === 'Y' || /재공고/.test(b.bidNtceNm || ''));
  b.stageType = isPre ? '사전규격' : (isRe ? '재공고' : (b.stageType || ((/사전|규격/.test(b.bidNtceNm)) ? '사전규격' : '본공고')));
  b.industryLimit = '공고서 참고';
  b.directProductLimit = '공고서 참고';
  delete b.matchedLicenses;
  return b;
}

let currentLiveQuickFilter = 'all';
let currentLiveKeywordFilter = 'all';
const LIVE_SEARCH_KEYWORDS = [
  '공간정보', '도로대장', 'GIS', '지하시설물', '항공사진', '위성영상',
  '측량', '드론', 'BIM',
  '디지털트윈', '국토이용', '지형도면', '기준점', '위치탐사', '지하공간', '지하정보', '부동산종합공부'
];

function isValidKeywordMatchUI(title, kw) {
  if (!title || !kw) return false;
  const trimmedKw = String(kw).trim();
  const upperKw = trimmedKw.toUpperCase();
  if (trimmedKw === '디지털트윈') {
    return /디지털\s*트윈/i.test(title);
  }
  const lower = String(title).toLowerCase();
  if (!lower.includes(trimmedKw.toLowerCase())) return false;
  if (upperKw === 'GIS') {
    return /(^|[^A-Za-z])GIS(DB|[^A-Za-z]|$)/i.test(title);
  }
  if (upperKw === 'BIM') {
    return /(^|[^A-Za-z])BIM([^A-Za-z]|$)/i.test(title);
  }
  if (trimmedKw === '측량') {
    return /측량/.test(String(title).replace(/(?:예|관|계|실|추)측량/g, ''));
  }
  if (trimmedKw === '기준점') {
    return /기준점/.test(String(title).replace(/기준점수/g, ''));
  }
  if (trimmedKw === '드론') {
    const stripped = String(title).replace(/(?:하이|스쿼)드론/g, '');
    if (!/드론/.test(stripped)) return false;
    const isNoise = /드론\s*(?:라이트\s*쇼|불꽃\s*쇼|불꽃|아트\s*쇼|공연|축제|축구|레이싱|경진\s*대회|체험\s*교실)/.test(stripped);
    const hasSpatial = /공간정보|측량|GIS|BIM|정사영상|항공사진|매핑|지적|지도|3D|3차원|디지털\s*트윈|지형도면|기준점|위치탐사|지하공간|지하정보/i.test(stripped);
    return !isNoise || hasSpatial;
  }
  return true;
}
let currentLiveRegionFilter = 'all'; // 'all' | 'nationwide' | 'restricted' | 'sido:<시도명>'
let currentLiveEligibilityFilter = 'all'; // 'all' | 'eligible' | 'eligible_nationwide' | 'eligible_gyeonggi' | 'partial_joint' | 'check_doc' | 'ineligible'
let COMPANY_LICENSE_CODE_SET_UI = new Set(['5021', '5022', '5026', '5027', '5028', '5029', '5031', '1259', '6039', '1169', '1468', '1426', '1469', '1470']);
let COMPANY_DIRECT_PRODUCT_CODE_SET_UI = new Set(['8115169901', '8111159901', '8111159801']);

function getEligibilityBadgeHtml(ev) {
  if (!ev) return '';
  if (ev.status === 'eligible') {
    return '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb] whitespace-nowrap">지원 가능</span>';
  }
  if (ev.status === 'partial_joint') {
    return '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff9db] text-[#d97706] border border-[#ffe066] whitespace-nowrap">공동수급 검토</span>';
  }
  if (ev.status === 'ineligible') {
    return '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9] whitespace-nowrap">지원 불가</span>';
  }
  return `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#f1f3f5] text-[#495057] border border-[#ced4da] whitespace-nowrap">${ev.label || '공고서 확인'}</span>`;
}

function isCompanyHeldLicenseItem(l) {
  if (!l) return { held: false, subCode: null };
  const code = String(l.code || '').trim();
  if (code && COMPANY_LICENSE_CODE_SET_UI.has(code)) {
    return { held: true, subCode: null };
  }
  if (l.permitted) {
    const matches = String(l.permitted).match(/\/(\d{4})/g) || [];
    const hit = matches.map(m => m.slice(1)).find(c => COMPANY_LICENSE_CODE_SET_UI.has(c));
    if (hit) return { held: true, subCode: hit };
  }
  return { held: false, subCode: null };
}

function renderCompanyLicenseDrawer(licenses, directProducts) {
  const body = document.getElementById('company-license-drawer-body');
  if (!body) return;
  const groups = { '측량업': [], '항공·드론사업': [], '학술연구': [], 'SW사업자': [] };
  (licenses || []).forEach(l => {
    if (!groups[l.category]) groups[l.category] = [];
    groups[l.category].push(l);
  });

  const licHtml = Object.entries(groups).filter(([, arr]) => arr.length > 0).map(([cat, arr]) => `
    <div class="p-2 bg-[#f8f9fa] rounded border border-[#e5e8eb]">
      <div class="font-bold text-[#071952] mb-1">${cat} (${arr.length}종)</div>
      <div class="flex flex-wrap gap-1">
        ${arr.map(l => `<span class="px-1.5 py-0.5 rounded bg-white border border-[#cfdfff] text-[#1543a3] font-semibold">[${l.code}] ${l.shortName || l.name}</span>`).join('')}
      </div>
    </div>
  `).join('');

  const dpHtml = (directProducts && directProducts.length > 0) ? `
    <div class="p-2 bg-[#f8f9fa] rounded border border-[#e5e8eb]">
      <div class="font-bold text-[#00835f] mb-1">직접생산확인증명서 (${directProducts.length}종)</div>
      <div class="flex flex-wrap gap-1">
        ${directProducts.map(d => `<span class="px-1.5 py-0.5 rounded bg-white border border-[#b2e7d7] text-[#00835f] font-semibold">[${d.code}] ${d.name}</span>`).join('')}
      </div>
    </div>
  ` : '';

  body.innerHTML = licHtml + dpHtml;
}

let isAdvancedSearchOpen = null; // null = 반응형 초기값 (모바일 접힘, PC 펼침)

function toggleAdvancedSearchDrawer(forceState = null) {
  const drawer = document.getElementById('advanced-search-drawer');
  const chevron = document.getElementById('icon-adv-search-chevron');
  const btn = document.getElementById('btn-toggle-advanced-search');
  if (!drawer) return;

  if (isAdvancedSearchOpen === null) {
    isAdvancedSearchOpen = window.innerWidth >= 640;
  }
  const nextOpen = (typeof forceState === 'boolean') ? forceState : !isAdvancedSearchOpen;
  isAdvancedSearchOpen = nextOpen;

  // sm:block 유틸리티가 모바일/PC 강제 표시를 방해하지 않도록 제거 후 명시적 hidden 토글
  drawer.classList.remove('sm:block');
  drawer.classList.toggle('hidden', !nextOpen);

  if (chevron) {
    chevron.style.transform = nextOpen ? 'rotate(180deg)' : 'rotate(0deg)';
  }
  if (btn) {
    btn.classList.toggle('ring-1', nextOpen);
    btn.classList.toggle('ring-[#1543a3]', nextOpen);
  }
}

function updateActiveFiltersSummary(totalCount) {
  const drawerResultEl = document.getElementById('badge-adv-drawer-result');
  if (drawerResultEl && typeof totalCount === 'number') {
    drawerResultEl.innerText = totalCount.toLocaleString();
  }

  const tags = [];
  if (projectViewSource === 'live' || projectViewSource === 'closed') {
    if (currentLiveEligibilityFilter && currentLiveEligibilityFilter !== 'all') {
      const mapElig = {
        eligible: '지원 가능',
        eligible_nationwide: '지원 가능 · 전국',
        eligible_gyeonggi: '지원 가능 · 경기도',
        partial_joint: '공동수급 검토',
        check_doc: '공고서·시군 확인',
        ineligible: '지원 불가'
      };
      tags.push(`대조: ${mapElig[currentLiveEligibilityFilter] || currentLiveEligibilityFilter}`);
    }
    if (currentLiveKeywordFilter && currentLiveKeywordFilter !== 'all') {
      tags.push(`키워드: ${currentLiveKeywordFilter}`);
    }
    if (currentLiveRegionFilter && currentLiveRegionFilter !== 'all') {
      const rLabel = currentLiveRegionFilter === 'nationwide'
        ? '전국'
        : (currentLiveRegionFilter === 'restricted' ? '지역제한' : currentLiveRegionFilter.replace('sido:', ''));
      tags.push(`지역: ${rLabel}`);
    }
    if (currentLiveQuickFilter && currentLiveQuickFilter !== 'all') {
      const mapQ = { dday3: '마감임박 D-3', small: '소액 수의시담', single_corp: '중소기업 단독', matched: '전년 실적 연계' };
      tags.push(mapQ[currentLiveQuickFilter] || currentLiveQuickFilter);
    }
  } else {
    if (currentFilters.year && currentFilters.year !== 'all' && currentFilters.year !== '전체') {
      tags.push(`연도: ${currentFilters.year}년`);
    }
  }

  if (currentFilters.budgetRange && currentFilters.budgetRange !== '전체') {
    tags.push(`예산: ${currentFilters.budgetRange}`);
  }
  if (currentFilters.stage && currentFilters.stage !== '전체') {
    tags.push(`단계: ${currentFilters.stage}`);
  }
  if (currentFilters.contractMethod && currentFilters.contractMethod !== '전체') {
    tags.push(`계약: ${currentFilters.contractMethod}`);
  }
  if (currentFilters.category && currentFilters.category !== '전체') {
    tags.push(`분류: ${currentFilters.category}`);
  }
  if (currentFilters.bookmarkOnly) {
    tags.push('관심 등록만');
  }

  const badgeEl = document.getElementById('badge-adv-filter-count');
  if (badgeEl) {
    if (tags.length > 0) {
      badgeEl.innerText = tags.length;
      badgeEl.classList.remove('hidden');
    } else {
      badgeEl.classList.add('hidden');
    }
  }

  const bar = document.getElementById('active-filters-summary-bar');
  const tagsBox = document.getElementById('active-filters-tags');
  if (bar && tagsBox) {
    if (tags.length > 0) {
      bar.classList.remove('hidden');
      tagsBox.innerHTML = '<span class="font-bold text-[#071952] mr-0.5">적용:</span>' +
        tags.map(t => `<span class="px-1.5 py-0.5 rounded bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] font-semibold">${t}</span>`).join('');
    } else {
      bar.classList.add('hidden');
      tagsBox.innerHTML = '';
    }
  }
}

function resetAllAdvancedFilters() {
  currentFilters.q = '';
  const sInput = document.getElementById('input-search');
  if (sInput) sInput.value = '';
  document.getElementById('btn-clear-search')?.classList.add('hidden');

  currentFilters.budgetRange = '전체';
  currentFilters.category = '전체';
  currentFilters.year = 'all';
  currentFilters.stage = '전체';
  currentFilters.contractMethod = '전체';
  currentFilters.bookmarkOnly = false;

  document.getElementById('btn-filter-bookmark')?.classList.remove('bg-[#eef4ff]', 'text-[#1543a3]', 'border-[#1543a3]', 'font-bold');
  filterBudgetRange('전체');
  filterStage('전체');
  filterContractMethod('전체');
  filterCategory('전체');
  filterProjectYear('all');

  if (projectViewSource === 'live' || projectViewSource === 'closed') {
    setLiveEligibilityFilter('all');
    setLiveKeywordFilter('all');
    setLiveRegionFilter('all');
    setLiveQuickFilter('all');
  }
  pagination.page = 1;
  renderProjectsList();
}

function toggleCompanyLicenseDrawer() {
  const drawer = document.getElementById('company-license-drawer');
  const txt = document.getElementById('btn-company-lic-drawer-text');
  if (!drawer) return;
  const willOpen = drawer.classList.contains('hidden');
  drawer.classList.toggle('hidden', !willOpen);
  if (txt) {
    txt.innerText = willOpen ? '자사 보유 업등록 코드 닫기' : '자사 보유 업등록 코드 보기 (14종 · 직생 3종)';
  }
}

function extractSidoName(rgn) {
  if (!rgn) return '';
  return String(rgn).trim().split(/\s+/)[0];
}

function formatRegionSummary(rgns) {
  if (!Array.isArray(rgns) || rgns.length === 0) {
    return { restricted: false, short: '전국(제한없음)', full: '제한없음 (전국)' };
  }
  const unique = Array.from(new Set(rgns.filter(Boolean)));
  if (unique.length === 1) return { restricted: true, short: unique[0], full: unique[0] };
  if (unique.length === 2) return { restricted: true, short: unique.join(', '), full: unique.join(', ') };
  return { restricted: true, short: `${unique[0]} 외 ${unique.length - 1}곳`, full: unique.join(', ') };
}

function formatJointShort(mthd) {
  if (!mthd) return '';
  if (mthd.includes('불허')) return '불허';
  return mthd.replace(/^\([^)]*\)/, '').trim();
}

function formatAwardMethodShort(awardMethod, isPreSpec = false) {
  const raw = String(awardMethod || '').trim();
  if (isPreSpec || raw.includes('본공고 시 확정')) {
    return raw.includes('SW') ? '본공고 시 확정(SW)' : '본공고 시 확정';
  }
  if (!raw || raw === '-') return '낙찰방법 미표기';
  if (/협상에\s*의한|협상에의한/.test(raw)) {
    return raw.includes('SW') ? '협상에 의한 계약(SW)' : '협상에 의한 계약';
  }
  if (raw.includes('소액수의')) {
    return raw.includes('2인') ? '소액수의견적(2인↑)' : '소액수의견적';
  }
  if (raw.includes('적격심사')) return '적격심사제';
  if (raw.includes('수의시담')) return '수의시담';
  if (raw.includes('2단계')) return '2단계 경쟁입찰';
  if (raw.includes('규격') && raw.includes('가격')) return '규격·가격 분리';
  if (raw.includes('종합심사')) return '종합심사낙찰제';
  if (raw.includes('최저가')) return '최저가낙찰제';
  const head = raw.split('-')[0].trim();
  return head.length > 18 ? head.slice(0, 18) + '…' : head;
}

function renderLiveQualificationBox(p, isMobile = false) {
  const isRestrictedMethod = (p.cntrctCnclsMthdNm && p.cntrctCnclsMthdNm.includes('제한')) || (p.noticeType && p.noticeType.includes('제한'));

  // 과거 계약완료 실적은 기존 사실 기반 안내 유지
  if (!p.isLiveNotice) {
    if (!isRestrictedMethod) return '';
    if (isMobile) {
      return `
        <div class="mt-2 mb-2 p-2 bg-[#f8f9fa] border border-[#ced4da] rounded-lg text-xs space-y-1">
          <div class="flex items-center justify-between pb-1 border-b border-[#e5e8eb]">
            <span class="text-[11px] font-bold text-[#495057]">제한경쟁 참가자격</span>
            <button onclick="event.stopPropagation(); openDetailModalById('${p.bidNtceNo}')" class="text-[10px] text-[#1543a3] underline font-bold flex items-center space-x-0.5">
              <span>공고서 확인</span>
              <svg class="w-3 h-3 inline" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
            </button>
          </div>
          <div class="flex items-center justify-between text-[11px] pt-0.5">
            <span class="text-[#495057]">업종제한: <strong class="text-[#1543a3]">공고서참조</strong></span>
            <span class="text-[#087f5b]">필요직생: <strong class="text-[#087f5b]">공고서참조</strong></span>
          </div>
        </div>
      `;
    }
    return `
      <div class="mt-1 mb-1 p-1.5 bg-[#f8f9fa] border border-[#e5e8eb] rounded text-[11px] flex items-center flex-wrap gap-x-2 gap-y-1">
        <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-[#f1f3f5] text-[#495057] border border-[#ced4da] shrink-0">제한경쟁</span>
        <span class="text-[10px] text-[#495057]">업종제한: <strong class="text-[#1543a3]">공고서참조</strong></span>
        <span class="text-[#ced4da] hidden sm:inline">|</span>
        <span class="text-[10px] text-[#087f5b]">필요직생: <strong class="text-[#087f5b]">공고서참조</strong></span>
        <button onclick="event.stopPropagation(); openDetailModalById('${p.bidNtceNo}')" class="text-[10px] text-[#1543a3] underline font-bold hover:text-[#0f3282] shrink-0 sm:ml-auto flex items-center space-x-0.5">
          <span>공고서 확인</span>
          <svg class="w-3 h-3 inline" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
    `;
  }

  // 사전규격 공고: 첨부 규격서/제안요청서(.hwp/.hwpx/.pdf) 분석 업종·직생 + 자사 대조 표출
  if (p.isPreSpec || p.stageType === '사전규격') {
    const fileCnt = Array.isArray(p.specDocFiles) ? p.specDocFiles.length : 0;
    const ofclTxt = [p.ofclNm, p.ofclTelNo].filter(Boolean).join(' ');
    const ev = p.companyEligibility || null;
    const matchState = ev?.preSpecMatchState || 'none';
    const licList = Array.isArray(p.licenseLimits) ? p.licenseLimits : [];
    const docDps = (ev && Array.isArray(ev.docDirectProducts) && ev.docDirectProducts.length > 0)
      ? ev.docDirectProducts
      : (Array.isArray(p.docDirectProducts) ? p.docDirectProducts : []);

    let statusPill = '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff4e6] text-[#d9480f] border border-[#ffd8a8] whitespace-nowrap">사전규격공개</span>';
    if (matchState === 'all_held') {
      statusPill = '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb] whitespace-nowrap">사전규격 · 업종충족</span>';
    } else if (matchState === 'partial' || matchState === 'missing') {
      statusPill = '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9] whitespace-nowrap">사전규격 · 미보유포함</span>';
    } else if (docDps.length > 0) {
      statusPill = '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap">사전규격 · 직생확인</span>';
    }

    const swTag = p.swBizObjYn === 'Y'
      ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap">SW사업대상</span>'
      : '';
    const fileTag = fileCnt > 0
      ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-white text-[#495057] border border-[#dee2e6] whitespace-nowrap">규격서 ${fileCnt}건</span>`
      : '<span class="text-[10px] text-[#868e96]">규격서 미첨부</span>';

    let licHtml = '';
    if (licList.length > 0) {
      const fullLicTitle = licList.map(l => l.rawName).join(', ');
      const sortedLics = [...licList].sort((a, b) => Number(isCompanyHeldLicenseItem(a).held) - Number(isCompanyHeldLicenseItem(b).held));
      const maxBadges = isMobile ? 2 : 3;
      const shown = sortedLics.slice(0, maxBadges).map(l => {
        const check = isCompanyHeldLicenseItem(l);
        const codeStr = l.code ? `[${l.code}] ` : '';
        if (check.held) {
          const subLabel = check.subCode ? `(${check.subCode}대체)` : '';
          return `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap" title="규격서 원문 추출 · 자사 보유 충족: ${l.rawName}">${codeStr}${l.shortName || l.name}${subLabel} ✓</span>`;
        }
        return `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9] whitespace-nowrap" title="규격서 원문 추출 · 자사 미보유: ${l.rawName}">${codeStr}${l.shortName || l.name} ✕</span>`;
      }).join(' ');
      const more = sortedLics.length > maxBadges
        ? ` <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#e9ecef] text-[#495057] whitespace-nowrap" title="${fullLicTitle}">+${sortedLics.length - maxBadges}종</span>`
        : '';
      licHtml = `<span class="font-bold text-[#9c360b] shrink-0 text-[10px]" title="규격서 원문 추출: ${p.noticeSourceFile || '규격서'}">업종(규격서):</span> ${shown}${more}`;
    }

    const dpTags = docDps.slice(0, 2).map(d => {
      const isHeld = d.held !== undefined ? d.held : COMPANY_DIRECT_PRODUCT_CODE_SET_UI.has(String(d.code || '').trim());
      if (isHeld) {
        return `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb] whitespace-nowrap" title="규격서 원문 추출 · 자사 보유 직생: ${d.code} ${d.name}">직생: [${String(d.code).slice(0, 4)}] ${d.name} ✓</span>`;
      }
      return `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff9db] text-[#d97706] border border-[#ffe066] whitespace-nowrap" title="규격서 원문 추출 · 자사 미보유 직생: ${d.code} ${d.name}">직생: [${String(d.code).slice(0, 4)}] ${d.name} (미보유)</span>`;
    }).join(' ');

    const hasExtracted = licList.length > 0 || docDps.length > 0;
    const fallbackNote = fileCnt > 0
      ? '규격서 내 업종·직생 미기재 (본공고 시 확정)'
      : '규격서 미첨부 (본공고 시 확정)';

    if (isMobile) {
      return `
        <div class="mt-2 mb-2 p-2 bg-[#fff9f2] border border-[#ffd8a8] rounded-lg text-xs space-y-1.5">
          <div class="flex items-center justify-between gap-1">
            <div class="flex items-center gap-1 flex-wrap">
              ${statusPill}
              ${fileTag} ${swTag}
            </div>
            <button onclick="event.stopPropagation(); openDetailModalById('${p.bidNtceNo}')" class="text-[10px] text-[#d9480f] underline font-bold shrink-0">규격서 확인 →</button>
          </div>
          ${hasExtracted ? `
            <div class="flex items-center flex-wrap gap-1 pt-0.5">${licHtml} ${dpTags}</div>
            <div class="text-[10px] text-[#6c757d]">본공고 전환 시 최종 확정${ofclTxt ? ' · 담당: ' + ofclTxt : ''}</div>
          ` : `
            <div class="text-[10px] text-[#6c757d]">${fallbackNote}${ofclTxt ? ' · 담당: ' + ofclTxt : ''}</div>
          `}
        </div>
      `;
    }
    return `
      <div class="mt-1 mb-1 p-1.5 bg-[#fff9f2] border border-[#ffd8a8] rounded text-[11px] space-y-1">
        <div class="flex items-center flex-wrap gap-x-2 gap-y-1">
          ${statusPill}
          ${hasExtracted ? `<div class="flex items-center flex-wrap gap-1">${licHtml} ${dpTags}</div>` : `<span class="text-[10px] text-[#6c757d]">${fallbackNote}</span>`}
          <button onclick="event.stopPropagation(); openDetailModalById('${p.bidNtceNo}')" class="text-[10px] text-[#d9480f] underline font-bold hover:text-[#a63608] shrink-0 sm:ml-auto">규격서 확인 →</button>
        </div>
        <div class="flex items-center flex-wrap gap-x-2 gap-y-0.5 pt-0.5 border-t border-[#ffe8cc] text-[10px] text-[#6c757d]">
          ${fileTag}
          ${swTag}
          ${ofclTxt ? `<span>담당: <strong class="text-[#343a40]">${ofclTxt}</strong></span>` : ''}
          ${p.noticeSourceFile ? `<span class="truncate max-w-[260px]" title="분석 파일: ${p.noticeSourceFile}">분석원문: ${p.noticeSourceFile}</span>` : ''}
        </div>
      </div>
    `;
  }

  // 실시간 접수중 공고: 조달청 공식 OpenAPI 입찰자격 + 자사 업등록 코드 대조 표출
  const rgnInfo = formatRegionSummary(p.prtcptPsblRgns);
  const licList = Array.isArray(p.licenseLimits) ? p.licenseLimits : [];
  const ev = p.companyEligibility || null;
  const eligBadge = getEligibilityBadgeHtml(ev);

  const rStatus = ev ? ev.regionStatus : null;
  let rgnBadge = '';
  if (!rgnInfo.restricted) {
    rgnBadge = p.qualificationFetched
      ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#ebfbee] text-[#2b8a3e] border border-[#b2f2bb] whitespace-nowrap">지역: 전국 ✓</span>`
      : `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#f1f3f5] text-[#868e96] border border-[#dee2e6] whitespace-nowrap">지역: 조회중</span>`;
  } else if (rStatus === 'ok_sido' || rStatus === 'ok_sigungu') {
    rgnBadge = `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb] whitespace-nowrap" title="자사 본사(경기도 고양시) 지역요건 충족: ${rgnInfo.full}">지역: ${rgnInfo.short} ✓</span>`;
  } else if (rStatus === 'check_sigungu') {
    rgnBadge = `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff9db] text-[#d97706] border border-[#ffe066] whitespace-nowrap" title="경기도 내 기초 시·군 제한 (본사 시·군 확인 필요): ${rgnInfo.full}">지역: ${rgnInfo.short} (시·군확인)</span>`;
  } else {
    rgnBadge = `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9] whitespace-nowrap" title="타지역 투찰제한 (자사 본사 경기도 고양시): ${rgnInfo.full}">지역: ${rgnInfo.short} ✕</span>`;
  }

  let licHtml = '';
  if (licList.length > 0) {
    const fullLicTitle = licList.map(l => l.rawName).join(', ');
    // 미보유 코드를 먼저 보이게 정렬(지원불가/공동수급 사유가 한눈에 보이도록)
    const sortedLics = [...licList].sort((a, b) => Number(isCompanyHeldLicenseItem(a).held) - Number(isCompanyHeldLicenseItem(b).held));
    const maxBadges = isMobile ? 2 : 3;
    const shown = sortedLics.slice(0, maxBadges).map(l => {
      const check = isCompanyHeldLicenseItem(l);
      const codeStr = l.code ? `[${l.code}] ` : '';
      if (check.held) {
        const subLabel = check.subCode ? `(${check.subCode}대체)` : '';
        return `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap" title="자사 보유 충족: ${l.rawName}${check.subCode ? ' (보유코드 ' + check.subCode + ' 허용대체)' : ''}">${codeStr}${l.shortName || l.name}${subLabel} ✓</span>`;
      }
      return `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9] whitespace-nowrap" title="자사 미보유 업종: ${l.rawName}">${codeStr}${l.shortName || l.name} ✕</span>`;
    }).join(' ');
    const more = sortedLics.length > maxBadges
      ? ` <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#e9ecef] text-[#495057] whitespace-nowrap" title="${fullLicTitle}">+${sortedLics.length - maxBadges}종</span>`
      : '';
    licHtml = shown + more;
  } else {
    licHtml = `<span class="text-[10px] font-semibold text-[#495057]">공고서참조</span>`;
  }

  const licLabelText = p.licenseSource === 'notice_doc'
    ? `<span class="font-bold text-[#1543a3] shrink-0 text-[10px]" title="공식 공고문 원문 추출: ${p.noticeSourceFile || '공고문'}">업종(공고문):</span>`
    : `<span class="font-bold text-[#495057] shrink-0 text-[10px]">업종:</span>`;

  const extraTags = [];
  if (p.arsltCmptYn === 'Y') {
    extraTags.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff9db] text-[#e67700] border border-[#ffec99] whitespace-nowrap">실적제한: 있음</span>`);
  } else if (p.arsltCmptYn === 'N') {
    extraTags.push(`<span class="text-[10px] text-[#6c757d] whitespace-nowrap">실적제한: 아니오</span>`);
  }
  const jShort = formatJointShort(p.cmmnSpldmdMethdNm);
  if (jShort) {
    extraTags.push(`<span class="text-[10px] text-[#6c757d] whitespace-nowrap">공동수급: <strong class="text-[#343a40]">${jShort}</strong></span>`);
  }
  const docDps = (ev && Array.isArray(ev.docDirectProducts) && ev.docDirectProducts.length > 0) ? ev.docDirectProducts : [];
  if (docDps.length > 0) {
    docDps.slice(0, 2).forEach(d => {
      if (d.held) {
        extraTags.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb] whitespace-nowrap" title="공고문 원문 확인 · 자사 보유 직생: ${d.code} ${d.name}">직생: [${d.code.slice(0, 4)}] ${d.name} ✓</span>`);
      } else {
        extraTags.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff9db] text-[#d97706] border border-[#ffe066] whitespace-nowrap" title="공고문 원문 확인 · 자사 미보유 직생: ${d.code} ${d.name}">직생: [${d.code.slice(0, 4)}] ${d.name} (미보유)</span>`);
      }
    });
  } else if (p.prdctClsfcLmtYn === 'Y') {
    extraTags.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#e6fcf5] text-[#087f5b] border border-[#96f2d7] whitespace-nowrap">품명(직생): 공고서참조</span>`);
  }
  const sizeLimit = (ev && ev.docEnterpriseSizeLimit) || p.docEnterpriseSizeLimit || null;
  if (sizeLimit) {
    if (sizeLimit.type === 'sme') {
      extraTags.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb] whitespace-nowrap" title="${sizeLimit.detail || '중소기업(중기업) 확인서 보유 충족'}">중소기업 제한 ✓</span>`);
    } else {
      extraTags.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9] whitespace-nowrap" title="${sizeLimit.detail || '소기업·소상공인 한정 (자사 중기업 불가)'}">소기업·소상공인 제한 ✕</span>`);
    }
  }

  if (isMobile) {
    return `
      <div class="mt-2 mb-2 p-2 bg-[#f8f9fa] border border-[#ced4da] rounded-lg text-xs space-y-1.5">
        <div class="flex items-center justify-between pb-1 border-b border-[#e5e8eb] gap-1">
          <div class="flex items-center gap-1 flex-wrap">
            ${eligBadge}
            ${rgnBadge}
          </div>
          <button onclick="event.stopPropagation(); openDetailModalById('${p.bidNtceNo}')" class="text-[10px] text-[#1543a3] underline font-bold flex items-center space-x-0.5 shrink-0">
            <span>상세·공고서</span>
            <svg class="w-3 h-3 inline" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
          </button>
        </div>
        <div class="flex items-start gap-1 flex-wrap text-[10px]">
          ${licLabelText}
          <div class="flex flex-wrap gap-1">${licHtml}</div>
        </div>
        ${extraTags.length > 0 ? `<div class="flex items-center flex-wrap gap-x-2 gap-y-1 pt-0.5 border-t border-[#eef1f4]">${extraTags.join('')}</div>` : ''}
      </div>
    `;
  }

  return `
    <div class="mt-1 mb-1 p-1.5 bg-[#f8f9fa] border border-[#e5e8eb] rounded text-[11px] space-y-1">
      <div class="flex items-center flex-wrap gap-x-1.5 gap-y-1">
        ${eligBadge}
        ${rgnBadge}
        <div class="flex items-center gap-1 flex-wrap">
          ${licLabelText}
          ${licHtml}
        </div>
        <button onclick="event.stopPropagation(); openDetailModalById('${p.bidNtceNo}')" class="text-[10px] text-[#1543a3] underline font-bold hover:text-[#0f3282] shrink-0 sm:ml-auto flex items-center space-x-0.5" title="입찰자격 상세 및 공고서 원문 확인">
          <span>자격·공고서</span>
          <svg class="w-3 h-3 inline" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
      ${extraTags.length > 0 ? `<div class="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 pt-0.5 border-t border-[#eef1f4]">${extraTags.join('')}</div>` : ''}
    </div>
  `;
}

function renderDetailQualificationTable(p) {
  if (p.isPreSpec || p.stageType === '사전규격') {
    const ofclTxt = [p.ofclNm, p.ofclTelNo].filter(Boolean).join(' / ') || '-';
    const dlvrTxt = p.dlvrTmlmtDt || (p.dlvrDaynum && p.dlvrDaynum !== '0' ? `착수일로부터 ${p.dlvrDaynum}일` : '규격서 참조');
    const ev = p.companyEligibility || null;
    const matchState = ev?.preSpecMatchState || 'none';
    const licList = Array.isArray(p.licenseLimits) ? p.licenseLimits : [];
    const docDps = (ev && Array.isArray(ev.docDirectProducts) && ev.docDirectProducts.length > 0)
      ? ev.docDirectProducts
      : (Array.isArray(p.docDirectProducts) ? p.docDirectProducts : []);

    let bannerStyle = 'bg-[#fff9f2] border-[#ffd8a8] text-[#9c360b]';
    if (matchState === 'all_held') bannerStyle = 'bg-[#e6f6f1] border-[#96e3cb] text-[#00664a]';
    else if (matchState === 'partial' || matchState === 'missing') bannerStyle = 'bg-[#fff0f0] border-[#ffc9c9] text-[#a51d1d]';

    const licHtml = licList.length > 0
      ? `<div class="flex flex-wrap gap-1">` + licList.map(l => {
        const check = isCompanyHeldLicenseItem(l);
        if (check.held) {
          const sub = check.subCode ? ` (${check.subCode} 대체)` : '';
          return `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff]">${l.rawName}${sub} (자사 보유 ✓)</span>`;
        }
        return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-[#fff0f0] text-[#c92a2a] border border-[#ffc9c9]">${l.rawName} (미보유 ✕)</span>`;
      }).join('') + `</div>` + (p.noticeSourceFile ? `<div class="text-[10px] text-[#6c757d] mt-1">※ 첨부 규격서 원문(${p.noticeSourceFile}) 자동 추출</div>` : '')
      : '<span class="text-[#6c757d]">규격서 내 업종 미기재 (본공고 시 확정)</span>';

    const dpHtml = docDps.length > 0
      ? `<div class="flex flex-wrap gap-1">` + docDps.map(d => {
        const isHeld = d.held !== undefined ? d.held : COMPANY_DIRECT_PRODUCT_CODE_SET_UI.has(String(d.code || '').trim());
        if (isHeld) {
          return `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb]">[${d.code}] ${d.name} (자사 보유 ✓)</span>`;
        }
        return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-[#fff9db] text-[#d97706] border border-[#ffe066]">[${d.code}] ${d.name} (자사 미보유)</span>`;
      }).join('') + `</div>`
      : '<span class="text-[#6c757d]">규격서 내 직생 미기재 (본공고 시 확정)</span>';

    return `
      <div class="w-full mb-2 p-2.5 rounded border ${bannerStyle} text-xs">
        <div class="font-bold">${ev?.label || '사전규격공개 단계 (본공고 전 규격 사전공개)'}</div>
        <div class="text-[11px] mt-0.5">${ev?.reason || '본공고 이전 단계로 최종 업종·지역제한은 본공고 게시 시 확정됩니다.'}</div>
      </div>
      <div class="w-full border-t-2 border-t-[#d9480f] border border-[#dee2e6] rounded-b overflow-hidden text-xs bg-white">
        <table class="w-full border-collapse">
          <tbody class="divide-y divide-[#e5e8eb]">
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">업종제한 (규격서)</th><td class="px-3 py-2">${licHtml}</td></tr>
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">직접생산확인 (규격서)</th><td class="px-3 py-2">${dpHtml}</td></tr>
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">사전규격등록번호</th><td class="px-3 py-2 font-mono font-bold text-[#212529]">${p.bfSpecRgstNo || p.bidNtceNo}</td></tr>
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">의견등록마감일시</th><td class="px-3 py-2 font-bold text-[#d9383a]">${p.bidClseDt || '-'}</td></tr>
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">SW사업대상여부</th><td class="px-3 py-2 text-[#212529]">${p.swBizObjYn === 'Y' ? '예 (SW사업)' : (p.swBizObjYn === 'N' ? '아니오' : '-')}</td></tr>
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">납품기한 / 기간</th><td class="px-3 py-2 text-[#212529]">${dlvrTxt}</td></tr>
            <tr><th class="w-32 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb]">발주기관 담당자</th><td class="px-3 py-2 text-[#212529]">${ofclTxt}</td></tr>
          </tbody>
        </table>
      </div>
    `;
  }
  const rgnInfo = formatRegionSummary(p.prtcptPsblRgns);
  const licList = Array.isArray(p.licenseLimits) ? p.licenseLimits : [];
  const licGroups = (p.licenseLimitGroups && typeof p.licenseLimitGroups === 'object') ? p.licenseLimitGroups : {};
  const grpKeys = Object.keys(licGroups).sort((a, b) => Number(a) - Number(b));

  // 업종제한 표출 구성
  let licCellHtml = '';
  if (licList.length > 0) {
    if (grpKeys.length > 1) {
      licCellHtml = grpKeys.map((gk, idx) => {
        const items = licGroups[gk] || [];
        const badges = items.map(l => {
          const perm = l.permitted ? ` <span class="text-[10px] text-[#6c757d]">(허용: ${l.permitted})</span>` : '';
          return `<span class="inline-block px-2 py-0.5 rounded text-[11px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff]">${l.rawName}${perm}</span>`;
        }).join(' <span class="text-[#868e96] font-bold text-[10px]">+</span> ');
        return `<div class="mb-1.5 last:mb-0"><span class="inline-block px-1.5 py-0.2 mr-1 rounded text-[10px] font-bold bg-[#f1f3f5] text-[#495057] border border-[#dee2e6]">조합 ${idx + 1}</span> ${badges}</div>`;
      }).join('');
      licCellHtml += `<div class="text-[10px] text-[#6c757d] mt-1">※ 복수 조합(그룹) 중 어느 하나의 조건을 충족해야 합니다. 세부 요건은 첨부 공고서를 확인하세요.</div>`;
    } else {
      licCellHtml = `<div class="flex flex-wrap gap-1">` + licList.map(l => {
        const perm = l.permitted ? ` (허용: ${l.permitted})` : '';
        return `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff]">${l.rawName}${perm}</span>`;
      }).join('') + `</div>`;
    }
    if (p.licenseSource === 'notice_doc') {
      licCellHtml += `<div class="text-[10px] text-[#1543a3] mt-1 font-medium">※ 조달청 첨부 공고문 원문(${p.noticeSourceFile || '공고문'}) 입찰참가자격 조항에서 자동 추출된 내용입니다.</div>`;
    }
  } else {
    licCellHtml = `<span class="font-bold text-[#212529]">공고서참조</span> <span class="text-[11px] text-[#6c757d] ml-1">(조달청 전산 업종코드 미등록 — 상단 공고문 PDF/HWPX 제4조 확인)</span>`;
  }

  const rgnLimitText = rgnInfo.restricted
    ? `<span class="font-bold text-[#c92a2a]">투찰제한</span>`
    : (p.qualificationFetched ? `<span class="font-bold text-[#2b8a3e]">제한없음 (전국)</span>` : `<span class="text-[#868e96]">조회중</span>`);

  const rgnDetailHtml = rgnInfo.restricted
    ? `<div class="font-bold text-[#071952]">[${rgnInfo.full}]</div>
       <div class="text-[11px] text-[#495057] mt-0.5">· 본 공고에 단독으로 입찰 참여하는 경우, <span class="text-[#c92a2a] font-semibold">입찰 참여자</span>의 주된 영업소재지(<span class="text-[#c92a2a] font-semibold">법인인 경우 본사 소재지</span>)가 참가가능지역에 있어야 합니다.</div>`
    : `<span class="text-[#495057]">전국 (지역제한 없음)</span>`;

  const arsltText = p.arsltCmptYn === 'Y'
    ? `<span class="font-bold text-[#e67700]">예 (실적제한 있음 — 공고서참조)</span>`
    : (p.arsltCmptYn === 'N' ? '아니오' : '공고서참조');

  const corpRgnText = p.cmmnSpldmdCorpRgnLmtYn === 'Y'
    ? '<span class="font-bold text-[#c92a2a]">적용</span>'
    : (p.cmmnSpldmdCorpRgnLmtYn === 'N' ? '미적용' : '-');

  const ev = p.companyEligibility || null;
  const docDps = (ev && Array.isArray(ev.docDirectProducts) && ev.docDirectProducts.length > 0) ? ev.docDirectProducts : [];
  let prdctText = '';
  if (docDps.length > 0) {
    prdctText = `<div class="flex flex-wrap gap-1">` + docDps.map(d => {
      if (d.held) {
        return `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#e6f6f1] text-[#00835f] border border-[#96e3cb]">[${d.code}] ${d.name} (자사 보유 ✓)</span>`;
      }
      return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-[#fff9db] text-[#d97706] border border-[#ffe066]">[${d.code}] ${d.name} (자사 미보유)</span>`;
    }).join('') + `</div><div class="text-[10px] text-[#6c757d] mt-1">※ 공고문 원문(${p.noticeSourceFile || '공고문'})에서 추출된 직접생산확인 세부품명입니다.</div>`;
  } else {
    prdctText = p.prdctClsfcLmtYn === 'Y'
      ? '<span class="font-bold text-[#087f5b]">제한 있음 (직접생산확인 등 공고서참조)</span>'
      : (p.prdctClsfcLmtYn === 'N' ? '제한없음' : '공고서참조');
  }

  const jointText = p.cmmnSpldmdMethdNm || '공고서참조';

  let eligBannerHtml = '';
  if (ev) {
    const bannerStyle = ev.status === 'eligible'
      ? 'bg-[#e6f6f1] border-[#96e3cb] text-[#0b5d47]'
      : (ev.status === 'partial_joint'
        ? 'bg-[#fff9db] border-[#ffe066] text-[#92400e]'
        : (ev.status === 'ineligible'
          ? 'bg-[#fff0f0] border-[#ffc9c9] text-[#a61e1e]'
          : 'bg-[#f8f9fa] border-[#ced4da] text-[#343a40]'));
    const matchedHtml = (ev.matchedCodes && ev.matchedCodes.length > 0)
      ? `<div class="mt-1.5 flex flex-wrap gap-1 items-center"><span class="font-bold text-[11px]">자사 보유 충족:</span> ` +
      ev.matchedCodes.map(m => `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-white border border-[#96e3cb] text-[#00835f]">[${m.code}] ${m.name}${m.isSubstitute ? ' (' + m.viaCode + ' 허용대체)' : ''} ✓</span>`).join('') + '</div>'
      : '';
    const missingHtml = (ev.missingCodes && ev.missingCodes.length > 0)
      ? `<div class="mt-1 flex flex-wrap gap-1 items-center"><span class="font-bold text-[11px]">자사 미보유 업종:</span> ` +
      ev.missingCodes.map(m => `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-white border border-[#ffc9c9] text-[#c92a2a]">[${m.code}] ${m.name} ✕</span>`).join('') + '</div>'
      : '';
    const dpHint = ev.needsDirectProdCheck
      ? '<div class="mt-1 text-[11px] text-[#087f5b]">· 세부품명(직생) 제한 공고입니다. 당사 보유 직생(8115169901 공간정보DB구축, 8111159901 정보시스템개발, 8111159801 패키지SW개발및도입)과 첨부 공고문 대조를 권장합니다.</div>'
      : '';
    const sizeLimit = ev.docEnterpriseSizeLimit || p.docEnterpriseSizeLimit || null;
    const sizeHint = sizeLimit
      ? (sizeLimit.type === 'sme'
        ? '<div class="mt-1 text-[11px] text-[#00835f]">· 중소기업 확인서 요건 공고입니다. (자사 중소기업·중기업 확인서 보유 충족)</div>'
        : '<div class="mt-1 text-[11px] text-[#c92a2a]">· 공고문 원문상 <strong>소기업·소상공인 한정</strong> 입찰입니다. 자사는 <strong>중기업</strong>에 해당하므로 참여 불가합니다.</div>')
      : '';

    eligBannerHtml = `
      <div class="w-full mb-2.5 p-3 rounded border ${bannerStyle} text-xs">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-1.5">
            <span class="font-bold">자사 업등록 코드 대조 판정:</span>
            ${getEligibilityBadgeHtml(ev)}
          </div>
          <span class="text-[10px] opacity-80">경기도 고양시 본사 · 중기업(중소기업) · 업등록 14종 기준</span>
        </div>
        <div class="mt-1 text-[11px] font-medium">${ev.reason}</div>
        ${matchedHtml}
        ${missingHtml}
        ${dpHint}
        ${sizeHint}
      </div>
    `;
  }

  return `${eligBannerHtml}
    <div class="w-full border-t-2 border-t-[#1543a3] border border-[#dee2e6] rounded-b overflow-hidden text-xs bg-white">
      <table class="w-full border-collapse">
        <tbody class="divide-y divide-[#e5e8eb]">
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">지역제한여부</th>
            <td class="px-3 py-2 text-[#212529]">${rgnLimitText}</td>
          </tr>
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">참가가능지역</th>
            <td class="px-3 py-2 text-[#212529]">${rgnDetailHtml}</td>
          </tr>
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">업종제한여부</th>
            <td class="px-3 py-2 text-[#212529]">${licCellHtml}</td>
          </tr>
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">실적제한여부</th>
            <td class="px-3 py-2 text-[#212529]">${arsltText}</td>
          </tr>
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">공동수급방식</th>
            <td class="px-3 py-2 text-[#212529]">${jointText}</td>
          </tr>
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">공동수급체구성원<br/>지역제한적용여부</th>
            <td class="px-3 py-2 text-[#212529]">${corpRgnText}</td>
          </tr>
          <tr>
            <th class="w-28 sm:w-40 bg-[#f8f9fa] text-left px-3 py-2 font-bold text-[#343a40] border-r border-[#e5e8eb] align-top">세부품명(직생) 제한</th>
            <td class="px-3 py-2 text-[#212529]">${prdctText}</td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}

// Chart.js 인스턴스 보관
const chartInstances = {};

// 금액 포맷터 (모바일 줄바꿈 방지: non-breaking space & 만원 단일 토큰화)
function formatMoney(amount) {
  if (!amount || isNaN(amount)) return '0원';
  const val = Number(amount);
  if (val >= 100000000) {
    const eok = Math.floor(val / 100000000);
    const man = Math.round((val % 100000000) / 10000);
    return man > 0 ? `${eok}억\u00A0${man.toLocaleString()}만원` : `${eok}억원`;
  } else if (val >= 10000) {
    const man = Math.round(val / 10000).toLocaleString();
    return `${man}만원`;
  }
  return `${val.toLocaleString()}원`;
}

function formatRawWon(amount) {
  if (!amount || isNaN(amount)) return '0 원';
  return `${Number(amount).toLocaleString()} 원`;
}

// 예산 구간 태그 뱃지 계산
function getBudgetTier(budget) {
  const b = Number(budget) || 0;
  if (b < 50000000) return { label: '5천만 미만', color: 'bg-emerald-100 text-emerald-800 border-emerald-300' };
  if (b < 100000000) return { label: '5천만~1억', color: 'bg-teal-100 text-teal-800 border-teal-300' };
  if (b < 300000000) return { label: '1억~3억', color: 'bg-blue-100 text-blue-800 border-blue-300' };
  if (b < 500000000) return { label: '3억~5억', color: 'bg-amber-100 text-amber-800 border-amber-300' };
  return { label: '5억 이상', color: 'bg-purple-100 text-purple-800 border-purple-300' };
}

const CATEGORY_COLORS = {
  '시스템/SW구축': { bg: 'bg-blue-100', text: 'text-blue-700', hex: '#3b82f6' },
  'DB/데이터구축': { bg: 'bg-emerald-100', text: 'text-emerald-700', hex: '#10b981' },
  '디지털트윈/융합': { bg: 'bg-purple-100', text: 'text-purple-700', hex: '#8b5cf6' },
  '유지보수/운영': { bg: 'bg-amber-100', text: 'text-amber-700', hex: '#f59e0b' },
  '기획/연구/ISP': { bg: 'bg-slate-100', text: 'text-slate-700', hex: '#64748b' },
  '기타': { bg: 'bg-gray-100', text: 'text-gray-700', hex: '#9ca3af' }
};

// 1. 초기 데이터 로드
async function initApp() {
  try {
    const infoRes = await fetch('/api/info', { cache: 'no-store' });
    if (infoRes.ok) serverInfo = await infoRes.json();

    const projRes = await fetch('/api/projects?limit=1000', { cache: 'no-store' });
    if (projRes.ok) {
      const pData = await projRes.json();
      allProjects = pData.data || [];
    }

    // 3개년 계속사업 데이터 병렬 로드
    fetch('/api/recurring', { cache: 'no-store' }).then(r => r.json()).then(rData => {
      if (rData.success) {
        recurringData = rData;
        recurringFilteredFamilies = rData.data || [];
      }
    }).catch(err => console.error('계속사업 데이터 사전 로드 오류:', err));

    const badge = document.getElementById('badge-total-count');
    if (badge) {
      badge.innerText = `전체 ${allProjects.length}건`;
    }

    const pastCountBadge = document.getElementById('badge-past-count');
    if (pastCountBadge) {
      pastCountBadge.innerText = allProjects.length;
    }
    const yearAllBadge = document.getElementById('badge-year-all-count');
    if (yearAllBadge) yearAllBadge.innerText = allProjects.length;
    const year26Badge = document.getElementById('badge-year-2026-count');
    if (year26Badge) year26Badge.innerText = allProjects.filter(p => p.year === 2026).length;
    const year25Badge = document.getElementById('badge-year-2025-count');
    if (year25Badge) year25Badge.innerText = allProjects.filter(p => p.year === 2025).length;
    const year24Badge = document.getElementById('badge-year-2024-count');
    if (year24Badge) year24Badge.innerText = allProjects.filter(p => p.year === 2024).length;

    await fetchLiveBids();
    renderProjectsList();
    setViewMode(viewMode, false);

  } catch (err) {
    console.error('초기화 실패:', err);
  }
}

// 2. 탭 전환 (탭 노출 후 차트 리렌더링 보장)
function switchTab(tabId) {
  currentTab = tabId;

  document.querySelectorAll('.tab-content').forEach(el => {
    el.classList.add('hidden');
    el.classList.remove('active');
  });
  const activeContent = document.getElementById(`tab-${tabId}`);
  if (activeContent) {
    activeContent.classList.remove('hidden');
    activeContent.classList.add('active');
  }

  document.querySelectorAll('.nav-tab').forEach(btn => {
    btn.classList.remove('active', 'font-semibold');
    btn.classList.add('font-medium');
  });
  const desktopBtn = document.getElementById(`desktop-tab-${tabId}`);
  if (desktopBtn) {
    desktopBtn.classList.add('active', 'font-semibold');
    desktopBtn.classList.remove('font-medium');
  }

  document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
    btn.classList.remove('active', 'text-[#1543a3]');
    btn.classList.add('text-[#6c757d]');
    const span = btn.querySelector('span');
    if (span) {
      span.classList.remove('font-bold');
      span.classList.add('font-medium');
    }
  });
  const mobileBtn = document.getElementById(`mobile-tab-${tabId}`);
  if (mobileBtn) {
    mobileBtn.classList.add('active', 'text-[#1543a3]');
    mobileBtn.classList.remove('text-[#6c757d]');
    const span = mobileBtn.querySelector('span');
    if (span) {
      span.classList.add('font-bold');
      span.classList.remove('font-medium');
    }
  }

  // 탭 전환 시 화면 크기가 잡힌 후 차트를 확실하게 새로 그리기
  setTimeout(() => {
    if (tabId === 'recurring') {
      renderRecurringPage();
    }
  }, 60);

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// 5. 사업 목록 렌더링 & 필터링
function getFilteredProjects() {
  let list = [];

  if (projectViewSource === 'live' || projectViewSource === 'closed') {
    const basePool = projectViewSource === 'closed'
      ? liveBidsData.filter(b => isBidClosed(b))
      : liveBidsData.filter(b => !isBidClosed(b));
    list = basePool.map(b => normalizeBid({ ...b, isLiveNotice: true }));
    if (currentLiveKeywordFilter && currentLiveKeywordFilter !== 'all') {
      const kwLower = currentLiveKeywordFilter.toLowerCase();
      list = list.filter(b => {
        if (Array.isArray(b.searchKeywords) && b.searchKeywords.some(k => k.toLowerCase() === kwLower)) return true;
        return isValidKeywordMatchUI(b.bidNtceNm || '', currentLiveKeywordFilter);
      });
    }
    if (currentLiveEligibilityFilter && currentLiveEligibilityFilter !== 'all') {
      if (currentLiveEligibilityFilter === 'eligible') {
        list = list.filter(b => b.companyEligibility?.status === 'eligible');
      } else if (currentLiveEligibilityFilter === 'eligible_nationwide') {
        list = list.filter(b => b.companyEligibility?.status === 'eligible' && b.companyEligibility.regionStatus === 'ok_nationwide');
      } else if (currentLiveEligibilityFilter === 'eligible_gyeonggi') {
        list = list.filter(b => b.companyEligibility?.status === 'eligible' && (b.companyEligibility.regionStatus === 'ok_sido' || b.companyEligibility.regionStatus === 'ok_sigungu'));
      } else if (currentLiveEligibilityFilter === 'partial_joint') {
        list = list.filter(b => b.companyEligibility?.status === 'partial_joint');
      } else if (currentLiveEligibilityFilter === 'check_doc') {
        list = list.filter(b => b.companyEligibility?.status === 'check_doc');
      } else if (currentLiveEligibilityFilter === 'ineligible') {
        list = list.filter(b => b.companyEligibility?.status === 'ineligible');
      }
    }
    if (currentLiveRegionFilter && currentLiveRegionFilter !== 'all') {
      if (currentLiveRegionFilter === 'nationwide') {
        list = list.filter(b => !Array.isArray(b.prtcptPsblRgns) || b.prtcptPsblRgns.length === 0);
      } else if (currentLiveRegionFilter === 'restricted') {
        list = list.filter(b => Array.isArray(b.prtcptPsblRgns) && b.prtcptPsblRgns.length > 0);
      } else if (currentLiveRegionFilter.startsWith('sido:')) {
        const targetSido = currentLiveRegionFilter.slice(5);
        list = list.filter(b => Array.isArray(b.prtcptPsblRgns) && b.prtcptPsblRgns.some(r => extractSidoName(r) === targetSido));
      }
    }
    if (currentLiveQuickFilter === 'dday3') {
      list = list.filter(b => typeof b.dday === 'number' && b.dday >= 0 && b.dday <= 3);
    } else if (currentLiveQuickFilter === 'small') {
      list = list.filter(b => (b.assignBdgtAmt || 0) < 50000000);
    } else if (currentLiveQuickFilter === 'single_corp') {
      list = list.filter(b => (b.assignBdgtAmt || 0) >= 100000000 && (b.assignBdgtAmt || 0) <= 300000000);
    } else if (currentLiveQuickFilter === 'matched') {
      list = list.filter(b => b.crossMatch && b.crossMatch.matched);
    }
  } else if (projectViewSource === 'past') {
    list = allProjects.map(p => normalizeBid({ ...p, isLiveNotice: false }));
  } else {
    // all
    list = [
      ...liveBidsData.map(b => normalizeBid({ ...b, isLiveNotice: true })),
      ...allProjects.map(p => normalizeBid({ ...p, isLiveNotice: false }))
    ];
  }

  const bRange = currentFilters.budgetRange;
  const getAmt = (p) => Number(p.assignBdgtAmt || p.presmptPrce || 0);
  if (bRange === '5천만 미만') list = list.filter(p => getAmt(p) < 50000000);
  else if (bRange === '5천만 ~ 1억') list = list.filter(p => getAmt(p) >= 50000000 && getAmt(p) < 100000000);
  else if (bRange === '1억 ~ 3억') list = list.filter(p => getAmt(p) >= 100000000 && getAmt(p) < 300000000);
  else if (bRange === '3억 ~ 5억') list = list.filter(p => getAmt(p) >= 300000000 && getAmt(p) < 500000000);
  else if (bRange === '5억 이상') list = list.filter(p => getAmt(p) >= 500000000);

  if (currentFilters.q) {
    const q = currentFilters.q.toLowerCase().trim();
    const qNoSpace = q.replace(/\s+/g, '');
    const cleanQ = q.replace(/주식회사|\(주\)|\s+/g, '');
    const matchStr = (val) => {
      if (!val) return false;
      const str = String(val).toLowerCase();
      if (str.includes(q)) return true;
      if (qNoSpace.length >= 2 && str.replace(/\s+/g, '').includes(qNoSpace)) return true;
      return false;
    };
    list = list.filter(p => {
      if (matchStr(p.bidNtceNm)) return true;
      if (matchStr(p.dminsttNm)) return true;
      if (matchStr(p.ntceInsttNm)) return true;
      if (matchStr(p.bidNtceNo)) return true;
      if (matchStr(p.awardMethod)) return true;
      if (matchStr(p.cntrctCnclsMthdNm)) return true;
      if (p.succBidCorp) {
        const corp = p.succBidCorp.toLowerCase();
        if (corp.includes(q)) return true;
        if (cleanQ.length >= 2 && corp.replace(/주식회사|\(주\)|\s+/g, '').includes(cleanQ)) return true;
      }
      if (matchStr(p.bidStatusLabel)) return true;
      if (p.crossMatch) {
        if (matchStr(p.crossMatch.matchedCorp)) return true;
        if (Array.isArray(p.crossMatch.history) && p.crossMatch.history.some(h => matchStr(h.corp) || matchStr(h.text))) return true;
      }
      if (Array.isArray(p.keyThemes) && p.keyThemes.some(th => matchStr(th))) return true;
      if (Array.isArray(p.prtcptPsblRgns) && p.prtcptPsblRgns.some(r => matchStr(r))) return true;
      if (Array.isArray(p.licenseLimits) && p.licenseLimits.some(l => matchStr(l.rawName))) return true;
      if (Array.isArray(p.docDirectProducts) && p.docDirectProducts.some(d => matchStr(d.code) || matchStr(d.name))) return true;
      return false;
    });
  }

  if (currentFilters.category !== '전체') {
    list = list.filter(p => p.category === currentFilters.category);
  }

  if (currentFilters.year && currentFilters.year !== 'all' && currentFilters.year !== '전체') {
    const yr = Number(currentFilters.year);
    list = list.filter(p => p.isLiveNotice || p.year === yr);
  }


  if (currentFilters.stage && currentFilters.stage !== '전체') {
    list = list.filter(p => (p.stageType || '본공고') === currentFilters.stage);
  }

  if (currentFilters.contractMethod && currentFilters.contractMethod !== '전체') {
    list = list.filter(p => {
      const mthd = (p.cntrctCnclsMthdNm || p.noticeType || '').toLowerCase();
      if (currentFilters.contractMethod === '제한경쟁') return mthd.includes('제한');
      if (currentFilters.contractMethod === '수의계약') return mthd.includes('수의');
      if (currentFilters.contractMethod === '일반/협상') return mthd.includes('일반') || mthd.includes('협상');
      return true;
    });
  }

  if (currentFilters.bookmarkOnly) {
    list = list.filter(p => bookmarks.has(p.bidNtceNo));
  }

  const sort = currentFilters.sort;
  if (sort === 'budget_desc') list.sort((a, b) => (b.assignBdgtAmt || 0) - (a.assignBdgtAmt || 0));
  else if (sort === 'budget_asc') list.sort((a, b) => (a.assignBdgtAmt || 0) - (b.assignBdgtAmt || 0));
  else if (sort === 'date_asc') list.sort((a, b) => new Date(a.bidNtceDt) - new Date(b.bidNtceDt));
  else if (sort === 'dday_asc') {
    list.sort((a, b) => {
      const dayA = typeof a.dday === 'number' && a.dday >= 0 ? a.dday : (a.isLiveNotice ? 99 : 999);
      const dayB = typeof b.dday === 'number' && b.dday >= 0 ? b.dday : (b.isLiveNotice ? 99 : 999);
      return dayA - dayB;
    });
  } else {
    list.sort((a, b) => new Date(b.bidNtceDt) - new Date(a.bidNtceDt));
  }

  return list;
}

function renderProjectsList() {
  const filtered = getFilteredProjects();
  const totalFilteredCount = filtered.length;
  const totalFilteredBudget = filtered.reduce((acc, cur) => acc + (Number(cur.assignBdgtAmt) || 0), 0);

  document.getElementById('search-filtered-count').innerText = totalFilteredCount.toLocaleString();
  document.getElementById('search-filtered-budget').innerText = formatMoney(totalFilteredBudget);
  updateActiveFiltersSummary(totalFilteredCount);

  const emptyState = document.getElementById('empty-state');
  const tableContainer = document.getElementById('table-view-container');
  const cardContainer = document.getElementById('card-view-container');
  const paginationControls = document.getElementById('pagination-controls');

  if (totalFilteredCount === 0) {
    emptyState.classList.remove('hidden');
    tableContainer.classList.add('hidden');
    cardContainer.classList.add('hidden');
    paginationControls.classList.add('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  if (viewMode === 'card') {
    tableContainer.classList.add('hidden');
    cardContainer.classList.remove('hidden');
  } else {
    cardContainer.classList.add('hidden');
    tableContainer.classList.remove('hidden');
  }
  paginationControls.classList.remove('hidden');

  const totalPages = Math.ceil(totalFilteredCount / pagination.limit) || 1;
  if (pagination.page > totalPages) pagination.page = totalPages;
  const startIdx = (pagination.page - 1) * pagination.limit;
  const pageItems = filtered.slice(startIdx, startIdx + pagination.limit);

  document.getElementById('page-indicator').innerText = `${pagination.page} / ${totalPages} 페이지 (총 ${totalFilteredCount}건)`;
  document.getElementById('btn-prev-page').disabled = pagination.page <= 1;
  document.getElementById('btn-next-page').disabled = pagination.page >= totalPages;

  const tbody = document.getElementById('projects-table-body');
  tbody.innerHTML = pageItems.map(p => {
    const isBookmarked = bookmarks.has(p.bidNtceNo);
    const tier = getBudgetTier(p.assignBdgtAmt);
    const color = CATEGORY_COLORS[p.category] || CATEGORY_COLORS['기타'];

    const closedFlag = p.isLiveNotice && isBidClosed(p);
    let statusBadge = '';
    if (p.isLiveNotice) {
      if (closedFlag) {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-slate-200 text-slate-700 border border-slate-300">${p.ddayText || (p.stageType === '사전규격' ? '의견마감' : '마감')}</span>`;
      } else if (typeof p.dday === 'number' && p.dday <= 1 && p.dday >= 0) {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-rose-100 text-rose-800 border border-rose-300 animate-pulse">${p.ddayText}</span>`;
      } else if (typeof p.dday === 'number' && p.dday <= 3 && p.dday >= 0) {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-rose-50 text-rose-700 border border-rose-200">${p.ddayText}</span>`;
      } else {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-cyan-100 text-cyan-800 border border-cyan-300">${p.ddayText}</span>`;
      }
    } else {
      statusBadge = p.isSuccessBidded
        ? `<span class="px-2 py-0.5 text-[10px] font-medium bg-emerald-100 text-emerald-700 rounded-full">낙찰완료</span>`
        : `<span class="px-2 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 rounded-full">개찰완료</span>`;
    }

    // 공고 단계 배지 (본공고 vs 사전규격)
    const amendedBadge = (p.stageType !== '사전규격' && p.ntceKindNm && p.ntceKindNm.includes('변경'))
      ? `<span class="px-1 py-0.5 rounded font-bold text-[9px] bg-[#fff9db] text-[#d97706] border border-[#ffe066] whitespace-nowrap" title="${p.chgNtceRsn || '변경공고 (최신 차수)'}">변경</span>`
      : '';
    const stageBadge = (p.stageType === '사전규격')
      ? `<span class="px-1.5 py-0.5 rounded font-bold text-[9px] bg-[#fff4e6] text-[#d9480f] border border-[#ffd8a8] whitespace-nowrap">사전규격</span>`
      : (p.stageType === '재공고'
        ? `<span class="px-1.5 py-0.5 rounded font-bold text-[9px] bg-[#f3f0ff] text-[#6741d9] border border-[#d0bfff] whitespace-nowrap">재공고</span>${amendedBadge}`
        : `<span class="px-1.5 py-0.5 rounded font-bold text-[9px] bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap">본공고</span>${amendedBadge}`);

    const livePill = p.isLiveNotice
      ? ((p.isPreSpec || p.stageType === '사전규격')
        ? ''
        : (closedFlag
          ? `<span class="px-1.5 py-0.5 rounded bg-slate-500 text-white font-bold text-[9px] whitespace-nowrap">마감</span>`
          : `<span class="px-1.5 py-0.5 rounded bg-cyan-600 text-white font-bold text-[9px] whitespace-nowrap">접수중</span>`))
      : `<span class="px-1.5 py-0.5 rounded bg-slate-600 text-white font-bold text-[9px] whitespace-nowrap">${p.year ? p.year + '년' : '실적'}</span>`;

    const matchPill = p.crossMatch && p.crossMatch.matched
      ? `<span class="ml-1 px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-800 font-bold text-[9px]" title="전년도 수주사: ${p.crossMatch.incumbentCompany}">전년: ${p.crossMatch.incumbentCompany ? p.crossMatch.incumbentCompany.slice(0, 6) : '전년매칭'}</span>`
      : '';
    const winnerBadge = p.succBidCorp
      ? `<span class="ml-1.5 px-1.5 py-0.2 rounded text-[10px] font-semibold bg-[#e6f6f1] text-[#00835f] border border-[#b2e7d7]">수주: ${p.succBidCorp}</span>`
      : '';

    // 입찰자격 요약 박스 (실시간: 조달청 공식 OpenAPI 원천 데이터 / 과거 실적: 공고서참조)
    const restrictedBox = renderLiveQualificationBox(p, false);

    return `
 <tr class="hover:bg-[#f4f8fe] transition-colors cursor-pointer" onclick="openDetailModalById('${p.bidNtceNo}')">
 <td class="py-3 px-4 text-center" onclick="event.stopPropagation()">
 <button onclick="toggleBookmark('${p.bidNtceNo}', event)" class="text-slate-300 hover:text-amber-500 transition-colors">
 <svg class="w-4 h-4 ${isBookmarked ? 'fill-amber-400 text-amber-400' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>
 </button>
 </td>
 <td class="py-3 px-4 whitespace-nowrap">
 <div class="flex items-center space-x-1 mb-1">
 ${stageBadge}
 ${livePill}
 </div>
 <div class="font-mono text-xs text-slate-600 font-bold">${p.bidNtceNo}</div>
 <span class="text-[11px] text-slate-400">${p.bidNtceDt ? p.bidNtceDt.substring(0, 10) : ''}</span>
 </td>
 <td class="py-3 px-4">
 <div class="flex items-center space-x-1.5 mb-1 flex-wrap gap-y-1">
 <span class="px-1.5 py-0.2 text-[10px] font-bold rounded border ${tier.color}">${tier.label}</span>
 <span class="font-bold text-slate-800 hover:text-amber-600 transition-colors line-clamp-1">${p.bidNtceNm}</span>
 ${matchPill} ${winnerBadge}
 </div>
 ${restrictedBox}
 <div class="flex items-center space-x-1.5">
 ${(p.keyThemes || []).slice(0, 3).map(th => `<span class="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.2 rounded">${th}</span>`).join('')}
 ${p.bidClseDt ? `<span class="text-[10px] text-rose-500 font-medium">${p.stageType === '사전규격' ? '의견마감' : '마감'}: ${p.bidClseDt.substring(5, 16)}</span>` : ''}
 </div>
 </td>
 <td class="py-3 px-4 whitespace-nowrap">
 <span class="text-slate-800 font-bold block">${p.dminsttNm || p.ntceInsttNm}</span>
 <span class="text-[11px] text-slate-400">${p.orgType}</span>
 </td>
 <td class="py-3 px-4 whitespace-nowrap">
 <span class="text-xs text-slate-800 font-bold block">${p.cntrctCnclsMthdNm || p.noticeType}</span>
 <span class="text-[10px] text-[#1543a3] font-semibold block truncate max-w-[140px]" title="낙찰방법: ${p.awardMethod || '-'}">${formatAwardMethodShort(p.awardMethod, p.stageType === '사전규격')}</span>
 <span class="inline-block mt-0.5 px-1.5 py-0.2 text-[10px] font-semibold rounded ${color.bg} ${color.text}">${p.category}</span>
 </td>
 <td class="py-3 px-4 text-right whitespace-nowrap">
 <span class="font-bold text-[#1543a3] text-sm">${formatMoney(p.assignBdgtAmt)}</span>
 </td>
 <td class="py-3 px-4 text-center whitespace-nowrap">
 ${statusBadge}
 </td>
 </tr>
 `;
  }).join('');

  cardContainer.innerHTML = pageItems.map(p => {
    const isBookmarked = bookmarks.has(p.bidNtceNo);
    const tier = getBudgetTier(p.assignBdgtAmt);
    const color = CATEGORY_COLORS[p.category] || CATEGORY_COLORS['기타'];

    const closedFlag = p.isLiveNotice && isBidClosed(p);
    let statusBadge = '';
    if (p.isLiveNotice) {
      if (closedFlag) {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-slate-200 text-slate-700 border border-slate-300">${p.ddayText || (p.stageType === '사전규격' ? '의견마감' : '마감')}</span>`;
      } else if (typeof p.dday === 'number' && p.dday <= 1 && p.dday >= 0) {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-rose-100 text-rose-800 border border-rose-300 animate-pulse">${p.ddayText}</span>`;
      } else if (typeof p.dday === 'number' && p.dday <= 3 && p.dday >= 0) {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-rose-50 text-rose-700 border border-rose-200">${p.ddayText}</span>`;
      } else {
        statusBadge = `<span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-cyan-100 text-cyan-800 border border-cyan-300">${p.ddayText}</span>`;
      }
    } else {
      statusBadge = p.isSuccessBidded
        ? `<span class="px-2 py-0.5 text-xs font-semibold bg-emerald-100 text-emerald-700 rounded-full">낙찰완료</span>`
        : `<span class="px-2 py-0.5 text-xs font-semibold bg-slate-100 text-slate-600 rounded-full">개찰완료</span>`;
    }

    const amendedBadge = (p.stageType !== '사전규격' && p.ntceKindNm && p.ntceKindNm.includes('변경'))
      ? `<span class="px-1 py-0.5 rounded font-bold text-[9px] bg-[#fff9db] text-[#d97706] border border-[#ffe066] whitespace-nowrap" title="${p.chgNtceRsn || '변경공고 (최신 차수)'}">변경</span>`
      : '';
    const stageBadge = (p.stageType === '사전규격')
      ? `<span class="px-1.5 py-0.5 rounded font-bold text-[9px] bg-[#fff4e6] text-[#d9480f] border border-[#ffd8a8] whitespace-nowrap">사전규격</span>`
      : (p.stageType === '재공고'
        ? `<span class="px-1.5 py-0.5 rounded font-bold text-[9px] bg-[#f3f0ff] text-[#6741d9] border border-[#d0bfff] whitespace-nowrap">재공고</span>${amendedBadge}`
        : `<span class="px-1.5 py-0.5 rounded font-bold text-[9px] bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap">본공고</span>${amendedBadge}`);

    const livePill = p.isLiveNotice
      ? ((p.isPreSpec || p.stageType === '사전규격')
        ? ''
        : (closedFlag
          ? `<span class="px-1.5 py-0.5 rounded bg-slate-500 text-white font-bold text-[10px] whitespace-nowrap">마감</span>`
          : `<span class="px-1.5 py-0.5 rounded bg-cyan-600 text-white font-bold text-[10px] whitespace-nowrap">접수중</span>`))
      : `<span class="px-1.5 py-0.5 rounded bg-slate-600 text-white font-bold text-[10px] whitespace-nowrap">${p.year ? p.year + '년 실적' : '과거 실적'}</span>`;

    const matchBox = (p.isLiveNotice && p.crossMatch && p.crossMatch.matched)
      ? `<div class="mt-2 p-2 bg-indigo-50 border border-indigo-200/80 rounded-xl text-[11px] text-indigo-900 leading-snug">
        <span class="font-bold">전년도 수주:</span> ${p.crossMatch.incumbentCompany} 
        ${p.crossMatch.recommendedBid ? `<span class="text-emerald-700 font-bold ml-1">(실측 추천 ${formatMoney(p.crossMatch.recommendedBid)})</span>` : ''}
      </div>`
      : (p.isLiveNotice && p.crossMatch && !p.crossMatch.matched)
        ? `<div class="mt-2 p-2 bg-blue-50/70 border border-blue-200/60 rounded-xl text-[11px] text-blue-900 leading-snug">
        <span class="font-bold">신규 진입 기회:</span> 기존 고착 사업자 없음 (과거 이력 무)
      </div>`
        : '';

    // 모바일 입찰자격 요약 박스 (실시간: 조달청 공식 OpenAPI 원천 데이터 / 과거 실적: 공고서참조)
    const restrictedCardBox = renderLiveQualificationBox(p, true);

    return `
 <div onclick="openDetailModalById('${p.bidNtceNo}')" class="gov-card p-4 transition-all cursor-pointer flex flex-col justify-between ${p.isLiveNotice ? 'border-t-2 border-t-[#1543a3]' : ''}">
 <div>
 <div class="flex items-center justify-between mb-2">
 <div class="flex items-center space-x-1.5 flex-wrap gap-1">
 ${stageBadge}
 ${livePill}
 <span class="px-2 py-0.5 text-[10px] font-bold rounded-md border ${tier.color}">${tier.label}</span>
 <span class="px-1.5 py-0.5 text-[10px] font-semibold rounded ${color.bg} ${color.text}">${p.category}</span>
 </div>
 <button onclick="toggleBookmark('${p.bidNtceNo}', event)" class="p-1 text-slate-300 hover:text-amber-500">
 <svg class="w-5 h-5 ${isBookmarked ? 'fill-amber-400 text-amber-400' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>
 </button>
 </div>

 <h4 class="font-bold text-slate-900 text-sm mb-1.5 leading-snug line-clamp-2 hover:text-amber-600 transition-colors">
 ${p.bidNtceNm}
 </h4>

 <div class="text-xs text-slate-500 mb-2 flex items-center space-x-1.5 flex-wrap">
 <span class="font-bold text-slate-700">${p.dminsttNm || p.ntceInsttNm}</span>
 <span class="text-slate-300">·</span>
 <span class="text-slate-600 font-semibold">${p.cntrctCnclsMthdNm || p.noticeType}</span>
 <span class="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff]" title="낙찰방법: ${p.awardMethod || '-'}">${formatAwardMethodShort(p.awardMethod, p.stageType === '사전규격')}</span>
 ${p.bidClseDt ? `<span class="text-rose-500 text-[11px] font-semibold">${p.stageType === '사전규격' ? '의견마감' : '마감'}: ${p.bidClseDt.substring(5, 16)}</span>` : ''}
 </div>

 ${restrictedCardBox}
 ${matchBox}
 </div>

 <div class="pt-2 border-t border-slate-100 flex items-center justify-between mt-2">
 <span class="text-xs text-slate-400">배정예산</span>
 <span class="text-sm font-bold text-[#1543a3]">${formatMoney(p.assignBdgtAmt)}</span>
 </div>
 </div>
 `;
  }).join('');
}

function filterProjectYear(year) {
  currentFilters.year = year;
  document.querySelectorAll('.filter-year-chip').forEach(btn => {
    const isTarget = btn.getAttribute('data-year') === year;
    btn.classList.toggle('active', isTarget);
    if (isTarget) {
      btn.classList.add('border-indigo-300', 'text-indigo-900', 'bg-indigo-100', 'font-bold');
      btn.classList.remove('border-slate-200', 'text-slate-700');
    } else {
      btn.classList.remove('border-indigo-300', 'text-indigo-900', 'bg-indigo-100', 'font-bold');
      btn.classList.add('border-slate-200', 'text-slate-700');
    }
  });
  pagination.page = 1;
  renderProjectsList();
}

function filterBudgetRange(bRange) {
  currentFilters.budgetRange = bRange;
  document.querySelectorAll('.filter-budget-chip').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-budget') === bRange);
    if (btn.getAttribute('data-budget') === bRange) {
      btn.classList.add('bg-amber-200/80', 'text-amber-900', 'font-bold');
    } else {
      btn.classList.remove('bg-amber-200/80', 'text-amber-900', 'font-bold');
    }
  });
  pagination.page = 1;
  renderProjectsList();
}

function filterStage(stage) {
  currentFilters.stage = stage;
  document.querySelectorAll('.filter-stage-chip').forEach(btn => {
    const isTarget = btn.getAttribute('data-stage') === stage;
    btn.classList.toggle('active', isTarget);
    btn.classList.toggle('font-semibold', isTarget);
  });
  pagination.page = 1;
  syncTopLiveToggleStyles();
  renderProjectsList();
}

function filterContractMethod(mthd) {
  currentFilters.contractMethod = mthd;
  document.querySelectorAll('.filter-contract-chip').forEach(btn => {
    const isTarget = btn.getAttribute('data-contract') === mthd;
    btn.classList.toggle('active', isTarget);
    btn.classList.toggle('font-semibold', isTarget);
  });
  pagination.page = 1;
  renderProjectsList();
}

function filterCategory(cat) {
  currentFilters.category = cat;
  document.querySelectorAll('.filter-chip').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-cat') === cat);
  });
  pagination.page = 1;
  renderProjectsList();
}

function toggleBookmarkOnly() {
  currentFilters.bookmarkOnly = !currentFilters.bookmarkOnly;
  const btn = document.getElementById('btn-filter-bookmark');
  if (btn) {
    if (currentFilters.bookmarkOnly) {
      btn.classList.add('bg-amber-500', 'text-white', 'border-amber-500');
      btn.classList.remove('bg-amber-50', 'text-amber-700');
    } else {
      btn.classList.remove('bg-amber-500', 'text-white', 'border-amber-500');
      btn.classList.add('bg-amber-50', 'text-amber-700');
    }
  }
  pagination.page = 1;
  renderProjectsList();
}

function applyFilters() {
  currentFilters.sort = document.getElementById('select-sort')?.value || 'date_desc';
  pagination.page = 1;
  renderProjectsList();
}

function setViewMode(mode, rerender = true) {
  viewMode = mode;
  const tableContainer = document.getElementById('table-view-container');
  const cardContainer = document.getElementById('card-view-container');
  const btnTable = document.getElementById('btn-view-table');
  const btnCard = document.getElementById('btn-view-card');

  if (mode === 'card') {
    tableContainer.classList.add('hidden');
    cardContainer.classList.remove('hidden');
    btnCard?.classList.add('bg-white', 'shadow-sm', 'text-slate-800');
    btnTable?.classList.remove('bg-white', 'shadow-sm', 'text-slate-800');
  } else {
    cardContainer.classList.add('hidden');
    tableContainer.classList.remove('hidden');
    btnTable?.classList.add('bg-white', 'shadow-sm', 'text-slate-800');
    btnCard?.classList.remove('bg-white', 'shadow-sm', 'text-slate-800');
  }
}

// 검색어 Debounce
const searchInput = document.getElementById('input-search');
let searchTimeout = null;
if (searchInput) {
  const triggerSearch = (val, immediate = false) => {
    document.getElementById('btn-clear-search')?.classList.toggle('hidden', val.length === 0);
    clearTimeout(searchTimeout);
    if (immediate) {
      currentFilters.q = val;
      pagination.page = 1;
      renderProjectsList();
      return;
    }
    searchTimeout = setTimeout(() => {
      currentFilters.q = val;
      pagination.page = 1;
      renderProjectsList();
    }, 200);
  };
  searchInput.addEventListener('input', (e) => triggerSearch(e.target.value, false));
  searchInput.addEventListener('compositionend', (e) => triggerSearch(e.target.value, true));
}

function clearSearch() {
  if (searchInput) searchInput.value = '';
  document.getElementById('btn-clear-search')?.classList.add('hidden');
  currentFilters.q = '';
  pagination.page = 1;
  renderProjectsList();
}

function resetAllFilters() {
  if (document.getElementById('select-sort')) {
    document.getElementById('select-sort').value = 'date_desc';
    currentFilters.sort = 'date_desc';
  }
  if (typeof resetAllAdvancedFilters === 'function') {
    resetAllAdvancedFilters();
    return;
  }
  clearSearch();
  filterCategory('전체');
  filterBudgetRange('전체');
  if (currentFilters.bookmarkOnly) toggleBookmarkOnly();
  applyFilters();
}

function changePage(delta) {
  pagination.page += delta;
  renderProjectsList();
  document.getElementById('projects-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// 북마크
function toggleBookmark(bidNtceNo, e) {
  if (e) e.stopPropagation();
  if (bookmarks.has(bidNtceNo)) bookmarks.delete(bidNtceNo);
  else bookmarks.add(bidNtceNo);

  localStorage.setItem('koneps_spatial_bookmarks', JSON.stringify(Array.from(bookmarks)));
  renderProjectsList();
  if (selectedProject && selectedProject.bidNtceNo === bidNtceNo) updateModalBookmarkBtn();
}

function toggleCurrentBookmark() {
  if (!selectedProject) return;
  toggleBookmark(selectedProject.bidNtceNo);
}

function updateModalBookmarkBtn() {
  if (!selectedProject) return;
  const isBookmarked = bookmarks.has(selectedProject.bidNtceNo);
  const textEl = document.getElementById('modal-bookmark-text');
  if (textEl) textEl.innerText = isBookmarked ? '관심 해제' : '관심 등록';
}

// 상세 모달
function openDetailModalById(bidNtceNo) {
  let p = liveBidsData.find(item => item.bidNtceNo === bidNtceNo);
  if (p) {
    openDetailModal({ ...p, isLiveNotice: true });
    return;
  }
  p = allProjects.find(item => item.bidNtceNo === bidNtceNo);
  if (p) openDetailModal({ ...p, isLiveNotice: false });
}

function openDetailModal(rawP) {
  const p = normalizeBid(rawP);
  selectedProject = p;
  const modal = document.getElementById('modal-project-detail');
  if (!modal) return;

  const tier = getBudgetTier(p.assignBdgtAmt);
  const color = CATEGORY_COLORS[p.category] || CATEGORY_COLORS['기타'];

  document.getElementById('modal-title').innerText = p.bidNtceNm;

  const stageEl = document.getElementById('modal-stage-badge');
  if (stageEl) {
    stageEl.innerText = p.stageType || '본공고';
    stageEl.className = (p.stageType === '사전규격')
      ? 'px-2 py-0.5 text-xs font-bold rounded bg-[#fff4e6] text-[#d9480f] border border-[#ffd8a8] whitespace-nowrap shrink-0'
      : (p.stageType === '재공고'
        ? 'px-2 py-0.5 text-xs font-bold rounded bg-[#f3f0ff] text-[#6741d9] border border-[#d0bfff] whitespace-nowrap shrink-0'
        : 'px-2 py-0.5 text-xs font-bold rounded bg-[#eef4ff] text-[#1543a3] border border-[#cfdfff] whitespace-nowrap shrink-0');
  }

  document.getElementById('modal-tier-badge').innerText = tier.label;
  document.getElementById('modal-tier-badge').className = `px-2 py-0.5 text-xs font-bold rounded-full ${tier.color}`;
  document.getElementById('modal-category-badge').innerText = p.category;
  document.getElementById('modal-category-badge').className = `px-2 py-0.5 text-xs font-semibold rounded-full ${color.bg} ${color.text}`;
  document.getElementById('modal-contract-badge').innerText = p.cntrctCnclsMthdNm || '일반경쟁';

  document.getElementById('modal-budget').innerText = `${formatMoney(p.assignBdgtAmt)} (${formatRawWon(p.assignBdgtAmt)})`;
  document.getElementById('modal-presmpt').innerText = formatRawWon(p.presmptPrce);
  document.getElementById('modal-dminstt').innerText = p.dminsttNm || p.ntceInsttNm;
  document.getElementById('modal-ntceinstt').innerText = p.ntceInsttNm;
  document.getElementById('modal-bidno').innerText = `${p.bidNtceNo}-${p.bidNtceOrd}`;
  document.getElementById('modal-contract').innerText = p.cntrctCnclsMthdNm || p.noticeType || '-';
  const awardEl = document.getElementById('modal-award-method');
  if (awardEl) awardEl.innerText = p.awardMethod || (p.stageType === '사전규격' ? '본공고 시 확정' : '-');
  const noticeLbl = document.getElementById('modal-noticedt-label');
  const closeLbl = document.getElementById('modal-closedt-label');
  if (noticeLbl) noticeLbl.innerText = p.stageType === '사전규격' ? '사전규격 접수일시' : '입찰공고일시';
  if (closeLbl) closeLbl.innerText = p.stageType === '사전규격' ? '의견등록마감일시' : '입찰마감일시';
  document.getElementById('modal-noticedt').innerText = p.bidNtceDt || '-';
  document.getElementById('modal-closedt').innerText = p.bidClseDt || '-';
  document.getElementById('modal-summary').innerText = p.summary || '상세 과업 내용은 나라장터 공고문을 참조하십시오.';

  const winnerBox = document.getElementById('modal-winner-box');
  const crossBox = document.getElementById('modal-cross-analysis-box');

  if (p.isLiveNotice) {
    if (winnerBox) winnerBox.classList.add('hidden');
    if (crossBox) {
      crossBox.classList.remove('hidden');
      const cm = p.crossMatch || {};
      const recPriceEl = document.getElementById('modal-cross-recommended-price');
      const recRateEl = document.getElementById('modal-cross-avg-rate');

      const incumbentEl = document.getElementById('modal-cross-incumbent');
      if (cm.matched && cm.incumbentCompany && cm.incumbentCompany !== '기존 고착 사업자 없음 (신규 기회)') {
        incumbentEl.innerText = cm.incumbentCompany;
        incumbentEl.className = 'text-slate-900 font-extrabold text-xs sm:text-sm';
      } else {
        incumbentEl.innerText = '기존 고착 사업자 없음 (신규 기회)';
        incumbentEl.className = 'text-blue-700 font-bold text-xs sm:text-sm';
      }

      if (cm.matched && cm.recommendedBid && cm.avgBidRate) {
        recPriceEl.innerText = formatMoney(cm.recommendedBid);
        recPriceEl.className = 'text-emerald-700 font-bold text-xs sm:text-sm';
        recRateEl.innerText = `(실측 ${cm.rateType || '낙찰률'} ${cm.avgBidRate}%)`;
      } else if (cm.matched) {
        recPriceEl.innerText = '협상계약 (원가/과업 기준 산정)';
        recPriceEl.className = 'text-slate-600 font-semibold text-xs';
        recRateEl.innerText = '(과거 수주 이력 참조)';
      } else {
        // 기존 고착 사업자나 과거 실적이 없는 경우 가짜 데이터 완전 배제
        recPriceEl.innerText = '해당 없음 (신규 사업)';
        recPriceEl.className = 'text-slate-500 font-semibold text-xs';
        recRateEl.innerText = '(과거 투찰 데이터 없음)';
      }
      const histEl = document.getElementById('modal-cross-history');
      if (histEl) {
        histEl.innerHTML = (cm.pastWinners && cm.pastWinners.length > 0)
          ? cm.pastWinners.map(w => `<div class="flex items-center space-x-1.5"><span class="w-1.5 h-1.5 rounded-full bg-indigo-500"></span><span>${w}</span></div>`).join('')
          : '<span class="text-slate-400">직전 3개년 동일 명칭 수주 이력 없음 (신규 진입 최적)</span>';
      }
      document.getElementById('modal-cross-advice').innerText = cm.strategicAdvice || '기존 사업자 기득권이 없어 적극 응찰을 추천합니다.';
      const matchBadge = document.getElementById('modal-cross-match-badge');
      if (matchBadge) {
        matchBadge.className = cm.matched
          ? 'px-2 py-0.5 text-[10px] font-bold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300'
          : 'px-2 py-0.5 text-[10px] font-bold rounded-full bg-blue-100 text-blue-800 border border-blue-300';
        matchBadge.innerText = cm.matched ? '과거 실적 연계 완료' : '신규 기회 사업';
      }
    }
  } else {
    if (crossBox) crossBox.classList.add('hidden');
    if (p.isSuccessBidded && p.succBidCorp) {
      winnerBox.classList.remove('hidden');
      document.getElementById('modal-winner-corp').innerText = p.succBidCorp;
      document.getElementById('modal-winner-amt').innerText = formatMoney(p.succBidAmt);
    } else {
      winnerBox.classList.add('hidden');
    }
  }

  const licBox = document.getElementById('modal-licenses-box');
  const licContainer = document.getElementById('modal-licenses');
  if (licBox && licContainer) {
    if (p.isLiveNotice) {
      licBox.classList.remove('hidden');
      licContainer.innerHTML = renderDetailQualificationTable(p);
    } else if ((p.cntrctCnclsMthdNm && p.cntrctCnclsMthdNm.includes('제한')) || (p.noticeType && p.noticeType.includes('제한'))) {
      licBox.classList.remove('hidden');
      licContainer.innerHTML = `
        <div class="w-full p-3 bg-[#f8f9fa] border border-[#ced4da] rounded text-xs space-y-2">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 bg-white rounded border border-[#e5e8eb] text-xs">
            <div><span class="font-bold text-[#495057]">업종제한:</span> <span class="text-[#1543a3] font-bold">공고서참조</span></div>
            <div><span class="font-bold text-[#087f5b]">필요직생:</span> <span class="text-[#087f5b] font-bold">공고서참조</span></div>
          </div>
          <p class="text-[11px] text-[#6c757d]">※ 과거 계약완료 실적은 상단 첨부서류 또는 나라장터 공고문 원문에서 상세 참가자격을 확인하시기 바랍니다.</p>
        </div>
      `;
    } else {
      licBox.classList.add('hidden');
    }
  }

  const themesContainer = document.getElementById('modal-themes');
  if (themesContainer) {
    themesContainer.innerHTML = (p.keyThemes || []).map(th => `
 <span class="px-2 py-1 text-xs bg-slate-100 text-slate-700 rounded-md font-medium">#${th}</span>
 `).join('');
  }

  const linkEl = document.getElementById('modal-link-koneps');
  if (linkEl) {
    // 8081 포트 제거 및 차세대 나라장터 딥링크 적용
    let targetUrl = `https://www.g2b.go.kr#PNPE027_01?bidPbancNo=${p.bidNtceNo}&bidPbancOrd=${p.bidNtceOrd || '000'}`;
    if (p.bidNtceDtlUrl && !p.bidNtceDtlUrl.includes(':8081')) {
      targetUrl = p.bidNtceDtlUrl;
    }
    linkEl.href = targetUrl;
  }

  updateModalBookmarkBtn();
  loadModalAttachments(p.bidNtceNo, p.bidNtceOrd, p);
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('modal-open'), 10);
  document.body.style.overflow = 'hidden';
}

// 공고번호 원클릭 복사
function copyBidNo() {
  if (!selectedProject) return;
  const no = selectedProject.bidNtceNo;
  navigator.clipboard.writeText(no).then(() => {
    const textEl = document.getElementById('btn-copy-bidno-text');
    if (textEl) {
      textEl.innerText = '복사 완료!';
      setTimeout(() => { textEl.innerText = '복사'; }, 1500);
    }
    showToast(`공고번호 [${no}]가 클립보드에 복사되었습니다.`);
  }).catch(() => {
    prompt('공고번호를 복사하세요:', no);
  });
}

function closeDetailModal(e) {
  const modal = document.getElementById('modal-project-detail');
  if (!modal) return;
  modal.classList.remove('modal-open');
  setTimeout(() => {
    modal.classList.add('hidden');
    document.body.style.overflow = '';
  }, 200);
}

// 6. 엑셀 내보내기
function exportToExcel() {
  const filtered = getFilteredProjects();
  if (filtered.length === 0) {
    alert('내보낼 데이터가 없습니다.');
    return;
  }

  const exportData = filtered.map(p => ({
    '공고번호': `${p.bidNtceNo}-${p.bidNtceOrd}`,
    '공고명': p.bidNtceNm,
    '예산구간': getBudgetTier(p.assignBdgtAmt).label,
    '수요기관': p.dminsttNm || p.ntceInsttNm,
    '공고기관': p.ntceInsttNm,
    '사업분류': p.category,
    '배정예산(원)': p.assignBdgtAmt,
    '계약체결방법': p.cntrctCnclsMthdNm,
    '공고일시': p.bidNtceDt,
    '마감일시': p.bidClseDt,
    '낙찰여부': p.isSuccessBidded ? '낙찰완료' : '진행중',
    '수주업체': p.succBidCorp || '',
    '나라장터URL': p.bidNtceDtlUrl
  }));

  const worksheet = XLSX.utils.json_to_sheet(exportData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '공간정보사업_2026');

  const filename = `나라장터_공간정보사업_${new Date().toISOString().substring(0, 10)}.xlsx`;
  XLSX.writeFile(workbook, filename);
}

// 7. 엑셀 파일 업로드
function handleDragOver(e) { e.preventDefault(); e.stopPropagation(); }
function handleFileDrop(e) {
  e.preventDefault(); e.stopPropagation();
  const files = e.dataTransfer?.files;
  if (files && files.length > 0) processUploadedFile(files[0]);
}
function handleFileSelect(e) {
  const files = e.target.files;
  if (files && files.length > 0) processUploadedFile(files[0]);
}

function processUploadedFile(file) {
  const statusEl = document.getElementById('file-upload-status');
  if (statusEl) statusEl.innerText = `파일 처리 중: ${file.name}...`;

  const reader = new FileReader();
  reader.onload = async function (e) {
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawJson = XLSX.utils.sheet_to_json(firstSheet);

      const parsedProjects = rawJson.map((row, idx) => {
        const title = row['공고명'] || row['입찰공고명'] || `공간정보 사업 ${idx + 1}`;
        const budget = Number(row['배정예산'] || row['배정예산(원)'] || row['추정금액'] || 0);
        return {
          bidNtceNo: String(row['공고번호'] || Date.now() + idx),
          bidNtceOrd: "00",
          bidNtceNm: title,
          ntceInsttNm: row['공고기관'] || '지자체',
          dminsttNm: row['수요기관'] || '지자체',
          orgType: '지자체',
          category: '시스템/SW구축',
          assignBdgtAmt: budget,
          presmptPrce: Math.round(budget / 1.1),
          cntrctCnclsMthdNm: row['계약방법'] || '협상에 의한 계약',
          bidNtceDt: '2026-01-01 10:00:00',
          bidClseDt: '2026-01-31 17:00:00',
          bidNtceDtlUrl: 'https://www.g2b.go.kr',
          isSuccessBidded: false,
          succBidAmt: null,
          succBidCorp: null,
          keyThemes: ['공간정보'],
          summary: `${title} 엑셀 수기 업로드`
        };
      });

      const uploadRes = await fetch('/api/projects/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsedProjects)
      });
      const resData = await uploadRes.json();
      if (resData.success) {
        if (statusEl) statusEl.innerText = `성공! ${parsedProjects.length}건이 등록되었습니다.`;
        setTimeout(() => location.reload(), 1000);
      }
    } catch (err) {
      if (statusEl) statusEl.innerText = `오류: ${err.message}`;
    }
  };
  reader.readAsArrayBuffer(file);
}

async function resetDefaultDataset() {
  if (!confirm('조달청 나라장터 공식 3개년(2024~2026년) 실측 투찰·계약 데이터셋(총 419건)으로 복원하시겠습니까?')) return;
  try {
    const res = await fetch('/api/projects/reset', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      alert(data.message);
      location.reload();
    }
  } catch (err) {
    alert('리셋 실패: ' + err.message);
  }
}

// 모바일 QR 모달 (배포 주소 https://mh-dev.onrender.com/ 우선 반영)
function openQrModal() {
  const modal = document.getElementById('modal-qr');
  if (!modal) return;
  const mobileUrl = 'https://mh-dev.onrender.com/';

  document.getElementById('qr-url-text').innerText = mobileUrl;
  const qrImg = document.getElementById('qr-code-img');
  if (qrImg) qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(mobileUrl)}`;

  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('modal-open'), 10);
  document.body.style.overflow = 'hidden';
}

function closeQrModal() {
  const modal = document.getElementById('modal-qr');
  if (!modal) return;
  modal.classList.remove('modal-open');
  setTimeout(() => {
    modal.classList.add('hidden');
    document.body.style.overflow = '';
  }, 200);
}

// 플로팅 토스트 알림창
function showToast(msg) {
  let toast = document.getElementById('app-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'app-toast';
    toast.className = 'fixed top-20 left-1/2 transform -translate-x-1/2 z-50 bg-slate-900/95 text-white text-xs sm:text-sm font-medium px-4 py-2.5 rounded-2xl shadow-xl border border-slate-700 pointer-events-none transition-all duration-300 opacity-0 whitespace-pre-line text-center';
    document.body.appendChild(toast);
  }
  toast.innerText = msg;
  toast.classList.remove('opacity-0');
  toast.classList.add('opacity-100');

  setTimeout(() => {
    toast.classList.remove('opacity-100');
    toast.classList.add('opacity-0');
  }, 3500);
}

// 나라장터 바로가기 (공고명 자동 복사 후 나라장터 새창 열기)
function openKonepsWithClipboard() {
  if (!selectedProject) return;
  const title = selectedProject.bidNtceNm;

  navigator.clipboard.writeText(title).then(() => {
    showToast(`공고명이 클립보드에 복사되었습니다.\n"${title}"\n나라장터 검색창에 붙여넣기(Ctrl+V)하세요.`);
  }).catch(() => {
    showToast(`나라장터로 이동합니다. 검색어: "${title}"`);
  });

  setTimeout(() => {
    window.open('https://www.g2b.go.kr', '_blank');
  }, 400);
}

// 구글/포털에서 공고문 원문 검색
function openPortalSearch() {
  if (!selectedProject) return;
  const q = encodeURIComponent(`site:g2b.go.kr "${selectedProject.bidNtceNm}"`);
  window.open(`https://www.google.com/search?q=${q}`, '_blank');
}

window.addEventListener('resize', () => {
  if (window.innerWidth < 768 && viewMode !== 'card') {
    setViewMode('card', false);
  }
});

document.addEventListener('DOMContentLoaded', () => {
  initApp();
});

// ============================================================================
// 과거 3개년(2024~2026) 계속사업 심층분석 & 2027 수주 공략 기능 모듈
// ============================================================================

async function fetchRecurringDataIfNeeded() {
  if (!recurringData) {
    try {
      const res = await fetch('/api/recurring', { cache: 'no-store' });
      if (res.ok) {
        recurringData = await res.json();
        recurringFilteredFamilies = recurringData.data || [];
      }
    } catch (err) {
      console.error('계속사업 데이터 로드 실패:', err);
    }
  }
}

async function renderRecurringPage() {
  await fetchRecurringDataIfNeeded();
  if (!recurringData) return;

  const summary = recurringData.summary || {};

  // KPI 요소 업데이트
  updateRecurringKpis();

  // 차트 렌더링
  renderRecurringTrendChart(summary.yearlyTrend);
  renderRecurringMarketChart(summary.topWinners);

  // 리스트 렌더링
  applyRecurringFilters();
}

function updateRecurringKpis() {
  if (!recurringData || !recurringData.data) return;
  const targetFamilies = recurringData.data;

  const totalCount = targetFamilies.length;
  const total3YrSum = targetFamilies.reduce((s, f) => s + (f.total3YrBudget || 0), 0);
  const total2026Sum = targetFamilies.reduce((s, f) => {
    const y26 = f.history && f.history[2] ? f.history[2].budget : 0;
    return s + (y26 || 0);
  }, 0);
  const churnCount = targetFamilies.filter(f => f.winnerChangeCount > 0).length;
  const churnRatio = totalCount > 0 ? ((churnCount / totalCount) * 100).toFixed(1) : 0;
  const earlyCount = targetFamilies.filter(f =>
    f.expectedNextNoticeDate.startsWith('2027.01') ||
    f.expectedNextNoticeDate.startsWith('2027.02') ||
    f.expectedNextNoticeDate.startsWith('2027.03')
  ).length;

  const countEl = document.getElementById('kpi-rec-total-count');
  if (countEl) countEl.innerText = totalCount;

  const scopeDescEl = document.getElementById('kpi-rec-scope-desc');
  if (scopeDescEl) {
    scopeDescEl.innerText = `전체 ${totalCount}개 계속사업군 (2024~2026 실측)`;
  }

  const budgetEl = document.getElementById('kpi-rec-total-budget');
  if (budgetEl) budgetEl.innerText = (total3YrSum / 100000000).toFixed(1);

  const budget2026El = document.getElementById('kpi-rec-2026-budget');
  if (budget2026El) budget2026El.innerText = `2026년 당해 ${(total2026Sum / 100000000).toFixed(1)}억 원`;

  const churnCountEl = document.getElementById('kpi-rec-churn-count');
  if (churnCountEl) churnCountEl.innerText = churnCount;

  const churnRatioEl = document.getElementById('kpi-rec-churn-ratio');
  if (churnRatioEl) churnRatioEl.innerText = `전체의 ${churnRatio}% (수주 진입 유망)`;

  const earlyEl = document.getElementById('kpi-rec-early2027-count');
  if (earlyEl) earlyEl.innerText = earlyCount;

  // 퀵 필터 칩 뱃지 카운트 업데이트
  const bAll = document.getElementById('badge-rec-all-count');
  if (bAll) bAll.innerText = totalCount;
  const bChurn = document.getElementById('badge-rec-churn-count');
  if (bChurn) bChurn.innerText = churnCount;
  const bLocked = document.getElementById('badge-rec-locked-count');
  if (bLocked) bLocked.innerText = targetFamilies.filter(f => f.isIncumbentLocked).length;
  const bGrowth = document.getElementById('badge-rec-growth-count');
  if (bGrowth) bGrowth.innerText = targetFamilies.filter(f => f.budgetGrowthRate >= 10.0).length;
  const bEarly = document.getElementById('badge-rec-early-count');
  if (bEarly) bEarly.innerText = earlyCount;
}

function renderRecurringTrendChart(yearlyTrend) {
  const ctx = document.getElementById('chart-recurring-trend')?.getContext('2d');
  if (!ctx || !yearlyTrend) return;

  if (chartInstances['recTrend']) chartInstances['recTrend'].destroy();

  const labels = yearlyTrend.map(y => `${y.year}년`);
  const budgets = yearlyTrend.map(y => Number((y.totalBudget / 100000000).toFixed(1)));

  chartInstances['recTrend'] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'line',
          label: '예산 성장선 (억원)',
          data: budgets,
          borderColor: '#10b981',
          borderWidth: 3,
          pointBackgroundColor: '#059669',
          pointRadius: 6,
          pointHoverRadius: 8,
          tension: 0.3,
          yAxisID: 'y'
        },
        {
          type: 'bar',
          label: '3개년 계속사업 총 예산 (억원)',
          data: budgets,
          backgroundColor: ['#cbd5e1', '#94a3b8', '#059669'],
          borderRadius: 8,
          maxBarThickness: 45,
          yAxisID: 'y'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: { font: { size: 11 }, boxWidth: 12 }
        },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ${ctx.parsed.y} 억 원`
          }
        }
      },
      scales: {
        x: { grid: { display: false } },
        y: {
          position: 'left',
          title: { display: true, text: '총 예산(억원)', font: { size: 10 } },
          grid: { color: '#f1f5f9' },
          beginAtZero: true,
          suggestedMax: 100
        }
      }
    }
  });
}

function renderRecurringMarketChart(topWinners) {
  const ctx = document.getElementById('chart-recurring-market')?.getContext('2d');
  if (!ctx || !topWinners) return;

  if (chartInstances['recMarket']) chartInstances['recMarket'].destroy();

  const sliced = topWinners.slice(0, 6);
  const labels = sliced.map(w => w.name.replace('(주)', '').replace('주식회사', ''));
  const budgets = sliced.map(w => Number((w.total2026Budget / 100000000).toFixed(1)));
  const counts = sliced.map(w => w.projectCount);

  chartInstances['recMarket'] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: '2026 수주규모 (억원)',
        data: budgets,
        backgroundColor: [
          '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#10b981', '#f59e0b'
        ],
        borderRadius: 6,
        maxBarThickness: 28
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => ` 2026 수주액: ${ctx.parsed.x} 억원 (${counts[ctx.dataIndex]}건)`
          }
        }
      },
      scales: {
        x: {
          grid: { color: '#f1f5f9' },
          title: { display: true, text: '수주금액 (억원)', font: { size: 10 } },
          beginAtZero: true
        },
        y: {
          grid: { display: false },
          ticks: { font: { size: 11, weight: 'bold' } }
        }
      }
    }
  });
}

function setRecurringQuickFilter(type) {
  currentRecurringQuickFilter = type;

  // 칩 버튼 스타일 업데이트
  document.querySelectorAll('.rec-filter-btn').forEach(btn => {
    btn.classList.remove('bg-slate-900', 'text-white');
    btn.classList.add('bg-slate-100', 'text-slate-700');
  });

  const activeBtn = document.getElementById(`rec-filter-${type}`);
  if (activeBtn) {
    activeBtn.classList.add('bg-slate-900', 'text-white');
    activeBtn.classList.remove('bg-slate-100', 'text-slate-700');
  }

  applyRecurringFilters();
}

function applyRecurringFilters() {
  if (!recurringData || !recurringData.data) return;

  let families = [...recurringData.data];

  // 0. 예산 구간 필터 (전체 사업 기본 표출)
  const tierEl = document.getElementById('rec-select-tier');
  const tierVal = tierEl ? tierEl.value : '전체';

  if (tierVal === '5억 이상') {
    families = families.filter(f => !f.isUnder500M);
  } else if (tierVal !== '전체') {
    families = families.filter(f => f.budgetTier === tierVal);
  }

  // 1. 빠른 필터
  if (currentRecurringQuickFilter === 'churn') {
    families = families.filter(f => f.winnerChangeCount > 0);
  } else if (currentRecurringQuickFilter === 'locked') {
    families = families.filter(f => f.isIncumbentLocked);
  } else if (currentRecurringQuickFilter === 'high_growth') {
    families = families.filter(f => f.budgetGrowthRate >= 10.0);
  } else if (currentRecurringQuickFilter === 'early_2027') {
    families = families.filter(f =>
      f.expectedNextNoticeDate.startsWith('2027.01') ||
      f.expectedNextNoticeDate.startsWith('2027.02') ||
      f.expectedNextNoticeDate.startsWith('2027.03')
    );
  }

  // 2. 카테고리 필터
  const catEl = document.getElementById('rec-select-category');
  if (catEl && catEl.value !== '전체') {
    families = families.filter(f => f.category === catEl.value);
  }

  // 3. 검색어 필터
  const searchEl = document.getElementById('rec-search-input');
  if (searchEl && searchEl.value.trim()) {
    const q = searchEl.value.toLowerCase().trim();
    families = families.filter(f =>
      (f.familyName && f.familyName.toLowerCase().includes(q)) ||
      (f.agency && f.agency.toLowerCase().includes(q)) ||
      (f.incumbentCompany && f.incumbentCompany.toLowerCase().includes(q)) ||
      (f.strategicAction && f.strategicAction.toLowerCase().includes(q))
    );
  }

  // 4. 정렬
  const sortEl = document.getElementById('rec-select-sort');
  const sortVal = sortEl ? sortEl.value : 'growth_desc';
  if (sortVal === 'budget_desc') {
    families.sort((a, b) => b.total3YrBudget - a.total3YrBudget);
  } else if (sortVal === 'budget_asc') {
    families.sort((a, b) => a.total3YrBudget - b.total3YrBudget);
  } else if (sortVal === 'next_date') {
    families.sort((a, b) => a.expectedNextNoticeDate.localeCompare(b.expectedNextNoticeDate));
  } else {
    families.sort((a, b) => b.budgetGrowthRate - a.budgetGrowthRate);
  }

  recurringFilteredFamilies = families;

  const countEl = document.getElementById('rec-filtered-count');
  if (countEl) countEl.innerText = families.length;

  renderRecurringFamiliesList(families);
}

function renderRecurringFamiliesList(families) {
  const container = document.getElementById('recurring-families-container');
  if (!container) return;

  if (families.length === 0) {
    container.innerHTML = `
 <div class="bg-white rounded-2xl p-12 text-center border border-slate-100 shadow-sm">
 <div class="w-12 h-12 mx-auto mb-3 bg-slate-100 rounded-2xl flex items-center justify-center text-slate-400">
 <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
 </div>
 <p class="text-sm font-bold text-slate-700">조건에 일치하는 계속사업이 없습니다.</p>
 <p class="text-xs text-slate-400 mt-1">검색어나 필터 조건을 재설정해 보세요.</p>
 </div>
 `;
    return;
  }

  container.innerHTML = families.map(f => {
    // 뱃지 상태 판단
    let statusBadgeHtml = '';
    if (f.riskOpportunityLevel === '실제 낙찰 확인 사업') {
      statusBadgeHtml = `
 <span class="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-100 text-emerald-900 border border-emerald-300 flex items-center space-x-1 shadow-2xs">
 <svg class="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
 <span>실제 개찰 낙찰 (${f.incumbentCompany})</span>
 </span>
 `;
    } else if (f.riskOpportunityLevel === '입찰 진행 중 사업') {
      statusBadgeHtml = `
 <span class="px-2.5 py-1 text-xs font-bold rounded-lg bg-blue-50 text-blue-800 border border-blue-200 flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-blue-600 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
 <span>2027년도 조기발주 접수중</span>
 </span>
 `;
    } else if (f.winnerChangeCount > 0) {
      statusBadgeHtml = `
 <span class="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
 <span>사업자 교체 (${f.winnerChangeCount}회) · 수주기회 유망</span>
 </span>
 `;
    } else if (f.budgetGrowthRate >= 12.0) {
      statusBadgeHtml = `
 <span class="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"/></svg>
 <span>전년대비 증액 (+${f.budgetGrowthRate}%)</span>
 </span>
 `;
    } else if (f.budgetGrowthRate <= -12.0) {
      statusBadgeHtml = `
 <span class="px-2.5 py-1 text-xs font-bold rounded-lg bg-rose-50 text-rose-700 border border-rose-200 flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-rose-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 17h8m0 0V9m0 8l-8-8-4 4-6-6"/></svg>
 <span>전년대비 감액 (${f.budgetGrowthRate}%)</span>
 </span>
 `;
    } else {
      statusBadgeHtml = `
 <span class="px-2.5 py-1 text-xs font-medium rounded-lg bg-slate-100 text-slate-600 border border-slate-200 flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
 <span>연례 계속사업</span>
 </span>
 `;
    }

    const catBadge = CATEGORY_COLORS[f.category] || { bg: 'bg-slate-100', text: 'text-slate-700' };

    const y24 = f.history[0];
    const y25 = f.history[1];
    const y26 = f.history[2];

    const isWinnerChanged25 = (y25.winnerCorp !== y24.winnerCorp);
    const isWinnerChanged26 = (y26.winnerCorp !== y25.winnerCorp);

    return `
 <div class="gov-card p-4 sm:p-5 space-y-4">
 <!-- 상단 헤더: 기관명, 카테고리, 상태 뱃지, 타이틀 -->
 <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-100">
 <div class="space-y-1.5">
 <div class="flex flex-wrap items-center gap-1.5">
 <span class="px-2 py-0.5 text-[11px] font-bold rounded bg-slate-800 text-white font-mono">${f.familyId}</span>
 <span class="px-2 py-0.5 text-[10px] font-bold rounded-md bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center space-x-1">
 <svg class="w-3 h-3 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>
 <span>조달청 3개년 실측 투찰·계약</span>
 </span>
 <span class="px-2.5 py-0.5 text-xs font-bold rounded-lg bg-slate-100 text-slate-800">${f.agency}</span>
 <span class="px-2.5 py-0.5 text-xs font-semibold rounded-lg ${catBadge.bg} ${catBadge.text}">${f.category}</span>
 ${statusBadgeHtml}
 </div>
 <h3 class="text-base sm:text-lg font-bold text-slate-900 leading-snug break-keep">${f.familyName}</h3>
 </div>

 <!-- 2027년 재발주 일정 뱃지 -->
 <div class="shrink-0 flex sm:flex-col items-center sm:items-end justify-between bg-purple-50 sm:bg-transparent p-2.5 sm:p-0 rounded-xl border border-purple-100 sm:border-0">
 <div class="text-[11px] text-purple-700 font-semibold flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
 <span>차기 재발주 예상</span>
 </div>
 <div class="text-sm font-extrabold text-purple-900 mt-0.5">
 ${f.expectedNextNoticeDate}
 <span class="text-xs text-purple-600 font-medium">(${formatMoney(f.expected2027Budget)} 추정)</span>
 </div>
 </div>
 </div>

 <!-- 3개년 수주 이력 타임라인 (2024 ~ 2026) -->
 <div class="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-50/70 p-3.5 rounded-2xl border border-slate-100">
 <!-- 2024년 -->
 <div class="bg-white p-3 rounded border border-[#ced4da] space-y-2">
 <div class="flex items-center justify-between text-xs font-bold text-slate-500 pb-1.5 border-b border-slate-100">
 <div class="flex items-center space-x-1">
 ${y24.isRealSource
        ? '<span class="px-2 py-0.5 bg-slate-700 text-white font-bold rounded text-[10px]">2024년 실측</span>'
        : '<span class="px-2 py-0.5 bg-slate-100 text-slate-500 font-medium rounded text-[10px]">2024년 (선행없음)</span>'}
 </div>
 <span class="text-[11px] text-slate-400 font-mono">${y24.noticeDate}</span>
 </div>
 <div class="flex justify-between items-baseline">
 <span class="text-[11px] text-slate-400">배정예산</span>
 <span class="text-sm font-bold ${y24.budget ? 'text-slate-900' : 'text-slate-400'}">${y24.budget ? formatMoney(y24.budget) : '-'}</span>
 </div>
 <div class="flex justify-between items-baseline">
 <span class="text-[11px] text-slate-400">수주기업</span>
 <span class="text-xs font-bold ${y24.isRealSource ? 'text-slate-800' : 'text-slate-400'}">${y24.winnerCorp}</span>
 </div>
 <div class="flex justify-between items-center text-[10px] text-slate-400 pt-1">
 <span>투찰률: <strong class="text-slate-700 font-semibold">${y24.bidRate ? y24.bidRate + '%' : '-'}</strong></span>
 <span class="font-mono text-slate-400 text-[10px]">${y24.noticeNo}</span>
 </div>
 </div>

 <!-- 2025년 -->
 <div class="bg-white p-3 rounded border ${isWinnerChanged25 ? 'border-[#00835f]' : 'border-[#ced4da]'} space-y-2">
 <div class="flex items-center justify-between text-xs font-bold text-slate-500 pb-1.5 border-b border-slate-100">
 <div class="flex items-center space-x-1">
 ${y25.isRealSource
        ? '<span class="px-2 py-0.5 bg-slate-700 text-white font-bold rounded text-[10px]">2025년 실측</span>'
        : '<span class="px-2 py-0.5 bg-slate-100 text-slate-500 font-medium rounded text-[10px]">2025년 (선행없음)</span>'}
 </div>
 <span class="text-[11px] text-slate-400 font-mono">${y25.noticeDate}</span>
 </div>
 <div class="flex justify-between items-baseline">
 <span class="text-[11px] text-slate-400">배정예산</span>
 <span class="text-sm font-bold ${y25.budget ? 'text-slate-900' : 'text-slate-400'}">${y25.budget ? formatMoney(y25.budget) : '-'}</span>
 </div>
 <div class="flex justify-between items-baseline">
 <span class="text-[11px] text-slate-400">수주기업</span>
 <div class="flex items-center space-x-1">
 ${isWinnerChanged25 && y25.isRealSource ? '<span class="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-1 py-0.2 rounded">교체</span>' : ''}
 <span class="text-xs font-bold ${isWinnerChanged25 && y25.isRealSource ? 'text-emerald-700 font-extrabold' : (y25.isRealSource ? 'text-slate-800' : 'text-slate-400')}">${y25.winnerCorp}</span>
 </div>
 </div>
 <div class="flex justify-between items-center text-[10px] text-slate-400 pt-1">
 <span>투찰률: <strong class="text-slate-700 font-semibold">${y25.bidRate ? y25.bidRate + '%' : '-'}</strong></span>
 <span class="font-mono text-slate-400 text-[10px]">${y25.noticeNo}</span>
 </div>
 </div>

 <!-- 2026년 -->
 <div class="bg-white p-3 rounded border border-[#1543a3] space-y-2">
 <div class="flex items-center justify-between text-xs font-bold text-slate-500 pb-1.5 border-b border-slate-100">
 <div class="flex items-center space-x-1">
 <span class="px-2 py-0.5 bg-emerald-600 text-white font-bold rounded text-[10px]">2026년 실측</span>
 </div>
 <span class="text-[11px] text-slate-500 font-mono font-medium">${y26.noticeDate}</span>
 </div>
 <div class="flex justify-between items-baseline">
 <span class="text-[11px] text-slate-400">배정예산</span>
 <div class="flex items-baseline space-x-1">
 <span class="text-sm font-extrabold text-amber-700">${formatMoney(y26.budget)}</span>
 ${f.budgetGrowthRate > 0
        ? `<span class="text-[10px] font-bold text-emerald-600">(▲+${f.budgetGrowthRate}%)</span>`
        : f.budgetGrowthRate < 0
          ? `<span class="text-[10px] font-bold text-rose-600">(▼${Math.abs(f.budgetGrowthRate)}%)</span>`
          : `<span class="text-[10px] font-medium text-slate-400">(-)</span>`
      }
 </div>
 </div>
 <div class="flex justify-between items-baseline">
 <span class="text-[11px] text-slate-400">수주기업</span>
 <div class="flex items-center space-x-1">
 ${isWinnerChanged26 ? '<span class="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-1 py-0.2 rounded">교체</span>' : ''}
 <span class="text-xs font-extrabold ${isWinnerChanged26 ? 'text-emerald-700' : 'text-slate-900'}">${y26.winnerCorp}</span>
 </div>
 </div>
 <div class="flex justify-between items-center text-[10px] text-slate-400 pt-1">
 <span>투찰률: <strong class="text-slate-800 font-bold">${y26.bidRate ? y26.bidRate + '%' : '-'}</strong></span>
 <span class="font-mono text-emerald-700 font-bold bg-emerald-50 px-1 rounded">${y26.noticeNo}</span>
 </div>
 </div>
 </div>

 <!-- 하단: 수주 공략 가이드 & 빠른 액션 버튼 -->
 <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
 <div class="flex items-start space-x-2 text-xs text-slate-700 bg-amber-50/60 p-3 rounded-xl border border-amber-200/60 flex-1">
 
 <div class="leading-relaxed break-keep">
 <strong class="font-bold text-amber-900">수주 공략 제언:</strong> ${f.strategicAction}
 </div>
 </div>

 <div class="shrink-0 flex items-center space-x-2">
 <button onclick="copyTextToClipboard('${y26.noticeNm}')" class="px-3 py-2 text-xs font-semibold bg-white border border-slate-200 rounded-xl hover:bg-slate-50 text-slate-700 shadow-2xs transition-colors flex items-center space-x-1">
 <svg class="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3"/></svg>
 <span>공고명 복사</span>
 </button>
 <button onclick="openRecurringKoneps('${y26.noticeNm}')" class="px-3.5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-sm transition-all flex items-center space-x-1">
 <span>나라장터 검색</span>
 <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
 </button>
 </div>
 </div>
 </div>
 `;
  }).join('');
}

function copyTextToClipboard(text) {
  navigator.clipboard.writeText(text).then(() => {
    showToast(`클립보드에 복사되었습니다.\n"${text}"`);
  }).catch(() => {
    showToast(`복사 완료: "${text}"`);
  });
}

function openRecurringKoneps(title) {
  navigator.clipboard.writeText(title).then(() => {
    showToast(`공고명이 클립보드에 복사되었습니다.\n나라장터 검색창에 붙여넣기(Ctrl+V)하세요.`);
  }).catch(() => { });
  setTimeout(() => {
    window.open('https://www.g2b.go.kr', '_blank');
  }, 350);
}

// 계속사업 3개년 데이터 CSV 다운로드
function exportRecurringToExcel() {
  if (!recurringFilteredFamilies || recurringFilteredFamilies.length === 0) {
    showToast('다운로드할 계속사업 데이터가 없습니다.');
    return;
  }

  const headers = [
    '계속사업ID', '계속사업명', '수요기관', '기관유형', '카테고리', '예산구간',
    '2024예산(원)', '2024수주사', '2024낙찰률(%)',
    '2025예산(원)', '2025수주사', '2025낙찰률(%)',
    '2026예산(원)', '2026수주사', '2026낙찰률(%)',
    '3개년누적예산(원)', '예산증가율(%)', '사업자교체횟수', '독점여부',
    '2027예상발주월', '2027추정예산(원)', '수주공략제언'
  ];

  const rows = recurringFilteredFamilies.map(f => {
    const y24 = f.history[0];
    const y25 = f.history[1];
    const y26 = f.history[2];
    return [
      `"${f.familyId}"`,
      `"${(f.familyName || '').replace(/"/g, '""')}"`,
      `"${(f.agency || '').replace(/"/g, '""')}"`,
      `"${f.orgType}"`,
      `"${f.category}"`,
      `"${f.budgetTier}"`,
      y24.budget,
      `"${y24.winnerCorp}"`,
      y24.bidRate,
      y25.budget,
      `"${y25.winnerCorp}"`,
      y25.bidRate,
      y26.budget,
      `"${y26.winnerCorp}"`,
      y26.bidRate,
      f.total3YrBudget,
      f.budgetGrowthRate,
      f.winnerChangeCount,
      f.isIncumbentLocked ? '3년독점' : '사업자교체',
      `"${f.expectedNextNoticeDate}"`,
      f.expected2027Budget,
      `"${(f.strategicAction || '').replace(/"/g, '""')}"`
    ].join(',');
  });

  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `2024_2026_공간정보_계속사업_분석_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast('3개년 계속사업 분석 엑셀(CSV) 파일이 다운로드되었습니다.');
}


// ============================================================================
// 실시간 입찰공고 & 과거 수주 실적 통합 관제 모듈
// ============================================================================

let liveRefreshPollTimer = null;
let liveRefreshPollAttempts = 0;
let lastLiveDataVersion = -1;
const MAX_LIVE_REFRESH_POLLS = 40; // 최대 약 2분 (3초 간격)

function clearLiveRefreshPoll() {
  if (liveRefreshPollTimer) {
    clearTimeout(liveRefreshPollTimer);
    liveRefreshPollTimer = null;
  }
  liveRefreshPollAttempts = 0;
}

function setLiveRefreshIndicator(isRefreshing, isManualForce = false) {
  const btn = document.getElementById('btn-refresh-live-now');
  if (!btn) return;
  if (isRefreshing) {
    btn.innerHTML = `<svg class="w-3 h-3 animate-spin inline mr-1" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path></svg> <span>${isManualForce ? '조달청 수신중...' : '최신 공고 자동 갱신중...'}</span>`;
    btn.disabled = isManualForce;
  } else {
    btn.innerHTML = `<svg class="w-3 h-3 inline mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg> <span>실시간 즉시 갱신</span>`;
    btn.disabled = false;
  }
}

async function fetchLiveBids(force = false, { isBackgroundPoll = false } = {}) {
  try {
    if (force) {
      clearLiveRefreshPoll();
    }
    const qs = new URLSearchParams();
    if (force) qs.set('force', 'true');
    qs.set('_t', String(Date.now()));
    const url = `/api/bids/live?${qs.toString()}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      liveBidsData = (data.data || []).map(normalizeBid);
      const summary = data.summary || {};
      const nextVersion = typeof summary.dataVersion === 'number' ? summary.dataVersion : lastLiveDataVersion;
      const versionChanged = lastLiveDataVersion !== -1 && nextVersion !== lastLiveDataVersion;
      lastLiveDataVersion = nextVersion;

      if (summary.companyDirectProducts) {
        COMPANY_DIRECT_PRODUCT_CODE_SET_UI = new Set(summary.companyDirectProducts.map(d => String(d.code || '').trim()).filter(Boolean));
      }
      if (summary.companyLicenses) {
        COMPANY_LICENSE_CODE_SET_UI = new Set(summary.companyLicenses.map(l => String(l.code || '').trim()).filter(Boolean));
        renderCompanyLicenseDrawer(summary.companyLicenses, summary.companyDirectProducts);
      }
      updateLiveModeBadgesAndStrip();

      // 백그라운드 갱신이 진행 중이면 완료될 때까지 3초 간격 자동 재조회 후 UI 자동 갱신
      if (summary.isRefreshing && !force) {
        setLiveRefreshIndicator(true, false);
        if (liveRefreshPollAttempts < MAX_LIVE_REFRESH_POLLS) {
          liveRefreshPollAttempts += 1;
          if (liveRefreshPollTimer) clearTimeout(liveRefreshPollTimer);
          liveRefreshPollTimer = setTimeout(() => {
            fetchLiveBids(false, { isBackgroundPoll: true });
          }, 3000);
        }
      } else {
        clearLiveRefreshPoll();
        setLiveRefreshIndicator(false, false);
        if (isBackgroundPoll) {
          renderProjectsList();
          if (versionChanged) {
            showToast(`조달청 최신 실시간 공고가 자동 반영되었습니다. (누적 ${liveBidsData.length}건)`);
          }
        }
      }
    } else {
      console.error('실시간 공고 HTTP 오류:', res.status);
      clearLiveRefreshPoll();
      setLiveRefreshIndicator(false, false);
    }
  } catch (err) {
    console.error('실시간 공고 로드 실패:', err);
    if (isBackgroundPoll) {
      clearLiveRefreshPoll();
      setLiveRefreshIndicator(false, false);
    }
  }
}

function isBidClosed(b) {
  if (!b) return false;
  if (typeof b.isClosed === 'boolean') return b.isClosed;
  const eff = b.effectiveCloseDt || b.bidClseDt || b.opengDt || '';
  if (!eff) return false;
  const s = String(eff).trim().replace(' ', 'T');
  const dt = new Date(/([Zz]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}+09:00`);
  if (isNaN(dt.getTime())) return false;
  return dt < new Date();
}

function updateLiveModeBadgesAndStrip() {
  const activePool = liveBidsData.filter(b => !isBidClosed(b));
  const closedPool = liveBidsData.filter(b => isBidClosed(b));
  const pastTotalCount = allProjects.length;

  const setTxt = (id, v) => { const e = document.getElementById(id); if (e) e.innerText = v; };
  // 상단 4단 모드 전환 배지 (접수중 / 마감 / 계약완료 / 전체 통합)
  setTxt('badge-live-count', activePool.length);
  setTxt('badge-closed-count', closedPool.length);
  setTxt('badge-past-count', pastTotalCount);
  setTxt('badge-all-combined-count', liveBidsData.length + pastTotalCount);

  // 현재 선택 모드(접수중 vs 마감)에 맞는 집계 대상 풀 결정
  const isClosedMode = projectViewSource === 'closed';
  const pool = isClosedMode ? closedPool : activePool;

  const totalBudget = pool.reduce((s, b) => s + (Number(b.assignBdgtAmt) || 0), 0);
  const avgBudget = pool.length > 0 ? (totalBudget / pool.length / 100000000).toFixed(1) : '0.0';
  const dday3Count = pool.filter(b => typeof b.dday === 'number' && b.dday >= 0 && b.dday <= 3).length;
  const smallCount = pool.filter(b => (Number(b.assignBdgtAmt) || 0) < 50000000).length;

  const es = {
    total: pool.length,
    eligible: pool.filter(b => b.companyEligibility?.status === 'eligible').length,
    eligibleNationwide: pool.filter(b => b.companyEligibility?.status === 'eligible' && !b.companyEligibility.hasRegionLimit).length,
    eligibleGyeonggi: pool.filter(b => b.companyEligibility?.status === 'eligible' && (b.companyEligibility.regionStatus === 'ok_sido' || b.companyEligibility.regionStatus === 'ok_sigungu')).length,
    partialJoint: pool.filter(b => b.companyEligibility?.status === 'partial_joint').length,
    checkDoc: pool.filter(b => b.companyEligibility?.status === 'check_doc').length,
    ineligible: pool.filter(b => b.companyEligibility?.status === 'ineligible').length
  };
  const ss = {
    total: pool.length,
    mainCount: pool.filter(b => b.stageType === '본공고').length,
    reNoticeCount: pool.filter(b => b.stageType === '재공고').length,
    preSpecCount: pool.filter(b => b.stageType === '사전규격').length
  };

  // 요약 스트립 업데이트 (접수중 vs 마감 문구 동적 전환)
  setTxt('strip-live-title', isClosedMode ? '접수 마감 공고 (누적)' : '현재 접수중 공고');
  setTxt('strip-live-count', pool.length);
  setTxt('strip-live-budget', (totalBudget / 100000000).toFixed(1));
  setTxt('strip-live-avg-label', `평균 ${avgBudget}억 / 공고`);
  if (isClosedMode) {
    setTxt('strip-live-dday3-label', '자사 지원가능했던 공고');
    setTxt('strip-live-dday3', es.eligible);
    setTxt('strip-live-dday3-sub', '마감 공고 중 자사 요건 충족 건');
  } else {
    setTxt('strip-live-dday3-label', '3일 이내 마감 임박');
    setTxt('strip-live-dday3', dday3Count);
    setTxt('strip-live-dday3-sub', '제안서 제출 서둘러야 할 공고');
  }
  setTxt('strip-live-small', smallCount);

  // 퀵 칩 카운트 업데이트
  setTxt('badge-live-pill-all', pool.length);
  setTxt('badge-live-pill-dday3', dday3Count);
  setTxt('badge-live-pill-small', smallCount);
  setTxt('badge-live-pill-single', pool.filter(b => (b.assignBdgtAmt || 0) >= 100000000 && (b.assignBdgtAmt || 0) <= 300000000).length);
  setTxt('badge-live-pill-matched', pool.filter(b => b.crossMatch && b.crossMatch.matched).length);

  // 검색 키워드별 칩 카운트 업데이트
  setTxt('badge-live-kw-all', pool.length);
  LIVE_SEARCH_KEYWORDS.forEach(kw => {
    const el = document.getElementById(`badge-live-kw-${kw}`);
    if (el) {
      const kwLower = kw.toLowerCase();
      el.innerText = pool.filter(b =>
        (Array.isArray(b.searchKeywords) && b.searchKeywords.some(k => k.toLowerCase() === kwLower)) ||
        isValidKeywordMatchUI(b.bidNtceNm || '', kw)
      ).length;
    }
  });

  // 자사 대조 & 공고단계 배지 업데이트
  setTxt('badge-elig-all', es.total);
  setTxt('badge-elig-eligible', es.eligible);
  setTxt('badge-elig-prespec', ss.preSpecCount);
  setTxt('badge-stage-all', ss.total);
  setTxt('badge-stage-main', ss.mainCount);
  setTxt('badge-stage-renotice', ss.reNoticeCount);
  setTxt('badge-stage-prespec', ss.preSpecCount);
  setTxt('badge-elig-chip-all', es.total);
  setTxt('badge-elig-chip-eligible', es.eligible);
  setTxt('badge-elig-chip-eligible-nat', es.eligibleNationwide);
  setTxt('badge-elig-chip-eligible-gg', es.eligibleGyeonggi);
  setTxt('badge-elig-chip-partial', es.partialJoint);
  setTxt('badge-elig-chip-checkdoc', es.checkDoc);
  setTxt('badge-elig-chip-ineligible', es.ineligible);

  // 지역제한 필터 카운트 및 시·도 드롭다운 업데이트
  const restrictedCount = pool.filter(b => Array.isArray(b.prtcptPsblRgns) && b.prtcptPsblRgns.length > 0).length;
  setTxt('badge-live-rgn-all', pool.length);
  setTxt('badge-live-rgn-nationwide', pool.length - restrictedCount);
  setTxt('badge-live-rgn-restricted', restrictedCount);

  const sidoMap = {};
  pool.forEach(b => {
    const sidos = Array.from(new Set((b.prtcptPsblRgns || []).map(extractSidoName).filter(Boolean)));
    sidos.forEach(s => { sidoMap[s] = (sidoMap[s] || 0) + 1; });
  });
  const rgnSelect = document.getElementById('select-live-region');
  if (rgnSelect) {
    const prevVal = rgnSelect.value;
    const sortedSidos = Object.entries(sidoMap).sort((a, b) => b[1] - a[1]);
    rgnSelect.innerHTML = '<option value="all">시·도 지역 선택 (전체)</option>' +
      sortedSidos.map(([s, cnt]) => `<option value="sido:${s}">${s} (${cnt}건)</option>`).join('');
    if (prevVal && Array.from(rgnSelect.options).some(o => o.value === prevVal)) {
      rgnSelect.value = prevVal;
    }
  }
}

async function refreshLiveBidsNow() {
  clearLiveRefreshPoll();
  setLiveRefreshIndicator(true, true);
  try {
    await fetchLiveBids(true);
    renderProjectsList();
    showToast(`조달청 실시간 공고 갱신이 완료되었습니다. (누적 ${liveBidsData.length}건)`);
  } finally {
    setLiveRefreshIndicator(false, false);
  }
}

function setProjectViewSource(source) {
  projectViewSource = source;

  const btnLive = document.getElementById('btn-project-mode-live');
  const btnClosed = document.getElementById('btn-project-mode-closed');
  const btnPast = document.getElementById('btn-project-mode-past');
  const btnAll = document.getElementById('btn-project-mode-all');
  const liveStrip = document.getElementById('live-bids-summary-strip');
  const liveChips = document.getElementById('live-quick-filters');
  const liveKwChips = document.getElementById('live-keyword-filters');
  const liveRgnChips = document.getElementById('live-region-filters');
  const liveEligBar = document.getElementById('live-eligibility-bar');
  const liveEligDetailBlock = document.getElementById('live-elig-detail-block');
  const yearFilterRow = document.getElementById('project-year-filters');

  // 버튼 스타일 초기화
  const activeClass = 'py-2 px-1 sm:px-3 rounded text-[11px] sm:text-xs font-bold transition-all shadow-xs bg-[#1543a3] text-white text-center whitespace-nowrap';
  const activeClosedClass = 'py-2 px-1 sm:px-3 rounded text-[11px] sm:text-xs font-bold transition-all shadow-xs bg-[#495057] text-white text-center whitespace-nowrap';
  const inactiveClass = 'py-2 px-1 sm:px-3 rounded text-[11px] sm:text-xs font-medium text-[#495057] hover:text-[#212529] transition-all text-center whitespace-nowrap';

  if (btnLive) btnLive.className = source === 'live' ? activeClass : inactiveClass;
  if (btnClosed) btnClosed.className = source === 'closed' ? activeClosedClass : inactiveClass;
  if (btnPast) btnPast.className = source === 'past' ? activeClass : inactiveClass;
  if (btnAll) btnAll.className = source === 'all' ? activeClass : inactiveClass;

  if (source === 'live' || source === 'closed') {
    if (liveStrip) liveStrip.classList.remove('hidden');
    if (liveChips) liveChips.classList.remove('hidden');
    if (liveKwChips) liveKwChips.classList.remove('hidden');
    if (liveRgnChips) liveRgnChips.classList.remove('hidden');
    if (liveEligBar) liveEligBar.classList.remove('hidden');
    if (liveEligDetailBlock) liveEligDetailBlock.classList.remove('hidden');
    if (yearFilterRow) yearFilterRow.classList.add('hidden');
    // 마감 탭 전환 시 D-3 마감임박 퀵필터가 걸려있으면 전체로 복귀
    if (source === 'closed' && currentLiveQuickFilter === 'dday3') {
      currentLiveQuickFilter = 'all';
    }
    updateLiveModeBadgesAndStrip();
  } else if (source === 'past') {
    if (liveStrip) liveStrip.classList.add('hidden');
    if (liveChips) liveChips.classList.add('hidden');
    if (liveKwChips) liveKwChips.classList.add('hidden');
    if (liveRgnChips) liveRgnChips.classList.add('hidden');
    if (liveEligBar) liveEligBar.classList.add('hidden');
    if (liveEligDetailBlock) liveEligDetailBlock.classList.add('hidden');
    if (yearFilterRow) yearFilterRow.classList.remove('hidden');
  } else {
    if (liveStrip) liveStrip.classList.remove('hidden');
    if (liveChips) liveChips.classList.remove('hidden');
    if (liveKwChips) liveKwChips.classList.add('hidden');
    if (liveRgnChips) liveRgnChips.classList.add('hidden');
    if (liveEligBar) liveEligBar.classList.add('hidden');
    if (liveEligDetailBlock) liveEligDetailBlock.classList.add('hidden');
    if (yearFilterRow) yearFilterRow.classList.remove('hidden');
    updateLiveModeBadgesAndStrip();
  }

  pagination.page = 1;
  renderProjectsList();
}

function syncTopLiveToggleStyles() {
  const btnAll = document.getElementById('btn-elig-main-all');
  const btnElig = document.getElementById('btn-elig-main-eligible');
  const btnPre = document.getElementById('btn-elig-main-prespec');
  if (!btnAll || !btnElig) return;

  const isPreSpec = currentFilters.stage === '사전규격';
  const isEligibleGroup = !isPreSpec && (
    currentLiveEligibilityFilter === 'eligible' ||
    currentLiveEligibilityFilter === 'eligible_nationwide' ||
    currentLiveEligibilityFilter === 'eligible_gyeonggi'
  );
  const isAllActive = !isPreSpec && currentLiveEligibilityFilter === 'all';

  const baseCls = 'px-2 sm:px-3 py-1.5 rounded text-[11px] sm:text-xs transition-all whitespace-nowrap text-center';
  btnAll.className = isAllActive
    ? `${baseCls} font-bold bg-[#1543a3] text-white`
    : `${baseCls} font-medium text-[#495057] hover:bg-white`;
  btnElig.className = isEligibleGroup
    ? `${baseCls} font-bold bg-[#00835f] text-white`
    : `${baseCls} font-semibold text-[#00835f] hover:bg-white`;
  if (btnPre) {
    btnPre.className = isPreSpec
      ? `${baseCls} font-bold bg-[#d9480f] text-white`
      : `${baseCls} font-semibold text-[#d9480f] hover:bg-white`;
  }
}

function selectTopLiveMode(mode) {
  if (mode === 'prespec') {
    currentFilters.stage = '사전규격';
    document.querySelectorAll('.filter-stage-chip').forEach(btn => {
      const isTarget = btn.getAttribute('data-stage') === '사전규격';
      btn.classList.toggle('active', isTarget);
      btn.classList.toggle('font-semibold', isTarget);
    });
    setLiveEligibilityFilter('all');
    return;
  }
  if (currentFilters.stage === '사전규격') {
    currentFilters.stage = '전체';
    document.querySelectorAll('.filter-stage-chip').forEach(btn => {
      const isTarget = btn.getAttribute('data-stage') === '전체';
      btn.classList.toggle('active', isTarget);
      btn.classList.toggle('font-semibold', isTarget);
    });
  }
  setLiveEligibilityFilter(mode === 'eligible' ? 'eligible' : 'all');
}

function setLiveEligibilityFilter(mode) {
  currentLiveEligibilityFilter = mode;

  if (currentFilters.stage === '사전규격' && mode !== 'all' && mode !== 'check_doc') {
    currentFilters.stage = '전체';
    document.querySelectorAll('.filter-stage-chip').forEach(btn => {
      const isTarget = btn.getAttribute('data-stage') === '전체';
      btn.classList.toggle('active', isTarget);
      btn.classList.toggle('font-semibold', isTarget);
    });
  }

  // 상단 3단 메인 토글(전체 | 지원가능 | 사전규격) 스타일 갱신
  syncTopLiveToggleStyles();

  // 세부 상태 칩 스타일 갱신
  document.querySelectorAll('.elig-chip').forEach(btn => {
    const m = btn.getAttribute('data-elig-mode');
    const isAct = m === mode;
    btn.classList.toggle('active', isAct);
    if (isAct) {
      if (m === 'eligible' || m === 'eligible_nationwide' || m === 'eligible_gyeonggi') {
        btn.className = 'elig-chip active shrink-0 px-2.5 py-1 rounded text-[11px] font-bold border border-[#00835f] bg-[#00835f] text-white';
      } else if (m === 'ineligible') {
        btn.className = 'elig-chip active shrink-0 px-2.5 py-1 rounded text-[11px] font-bold border border-[#c92a2a] bg-[#c92a2a] text-white';
      } else if (m === 'partial_joint') {
        btn.className = 'elig-chip active shrink-0 px-2.5 py-1 rounded text-[11px] font-bold border border-[#d97706] bg-[#d97706] text-white';
      } else {
        btn.className = 'elig-chip active shrink-0 px-2.5 py-1 rounded text-[11px] font-semibold border border-[#1543a3] bg-[#eef4ff] text-[#1543a3]';
      }
    } else {
      if (m === 'eligible') {
        btn.className = 'elig-chip shrink-0 px-2.5 py-1 rounded text-[11px] border border-[#b2e7d7] bg-[#e6f6f1] text-[#00835f] font-semibold';
      } else {
        btn.className = 'elig-chip shrink-0 px-2.5 py-1 rounded text-[11px] border border-[#dee2e6] bg-white text-[#495057]';
      }
    }
  });

  pagination.page = 1;
  renderProjectsList();
}

function setLiveRegionFilter(mode) {
  currentLiveRegionFilter = mode;
  const sel = document.getElementById('select-live-region');
  if (sel && !mode.startsWith('sido:')) sel.value = 'all';
  document.querySelectorAll('.live-rgn-chip').forEach(btn => {
    const isAct = btn.getAttribute('data-live-rgn') === mode;
    btn.classList.toggle('active', isAct);
    if (isAct) {
      btn.className = 'live-rgn-chip active shrink-0 px-2.5 py-1 rounded text-xs font-semibold border border-[#1543a3] bg-[#eef4ff] text-[#1543a3]';
    } else {
      btn.className = 'live-rgn-chip shrink-0 px-2.5 py-1 rounded text-xs border border-[#dee2e6] bg-white text-[#495057]';
    }
  });
  pagination.page = 1;
  renderProjectsList();
}

function setLiveRegionSelect(val) {
  if (!val || val === 'all') {
    setLiveRegionFilter('all');
    return;
  }
  currentLiveRegionFilter = val;
  document.querySelectorAll('.live-rgn-chip').forEach(btn => {
    btn.classList.remove('active');
    btn.className = 'live-rgn-chip shrink-0 px-2.5 py-1 rounded text-xs border border-[#dee2e6] bg-white text-[#495057]';
  });
  pagination.page = 1;
  renderProjectsList();
}

function setLiveKeywordFilter(kw) {
  currentLiveKeywordFilter = kw;
  document.querySelectorAll('.live-kw-chip').forEach(btn => {
    const isAct = btn.getAttribute('data-live-kw') === kw;
    btn.classList.toggle('active', isAct);
    if (isAct) {
      btn.className = 'live-kw-chip active shrink-0 px-2.5 py-1 rounded text-xs font-semibold border border-[#1543a3] bg-[#eef4ff] text-[#1543a3]';
    } else {
      btn.className = 'live-kw-chip shrink-0 px-2.5 py-1 rounded text-xs border border-[#dee2e6] bg-white text-[#495057]';
    }
  });
  pagination.page = 1;
  renderProjectsList();
}

function setLiveQuickFilter(filter) {
  currentLiveQuickFilter = filter;
  document.querySelectorAll('.live-chip').forEach(btn => {
    const isAct = btn.getAttribute('data-live-filter') === filter;
    btn.classList.toggle('active', isAct);
    if (isAct) {
      btn.className = 'live-chip active shrink-0 px-3 py-1 rounded-full border border-cyan-300 text-cyan-900 bg-cyan-100 font-bold';
    } else {
      btn.className = 'live-chip shrink-0 px-3 py-1 rounded-full border border-slate-200 text-slate-700';
    }
  });
  pagination.page = 1;
  renderProjectsList();
}

function openOpenApiKeyModal() {
  const modal = document.getElementById('modal-openapi-key');
  if (!modal) return;
  const savedKey = localStorage.getItem('koneps_openapi_key') || '';
  const keyInput = document.getElementById('input-openapi-servicekey');
  if (keyInput) keyInput.value = savedKey;
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('modal-open'), 10);
}

function closeOpenApiKeyModal(event) {
  if (event && event.target !== event.currentTarget) return;
  const modal = document.getElementById('modal-openapi-key');
  if (!modal) return;
  modal.classList.remove('modal-open');
  setTimeout(() => modal.classList.add('hidden'), 200);
}

async function executeOpenApiRefresh() {
  const keyInput = document.getElementById('input-openapi-servicekey');
  const serviceKey = keyInput ? keyInput.value.trim() : '';

  if (serviceKey) {
    localStorage.setItem('koneps_openapi_key', serviceKey);
  }

  const statusEl = document.getElementById('openapi-refresh-status');
  const btn = document.getElementById('btn-submit-openapi-refresh');
  if (statusEl) {
    statusEl.innerText = serviceKey
      ? '⏳ 입력된 인증키로 나라장터 조달청 서버에서 최신 공간정보 공고를 수신하는 중입니다...'
      : '⏳ 서버 환경변수 기본 인증키로 나라장터 조달청 서버에서 최신 공간정보 공고를 수신하는 중입니다...';
    statusEl.classList.remove('hidden');
  }
  if (btn) btn.disabled = true;

  try {
    const res = await fetch('/api/bids/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceKey: serviceKey || undefined,
        keyword: document.getElementById('input-openapi-keyword')?.value || LIVE_SEARCH_KEYWORDS.join(','),
        maxPages: parseInt(document.getElementById('select-openapi-pages')?.value || '3', 10)
      })
    });
    const result = await res.json();
    if (result.success) {
      if (statusEl) statusEl.innerText = result.message;
      await fetchLiveBids();
      renderProjectsList();
      setTimeout(() => closeOpenApiKeyModal(), 1200);
    } else {
      if (statusEl) statusEl.innerText = `오류: ${result.message}`;
    }
  } catch (err) {
    if (statusEl) statusEl.innerText = `통신 실패: ${err.message}`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function restoreDefaultLiveBids() {
  await fetchLiveBids();
  renderProjectsList();
  closeOpenApiKeyModal();
}


// =========================================================================
// [조달청 02 OpenAPI 연계] 실시간 첨부파일 및 공동도급 정보 로더
// =========================================================================
async function loadModalAttachments(noticeNo, ord = '000', projectObj = null) {
  const atchList = document.getElementById('modal-atch-list');
  const atchBadge = document.getElementById('modal-atch-status-badge');
  const jointBox = document.getElementById('modal-joint-contract-box');
  const jointText = document.getElementById('modal-joint-contract-text');

  if (!atchList) return;

  atchList.innerHTML = '<div class="text-slate-400 text-xs italic">조달청 02 첨부파일을 조회 중입니다...</div>';
  if (atchBadge) {
    atchBadge.className = 'px-2 py-0.5 text-[10px] font-bold rounded-full bg-slate-100 text-slate-600 border border-slate-300';
    atchBadge.innerText = '조회중...';
  }
  if (jointBox) jointBox.classList.add('hidden');

  // 사전규격 공고는 API 응답의 specDocFiles(규격서 첨부파일 1~5)를 즉시 표출
  if (projectObj && (projectObj.isPreSpec || projectObj.stageType === '사전규격')) {
    const specFiles = Array.isArray(projectObj.specDocFiles) ? projectObj.specDocFiles : [];
    if (specFiles.length > 0) {
      if (atchBadge) {
        atchBadge.className = 'px-2 py-0.5 text-[10px] font-bold rounded-full bg-[#fff4e6] text-[#d9480f] border border-[#ffd8a8]';
        atchBadge.innerText = `사전규격서 ${specFiles.length}건 확인`;
      }
      atchList.innerHTML = specFiles.map(f => `
       <div class="flex items-center justify-between p-2 rounded-xl bg-white border border-[#ffd8a8] hover:border-[#d9480f] transition-colors shadow-2xs">
         <div class="flex items-center space-x-2 truncate mr-2">
           <span class="px-1.5 py-0.5 text-[10px] font-bold rounded border bg-[#fff4e6] text-[#d9480f] border-[#ffd8a8] shrink-0">사전규격서</span>
           <span class="truncate text-xs font-medium text-slate-800" title="${f.realFileName || f.fileName}">${f.realFileName || f.fileName}</span>
         </div>
         <a href="${f.fileUrl}" target="_blank" download class="px-3 py-1.5 text-xs font-bold bg-[#d9480f] hover:bg-[#b53a0a] text-white rounded transition-colors shrink-0 flex items-center space-x-1">
           <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
           <span>다운로드</span>
         </a>
       </div>
     `).join('');
    } else {
      if (atchBadge) {
        atchBadge.className = 'px-2 py-0.5 text-[10px] font-medium rounded-full bg-slate-100 text-slate-500 border border-slate-200';
        atchBadge.innerText = '규격서 미첨부';
      }
      atchList.innerHTML = '<div class="text-xs text-slate-500 p-2.5 bg-white rounded border border-slate-200">등록된 사전규격 첨부파일이 없습니다. 나라장터 사전규격 화면에서 원문을 확인하세요.</div>';
    }
    return;
  }

  const cleanNo = (noticeNo || '').split('-')[0];
  const cleanOrd = (ord || '000').split('-').pop();

  try {
    // 1. 첨부파일 조회
    const resAtch = await fetch(`/api/bids/attachments?bidNtceNo=${cleanNo}&bidNtceOrd=${cleanOrd}`, { cache: 'no-store' });
    if (resAtch.ok) {
      const atchData = await resAtch.json();
      const files = atchData.data || [];

      if (files.length > 0) {
        if (atchBadge) {
          atchBadge.className = 'px-2 py-0.5 text-[10px] font-bold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300';
          atchBadge.innerText = `${files.length}건 첨부서류 확인`;
        }

        atchList.innerHTML = files.map(f => {
          const isDoc = (f.docType || '').includes('과업') || (f.fileName || '').includes('과업') || (f.fileName || '').includes('규격');
          const isNotice = (f.docType || '').includes('공고') || (f.fileName || '').includes('공고');
          const badgeColor = isDoc
            ? 'bg-indigo-100 text-indigo-700 border-indigo-200'
            : (isNotice ? 'bg-cyan-100 text-cyan-700 border-cyan-200' : 'bg-slate-100 text-slate-700 border-slate-200');

          return `
 <div class="flex items-center justify-between p-2 rounded-xl bg-white border border-cyan-100 hover:border-cyan-300 transition-colors shadow-2xs">
 <div class="flex items-center space-x-2 truncate mr-2">
 <span class="px-1.5 py-0.5 text-[10px] font-bold rounded border ${badgeColor} shrink-0">${f.docType}</span>
 <span class="truncate text-xs font-medium text-slate-800" title="${f.fileName}">${f.fileName}</span>
 </div>
 <a href="${f.fileUrl}" target="_blank" download class="px-2.5 py-1 text-[11px] font-bold bg-[#1543a3] hover:bg-[#0f3282] text-white rounded transition-colors shrink-0 flex items-center space-x-1 font-bold text-xs px-3 py-1.5">
 <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
 <span>다운로드</span>
 </a>
 </div>
 `;
        }).join('');
      } else {
        if (atchBadge) {
          atchBadge.className = 'px-2 py-0.5 text-[10px] font-medium rounded-full bg-slate-100 text-slate-500 border border-slate-200';
          atchBadge.innerText = '별도첨부 없음';
        }
        atchList.innerHTML = `
 <div class="text-xs text-slate-500 p-2.5 bg-white/70 rounded-xl border border-slate-100 flex items-center justify-between">
 <span>나라장터 본문 공고문 또는 전자서명 첨부파일 참조</span>
 <a href="https://www.g2b.go.kr" target="_blank" class="text-cyan-700 underline font-semibold text-[11px]">나라장터 원문보기</a>
 </div>
 `;
      }
    }

    // 2. 공동도급/가산지역 정보 조회
    const resJoint = await fetch(`/api/bids/joint-contract?bidNtceNo=${cleanNo}&bidNtceOrd=${cleanOrd}`, { cache: 'no-store' });
    if (resJoint.ok) {
      const jointData = await resJoint.json();
      const joints = jointData.jointContract || [];
      const incentives = jointData.incentiveRegion || [];

      let infoParts = [];
      if (joints.length > 0) {
        joints.forEach(j => {
          if (j.dutyRgnNm || j.dutyRate) {
            infoParts.push(`의무지역: ${j.dutyRgnNm || '해당지역'} (비율: ${j.dutyRate || '-'}%)`);
          }
        });
      }
      if (incentives.length > 0) {
        incentives.forEach(inc => {
          if (inc.incentiveRgnNm) {
            infoParts.push(`가산지역: ${inc.incentiveRgnNm}`);
          }
        });
      }

      if (infoParts.length > 0 && jointBox && jointText) {
        jointBox.classList.remove('hidden');
        jointText.innerText = infoParts.join(' | ');
      }
    }
  } catch (err) {
    console.error('loadModalAttachments error:', err);
    if (atchList) {
      atchList.innerHTML = '<div class="text-slate-400 text-xs italic">첨부서류 정보를 불러오지 못했습니다.</div>';
    }
  }
}
