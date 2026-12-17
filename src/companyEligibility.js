/**
 * 자사 보유 업등록 코드(14종) + 직접생산확인증명서(3종) + 본사 소재지(경기도 고양시) 기반
 * 조달청 입찰 지원 가능 여부 정밀 판정 엔진
 * 출처: 업등록_및_코드_261125.xlsx & 보유 업종(항공기사용사업·초경량비행장치사용사업 추가) & 자사 본사(경기도 고양시)
 */

const COMPANY_PROFILE = {
  headquartersSido: '경기도',
  headquartersSigungu: '고양시',
  headquartersLabel: '경기도 고양시',
  hasSmeCertificate: true,
  enterpriseTier: 'medium', // 중기업 (중소기업 제한 충족, 소기업·소상공인 한정 불가)
  smeCertLabel: '중소기업(중기업) 확인서 보유'
};

const COMPANY_LICENSES = [
  // 측량업 (7종)
  { category: '측량업', code: '5021', name: '측량업(측지측량업)', shortName: '측지측량업' },
  { category: '측량업', code: '5022', name: '측량업(지적측량업)', shortName: '지적측량업' },
  { category: '측량업', code: '5026', name: '측량업(기타-항공촬영업)', shortName: '항공촬영업' },
  { category: '측량업', code: '5027', name: '측량업(기타-공간영상도화업)', shortName: '공간영상도화업' },
  { category: '측량업', code: '5028', name: '측량업(기타-영상처리업)', shortName: '영상처리업' },
  { category: '측량업', code: '5029', name: '측량업(기타-수치지도제작업)', shortName: '수치지도제작업' },
  { category: '측량업', code: '5031', name: '측량업(기타-지하시설물측량업)', shortName: '지하시설물측량업' },
  // 항공·드론사업 (2종)
  { category: '항공·드론사업', code: '1259', name: '항공기사용사업', shortName: '항공기사용사업' },
  { category: '항공·드론사업', code: '6039', name: '초경량비행장치사용사업', shortName: '초경량비행장치사용사업' },
  // 학술·연구용역 (1종)
  { category: '학술연구', code: '1169', name: '학술.연구용역', shortName: '학술·연구용역' },
  // 소프트웨어사업자 (4종)
  { category: 'SW사업자', code: '1468', name: '컴퓨터관련 서비스사업', shortName: '컴퓨터관련서비스' },
  { category: 'SW사업자', code: '1426', name: '패키지소프트웨어 개발·공급사업', shortName: '패키지SW개발' },
  { category: 'SW사업자', code: '1469', name: '디지털콘텐츠 개발서비스사업', shortName: '디지털콘텐츠개발' },
  { category: 'SW사업자', code: '1470', name: '데이터베이스 제작 및 검색서비스사업', shortName: 'DB제작·검색' }
];

const COMPANY_DIRECT_PRODUCTS = [
  { category: '직접생산확인', code: '8115169901', name: '공간정보DB구축서비스', shortName: '공간정보DB구축' },
  { category: '직접생산확인', code: '8111159901', name: '정보시스템개발서비스', shortName: '정보시스템개발' },
  { category: '직접생산확인', code: '8111159801', name: '패키지소프트웨어개발및도입서비스', shortName: '패키지SW개발및도입' }
];

const COMPANY_LICENSE_CODE_SET = new Set(COMPANY_LICENSES.map(l => l.code));
const COMPANY_DIRECT_PRODUCT_CODE_SET = new Set(COMPANY_DIRECT_PRODUCTS.map(d => d.code));

function extractPermittedCodes(permittedStr) {
  if (!permittedStr) return [];
  const matches = String(permittedStr).match(/\/(\d{4})/g) || [];
  return matches.map(m => m.slice(1));
}

function isJointContractAllowed(bid) {
  const jointMthd = String(bid?.cmmnSpldmdMethdNm || '');
  return Boolean(jointMthd) && !jointMthd.includes('불허') && !jointMthd.includes('(없음)');
}

/**
 * 자사 본사(경기도) 기준 지역제한 충족 판정
 */
function evaluateRegionForCompany(bid) {
  const rgns = Array.isArray(bid?.prtcptPsblRgns) ? bid.prtcptPsblRgns.map(r => String(r).trim()).filter(Boolean) : [];
  if (rgns.length === 0) {
    return {
      status: 'ok_nationwide',
      ok: true,
      label: '전국 (제한없음)',
      shortLabel: '전국',
      regions: []
    };
  }

  const sido = COMPANY_PROFILE.headquartersSido; // '경기도'
  const sigungu = COMPANY_PROFILE.headquartersSigungu;

  // 1. 참가가능지역에 '경기도' 광역 전체가 포함된 경우 -> 100% 충족
  if (rgns.some(r => r === sido)) {
    return {
      status: 'ok_sido',
      ok: true,
      label: `${sido} 본사 충족`,
      shortLabel: sido,
      regions: rgns
    };
  }

  // 2. '경기도 ○○시/군' 등 기초 지자체 단위 제한이 포함된 경우
  const sameSidoSubRgns = rgns.filter(r => r.startsWith(sido + ' '));
  if (sameSidoSubRgns.length > 0) {
    if (sigungu && sameSidoSubRgns.some(r => r.includes(sigungu))) {
      const matchedSub = sameSidoSubRgns.find(r => r.includes(sigungu)) || sameSidoSubRgns[0];
      return {
        status: 'ok_sigungu',
        ok: true,
        label: `${sido} ${sigungu} 본사 충족`,
        shortLabel: matchedSub,
        regions: rgns
      };
    }
    if (!sigungu) {
      return {
        status: 'check_sigungu',
        ok: false,
        label: `경기도 시·군 제한 (${sameSidoSubRgns.join(', ')})`,
        shortLabel: sameSidoSubRgns[0],
        regions: rgns
      };
    }
    // 본사 시·군(고양시)이 확정되어 있고 해당 제한 시·군에 포함되지 않으면 타지역 제한 판정으로 진행
  }

  // 3. 타 시·도 지역제한 (경상북도, 전북특별자치도, 강원특별자치도 등)
  const jointAllowed = isJointContractAllowed(bid);
  const memberRgnRestricted = bid?.cmmnSpldmdCorpRgnLmtYn === 'Y';
  const rgnSummary = rgns.length > 2 ? `${rgns[0]} 외 ${rgns.length - 1}곳` : rgns.join(', ');

  if (jointAllowed && !memberRgnRestricted) {
    return {
      status: 'other_region_joint',
      ok: false,
      label: `타지역 제한 (${rgnSummary}) · 공동수급 검토`,
      shortLabel: rgnSummary,
      regions: rgns
    };
  }

  return {
    status: 'blocked_region',
    ok: false,
    label: `타지역 제한 (${rgnSummary})`,
    shortLabel: rgnSummary,
    regions: rgns
  };
}

/**
 * 조달청 공식 입찰자격(업종제한 + 참가가능지역)과
 * 자사 보유 업종코드 14종 + 자사 본사(경기도) 정밀 대조
 */
function evaluateCompanyEligibility(bid) {
  // 사전규격공개 단계: 본공고 전환 전이므로 상단 '지원가능' 탭에는 섞지 않고 '사전규격' 탭 전용(status: 'check_doc')으로 유지하되,
  // 첨부 규격서/제안요청서(.hwp/.hwpx/.pdf)에서 추출된 업종·직생은 자사 보유 코드와 정밀 대조하여 표출
  if (bid?.isPreSpec || bid?.stageType === '사전규격') {
    const preLics = Array.isArray(bid?.licenseLimits) ? bid.licenseLimits : [];
    const preGroups = (bid?.licenseLimitGroups && typeof bid.licenseLimitGroups === 'object') ? bid.licenseLimitGroups : {};
    const preGrpKeys = Object.keys(preGroups).sort((a, b) => Number(a) - Number(b));
    const preDocDps = Array.isArray(bid?.docDirectProducts)
      ? bid.docDirectProducts.map(d => ({ ...d, held: COMPANY_DIRECT_PRODUCT_CODE_SET.has(String(d.code || '').trim()) }))
      : [];

    let matchedCodes = [];
    let missingCodes = [];
    let satisfiedGroupNo = null;
    let preSpecMatchState = 'none'; // 'all_held' | 'partial' | 'missing' | 'none'

    if (preLics.length > 0) {
      const groupResults = (preGrpKeys.length > 0 ? preGrpKeys : ['1']).map(gk => {
        const items = preGrpKeys.length > 0 ? (preGroups[gk] || []) : preLics;
        const matched = [];
        const missing = [];
        items.forEach(item => {
          const code = String(item.code || '').trim();
          const shortName = item.shortName || item.name || item.rawName || '';
          const permCodes = extractPermittedCodes(item.permitted);
          if (code && COMPANY_LICENSE_CODE_SET.has(code)) {
            matched.push({ code, name: shortName, rawName: item.rawName, viaCode: code, isSubstitute: false });
          } else {
            const hitPerm = permCodes.find(pc => COMPANY_LICENSE_CODE_SET.has(pc));
            if (hitPerm) {
              matched.push({ code, name: shortName, rawName: item.rawName, viaCode: hitPerm, isSubstitute: true });
            } else {
              missing.push({ code, name: shortName, rawName: item.rawName });
            }
          }
        });
        return { grpNo: gk, total: items.length, matched, missing, ok: items.length > 0 && missing.length === 0 };
      });

      const satisfied = groupResults.find(g => g.ok);
      if (satisfied) {
        satisfiedGroupNo = satisfied.grpNo;
        matchedCodes = satisfied.matched;
        missingCodes = [];
        preSpecMatchState = 'all_held';
      } else {
        groupResults.sort((a, b) => (a.missing.length - b.missing.length) || (b.matched.length - a.matched.length));
        const best = groupResults[0];
        matchedCodes = best.matched;
        missingCodes = best.missing;
        preSpecMatchState = best.matched.length > 0 ? 'partial' : 'missing';
      }
    }

    let label = '사전규격';
    let reason = '사전규격공개 단계 — 규격서 내 업종·직생 미기재 (본공고 시 확정)';
    const dpSummary = preDocDps.length > 0
      ? ` · 직생 ${preDocDps.map(d => `[${d.code}] ${d.name}(${d.held ? '보유' : '미보유'})`).join(', ')}`
      : '';

    const preSizeLimit = bid?.docEnterpriseSizeLimit || null;
    const preSizeNote = preSizeLimit
      ? (preSizeLimit.type === 'small_enterprise' && COMPANY_PROFILE.enterpriseTier !== 'small'
        ? ' · 소기업·소상공인 한정(자사 중기업 미충족)'
        : ' · 중소기업 제한(중기업 확인서 충족)')
      : '';

    if (preSpecMatchState === 'all_held') {
      label = (preSizeLimit?.type === 'small_enterprise' && COMPANY_PROFILE.enterpriseTier !== 'small')
        ? '사전규격 · 소기업제한'
        : '사전규격 · 업종충족';
      reason = `규격서 원문 분석: 추출 업종 ${matchedCodes.length}종 자사 보유 충족${dpSummary}${preSizeNote} (본공고 시 최종 확정)`;
    } else if (preSpecMatchState === 'partial') {
      label = '사전규격 · 미보유포함';
      reason = `규격서 원문 분석: 일부 보유(${matchedCodes.map(m => m.code).join(',')}) / 미보유(${missingCodes.map(m => `[${m.code}] ${m.name}`).join(', ')})${dpSummary}${preSizeNote}`;
    } else if (preSpecMatchState === 'missing') {
      label = '사전규격 · 미보유포함';
      reason = `규격서 원문 분석: 미보유 업종(${missingCodes.map(m => `[${m.code}] ${m.name}`).join(', ')})${dpSummary}${preSizeNote}`;
    } else if (preDocDps.length > 0) {
      label = '사전규격 · 직생확인';
      reason = `규격서 원문 분석: 업종 미기재${dpSummary}${preSizeNote} (본공고 시 최종 확정)`;
    } else if (preSizeLimit?.type === 'small_enterprise' && COMPANY_PROFILE.enterpriseTier !== 'small') {
      label = '사전규격 · 소기업제한';
      reason = `규격서 원문 분석: 업종 미기재${preSizeNote} (본공고 시 최종 확정)`;
    }

    return {
      status: 'check_doc',
      ineligibleType: null,
      preSpecMatchState,
      label,
      reason,
      satisfiedGroupNo,
      matchedCodes,
      missingCodes,
      hasRegionLimit: Boolean(bid?.regionRestrictedInDoc),
      needsDirectProdCheck: preDocDps.length > 0,
      licenseSource: bid?.licenseSource || (preLics.length > 0 ? 'spec_doc' : 'prespec_none'),
      noticeSourceFile: bid?.noticeSourceFile || null,
      docDirectProducts: preDocDps,
      docEnterpriseSizeLimit: preSizeLimit,
      regionStatus: 'prespec',
      regionLabel: bid?.regionRestrictedInDoc ? '규격서 내 지역제한 문구 있음 (본공고 확정)' : '사전규격 (본공고 시 확정)',
      companySido: COMPANY_PROFILE.headquartersSido
    };
  }

  const licList = Array.isArray(bid?.licenseLimits) ? bid.licenseLimits : [];
  const groups = (bid?.licenseLimitGroups && typeof bid.licenseLimitGroups === 'object') ? bid.licenseLimitGroups : {};
  const grpKeys = Object.keys(groups).sort((a, b) => Number(a) - Number(b));
  const hasRegionLimit = Array.isArray(bid?.prtcptPsblRgns) && bid.prtcptPsblRgns.length > 0;
  const needsDirectProdCheck = bid?.prdctClsfcLmtYn === 'Y';
  const jointAllowed = isJointContractAllowed(bid);
  const jointMthd = String(bid?.cmmnSpldmdMethdNm || '');

  // 1단계: 지역제한 판정 (경기도 본사 기준)
  const regionEval = evaluateRegionForCompany(bid);

  // 2단계: 업종코드 판정 (그룹 내 AND / 그룹 간 OR / 허용업종 대체)
  let licStatus = 'check_doc'; // 'ok' | 'partial' | 'none' | 'check_doc'
  let satisfiedGroupNo = null;
  let matchedCodes = [];
  let missingCodes = [];
  let totalReq = 0;

  if (licList.length > 0) {
    const groupResults = (grpKeys.length > 0 ? grpKeys : ['1']).map(gk => {
      const items = grpKeys.length > 0 ? (groups[gk] || []) : licList;
      const matched = [];
      const missing = [];

      items.forEach(item => {
        const code = String(item.code || '').trim();
        const shortName = item.shortName || item.name || item.rawName || '';
        const permCodes = extractPermittedCodes(item.permitted);

        if (code && COMPANY_LICENSE_CODE_SET.has(code)) {
          matched.push({ code, name: shortName, rawName: item.rawName, viaCode: code, isSubstitute: false });
        } else {
          const hitPerm = permCodes.find(pc => COMPANY_LICENSE_CODE_SET.has(pc));
          if (hitPerm) {
            matched.push({ code, name: shortName, rawName: item.rawName, viaCode: hitPerm, isSubstitute: true });
          } else {
            missing.push({ code, name: shortName, rawName: item.rawName });
          }
        }
      });

      return {
        grpNo: gk,
        total: items.length,
        matched,
        missing,
        ok: items.length > 0 && missing.length === 0
      };
    });

    const satisfied = groupResults.find(g => g.ok);
    if (satisfied) {
      licStatus = 'ok';
      satisfiedGroupNo = satisfied.grpNo;
      matchedCodes = satisfied.matched;
      missingCodes = [];
      totalReq = satisfied.total;
    } else {
      groupResults.sort((a, b) => (a.missing.length - b.missing.length) || (b.matched.length - a.matched.length));
      const best = groupResults[0];
      licStatus = best.matched.length > 0 ? 'partial' : 'none';
      matchedCodes = best.matched;
      missingCodes = best.missing;
      totalReq = best.total;
    }
  }

  // 3단계: 업종 + 지역 통합 최종 판정
  const docDirectProducts = Array.isArray(bid?.docDirectProducts)
    ? bid.docDirectProducts.map(d => ({ ...d, held: COMPANY_DIRECT_PRODUCT_CODE_SET.has(String(d.code || '').trim()) }))
    : [];
  const licenseSource = bid?.licenseSource || (licList.length > 0 ? 'koneps_api' : 'none');

  const baseMeta = {
    satisfiedGroupNo,
    matchedCodes,
    missingCodes,
    hasRegionLimit,
    needsDirectProdCheck,
    licenseSource,
    noticeSourceFile: bid?.noticeSourceFile || null,
    docDirectProducts,
    docEnterpriseSizeLimit: bid?.docEnterpriseSizeLimit || null,
    regionStatus: regionEval.status,
    regionLabel: regionEval.label,
    companySido: COMPANY_PROFILE.headquartersSido,
    companySigungu: COMPANY_PROFILE.headquartersSigungu,
    companyHqLabel: COMPANY_PROFILE.headquartersLabel
  };

  // (A) 타지역 제한 + 공동수급 불가 -> 업종과 무관하게 즉시 지원 불가
  if (regionEval.status === 'blocked_region') {
    const licNote = licStatus === 'ok'
      ? '업종은 충족하나 '
      : (missingCodes.length > 0 ? `미보유 업종(${missingCodes.map(m => `[${m.code}] ${m.name}`).join(', ')}) 및 ` : '');
    return {
      ...baseMeta,
      status: 'ineligible',
      ineligibleType: 'region',
      label: '지원 불가',
      reason: `${licNote}타지역 투찰제한(${regionEval.shortLabel} · 자사 본사 ${COMPANY_PROFILE.headquartersLabel} · 공동수급불허)`
    };
  }

  // (A-2) 소기업·소상공인 한정 공고 -> 자사 중기업으로 참여 불가
  const sizeLimit = bid?.docEnterpriseSizeLimit || null;
  if (sizeLimit && sizeLimit.type === 'small_enterprise' && COMPANY_PROFILE.enterpriseTier !== 'small') {
    const licSummaryNote = licStatus === 'ok'
      ? `업종(${totalReq}/${totalReq})은 충족하나 `
      : (missingCodes.length > 0 ? `미보유 업종(${missingCodes.map(m => `[${m.code}] ${m.name}`).join(', ')}) 및 ` : '');
    return {
      ...baseMeta,
      status: 'ineligible',
      ineligibleType: 'enterprise_size',
      label: '지원 불가',
      reason: `${licSummaryNote}소기업·소상공인 한정 입찰 (자사 기업구분: 중기업 — 참여 불가)`
    };
  }

  // (B) 업종 100% 충족
  if (licStatus === 'ok') {
    const subNote = matchedCodes.some(m => m.isSubstitute) ? ' (허용대체 포함)' : '';
    const srcNote = licenseSource === 'notice_doc' ? ' [공고문 원문 확인]' : '';
    let dpNote = '';
    if (docDirectProducts.length > 0) {
      const heldDp = docDirectProducts.filter(d => d.held);
      const missingDp = docDirectProducts.filter(d => !d.held);
      if (missingDp.length === 0) {
        dpNote = ` · 직생(${heldDp.map(d => d.code).join(',')}) 보유 충족`;
      } else if (heldDp.length > 0) {
        dpNote = ` · 직생 일부보유(${heldDp.map(d => d.code).join(',')}) / 미보유(${missingDp.map(d => d.name).join(',')}) 확인`;
      } else {
        dpNote = ` · 직생 미보유(${missingDp.map(d => d.code + ' ' + d.name).join(',')}) 공고문 확인`;
      }
    } else if (needsDirectProdCheck) {
      dpNote = ' · 직생(세부품명) 공고서 확인';
    }

    const sizeNote = (sizeLimit && sizeLimit.type === 'sme')
      ? ' · 중소기업 제한 (중기업 확인서 충족)'
      : '';

    if (regionEval.ok) {
      // 전국, 경기도 전역, 또는 경기도 고양시 본사 충족 -> 확실한 지원 가능!
      const rgnTag = regionEval.status === 'ok_sigungu'
        ? `${COMPANY_PROFILE.headquartersLabel} 본사 충족`
        : (regionEval.status === 'ok_sido' ? '경기도 본사 충족' : '전국(제한없음)');
      return {
        ...baseMeta,
        status: 'eligible',
        ineligibleType: null,
        label: '지원 가능',
        reason: `업종 ${totalReq}/${totalReq} 충족${subNote}${srcNote} + ${rgnTag}${dpNote}${sizeNote}`
      };
    }

    if (regionEval.status === 'check_sigungu') {
      // 경기도 내 시·군 제한 (예: 경기도 이천시, 경기도 고양시)
      return {
        ...baseMeta,
        status: 'check_doc',
        ineligibleType: null,
        label: '시·군 확인',
        reason: `업종 ${totalReq}/${totalReq} 충족 · ${regionEval.label} (당사 본사 시·군 일치 시 지원 가능)${dpNote}`
      };
    }

    if (regionEval.status === 'other_region_joint') {
      return {
        ...baseMeta,
        status: 'partial_joint',
        ineligibleType: null,
        label: '공동수급 검토',
        reason: `업종 ${totalReq}/${totalReq} 충족 · 타지역 제한(${regionEval.shortLabel})이나 공동수급(${jointMthd}) 허용`
      };
    }
  }

  // (C) 전산 업종코드 미등록 (공고서 확인 필요)
  if (licStatus === 'check_doc') {
    if (regionEval.ok) {
      const rgnTag = regionEval.status === 'ok_sigungu'
        ? `${COMPANY_PROFILE.headquartersLabel} 본사 충족`
        : (regionEval.status === 'ok_sido' ? '경기도 본사 충족' : '전국(제한없음)');
      return {
        ...baseMeta,
        status: 'check_doc',
        ineligibleType: null,
        label: '공고서 확인',
        reason: `${rgnTag} · 전산 업종코드 미등록 (첨부 공고문 제4조 입찰참가자격 확인 필요)`
      };
    }
    if (regionEval.status === 'check_sigungu') {
      return {
        ...baseMeta,
        status: 'check_doc',
        ineligibleType: null,
        label: '공고서·시군 확인',
        reason: `${regionEval.label} · 전산 업종코드 미등록 (시·군 소재지 및 공고문 제4조 확인 필요)`
      };
    }
    if (regionEval.status === 'other_region_joint') {
      return {
        ...baseMeta,
        status: 'partial_joint',
        ineligibleType: null,
        label: '공동수급 검토',
        reason: `타지역 제한(${regionEval.shortLabel}) · 공동수급(${jointMthd}) 및 공고문 업종요건 확인 필요`
      };
    }
  }

  // (D) 업종 일부 보유 + 공동수급 허용 + 지역 가능
  if (licStatus === 'partial' && jointAllowed && (regionEval.ok || regionEval.status === 'other_region_joint')) {
    const rgnWarn = regionEval.status === 'other_region_joint' ? ` · 타지역(${regionEval.shortLabel})` : '';
    return {
      ...baseMeta,
      status: 'partial_joint',
      ineligibleType: null,
      label: '공동수급 검토',
      reason: `업종 ${matchedCodes.length}/${totalReq} 보유 · 부족(${missingCodes.map(m => `[${m.code}] ${m.name}`).join(', ')}) — 공동수급(${jointMthd}) 검토${rgnWarn}`
    };
  }

  // (E) 미보유 필수 업종 포함 -> 지원 불가
  return {
    ...baseMeta,
    status: 'ineligible',
    ineligibleType: 'license',
    label: '지원 불가',
    reason: `미보유 필수 업종: ${missingCodes.map(m => m.code ? `[${m.code}] ${m.name}` : m.name).join(', ')}`
  };
}

module.exports = {
  COMPANY_PROFILE,
  COMPANY_LICENSES,
  COMPANY_DIRECT_PRODUCTS,
  COMPANY_LICENSE_CODE_SET,
  evaluateRegionForCompany,
  evaluateCompanyEligibility
};
