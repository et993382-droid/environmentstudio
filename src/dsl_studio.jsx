import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  RAW_TYPES, humanizeField, fieldLabel, prettyLabel, prettyState, prettyValue, prettyName,
  entityLabel, workflowLabel, envToText, normalizeEnv, applyPricing, repriceEnv,
  computeQuote, formatWon, breakdownText, priceSpecSummary, ruleNoteLines,
  configLabel, configValueHint, bookingInputLines,
  encodeState, decodeState, sameValue, objectParticle,
} from "./env_engine.js";
import {
  STORES_KEY, createStoreRepository, normalizeStoreCode, storeCodeError, isValidStoreCode,
  generateStoreCode, pinError,
} from "./store_repository.js";
import { parseYaml } from "./yaml_lite.js";
import {
  buildBlockedSlot, blockedSlotOnDate, blockedSlotLabel, isCancelledStatus, normalizeStatus,
  validateBookingCandidate, parseSlotKey, parseDateToken, WEEKDAY_NAMES,
} from "../aws/booking_ops.mjs";
import {
  storeGuestUrl, storeAdminUrl, qrSvgDataUrl, downloadQrPng, qrFileName,
} from "./qr_code.js";
import { planRuleChange, RULE_EXAMPLES } from "./rule_nlp.js";

const C = {
  bg:"#F4F5F2", panel:"#FFFFFF", ink:"#1A1B18", muted:"#6E6F68", faint:"#9B9C94",
  line:"#E7E8E2", lineSoft:"#F0F1EC", nav:"#1A1B18",
  em:"#12866B", emL:"#E4F3EE", emD:"#0B5C49",
  ai:"#6D4AE0", aiL:"#EFEAFB",
  amber:"#B4791F", amberL:"#F7EFDC",
  warn:"#B4441F", warnL:"#FBEDE7",
  blue:"#2F6FB0", blueL:"#E6F0F9",
};
const KR="'Pretendard','Apple SD Gothic Neo','Malgun Gothic',system-ui,sans-serif";
const MONO="ui-monospace,'SF Mono',Menlo,monospace";

// 가맹점 저장소: VITE_STORE_API_BASE 가 있으면 원격 API, 없으면 localStorage 멀티테넌트 저장소
const STORE_API_BASE = import.meta.env.VITE_STORE_API_BASE || "";

const GLOBAL_CSS = `*{box-sizing:border-box}button,textarea,input{font-family:${KR}}
  textarea:focus{outline:none;border-color:${C.ink}}
  .fade{animation:fade .3s ease both}@keyframes fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  @keyframes spin{to{transform:rotate(360deg)}}
  @media(prefers-reduced-motion:reduce){.fade{animation:none}}
  .gen:hover:not(:disabled){background:${C.emD}}
  .col::-webkit-scrollbar{width:8px}.col::-webkit-scrollbar-thumb{background:${C.line};border-radius:4px}
  .es-wrap{max-width:1180px;margin:0 auto;padding:18px 20px 50px}
  .es-nav{background:${C.nav};color:#fff;padding:12px 20px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .es-nav-tabs{display:flex;gap:4px;margin-left:12px;flex-wrap:wrap;min-width:0}
  .es-tool-btn{font-size:12px;padding:7px 12px;border-radius:9px;border:1px solid ${C.line};background:#fff;color:${C.ink};font-weight:600;cursor:pointer;white-space:nowrap}
  .es-tool-btn:hover{border-color:${C.em};color:${C.emD}}
  .cfg-input{width:140px}
  .store-badge{font-family:${MONO};font-size:11px;padding:3px 9px;border-radius:99px;background:#2A2C29;color:#D8D9D2;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
  .qr-panel{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px;align-items:start}
  .store-link-row input{min-width:0}
  @media(max-width:640px){
    .es-nav{padding:10px 12px}
    .es-nav-tabs{margin-left:0;width:100%}
    .es-wrap{padding:12px 12px 40px}
    .admin-head{flex-direction:column;align-items:stretch!important}
    .admin-head>div:first-child{flex:0 0 auto!important}
    .admin-tabs{width:100%}
    .admin-tabs button{flex:1 1 auto}
    .booking-actions{width:100%;justify-content:flex-end}
    .cfg-input{width:120px!important;max-width:48vw}
    .adv-grid{grid-template-columns:1fr!important}
    .store-link-row{flex-direction:column;align-items:stretch!important}
    .store-link-row input{width:100%!important;flex:0 0 auto!important;min-height:0!important}
    .qr-panel{grid-template-columns:1fr!important}
    .ops-form{flex-direction:column;align-items:stretch!important}
    .ops-form label,.ops-form input,.ops-form select,.ops-form button{width:100%!important}
    .rule-diff-row{align-items:flex-start!important}
    .booking-edit select,.booking-edit input{max-width:100%}
  }
  @media print{
    body *{visibility:hidden!important}
    .qr-print-card,.qr-print-card *{visibility:visible!important}
    .qr-print-card{position:absolute!important;left:0!important;top:0!important;margin:0!important;box-shadow:none!important;border:none!important;border-radius:0!important;width:100%!important;max-width:none!important}
  }`;

// ?store={code}[&role=admin] — 가맹점(멀티테넌트) 모드
function readStoreParams(){
  try{
    if(typeof window==="undefined") return null;
    const p=new URLSearchParams(window.location.search||"");
    const raw=p.get("store");
    if(!raw) return null;
    return { code: normalizeStoreCode(raw), role: p.get("role")==="admin" ? "admin" : "guest" };
  }catch(_){ return null; }
}

function buildStoreLinks(code){
  const base=(typeof window!=="undefined" ? window.location.origin+window.location.pathname : "");
  return { guest: storeGuestUrl(code, base), admin: storeAdminUrl(code, base) };
}

async function copyText(text){
  try{
    if(typeof navigator!=="undefined" && navigator.clipboard && navigator.clipboard.writeText){
      await navigator.clipboard.writeText(text); return true;
    }
  }catch(_){}
  try{
    const ta=document.createElement("textarea");
    ta.value=String(text); ta.setAttribute("readonly","");
    ta.style.position="fixed"; ta.style.top="-1000px"; ta.style.opacity="0";
    document.body.appendChild(ta); ta.select();
    const ok=document.execCommand("copy"); ta.remove(); return !!ok;
  }catch(_){ return false; }
}

// 가맹점에 저장된 환경 설계(YAML) + 요금 설정(cfgOverride)을 정규화된 환경으로 만든다.
function parseStoreEnv(store){
  try{
    const model=parseYaml((store && store.state && store.state.yaml) || "");
    const env=model && model.environment ? model.environment : null;
    if(!env) return null;
    const nenv0=normalizeEnv(env);
    if(!nenv0) return null;
    return repriceEnv(applyPricing(nenv0), (store.state && store.state.cfgOverride) || {});
  }catch(_){ return null; }
}

const inputStyle={width:"100%",padding:"11px 13px",borderRadius:10,border:`1px solid ${C.line}`,fontSize:14,background:"#fff",color:C.ink};

const EXAMPLES={
  "병원":"이비인후과 예약. 의사는 김민서, 이준호 두 명. 진료는 30분 단위, 초진은 60분. 환자 정보로 이름과 초진/재진 여부를 받는다. 예약은 접수 후 진료, 완료 순서로 흐른다. 진료 24시간 전까지 취소 가능.",
  "호텔":"객실 예약 호텔. 30층에 층당 10개 객실. 1박 12만원, 주말은 20% 인상, VIP 고객은 10% 할인. 고객은 등급을 가진다. 예약 후 체크인, 체크아웃, 청소 순으로 흐른다. 전날까지 무료 취소.",
  "휴가승인":"직원 휴가 승인. 직원은 연차 잔여일수를 가진다. 신청서를 제출하면 팀장 검토 후 인사 검토, 승인 순으로 흐른다. 반려되면 재작성. 결재선은 조직마다 다르다.",
  "물류출고":"상품 출고. 상품은 재고 수량과 안전재고를 가진다. 주문이 들어오면 재고 할당, 피킹, 검수, 출고, 배송완료 순서. 재고 부족하면 백오더. FIFO로 처리하되 VIP 주문은 우선.",
};

// 우리 백엔드 프록시를 부른다. API 키는 브라우저에 절대 두지 않고 서버(Lambda)에만 있다.
// - 로컬 개발: vite proxy가 /api → http://localhost:8787 로 넘김 (proxy-server.js)
// - 배포(S3): VITE_API_BASE (API Gateway URL)로 직접 부름
const API_BASE = import.meta.env.VITE_API_BASE || "";
async function callClaude({system,messages,max=2200}){
  const r=await fetch(`${API_BASE || "/api/claude"}`,{
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({max_tokens:max,system,messages}),
  });
  if(!r.ok){
    let detail=""; try{ detail=(await r.json()).error||""; }catch(_){}
    throw new Error("서버 오류 "+r.status+(detail?`: ${detail}`:""));
  }
  const d=await r.json();
  // Anthropic 응답 형태를 그대로 받되, 서버가 정리해서 text만 줄 수도 있음(둘 다 지원)
  if(typeof d.text==="string") return d.text;
  return (d.content||[]).filter(b=>b.type==="text").map(b=>b.text).join("\n");
}

const SYSTEM=`너는 운영 설명을 Environment DSL(YAML)로 변환한다. 판정/실행은 하지 않고 오직 변환만 한다.
스키마는 정확히 이 형태다. 설명에 없는 값은 지어내지 마라.

environment:
  meta: { name, domain }
  entities:        # 업무에서 참조되는 객체 (환자·고객·직원·상품·주문). 예약 대상이 아니라 '참조되는' 것.
    - { id, fields: [..], states?: { list:[..], transitions:[{from,event,to}] } }  # 이 객체가 상태기계를 소유하면 states
  relationships:   # 두 객체가 만나 생기는 관계 (예약=고객×자원, 할당=주문×상품). 자체 속성/상태 가능.
    - { id, participants:[..], fields:[..], states?: {...} }
  resources:       # 점유/운영 대상 (의사·객실). 없으면 빈 배열.
    - { id, label,
        occupancy: {
          temporal: { unit: none|slot|day|range },   # 언제 점유하나
          allocation: { type: exclusive|quantity, capacity? }  # 어떻게 점유하나
        },
        instances?: [..],           # 구체적 대상 목록. 예: 의사면 [김민서, 이준호]. 이름이 주어지면 반드시 넣는다.
        pattern?: { count?, floors?, roomsPerFloor? },  # 목록이 규칙적이면(객실 30층×10실) 대신 패턴으로
        states?: {...} }
  workflows:
    - { id, steps: [{ name, constraints?: [{key,op,value?}] }] }
  rules:           # Business Rule. type: validation|calculation|transformation|action. Entity/관계 속성 참조.
    - { id, type, when?: [{key,op,value}], then?: {op,target?,value?} }
  configuration:   # 조직마다 다른 설정값 (슬롯길이·할인율·안전재고·결재선·FIFO). 구조 아님, 값.
    { key: value, ... }

occupancy 두 축 (중요):
- temporal.unit = 언제 점유하나:
  · slot  = 날짜+시간 슬롯 (회의실·병원·상담). "30분 단위", 시간 예약.
  · day   = 하루 단위 (행사장·주차 일단위·하루 대관).
  · range = 기간, 체크인~체크아웃 (호텔·게스트하우스·숙박). "2박 3일", 체크인/아웃.
  · none  = 시간 개념 없음 (재고·수량만).
- allocation.type = 어떻게 점유하나:
  · exclusive = 하나가 잡으면 그 자원은 그 시간/기간 동안 독점 (객실·회의실). capacity 보통 1.
  · quantity  = 여러 개를 세어서 차감 (재고·주차면). capacity에 총량(예: 500).
- 예시: 회의실={slot, exclusive} / 호텔={range, exclusive} / 주차장 일단위={day, quantity, capacity:120} / 물류재고={none, quantity, capacity:500}.

규칙:
- 자원의 구체적 대상이 설명에 있으면(의사 이름, 객실 목록 등) 반드시 resource.instances 또는 pattern에 넣는다. 빠뜨리지 마라.
- 개수가 규칙적인 자원은 pattern에 floors·roomsPerFloor(또는 count)를 넣는다. 예: "30층, 층당 10개 객실" → pattern: { floors: 30, roomsPerFloor: 10 } (총 300개). count와 floors×roomsPerFloor를 섞어 서로 다른 숫자를 쓰지 마라.
- "체크인/체크아웃", "N박", "숙박" 같은 말이 있으면 temporal.unit=range. "시간 예약", "30분 단위"면 slot. "하루 대관"이면 day.
- State Machine은 반드시 Owner(entity/relationship/resource 중 하나)에 넣는다. 최상위 states는 쓰지 않는다.
- 슬롯길이/할인율/안전재고/결재선/우선순위 같은 '조직마다 다른 값'은 configuration에 넣는다. rules엔 구조만.
- 가격은 configuration에 기본 금액 키를 하나만 둔다(예: basePrice: 120000). pricePerNight 같은 다른 금액 별칭 키를 함께 넣지 마라.
- 할증·할인은 배수/비율 키로 표현한다(예: weekendRate: 1.2 → 주말 20% 할증, vipDiscount: 0.9 → VIP 10% 할인). 같은 규칙을 configuration과 rules에 중복으로 넣지 마라.
- fields는 가능하면 설명에 나온 한국어를 그대로 쓰거나 {name, type} 형태로 쓴다. "string", "field" 같은 타입 이름을 필드 이름으로 쓰지 마라. 조건 필드는 isFirstVisit, hoursUntilAppointment, grade처럼 뜻이 드러나는 이름을 쓴다.
- workflows.steps와 states.list 이름은 설명에 나온 한국어 단계 이름을 그대로 쓴다(영어 단계명 금지).
- op은 다음만: truthy,falsy,eq,neq,gte,lte,in / then.op은 set,multiply,increment,filter,emit,sort,boost.
- YAML만 출력. 코드펜스(\`\`\`)나 설명 없이 순수 YAML만.`;

/* ══════════════════════════════════════════════
   VALIDATION ENGINE — 결정론적. AI 판단 없음.
   DSL(env)을 읽어 규칙으로만 판정한다. 같은 입력 → 같은 결과.
   반환: [{level:"error"|"warn"|"ok", cat, msg, fix?}]
   ══════════════════════════════════════════════ */
function validate(env){
  if(!env) return {items:[],done:[]};
  const out=[];
  const A=x=>Array.isArray(x)?x:(x?[x]:[]);
  const resources=A(env.resources), rules=A(env.rules), workflows=A(env.workflows);
  const cfg=env.configuration||{};
  const cfgKeys=Object.keys(cfg).map(k=>k.toLowerCase());
  const hasCfg=(...names)=>names.some(n=>cfgKeys.some(k=>k.includes(n.toLowerCase())));
  // 참조 가능한 이름 전부 수집 — 필드뿐 아니라 id/participant/instance/상태도 유효한 참조 대상
  const allFields=new Set();
  const addF=f=>allFields.add(String(typeof f==="string"?f:(f&&(f.name||f.id))||"").toLowerCase());
  [...A(env.entities),...A(env.relationships),...A(env.resources)].forEach(o=>{
    A(o.fields).forEach(addF);
    if(o.id) allFields.add(String(o.id).toLowerCase());      // entity/relationship/resource id
    A(o.participants).forEach(p=>allFields.add(String(p).toLowerCase()));  // 관계 참여자
    A(o.instances).forEach(it=>{ if(it&&it.id)allFields.add(String(it.id).toLowerCase()); });
  });
  // 자원 인스턴스가 가진 속성명(floor, capacity 등)도 참조 가능
  A(env.resources).forEach(r=>A(r.instances).forEach(it=>{ if(it&&typeof it==="object")Object.keys(it).forEach(k=>allFields.add(k.toLowerCase())); }));
  // 흔한 파생/구조 속성 (겹침 검사, 참여 대상 등)
  ["overlap","duration_unit","target","slot"].forEach(k=>allFields.add(k));

  // 갖춰진 것(positives) — 체크리스트 상단에 ✅로 보여줄 것
  const done=[];
  // occupancy를 구형(dimension)·신형(temporal/allocation) 모두에서 읽는 헬퍼
  const occOf=(r)=>{
    const o=r.occupancy||{};
    const unit = o.temporal?.unit || o.unit || (o.dimension==="minute"?"slot":o.dimension==="day"?"day":o.dimension==="quantity"?"none":null);
    const alloc = o.allocation?.type || o.allocation || (o.dimension==="quantity"?"quantity":(o.capacity&&+o.capacity>1?"quantity":"exclusive"));
    return {unit, alloc, isQty: alloc==="quantity"};
  };

  A(env.entities).forEach(e=>done.push(entityLabel(e)));
  A(env.relationships).forEach(r=>done.push(entityLabel(r)));
  A(env.resources).forEach(r=>{
    const insts=A(r.instances).length;
    const hasPattern=r.pattern && (r.pattern.floors||r.pattern.roomsPerFloor||r.pattern.count);
    if(insts>0||hasPattern||occOf(r).isQty) done.push(prettyLabel(r.label||r.id,"예약 대상"));   // 실체가 있어야 완료로 셈
  });
  A(env.workflows).forEach(w=>done.push(workflowLabel(w)));

  // ── Missing ──
  const anyMachine = [...A(env.entities),...A(env.relationships),...A(env.resources)].some(o=>o.states);
  if(workflows.length===0 && !anyMachine){
    out.push({level:"error",title:"진행 순서",msg:"일이 어떤 순서로 진행되는지 아직 정하지 않았어요.",reason:"예: 주문 → 확인 → 완료. 이 순서를 정해야 시스템을 시작할 수 있어요.",tech:"workflows[] 또는 owner.states 없음"});
  }
  if(resources.length===0 && (workflows.length>0 || anyMachine)){
    out.push({level:"warn",title:"예약 대상",msg:"무엇을 예약받을지 아직 정하지 않았어요.",reason:"의사·객실·장비처럼 예약 대상을 정하면 돼요. (승인·신청 업무라면 없어도 괜찮아요)",tech:"resources: []"});
  }
  resources.forEach(r=>{
    const {isQty}=occOf(r);
    // 자원 타입은 있는데 구체적 대상이 없음 (의사 이름 없음, 객실 패턴 없음 등)
    const insts=A(r.instances).length;
    const hasPattern=r.pattern && (r.pattern.floors||r.pattern.roomsPerFloor||r.pattern.count);
    if(insts===0 && !hasPattern && !isQty){
      const rlab=prettyLabel(r.label||r.id,"예약 대상");
      out.push({level:"error",title:rlab,msg:`예약받을 ${rlab}${objectParticle(rlab)} 구체적으로 정해지지 않았어요. (예: 의사 이름, 객실 목록)`,reason:"실제로 예약을 잡으려면 무엇을/누구를 예약할지가 있어야 해요.",tech:`resource '${r.id}' instances/pattern 비어있음`});
    }
    if(isQty && !hasCfg("safety","안전재고","stock")){
      out.push({level:"warn",title:"안전재고",msg:"재고가 얼마 이하로 떨어지면 주문을 막을지 아직 정하지 않았어요.",reason:"기준을 정해두면 품절 사고를 예방할 수 있어요.",tech:"configuration.safetyStock 없음"});
    }
  });

  // 가격 — '가격을 다루는 정황'으로 판단. 필드에 가격 성격이 있으면, configuration에 '실제 금액'이 있는지 확인.
  const PRICE_FIELD=/(price|amount|fee|cost|요금|가격|금액|nightly|charge)/i;
  // 가격 값일 가능성이 있는 설정 키 (rate·료·원 포함). 단 배수/비율(1.25, 0.9 등)은 금액이 아님.
  const PRICE_CFG=/(price|amount|fee|cost|요금|가격|금액|nightly|charge|rate|료|원|per_night|per_person|per_day)/i;
  const declaresPrice=[...A(env.entities),...A(env.relationships),...A(env.resources)]
    .some(o=>A(o.fields).some(f=>PRICE_FIELD.test(String(typeof f==="string"?f:(f.name||f.id)))));
  // 실제 '금액'이 설정됐는가 — 키가 가격 성격이고, 값이 배수/비율이 아닌 실제 돈(대략 100 이상)일 때
  const priceValueSet=Object.entries(cfg).some(([k,v])=>{
    if(!PRICE_CFG.test(k)) return false;
    const n=Number(v);
    if(isNaN(n)) return false;
    // 배수/비율(0<n<10 근처, 예: 1.25 할증·0.9 할인)은 금액 아님. 실제 요금은 보통 100 이상.
    if(/rate|배수|multiplier|비율|할증|surcharge|discount/i.test(k) && n<100) return false;
    return n>=100;   // 실제 금액으로 인정
  });
  if(declaresPrice){
    if(priceValueSet) done.push("가격");
    else out.push({level:"error",title:"가격",msg:"금액을 받는 서비스인데, 얼마를 받을지 아직 정하지 않았어요.",reason:"가격을 정해야 예약 금액을 계산하고 결제를 받을 수 있어요.",tech:"가격 필드는 선언됐으나 configuration에 실제 금액 값 없음"});
  }

  const machines=[...A(env.entities),...A(env.relationships),...A(env.resources)].filter(o=>o.states);
  machines.forEach(o=>{
    const list=A(o.states.list);
    if(list.length===0){ const olab=prettyLabel(o.label||o.id,"진행 상태"); out.push({level:"error",title:"진행 상태",msg:`${olab}${objectParticle(olab)} 거치는 단계를 아직 정하지 않았어요.`,reason:"예: 접수 → 진행중 → 완료. 지금 어느 단계인지 추적하려면 필요해요.",tech:`${o.id} states.list 비어있음`}); }
  });
  workflows.forEach(w=>{ if(A(w.steps).length===0) out.push({level:"warn",title:"진행 단계",msg:`'${prettyLabel(w.id,"진행")}'의 세부 단계를 아직 정하지 않았어요.`,reason:"각 단계가 있어야 어디까지 진행됐는지 보여줄 수 있어요.",tech:`workflow ${w.id} steps 비어있음`}); });

  // ── Dependency ──
  // 사람 말 사전
  const LABEL={
    daysbefore:"예약 며칠 전인지", hoursbefore:"예약 몇 시간 전인지",
    hours_until_scheduled:"예약까지 남은 시간", days_until_scheduled:"예약까지 남은 날짜",
    time_until:"남은 시간", grade:"회원 등급", points:"적립 포인트",
    headcount:"인원 수", qty:"수량", quantity:"수량", available:"남은 재고",
    stock:"재고", price:"가격", weekend:"주말 여부", isweekend:"주말 여부",
    peak:"성수기 여부", vip:"VIP 여부", insured:"보험 적용 여부", visittype:"초진/재진 여부",
    arrived:"환자 도착 여부", paid:"결제 완료 여부", idverified:"신분 확인 여부",
  };
  const say=f=>LABEL[f]||humanizeField(f);  // 런타임에 '시간 경과'로 계산되는 값들 — 필드로 저장 안 됨. 대신 '기준 시각'이 있어야 계산 가능.
  const TIME_DERIVED=/(daysbefore|hoursbefore|hours_until|days_until|time_until|until_scheduled|elapsed|remaining|minutes?_(before|until|to)|before_start|until_start|minutes?_before)/i;
  // 시스템이 '항상' 자동 처리하는 값 — 무조건 사용자에게 안 물음 (겹침 검사, 현재시각 등)
  const ALWAYS_AUTO=/(overlap|conflict|겹침|충돌|now|today|current_time|remaining_capacity)/i;
  // 날짜에서 '파생'되는 값 — 기준 날짜(checkin/date 등)가 있으면 자동 계산 가능, 없으면 계산 불가
  const DATE_DERIVED=/(is_peak|is_weekend|is_holiday|is_season|peak_season|weekend|holiday|season|_minus_|_plus_|nights?|request_date)/i;
  const hasScheduleTime = [...A(env.entities),...A(env.relationships),...A(env.resources)]
    .some(o=>A(o.fields).some(f=>/(date|time|checkin|scheduled|datetime|start)/i.test(String(typeof f==="string"?f:(f.name||f.id)))));
  // state machine이 하나라도 있으면 'state' 참조는 유효
  const anyStates = machines.length>0;
  const seenMissing = new Set();   // 이미 항목으로 만든 미정의 필드 (중복 방지)

  rules.forEach(r=>{
    const conds=A(r.when);
    // when(입력 조건)만 참조 검사. then(출력/행동)의 target은 결과를 쓰는 곳이라 참조 아님.
    const refs=conds.map(c=>c.key).filter(Boolean);
    refs.forEach(ref=>{
      const field=String(ref).split(".").pop().toLowerCase();
      if(!/^[a-z_]+$/i.test(field)) return;                 // 연산식 등은 건너뜀
      if(allFields.has(field) || cfgKeys.some(k=>k.includes(field))) return;  // 정의돼 있으면 OK
      if(ALWAYS_AUTO.test(field)) return;                   // 겹침·현재시각 등 항상 시스템 자동
      if(DATE_DERIVED.test(field)){                         // 날짜 파생값 (성수기·주말·N일전 등)
        if(hasScheduleTime) return;                         // 기준 날짜 있으면 자동 계산 OK
        out.push({level:"error",title:"예약 날짜",msg:"성수기·주말 같은 조건으로 처리하는 규칙이 있는데, 예약 날짜를 받고 있지 않아요.",reason:"날짜가 있어야 성수기·주말 여부를 계산할 수 있어요.",tech:`rule '${r.id}' → ${field}: 기준 날짜 없음`});
        return;
      }
      if(field==="state"||field==="status"){                // 상태 참조
        if(anyStates) return;
        out.push({level:"error",title:"진행 단계",msg:"진행 상태에 따라 다르게 처리하려 했는데, 어떤 단계들이 있는지 아직 정하지 않았어요.",reason:"예: '접수중일 때만 취소 가능'. 단계를 정하면 이런 규칙이 작동해요.",tech:`rule '${r.id}' → state 참조하나 상태기계 없음`});
        return;
      }
      if(TIME_DERIVED.test(field)){                         // '남은 시간/지난 일수' 류 → 기준 시각만 있으면 자동 계산
        if(hasScheduleTime) return;
        out.push({level:"error",title:"예약 시각",msg:"'몇 분/시간 전'인지로 판단하는 규칙이 있는데, 예약 날짜·시각을 받고 있지 않아요.",reason:"예약이 언제인지 알아야 '시작 1시간 전까지'를 계산할 수 있어요.",tech:`rule '${r.id}' → ${field}: 기준 시각(date/time) 필드 없음`});
        return;
      }
      // 그 외 정말 정의 안 된 입력값 — 개발 용어 대신 사람이 읽을 이름으로. 필드별로 1개만(중복 제거).
      if(seenMissing.has(field)) return;   // 같은 필드를 여러 규칙이 참조해도 항목은 하나
      seenMissing.add(field);
      const known=LABEL[field];
      const human=known||humanizeField(field);   // 예: payment_method → "결제 수단"
      out.push({level:"error",
        title: human,
        msg: `${human}${objectParticle(human)} 규칙에서 사용하는데, 예약 시 받는 입력 항목으로 아직 정하지 않았어요.`,
        reason:"이 정보를 입력 항목이나 설정으로 추가하면 규칙이 작동해요.",
        tech:`rule '${r.id}' → ${field} 미정의`});
    });
  });

  // ── Conflict ──
  const num=(...names)=>{for(const k of Object.keys(cfg)){if(names.some(n=>k.toLowerCase().includes(n))){const v=Number(cfg[k]);if(!isNaN(v))return {k,v};}}return null;};
  const bookWin=num("bookable","예약가능","bookingwindow","advance");
  const cancelWin=num("cancel","취소");
  if(bookWin&&cancelWin&&cancelWin.v>bookWin.v){
    out.push({level:"warn",title:"기간 충돌",msg:`예약은 ${bookWin.v}일 전부터 받는데 취소는 ${cancelWin.v}일 전까지 가능해요.`,reason:"취소 가능 기간이 예약 가능 기간보다 길면, 아직 받지도 않은 예약을 취소하는 상황이 생겨요.",tech:`bookWindow(${bookWin.v}) < cancelWindow(${cancelWin.v})`});
  }

  return {items:out, done};
}

// occupancy 겹침 검사 (예약 = 자원을 구간 점유). 시간/날짜 공통.
function overlaps(aS,aE,bS,bE){ return bS<aE && aS<bE; }

// 취소 정책 검사 — 결정론적. AI 없음. 예약 시각과 지금을 비교해 정책과 대조.
// 반환: {allowed, reason, deadlineText}
function canCancel(booking, cfg){
  if(!booking?.when) return {allowed:true, reason:"", deadlineText:""};
  const now=Date.now();
  const bt=new Date(booking.when).getTime();
  const hoursUntil=(bt-now)/3600000;
  // 정책 값 읽기: 시간 단위 / 일 단위
  const cfgEntries=Object.entries(cfg||{});
  const findNum=(re)=>{for(const [k,v] of cfgEntries){ if(re.test(k)){const n=Number(v); if(!isNaN(n))return n;} } return null;};
  const hoursBefore=findNum(/cancel.*(hour|시간)|(hour|시간).*cancel/i);
  const daysBefore=findNum(/cancel.*(day|일)|(day|일).*cancel|취소/i);
  let needHours=null, deadlineText="";
  if(hoursBefore!=null){ needHours=hoursBefore; deadlineText=`예약 ${hoursBefore}시간 전까지 취소 가능`; }
  else if(daysBefore!=null){ needHours=daysBefore*24; deadlineText=`예약 ${daysBefore}일 전까지 취소 가능`; }
  if(needHours==null) return {allowed:true, reason:"", deadlineText:"취소 정책 없음 — 언제든 취소 가능"};
  if(hoursUntil>=needHours) return {allowed:true, reason:"", deadlineText};
  // 마감 지남
  const shortfall = needHours-hoursUntil;
  return {allowed:false, deadlineText,
    reason: needHours>=24
      ? `${deadlineText}. 예약이 ${Math.max(0,Math.floor(hoursUntil/24))}일 ${Math.max(0,Math.floor(hoursUntil%24))}시간 남아 취소 기한이 지났어요.`
      : `${deadlineText}. 예약까지 ${Math.max(0,hoursUntil).toFixed(1)}시간 남아 취소 기한이 지났어요.`};
}

const SUGGEST_SYS=`너는 Environment DSL을 보고 "이 업종에서 흔히 추가하는 설정"을 추천만 한다. 판정하지 않는다.
현재 DSL에 이미 있는 건 빼고, 없는 것 중 흔한 것만 3~5개. 각 항목은 짧은 명사구(한국어).
JSON 배열만 출력: ["체크인 시간","성수기 요금",...]. 설명·코드펜스 금지.`;

const STORAGE_KEY="envstudio.state.v2";
function readBoot(){
  try{
    if(typeof window==="undefined") return null;
    const h=window.location.hash||"";
    if(h.startsWith("#state=")){
      const st=decodeState(h.slice(7));
      if(st&&typeof st==="object"&&(typeof st.yaml==="string"||typeof st.text==="string")) return {...st,__fromShare:true};
    }
    const raw=window.localStorage.getItem(STORAGE_KEY);
    if(raw){ const st=JSON.parse(raw); if(st&&typeof st==="object") return st; }
  }catch(_){}
  return null;
}

export default function App(){
  const boot=useMemo(()=>readBoot(),[]);
  const storeParam=useMemo(()=>readStoreParams(),[]);
  const repo=useMemo(()=>createStoreRepository({apiBase: STORE_API_BASE}),[]);
  // ?store={code}&role=admin|guest 이면 스튜디오 설계 UI를 숨기고 가맹점 전용 화면만 보여준다.
  if(storeParam) return <StoreApp code={storeParam.code} role={storeParam.role} repo={repo}/>;
  return <StudioApp boot={boot} repo={repo} storeCtx={null}/>;
}

function StudioApp({ boot, repo, storeCtx }){
  const ext = storeCtx || null;
  const [text,setText]=useState(()=> (boot&&typeof boot.text==="string") ? boot.text : EXAMPLES["병원"]);
  const [yaml,setYaml]=useState(()=> (boot&&typeof boot.yaml==="string") ? boot.yaml : "");
  const [busy,setBusy]=useState(false);const [err,setErr]=useState("");
  const [suggestions,setSuggestions]=useState(()=>Array.isArray(boot?.suggestions)?boot.suggestions:[]);const [sugBusy,setSugBusy]=useState(false);
  const [filling,setFilling]=useState(null);   // DSL 반영 중인 항목
  const [reco,setReco]=useState(null);         // AI 추천 받는 중인 항목
  const [drafts,setDrafts]=useState(()=> (boot?.drafts&&typeof boot.drafts==="object") ? boot.drafts : {});        // {label: 사용자가 편집 중인 추천안 텍스트}
  const [localScreen,setLocalScreen]=useState(()=> ["design","user","admin"].includes(boot?.screen) ? boot.screen : "design");      // design | user | admin
  const [localBookings,setLocalBookings]=useState(()=>Array.isArray(boot?.bookings)?boot.bookings:[]);          // Runtime Store — 실제 예약/신청 건
  const [localCfgOverride,setLocalCfgOverride]=useState(()=> (boot?.cfgOverride&&typeof boot.cfgOverride==="object") ? boot.cfgOverride : {});    // 관리자가 수정한 Configuration 값
  const [localBlockedSlots,setLocalBlockedSlots]=useState(()=>Array.isArray(boot?.blockedSlots)?boot.blockedSlots:[]);   // 관리자가 막은 날짜·요일·시간대
  const [advanced,setAdvanced]=useState(()=>boot?.advanced===true);
  const [pick,setPick]=useState(()=> (boot?.pick&&typeof boot.pick==="object") ? boot.pick : {});   // 사용자 화면에서 채운 입력값(새로고침에도 유지)
  const [userView,setUserView]=useState(()=> boot?.userView==="mine" ? "mine" : "book");
  const [notice,setNotice]=useState(()=> boot?.__fromShare ? "공유 링크에서 불러왔어요." : "");
  const [shareUrl,setShareUrl]=useState("");
  const [savedAt,setSavedAt]=useState("");
  // 가맹점 모드(점주 관리자 링크에서 설계 수정)에서는 StoreApp이 예약·설정·화면을 소유한다.
  const screen = ext ? ext.screen : localScreen;
  const setScreen = ext ? ext.setScreen : setLocalScreen;
  const bookings = ext ? ext.bookings : localBookings;
  const cfgOverride = ext ? ext.cfgOverride : localCfgOverride;
  const blockedSlots = ext ? (ext.blockedSlots||[]) : localBlockedSlots;
  // ── 가맹점 개설 UI 상태 ──
  const [storePanel,setStorePanel]=useState(false);        // 가맹점 패널(모달) 열림
  const [storePanelMsg,setStorePanelMsg]=useState("");
  const [activeStore,setActiveStore]=useState(null);       // {code,name,pin} — 현재 이 설계로 개설/불러온 가맹점
  const [storeSavedAt,setStoreSavedAt]=useState("");
  const lastSavedRef=useRef("");
  const extSkipRef=useRef(true);

  async function addBooking(b){
    if(ext) return ext.addBooking(b);
    const candidate={...b,id:(b.kind==="block"?"B":"R")+String(1001+localBookings.length),createdAt:Date.now(),status:normalizeStatus(b.status)||"확정"};
    const check=validateBookingCandidate(localBookings,localBlockedSlots,candidate,{now:candidate.createdAt});
    if(!check.ok) throw new Error(check.message);
    setLocalBookings(list=>[...list,candidate]);
    return candidate;
  }
  async function updateBooking(id,patch){
    if(ext) return ext.updateBooking(id,patch);
    const cur=localBookings.find(b=>b.id===id);
    if(!cur) throw new Error("예약을 찾을 수 없어요.");
    const clean={...patch}; if("status" in clean) clean.status=normalizeStatus(clean.status);
    const updated={...cur,...clean};
    const touches=Object.keys(clean).some(k=>k!=="status");
    if(!isCancelledStatus(updated.status) && updated.kind!=="block" && touches){
      const check=validateBookingCandidate(localBookings,localBlockedSlots,updated,{now:Date.now(),ignoreId:id});
      if(!check.ok) throw new Error(check.message);
    }
    setLocalBookings(list=>list.map(b=>b.id===id?{...b,...clean}:b));
    return updated;
  }
  function updateConfig(key,val){ if(ext) return ext.updateConfig(key,val); setLocalCfgOverride(o=>({...o,[key]:val})); }
  async function addBlockedSlot(input){
    if(ext) return ext.addBlockedSlot(input);
    const slot=buildBlockedSlot(input,{now:Date.now(),existing:localBlockedSlots});
    setLocalBlockedSlots(list=>[...list,slot]);
    return slot;
  }
  async function removeBlockedSlot(id){
    if(ext) return ext.removeBlockedSlot(id);
    setLocalBlockedSlots(list=>list.filter(s=>s.id!==id));
    return true;
  }
  async function applyBlockedSlots(next){
    if(ext) return ext.applyBlockedSlots(next);
    setLocalBlockedSlots(Array.isArray(next)?next:[]);
    return true;
  }
  async function applyRulePlan(plan){
    const next=plan&&plan.next; if(!next) return false;
    if(typeof next.yaml==="string") setYaml(next.yaml);
    if(ext){
      await ext.applyRuleState({yaml:next.yaml,cfgOverride:next.cfgOverride});
    } else {
      if(next.cfgOverride&&typeof next.cfgOverride==="object") setLocalCfgOverride(next.cfgOverride);
    }
    if(Array.isArray(next.blockedSlots)) await applyBlockedSlots(next.blockedSlots);
    return true;
  }

  const model=useMemo(()=>{try{return yaml?parseYaml(yaml):null;}catch(e){return null;}},[yaml]);
  const env=model?.environment||null;
  const nenv0=useMemo(()=>normalizeEnv(env),[env]);
  // 요금 스펙(단일 소스) — 별칭 키를 정리하고, 관리자 설정 수정을 반영한다.
  const priced=useMemo(()=>applyPricing(nenv0),[nenv0]);
  const nenv=useMemo(()=>repriceEnv(priced,cfgOverride),[priced,cfgOverride]);
  const result=useMemo(()=>validate(env),[env]);
  const checks=result.items||[]; const done=result.done||[];

  // 복원한 화면이 user/admin인데 환경 스펙이 비어 있으면 설계 화면으로 돌린다.
  useEffect(()=>{ if(screen!=="design" && !nenv) setScreen("design"); },[screen,nenv]);

  // 가맹점 모드(점주가 설계 수정)에서 최신 ext 콜백을 참조하기 위한 ref
  const extRef=useRef(ext); extRef.current=ext;

  // ── 자동 저장(localStorage) ── 가맹점 모드(ext)에서는 StoreApp이 가맹점 저장소에 저장한다.
  useEffect(()=>{
    if(extRef.current) return;
    try{
      const st={v:2,text,yaml,screen:localScreen,bookings:localBookings,cfgOverride:localCfgOverride,blockedSlots:localBlockedSlots,suggestions,drafts,advanced,pick,userView};
      window.localStorage.setItem(STORAGE_KEY,JSON.stringify(st));
      setSavedAt(new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
    }catch(_){}
  },[text,yaml,localScreen,localBookings,localCfgOverride,localBlockedSlots,suggestions,drafts,advanced,pick,userView]);

  // 가맹점 모드(점주가 설계 수정): 바뀐 설계를 가맹점 저장소에 저장하도록 StoreApp에 알린다.
  useEffect(()=>{
    if(!extRef.current) return;
    if(extSkipRef.current){ extSkipRef.current=false; return; }
    const t=setTimeout(()=>{ try{ extRef.current.onPersist({text,yaml,cfgOverride}); }catch(_){} }, 500);
    return ()=>clearTimeout(t);
  },[text,yaml,cfgOverride]);

  // 스튜디오에서 가맹점을 개설/불러온 뒤 설계를 고치면 그 가맹점에 자동 저장(디바운스)
  useEffect(()=>{
    if(extRef.current || !activeStore) return;
    const st={text,yaml,cfgOverride};
    const serialized=JSON.stringify(st);
    if(serialized===lastSavedRef.current) return;
    const t=setTimeout(async()=>{
      try{
        await repo.updateStore(activeStore.code,{pin:activeStore.pin,patch:{state:st}});
        lastSavedRef.current=serialized;
        setStoreSavedAt(new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
      }catch(e){ setStorePanelMsg("가맹점 자동 저장 실패: "+(e?.message||e)); }
    }, 700);
    return ()=>clearTimeout(t);
  },[repo,activeStore,text,yaml,cfgOverride]);

  // 공유 링크로 들어온 경우: 주소의 #state= 는 이미 상태에 반영했으니 지운다.
  useEffect(()=>{
    if(!boot?.__fromShare) return;
    try{ window.history.replaceState(null,"",window.location.pathname+window.location.search); }catch(_){}
    const t=setTimeout(()=>setNotice(""),7000); return ()=>clearTimeout(t);
  },[boot]);

  function buildStateObj(){ return {v:2,text,yaml,screen,bookings,cfgOverride,blockedSlots,suggestions,drafts,advanced,pick,userView}; }
  function copyShareLink(){
    try{
      const url=window.location.origin+window.location.pathname+"#state="+encodeState(buildStateObj());
      setShareUrl(url);
      let marked=false;
      try{ if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(url); marked=true; } }catch(_){}
      setNotice(marked?"공유 링크를 만들어 클립보드에 복사했어요.":"공유 링크를 만들었어요. 아래 링크를 복사해 공유하세요.");
    }catch(e){ setNotice("공유 링크를 만들지 못했어요: "+e.message); }
  }
  function exportJson(){
    try{
      const data=JSON.stringify(buildStateObj(),null,2);
      const blob=new Blob([data],{type:"application/json"});
      const url=URL.createObjectURL(blob);
      const a=document.createElement("a");
      a.href=url;
      a.download=`environment-studio-${(nenv?.meta?.name||"state").replace(/[^\w가-힣\-]+/g,"_")}.json`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      setNotice("JSON 파일로 내보냈어요.");
    }catch(e){ setNotice("내보내기 실패: "+e.message); }
  }
  function applyImportedState(st){
    if(!st||typeof st!=="object"||(typeof st.yaml!=="string"&&typeof st.text!=="string")) throw new Error("Environment Studio 저장 파일이 아니에요.");
    if(typeof st.text==="string") setText(st.text);
    if(typeof st.yaml==="string") setYaml(st.yaml);
    if(["design","user","admin"].includes(st.screen)) setLocalScreen(st.screen);
    if(Array.isArray(st.bookings)) setLocalBookings(st.bookings);
    if(st.cfgOverride&&typeof st.cfgOverride==="object") setLocalCfgOverride(st.cfgOverride);
    if(Array.isArray(st.blockedSlots)) setLocalBlockedSlots(st.blockedSlots);
    if(Array.isArray(st.suggestions)) setSuggestions(st.suggestions);
    if(st.drafts&&typeof st.drafts==="object") setDrafts(st.drafts);
    if(typeof st.advanced==="boolean") setAdvanced(st.advanced);
    if(st.pick&&typeof st.pick==="object") setPick(st.pick);
    if(st.userView==="mine"||st.userView==="book") setUserView(st.userView);
  }
  function importJson(e){
    const file=e.target.files&&e.target.files[0]; if(!file) return;
    const reader=new FileReader();
    reader.onload=()=>{ try{ applyImportedState(JSON.parse(String(reader.result))); setNotice("JSON 파일에서 불러왔어요."); }catch(err){ setNotice("불러오기 실패: "+(err.message||err)); } e.target.value=""; };
    reader.onerror=()=>{ setNotice("파일을 읽지 못했어요."); e.target.value=""; };
    reader.readAsText(file);
  }
  function resetAll(){
    let ok=true;
    try{ ok=window.confirm("저장된 내용과 예약 내역을 모두 지우고 처음 상태로 돌아갈까요?"); }catch(_){ ok=true; }
    if(!ok) return;
    try{ window.localStorage.removeItem(STORAGE_KEY); }catch(_){}
    try{ window.history.replaceState(null,"",window.location.pathname+window.location.search); }catch(_){}
    setText(EXAMPLES["병원"]); setYaml(""); setBusy(false); setErr(""); setSuggestions([]); setDrafts({}); setFilling(null); setReco(null);
    setLocalScreen("design"); setLocalBookings([]); setLocalCfgOverride({}); setLocalBlockedSlots([]); setAdvanced(false); setPick({}); setUserView("book"); setShareUrl(""); setActiveStore(null); lastSavedRef.current=""; setStoreSavedAt(""); setStorePanelMsg(""); setNotice("처음 상태로 되돌렸어요.");
  }

  async function refreshSuggestions(dsl){
    setSugBusy(true);
    try{
      let s=await callClaude({system:SUGGEST_SYS,max:400,messages:[{role:"user",content:dsl}]});
      s=s.replace(/```json/gi,"").replace(/```/g,"").trim();
      const arrS=JSON.parse(s.slice(s.indexOf("["),s.lastIndexOf("]")+1));
      setSuggestions(Array.isArray(arrS)?arrS.slice(0,5):[]);
    }catch(_){setSuggestions([]);}finally{setSugBusy(false);}
  }

  async function generate(){
    if(!text.trim())return;setBusy(true);setErr("");setYaml("");setSuggestions([]);setDrafts({});
    try{
      let out=await callClaude({system:SYSTEM,messages:[{role:"user",content:text}]});
      out=out.replace(/```ya?ml/gi,"").replace(/```/g,"").trim();
      setYaml(out);
      await refreshSuggestions(out);
    }catch(e){setErr("변환 실패: "+e.message);}finally{setBusy(false);}
  }

  // 1단계: AI가 추천안을 '텍스트로' 제시 (아직 DSL 반영 안 함). 사용자가 편집할 초안.
  async function recommend(item){
    if(reco||filling) return;
    setReco(item.title); setErr("");
    try{
      const sys=`너는 운영 환경 설정을 추천한다. 아래 항목에 들어갈 값을 그 업종에서 흔한 형태로 짧게 제안하라.
설명·머리말 없이 값만. 여러 개면 줄바꿈이나 쉼표로. 한국어. 예) "1박 120,000원 / 주말 20% 인상" 또는 "① VIP 주문 ② 주문 시간 빠른 순".`;
      const msg=`환경: ${env?.meta?.name||""}\n항목: ${item.title}\n설명: ${item.msg}${item.tech?`\n기술 정보(참고): ${item.tech}`:""}\n이 항목에 넣을 추천 값만.`;
      let out=await callClaude({system:sys,max:300,messages:[{role:"user",content:msg}]});
      out=out.replace(/```/g,"").trim();
      setDrafts(d=>({...d,[item.title]:out}));
    }catch(e){setErr("추천 실패: "+e.message);}finally{setReco(null);}
  }

  // 2단계: 사용자가 (수정한) 값을 확정 → DSL에 반영 → 재검증 → 완성도 상승
  async function applyDraft(item){
    const val=(drafts[item.title]||"").trim();
    if(!val||filling) return;
    setFilling(item.title); setErr("");
    try{
      // 항목의 성격에 따라 어디에 반영할지 AI에게 구체적으로 지시 (tech에 실제 원인이 담겨 있음)
      const guide = item.tech
        ? `문제의 원인(기술 정보): ${item.tech}\n`+
          (/미정의/.test(item.tech)
            ? `→ 규칙이 참조하는 이 필드를 적절한 entity 또는 relationship의 fields에 추가하고(사용자 입력 항목이 되도록), 필요하면 configuration에도 기본값을 넣어라. 규칙이 참조하는 이름과 필드 이름이 일치해야 한다.`
            : /가격/.test(item.title)
              ? `→ configuration에 가격 값을 넣어라(예: pricePerNight 또는 price).`
              : `→ 스키마에 맞는 위치(configuration/rules/resources/fields)에 반영하라.`)
        : `이 값을 스키마에 맞는 위치(configuration/rules/resources)에 반영하라.`;
      const msg=`아래는 현재 Environment DSL이다. '${item.title}' 항목을 다음 값으로 채워라:\n"${val}"\n${guide}\n나머지는 그대로 두고 전체 DSL(YAML)을 다시 출력하라. YAML만.\n\n${yaml}`;
      let out=await callClaude({system:SYSTEM,messages:[{role:"user",content:msg}]});
      out=out.replace(/```ya?ml/gi,"").replace(/```/g,"").trim();
      if(out.includes("environment")){
        setYaml(out);
        setDrafts(d=>{const n={...d};delete n[item.title];return n;});
        await refreshSuggestions(out);
      }else setErr("반영 결과가 올바른 형식이 아니에요. 다시 시도해 주세요.");
    }catch(e){setErr("반영 실패: "+e.message);}finally{setFilling(null);}
  }

  return (
    <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
      <style>{GLOBAL_CSS}</style>

      {ext ? (
        <div className="es-nav">
          <div style={{display:"flex",gap:3}}><span style={{width:12,height:12,borderRadius:3,background:C.em}}/><span style={{width:12,height:12,borderRadius:3,background:C.ai}}/></div>
          <span style={{fontFamily:MONO,fontSize:13,fontWeight:700}}>Environment Studio</span>
          <span className="store-badge">🏪 {ext.storeName} · {ext.code}</span>
          <span style={{marginLeft:"auto",display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
            {ext.saveLabel && <span style={{fontSize:11,color:"#B7B8B1"}}>{ext.saveLabel}</span>}
            <button className="es-tool-btn" onClick={ext.onExit}>← 관리자 화면으로</button>
          </span>
        </div>
      ) : (
      <div className="es-nav">
        <div style={{display:"flex",gap:3}}><span style={{width:12,height:12,borderRadius:3,background:C.em}}/><span style={{width:12,height:12,borderRadius:3,background:C.ai}}/></div>
        <span style={{fontFamily:MONO,fontSize:13,fontWeight:700}}>Environment Studio</span>
        {nenv && checks.filter(c=>c.level==="error").length===0
          ? <div className="es-nav-tabs">
              {[["design","설계"],["user","사용자 화면"],["admin","관리자 화면"]].map(([k,l])=>(
                <button key={k} onClick={()=>setScreen(k)} style={{fontSize:12,padding:"5px 13px",borderRadius:99,border:"none",background:screen===k?"#fff":"#2A2C29",color:screen===k?C.ink:"#B7B8B1",fontWeight:700,cursor:"pointer"}}>{l}</button>
              ))}
            </div>
          : <span style={{fontSize:11,padding:"2px 8px",borderRadius:99,background:"#2A2C29",color:"#B7B8B1",fontFamily:MONO}}>말로 만드는 운영 환경</span>}
        <span style={{marginLeft:"auto",fontSize:11,color:"#B7B8B1"}}>{bookings.length>0?`예약/신청 ${bookings.length}건`:"자동 저장 켜짐"}</span>
      </div>
      )}

      {/* 사용자/관리자 화면 (가맹점 모드에서는 StoreApp이 전용 화면을 그린다) */}
      {!ext && screen==="user" && nenv && <div className="es-wrap"><UserScreen nenv={nenv} bookings={bookings} blockedSlots={blockedSlots} addBooking={addBooking} updateBooking={updateBooking} pick={pick} setPick={setPick} view={userView} setView={setUserView}/></div>}
      {!ext && screen==="admin" && nenv && <div className="es-wrap"><AdminScreen nenv={nenv} bookings={bookings} blockedSlots={blockedSlots} updateBooking={updateBooking} addBooking={addBooking} updateConfig={updateConfig}
        yaml={yaml} cfgOverride={cfgOverride} applyRulePlan={applyRulePlan} addBlockedSlot={addBlockedSlot} removeBlockedSlot={removeBlockedSlot}
        storeCode={activeStore?.code||""} storeName={activeStore?.name||nenv?.meta?.name||""} storeAddress={""}/></div>}

      {screen==="design" && 

      <div className="es-wrap">
        {ext && (
          <div style={{background:C.emL,border:`1px solid ${C.em}33`,borderRadius:14,padding:"10px 14px",marginBottom:12,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
            <span style={{fontSize:12,fontWeight:700,color:C.emD}}>🏪 {ext.storeName} · {ext.code}</span>
            <span style={{fontSize:11.5,color:C.muted}}>설계를 고치면 이 가맹점에 자동 저장되고 손님 화면에 반영됩니다.</span>
          </div>
        )}
        {!ext && (<>
        {/* 내 작업 막대 — 자동 저장 / 가맹점 개설 / 공유 링크 / JSON 내보내기·불러오기 / 새로 시작 */}
        <div className="es-toolbar" style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:"10px 14px",marginBottom:12,display:"flex",flexWrap:"wrap",alignItems:"center",gap:8}}>
          <span style={{fontSize:12,fontWeight:700,color:C.muted}}>내 작업</span>
          <span style={{fontSize:11.5,color:C.faint}}>{savedAt?`자동 저장됨 · ${savedAt}`:"자동 저장 준비 중"}</span>
          <div style={{marginLeft:"auto",display:"flex",gap:6,flexWrap:"wrap"}}>
            <button className="es-tool-btn" onClick={()=>{ setStorePanelMsg(""); setStorePanel(true); }} disabled={!nenv} title={nenv?"현재 설계로 가맹점을 개설합니다":"먼저 설계를 완성하세요"} style={{borderColor:C.em,color:C.emD,background:C.emL,opacity:nenv?1:.55}}>🏪 가맹점 코드로 개설하기</button>
            <button className="es-tool-btn" onClick={()=>{ setStorePanelMsg(""); setStorePanel(true); }} title="기존 가맹점 코드로 불러옵니다">📂 기존 가맹점 코드 불러오기</button>
            <button className="es-tool-btn" onClick={copyShareLink} title="현재 상태를 담은 공유 링크를 만듭니다">🔗 공유 링크 복사</button>
            <button className="es-tool-btn" onClick={exportJson} title="현재 상태를 JSON 파일로 내려받습니다">⬇ JSON 내보내기</button>
            <label className="es-tool-btn" style={{display:"inline-flex",alignItems:"center"}}>⬆ JSON 불러오기
              <input type="file" accept="application/json,.json" onChange={importJson} style={{display:"none"}} aria-label="JSON 파일 불러오기"/>
            </label>
            <button className="es-tool-btn" onClick={resetAll} title="저장된 내용을 지우고 처음 상태로">↺ 새로 시작</button>
          </div>
          {shareUrl && <div style={{width:"100%",display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
            <input readOnly value={shareUrl} aria-label="공유 링크" onFocus={e=>e.target.select()} style={{flex:"1 1 220px",minWidth:0,padding:"7px 9px",borderRadius:8,border:`1px solid ${C.line}`,fontSize:11.5,color:C.muted,background:C.bg}}/>
            <button className="es-tool-btn" onClick={()=>{try{navigator.clipboard&&navigator.clipboard.writeText(shareUrl);}catch(_){} setNotice("공유 링크를 복사했어요.");}}>복사</button>
            <button className="es-tool-btn" onClick={()=>setShareUrl("")}>닫기</button>
          </div>}
          {notice && <div style={{width:"100%",fontSize:12,color:C.emD,background:C.emL,padding:"7px 10px",borderRadius:8,display:"flex",justifyContent:"space-between",gap:8,alignItems:"center"}}>
            <span style={{minWidth:0,overflowWrap:"anywhere"}}>{notice}</span>
            <button onClick={()=>setNotice("")} style={{border:"none",background:"transparent",color:C.emD,cursor:"pointer",fontSize:12,fontWeight:700}}>×</button>
          </div>}
        </div>
        </>)}
        {/* 입력 바 */}
        <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:16,marginBottom:16}}>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:10}}>
            <span style={{fontFamily:MONO,fontSize:11,color:C.faint,alignSelf:"center"}}>예시</span>
            {Object.keys(EXAMPLES).map(k=><button key={k} onClick={()=>setText(EXAMPLES[k])} style={{fontSize:12,padding:"4px 11px",borderRadius:99,border:`1px solid ${C.line}`,background:"#fff",color:C.ink,cursor:"pointer"}}>{k}</button>)}
          </div>
          <textarea value={text} onChange={e=>setText(e.target.value)} placeholder="운영 방식을 말로 쓰세요…"
            style={{width:"100%",minHeight:70,resize:"vertical",padding:12,border:`1px solid ${C.line}`,borderRadius:10,fontSize:14,lineHeight:1.6,background:"#fff",color:C.ink}}/>
          <div style={{display:"flex",alignItems:"center",gap:12,marginTop:10}}>
            <button className="gen" onClick={generate} disabled={busy||!text.trim()} style={{padding:"10px 20px",borderRadius:10,border:"none",background:busy||!text.trim()?"#C7C8C1":C.em,color:"#fff",fontSize:14,fontWeight:700,cursor:busy?"default":"pointer"}}>
              {busy?<><Spin/> 확인 중…</>:"만들기"}</button>
            <span style={{fontSize:12,color:C.faint}}>말로 쓰면 시스템이 알아서 정리하고, 빠진 게 없는지 확인해 드려요.</span>
          </div>
          {err&&<p style={{color:C.warn,fontSize:12.5,marginTop:8}}>{err}</p>}

          {/* 현재 상태를 말로 보기 — 값을 채우면 여기 자동 갱신됨(무료·AI 아님). 고치고 싶으면 위 입력창으로 불러와 수정. */}
          {nenv && (()=>{
            const summary=envToText(nenv);
            const changed = summary.trim() && summary.trim()!==text.trim();
            return <div style={{marginTop:12,padding:"12px 14px",background:C.bg,border:`1px dashed ${C.line}`,borderRadius:10}}>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginBottom:6}}>
                <span style={{fontSize:12,fontWeight:700,color:C.muted}}>지금까지 만든 내용 (말로)</span>
                {changed && <button onClick={()=>setText(summary)} style={{fontSize:11.5,padding:"5px 11px",borderRadius:8,border:`1px solid ${C.em}`,background:"#fff",color:C.emD,fontWeight:700,cursor:"pointer"}}>이 내용으로 불러와 수정</button>}
              </div>
              <div style={{fontSize:12.5,color:C.ink,lineHeight:1.7,whiteSpace:"pre-wrap"}}>{summary}</div>
              <div style={{fontSize:11,color:C.faint,marginTop:7,lineHeight:1.5}}>값을 채우거나 추천을 반영하면 이 요약이 자동으로 갱신됩니다. 말을 직접 고치고 싶으면 위 버튼으로 입력창에 불러와 수정한 뒤 <b style={{color:C.muted}}>만들기</b>를 누르세요.</div>
            </div>;
          })()}
        </div>

        {!env && !busy && <Empty/>}
        {busy && <div style={{padding:40,textAlign:"center",color:C.muted,fontSize:13}}><Spin/> 정리하는 중…</div>}

        {env && (()=>{
          const errs=checks.filter(c=>c.level==="error"), warns=checks.filter(c=>c.level==="warn");
          // 완성도 = 필수 항목 기준. 필수(error)가 0이면 100%. 선택(warn)은 완성도를 깎지 않는다.
          const requiredTotal=done.length+errs.length;
          const pct = requiredTotal===0?100:Math.round((done.length/requiredTotal)*100);
          const head = errs.length
            ? {t:"거의 완성되었습니다",c:C.amber,bg:C.amberL,dot:"🟡"}
            : {t:"완성되었습니다",c:C.emD,bg:C.emL,dot:"🟢"};
          return <div className="fade">
            {/* 시스템 헤더 — 주인공은 환경 */}
            <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:16,padding:"20px 22px",marginBottom:14}}>
              <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:4}}>
                <span style={{fontSize:16}}>{head.dot}</span>
                <span style={{fontSize:15,fontWeight:700,color:head.c}}>{head.t}</span>
              </div>
              <div style={{fontSize:22,fontWeight:700,marginBottom:16}}>{env.meta?.name||"내 시스템"}</div>
              <div style={{display:"flex",alignItems:"center",gap:12}}>
                <div style={{flex:1,height:10,background:C.lineSoft,borderRadius:99,overflow:"hidden"}}>
                  <div style={{width:`${pct}%`,height:"100%",background:pct===100?C.em:C.amber,borderRadius:99,transition:"width .5s"}}/>
                </div>
                <span style={{fontSize:15,fontWeight:700,color:pct===100?C.emD:C.amber,minWidth:80,textAlign:"right"}}>환경 완성도 {pct}%</span>
              </div>
              <button onClick={()=>setScreen("user")} disabled={errs.length>0} title={errs.length>0?"남은 필수 작업을 먼저 채워주세요":""} style={{marginTop:16,width:"100%",padding:"12px",borderRadius:10,border:"none",background:errs.length>0?C.lineSoft:C.ink,color:errs.length>0?C.faint:"#fff",fontSize:14,fontWeight:700,cursor:errs.length>0?"not-allowed":"pointer"}}>
                {errs.length>0?"남은 작업을 채우면 화면이 열려요":"▶ 완성된 시스템 사용해보기"}
              </button>
            </div>

            {/* 가맹점 코드로 개설 — 설계 완료 영역 */}
            {!ext && (
            <div data-testid="franchise-card" style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:16,padding:"16px 20px",marginBottom:14}}>
              <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
                <div style={{minWidth:0,flex:"1 1 240px"}}>
                  <div style={{fontSize:14,fontWeight:700}}>🏪 가맹점 코드로 개설하기</div>
                  <div style={{fontSize:12.5,color:C.muted,marginTop:4,lineHeight:1.6}}>
                    {activeStore
                      ? <>가맹점 코드 <b style={{fontFamily:MONO}}>{activeStore.code}</b>로 개설됨{storeSavedAt?` · 마지막 저장 ${storeSavedAt}`:""} · 설계를 고치면 이 가맹점에 자동 저장됩니다.</>
                      : "지금 설계한 예약 화면을 가맹점 코드 하나로 열어, 손님용 예약 링크와 점주용 관리자 링크를 만들어 공유하세요."}
                  </div>
                </div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                  <button className="es-tool-btn" onClick={()=>{ setStorePanelMsg(""); setStorePanel(true); }} style={{borderColor:C.em,color:C.emD,background:C.emL,padding:"9px 15px",fontSize:13}}>🏪 {activeStore?"가맹점 링크 보기":"가맹점 코드로 개설하기"}</button>
                  <button className="es-tool-btn" onClick={()=>{ setStorePanelMsg(""); setStorePanel(true); }} style={{padding:"9px 13px",fontSize:12.5}}>📂 기존 가맹점 코드 불러오기</button>
                </div>
              </div>
            </div>
            )}

            {/* 남은 작업 — 필수(꼭 채워야 시작 가능) */}
            {errs.length>0 && <div style={{marginBottom:14}}>
              <div style={{fontSize:14,fontWeight:700,marginBottom:10,padding:"0 2px"}}>남은 작업 {errs.length}개</div>
              <div style={{display:"flex",flexDirection:"column",gap:10}}>
                {errs.map((c,i)=>{
                  return <div key={i} style={{background:C.panel,border:`1px solid ${C.line}`,borderLeft:`3px solid ${C.amber}`,borderRadius:12,padding:"15px 17px"}}>
                    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                      <span style={{fontSize:13,fontWeight:700,color:C.faint,fontFamily:MONO}}>{i+1}</span>
                      <span style={{fontSize:15,fontWeight:700,color:C.ink}}>{c.title}</span>
                    </div>
                    <div style={{fontSize:13.5,color:C.muted,lineHeight:1.6}}>{c.msg}</div>
                    {c.reason && <div style={{fontSize:12.5,color:C.faint,marginTop:6,lineHeight:1.55}}>{c.reason}</div>}
                    {drafts[c.title]===undefined
                      ? <button onClick={()=>recommend(c)} disabled={!!reco||!!filling} style={{marginTop:12,fontSize:13,padding:"8px 15px",borderRadius:9,border:`1px solid ${C.ai}`,background:C.aiL,color:C.ai,fontWeight:700,cursor:(reco||filling)?"default":"pointer",opacity:(reco&&reco!==c.title)?.5:1}}>
                          {reco===c.title?<><SpinV/>AI가 추천 만드는 중…</>:"✨ AI 추천받기"}</button>
                      : <div style={{marginTop:12,background:C.aiL,borderRadius:10,padding:12}}>
                          <div style={{fontSize:12,color:C.ai,fontWeight:700,marginBottom:7}}>AI 추천 — 수정하고 반영하세요</div>
                          <textarea value={drafts[c.title]} onChange={e=>setDrafts(d=>({...d,[c.title]:e.target.value}))}
                            style={{width:"100%",minHeight:60,resize:"vertical",padding:10,borderRadius:8,border:`1px solid #D9CEF6`,fontSize:13.5,lineHeight:1.6,background:"#fff",color:C.ink}}/>
                          <div style={{display:"flex",gap:8,marginTop:9}}>
                            <button onClick={()=>applyDraft(c)} disabled={!!filling||!drafts[c.title].trim()} style={{fontSize:13,padding:"8px 16px",borderRadius:8,border:"none",background:filling===c.title?C.lineSoft:C.em,color:filling===c.title?C.emD:"#fff",fontWeight:700,cursor:filling?"default":"pointer"}}>
                              {filling===c.title?<><SpinV/>반영 중…</>:"이 값으로 반영"}</button>
                            <button onClick={()=>recommend(c)} disabled={!!reco||!!filling} style={{fontSize:13,padding:"8px 14px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,fontWeight:600,cursor:(reco||filling)?"default":"pointer"}}>
                              {reco===c.title?"…":"다시 추천"}</button>
                            <button onClick={()=>setDrafts(d=>{const n={...d};delete n[c.title];return n;})} disabled={!!filling} style={{fontSize:13,padding:"8px 12px",borderRadius:8,border:"none",background:"transparent",color:C.faint,cursor:"pointer"}}>취소</button>
                          </div>
                        </div>}
                  </div>;
                })}
              </div>
            </div>}

            {/* 선택 항목 — 있으면 좋지만 없어도 시작 가능 */}
            {warns.length>0 && <div style={{marginBottom:14}}>
              <div style={{fontSize:13,fontWeight:700,marginBottom:10,padding:"0 2px",color:C.muted}}>선택 항목 {warns.length}개 <span style={{fontWeight:400,color:C.faint}}>· 없어도 시작할 수 있어요</span></div>
              <div style={{display:"flex",flexDirection:"column",gap:10}}>
                {warns.map((c,i)=>{
                  return <div key={i} style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,padding:"14px 17px"}}>
                    <div style={{fontSize:14.5,fontWeight:700,color:C.ink,marginBottom:5}}>{c.title}</div>
                    <div style={{fontSize:13,color:C.muted,lineHeight:1.6}}>{c.msg}</div>
                    {c.reason && <div style={{fontSize:12.5,color:C.faint,marginTop:6,lineHeight:1.55}}>{c.reason}</div>}
                    {drafts[c.title]===undefined
                      ? <button onClick={()=>recommend(c)} disabled={!!reco||!!filling} style={{marginTop:11,fontSize:12.5,padding:"7px 13px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.ai,fontWeight:600,cursor:(reco||filling)?"default":"pointer"}}>
                          {reco===c.title?<><SpinV/>추천 중…</>:"✨ AI 추천받기"}</button>
                      : <div style={{marginTop:11,background:C.aiL,borderRadius:10,padding:12}}>
                          <textarea value={drafts[c.title]} onChange={e=>setDrafts(d=>({...d,[c.title]:e.target.value}))}
                            style={{width:"100%",minHeight:52,resize:"vertical",padding:10,borderRadius:8,border:`1px solid #D9CEF6`,fontSize:13.5,lineHeight:1.6,background:"#fff",color:C.ink}}/>
                          <div style={{display:"flex",gap:8,marginTop:9}}>
                            <button onClick={()=>applyDraft(c)} disabled={!!filling||!drafts[c.title].trim()} style={{fontSize:12.5,padding:"7px 15px",borderRadius:8,border:"none",background:C.em,color:"#fff",fontWeight:700,cursor:filling?"default":"pointer"}}>{filling===c.title?<><SpinV/>반영 중…</>:"이 값으로 반영"}</button>
                            <button onClick={()=>setDrafts(d=>{const n={...d};delete n[c.title];return n;})} style={{fontSize:12.5,padding:"7px 10px",borderRadius:8,border:"none",background:"transparent",color:C.faint,cursor:"pointer"}}>취소</button>
                          </div>
                        </div>}
                  </div>;
                })}
              </div>
            </div>}

            {/* 갖춰진 것 — 접힌 요약 */}
            {done.length>0 && <details style={{marginBottom:14}}>
              <summary style={{fontSize:13,color:C.muted,cursor:"pointer",padding:"8px 2px"}}>완성된 항목 {done.length}개 보기</summary>
              <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,padding:"6px 16px",marginTop:6}}>
                {done.map((d,i)=><div key={i} style={{display:"flex",gap:10,alignItems:"center",padding:"8px 0",borderBottom:i<done.length-1?`1px solid ${C.lineSoft}`:"none"}}><span style={{fontSize:14}}>✅</span><span style={{fontSize:13.5}}>{d}</span></div>)}
              </div>
            </details>}

            {/* 추천 (AI) */}
            <div style={{background:C.aiL,border:`1px solid #E2D9FA`,borderRadius:14,padding:16,marginBottom:14}}>
              <div style={{fontSize:14,fontWeight:700,color:C.ai,marginBottom:4}}>이런 것도 있으면 좋아요</div>
              <div style={{fontSize:12.5,color:C.muted,marginBottom:10}}>비슷한 곳에서 자주 쓰는 설정이에요. 눌러서 추천을 받고, 원하면 수정해서 반영하세요.</div>
              {sugBusy ? <div style={{fontSize:13,color:C.ai}}><SpinV/> 찾는 중…</div>
               : suggestions.length===0 ? <div style={{fontSize:13,color:C.faint}}>추천할 게 없어요.</div>
               : <div style={{display:"flex",flexDirection:"column",gap:8}}>
                   {suggestions.map((s,i)=>{
                     const it={title:s,msg:`'${s}' 설정을 추가합니다.`};
                     const open=drafts[s]!==undefined;
                     return <div key={i}>
                       {!open
                         ? <button onClick={()=>recommend(it)} disabled={!!reco||!!filling} style={{fontSize:13,padding:"7px 13px",borderRadius:99,cursor:(reco||filling)?"default":"pointer",border:`1.5px solid ${C.ai}`,background:"#fff",color:C.ai,fontWeight:600,opacity:(reco&&reco!==s)?.5:1}}>
                             {reco===s?<><SpinV/>추천 중…</>:`+ ${s}`}</button>
                         : <div style={{background:"#fff",border:`1px solid #D9CEF6`,borderRadius:10,padding:12}}>
                             <div style={{fontSize:12.5,fontWeight:700,color:C.ink,marginBottom:6}}>{s}</div>
                             <textarea value={drafts[s]} onChange={e=>setDrafts(d=>({...d,[s]:e.target.value}))} style={{width:"100%",minHeight:52,resize:"vertical",padding:9,borderRadius:8,border:`1px solid ${C.line}`,fontSize:13,lineHeight:1.6,background:"#fff",color:C.ink}}/>
                             <div style={{display:"flex",gap:8,marginTop:8}}>
                               <button onClick={()=>applyDraft(it)} disabled={!!filling||!drafts[s].trim()} style={{fontSize:12.5,padding:"7px 14px",borderRadius:8,border:"none",background:C.em,color:"#fff",fontWeight:700,cursor:filling?"default":"pointer"}}>{filling===s?<><SpinV/>반영 중…</>:"이 값으로 반영"}</button>
                               <button onClick={()=>setDrafts(d=>{const n={...d};delete n[s];return n;})} style={{fontSize:12.5,padding:"7px 10px",borderRadius:8,border:"none",background:"transparent",color:C.faint,cursor:"pointer"}}>취소</button>
                             </div>
                           </div>}
                     </div>;
                   })}
                 </div>}
            </div>

            {/* 고급 토글 */}
            <div style={{textAlign:"center",marginTop:18}}>
              <button onClick={()=>setAdvanced(a=>!a)} style={{fontSize:12.5,padding:"7px 15px",borderRadius:99,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,cursor:"pointer"}}>
                {advanced?"▲ 고급 보기 닫기":"▼ 고급 보기 (구조·DSL 원본)"}
              </button>
            </div>

            {/* 고급: DSL 카드 + YAML */}
            {advanced && <div className="fade adv-grid" style={{display:"grid",gridTemplateColumns:"1fr 0.85fr",gap:16,alignItems:"start",marginTop:16}}>
              <div className="col" style={{display:"flex",flexDirection:"column",gap:12}}>
                <Section title="Entities" color={C.blue} count={arr(env.entities).length}>
                  {arr(env.entities).map((e,i)=><Card key={i} c={C.blue}><Name>{e.id}</Name>{arr(e.fields).length>0&&<Fields items={arr(e.fields)}/>}{e.states&&<Machine c={C.blue} states={e.states}/>}</Card>)}
                </Section>
                <Section title="Relationships" color={C.ai} count={arr(env.relationships).length}>
                  {arr(env.relationships).map((r,i)=><Card key={i} c={C.ai}><Name>{r.id}</Name>{arr(r.participants).length>0&&<div style={{fontSize:12,color:C.muted,marginBottom:4}}>{arr(r.participants).join(" × ")}</div>}{arr(r.fields).length>0&&<Fields items={arr(r.fields)}/>}{r.states&&<Machine c={C.ai} states={r.states}/>}</Card>)}
                </Section>
                <Section title="Resources" color={C.em} count={arr(env.resources).length}>
                  {arr(env.resources).map((r,i)=><Card key={i} c={C.em}><Name>{r.label||r.id}</Name>{r.occupancy&&<div style={{fontSize:12,color:C.muted,marginBottom:4}}>점유: {r.occupancy.temporal?.unit||r.occupancy.unit||r.occupancy.dimension||"?"}{(r.occupancy.allocation?.type||r.occupancy.allocation)?` / ${r.occupancy.allocation?.type||r.occupancy.allocation}`:""}{(r.occupancy.allocation?.capacity||r.occupancy.capacity)?` / 용량 ${r.occupancy.allocation?.capacity||r.occupancy.capacity}`:""}</div>}{r.states&&<Machine c={C.em} states={r.states}/>}</Card>)}
                </Section>
                <Section title="Workflows" color={C.amber} count={arr(env.workflows).length}>
                  {arr(env.workflows).map((w,i)=><Card key={i} c={C.amber}><Name>{w.id}</Name><Flow steps={arr(w.steps)}/></Card>)}
                </Section>
                <Section title="Rules" color={C.warn} count={arr(env.rules).length}>
                  {arr(env.rules).map((r,i)=><Card key={i} c={C.warn}><div style={{display:"flex",alignItems:"center",gap:8}}><Name>{r.id}</Name><Pill c={C.warn}>{r.type}</Pill></div>{(r.when||r.then)&&<div style={{fontSize:12,color:C.muted,marginTop:4,fontFamily:MONO}}>{r.when?`when ${fmtCond(r.when)}`:""}{r.then?` → ${fmtThen(r.then)}`:""}</div>}</Card>)}
                </Section>
                <Section title="Configuration" color={C.emD} count={env.configuration?Object.keys(env.configuration).length:0}>
                  {env.configuration&&<Card c={C.emD}>{Object.entries(env.configuration).map(([k,v],i)=><div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:13,padding:"3px 0",borderBottom:i<Object.keys(env.configuration).length-1?`1px solid ${C.lineSoft}`:"none"}}><span style={{color:C.muted}}>{k}</span><span style={{fontWeight:600,fontFamily:MONO,fontSize:12}}>{fmtVal(v)}</span></div>)}</Card>}
                </Section>
              </div>
              <div style={{position:"sticky",top:16}}>
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8}}>
                  <span style={{fontFamily:MONO,fontSize:12,color:C.faint}}>environment.yaml</span>
                  {yaml&&<button onClick={()=>navigator.clipboard?.writeText(yaml)} style={{fontSize:11,padding:"3px 9px",borderRadius:6,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,cursor:"pointer"}}>복사</button>}
                </div>
                <pre className="col" style={{margin:0,background:"#1C1D1A",color:"#D8D9D2",borderRadius:12,padding:16,fontFamily:MONO,fontSize:12,lineHeight:1.7,overflow:"auto",maxHeight:560,whiteSpace:"pre-wrap",wordBreak:"break-word"}}>{yaml}</pre>
                <div style={{fontSize:11,color:C.faint,marginTop:8,lineHeight:1.6}}>이 판정은 <b style={{color:C.muted}}>규칙 기반 코드</b>가 합니다(AI 아님). 위 추천만 AI가 제안합니다.</div>
              </div>
            </div>}
          </div>;
        })()}
      </div>}

      {storePanel && !ext && (
        <FranchisePanel
          repo={repo}
          defaultName={nenv?.meta?.name || "내 매장"}
          activeStore={activeStore}
          initialText={text}
          initialYaml={yaml}
          initialCfgOverride={cfgOverride}
          onCreated={(s)=>{
            lastSavedRef.current=JSON.stringify({text,yaml,cfgOverride});
            setActiveStore(s);
            setStoreSavedAt(new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
          }}
          onLoaded={(s, store)=>{
            const st=store.state||{};
            lastSavedRef.current=JSON.stringify({text:st.text||"",yaml:st.yaml||"",cfgOverride:st.cfgOverride||{}});
            setActiveStore(s);
            setText(st.text||""); setYaml(st.yaml||""); setLocalCfgOverride(st.cfgOverride||{});
            setLocalScreen("design");
            setStoreSavedAt(new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
          }}
          onClose={()=>setStorePanel(false)}
        />
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════
   FRANCHISE — 가맹점 코드(멀티테넌트) 개설/불러오기 패널
   ══════════════════════════════════════════════ */
function FranchisePanel({repo, defaultName, activeStore, initialText, initialYaml, initialCfgOverride, onCreated, onLoaded, onClose}){
  const [name,setName]=useState(()=> (activeStore&&activeStore.name) || defaultName || "내 매장");
  const [code,setCode]=useState(()=> (activeStore&&activeStore.code) || "");
  const [pin,setPin]=useState("");
  const [loadCode,setLoadCode]=useState("");
  const [loadPin,setLoadPin]=useState("");
  const [busy,setBusy]=useState("");
  const [err,setErr]=useState("");
  const [loadErr,setLoadErr]=useState("");
  const [msg,setMsg]=useState("");
  const [localStores,setLocalStores]=useState([]);
  const [copied,setCopied]=useState("");

  useEffect(()=>{
    let ok=true;
    try{
      Promise.resolve(repo.listStores && repo.listStores()).then(list=>{ if(ok && Array.isArray(list)) setLocalStores(list); }).catch(()=>{});
    }catch(_){}
    return ()=>{ ok=false; };
  },[repo, activeStore&&activeStore.code]);

  useEffect(()=>{
    if(!activeStore) return;
    setName(activeStore.name || defaultName || activeStore.code);
    setCode(activeStore.code);
    setLoadCode(activeStore.code);
  },[activeStore]);

  function autoCode(){
    const seed=`${defaultName||""} ${name||""}`;
    let g=generateStoreCode(seed);
    for(let i=0;i<6 && localStores.some(s=>s.code===g);i++) g=generateStoreCode(seed);
    setCode(g); setErr("");
  }

  async function create(){
    if(busy) return;
    const c=normalizeStoreCode(code);
    const ce=storeCodeError(c); if(ce){ setErr(ce); return; }
    const pe=pinError(pin); if(pe){ setErr(pe); return; }
    setBusy("create"); setErr(""); setMsg("");
    const pinUsed=pin;
    try{
      const store=await repo.createStore({ code:c, name:(name||"").trim()||defaultName||c, pin:pinUsed, state:{text:initialText||"", yaml:initialYaml||"", cfgOverride:initialCfgOverride||{}} });
      setCode(store.code); setName(store.name); setPin("");
      setMsg(`가맹점 '${store.code}' 개설 완료! 아래 전용 링크를 복사해 전달하세요.`);
      onCreated && onCreated({ code:store.code, name:store.name, pin:pinUsed });
    }catch(e){ setErr(e?.message || String(e)); }
    finally{ setBusy(""); }
  }

  async function load(){
    if(busy) return;
    const c=normalizeStoreCode(loadCode);
    const ce=storeCodeError(c); if(ce){ setLoadErr(ce); return; }
    const pe=pinError(loadPin); if(pe){ setLoadErr(pe); return; }
    setBusy("load"); setLoadErr(""); setMsg("");
    const pinUsed=loadPin;
    try{
      const store=await repo.getStore(c);
      if(!store){ setLoadErr(`가맹점 코드 '${c}'로 개설된 매장을 찾을 수 없어요.`); return; }
      await repo.verifyAdminPin(c, pinUsed);
      setCode(store.code); setName(store.name); setLoadPin("");
      setMsg(`가맹점 '${store.code}'을(를) 불러왔어요. 설계를 고치면 이 가맹점에 자동 저장됩니다.`);
      onLoaded && onLoaded({ code:store.code, name:store.name, pin:pinUsed }, store);
    }catch(e){
      setLoadErr(e?.code==="UNAUTHORIZED" || e?.status===401 ? "관리자 PIN이 맞지 않아요." : (e?.message || "불러오지 못했어요."));
    }finally{ setBusy(""); }
  }

  async function copy(label, text){
    const ok=await copyText(text);
    setCopied(ok?label:"");
    setTimeout(()=>setCopied(c=>c===label?"":c), 2200);
  }

  const links=activeStore ? buildStoreLinks(activeStore.code) : null;

  return (
    <div role="dialog" aria-modal="true" data-testid="franchise-panel" style={{position:"fixed",inset:0,background:"rgba(15,16,14,.5)",zIndex:1000,display:"flex",alignItems:"flex-start",justifyContent:"center",padding:"24px 12px",overflowY:"auto"}}>
      <div style={{background:C.panel,borderRadius:18,width:"100%",maxWidth:560,padding:"20px 20px 22px",boxShadow:"0 18px 50px rgba(0,0,0,.22)"}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginBottom:6}}>
          <div style={{fontSize:17,fontWeight:700}}>🏪 가맹점 코드로 개설하기</div>
          <button type="button" onClick={onClose} aria-label="가맹점 패널 닫기" style={{border:"none",background:C.lineSoft,color:C.muted,width:30,height:30,borderRadius:99,cursor:"pointer",fontSize:14,fontWeight:700}}>✕</button>
        </div>
        <div style={{fontSize:12.5,color:C.muted,lineHeight:1.6,marginBottom:14}}>지금 설계한 환경과 요금 설정을 가맹점 코드로 저장하고, 손님용 예약 링크와 점주용 관리자 링크를 만듭니다.</div>

        <div style={{marginBottom:12}}>
          <div style={{fontSize:12.5,fontWeight:700,marginBottom:6}}>매장명</div>
          <input data-testid="store-name" aria-label="매장명" value={name} onChange={e=>setName(e.target.value)} placeholder="매장명" style={inputStyle}/>
        </div>
        <div style={{marginBottom:12}}>
          <div style={{fontSize:12.5,fontWeight:700,marginBottom:6}}>가맹점 코드</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            <input data-testid="store-code" aria-label="가맹점 코드" value={code} onChange={e=>{ setCode(e.target.value.toLowerCase().replace(/\s+/g,"")); setErr(""); }} placeholder="예: gangnam-stay" style={{...inputStyle,flex:"1 1 180px",minWidth:0,fontFamily:MONO}}/>
            <button type="button" className="es-tool-btn" data-testid="auto-code-btn" onClick={autoCode} style={{whiteSpace:"nowrap"}}>🎲 자동 생성</button>
          </div>
          <div style={{fontSize:11,color:C.faint,marginTop:5,lineHeight:1.5}}>영문 소문자·숫자·하이픈(-) 2~30자. 링크 주소에 그대로 들어갑니다.</div>
        </div>
        <div style={{marginBottom:14}}>
          <div style={{fontSize:12.5,fontWeight:700,marginBottom:6}}>관리자 PIN</div>
          <input data-testid="store-pin" aria-label="관리자 PIN" type="password" autoComplete="off" value={pin} onChange={e=>{ setPin(e.target.value); setErr(""); }} placeholder="4자 이상 (예: 4821)" style={inputStyle}/>
          <div style={{fontSize:11,color:C.faint,marginTop:5,lineHeight:1.5}}>점주 관리자 링크에 들어올 때 확인합니다. PIN은 해시로만 저장되며 원문은 저장하지 않아요.</div>
        </div>
        <button type="button" data-testid="create-store-btn" onClick={create} disabled={busy==="create"} style={{width:"100%",padding:"12px",borderRadius:10,border:"none",background:busy==="create"?C.lineSoft:C.em,color:busy==="create"?C.faint:"#fff",fontSize:14,fontWeight:700,cursor:busy==="create"?"default":"pointer"}}>{busy==="create"?"개설 중…":"🏪 이 가맹점 코드로 개설하기"}</button>
        {err && <div style={{marginTop:9,fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{err}</div>}
        {msg && <div style={{marginTop:9,fontSize:12.5,color:C.emD,background:C.emL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{msg}</div>}

        {links && (
          <div style={{marginTop:14,padding:"13px 14px",background:C.emL,border:`1px solid ${C.em}33`,borderRadius:12}}>
            <div style={{fontSize:13,fontWeight:700,color:C.emD,marginBottom:9}}>✅ 가맹점 '{activeStore.code}' 전용 링크</div>
            {[["손님용 예약 링크", links.guest, "guest-link"], ["점주용 관리자 링크", links.admin, "admin-link"]].map(([label,url,testid])=>(
              <div key={testid} style={{marginBottom:9}}>
                <div style={{fontSize:11.5,fontWeight:700,color:C.emD,marginBottom:4}}>{label}</div>
                <div className="store-link-row" style={{display:"flex",gap:6,alignItems:"center"}}>
                  <input readOnly data-testid={testid} aria-label={label} value={url} onFocus={e=>e.target.select()} style={{flex:"1 1 220px",minWidth:0,padding:"8px 10px",borderRadius:8,border:`1px solid ${C.em}44`,fontSize:11.5,color:C.ink,background:"#fff",fontFamily:MONO}}/>
                  <button type="button" className="es-tool-btn" onClick={()=>copy(label,url)} style={{borderColor:C.em,color:C.emD,whiteSpace:"nowrap"}}>{copied===label?"✓ 복사됨":"복사"}</button>
                </div>
              </div>
            ))}
            <div style={{fontSize:11,color:C.muted,lineHeight:1.55}}>손님 링크는 예약 화면만 보이고, 관리자 링크는 PIN 확인 후 관리자 화면이 열립니다. 설계를 수정하면 이 가맹점에 자동 저장됩니다.</div>
            <div data-testid="franchise-qr" style={{marginTop:11,display:"flex",gap:12,alignItems:"center",flexWrap:"wrap",background:"#fff",borderRadius:10,padding:"10px 11px"}}>
              <img src={qrSvgDataUrl(links.guest,{border:3,title:`${activeStore.name||activeStore.code} 예약 QR`})} width={88} height={88} alt="손님용 예약 QR 코드" style={{display:"block",flex:"0 0 auto",borderRadius:6}}/>
              <div style={{fontSize:11.5,color:C.muted,lineHeight:1.55,minWidth:0,flex:"1 1 150px"}}>이 QR을 인쇄해 가게에 붙이면 손님이 바로 예약할 수 있어요. <b style={{color:C.emD}}>PNG 다운로드·인쇄 카드</b>는 점주 관리자 화면의 <b style={{color:C.emD}}>QR 코드</b> 탭에 있어요.</div>
            </div>
          </div>
        )}

        <div style={{marginTop:16,paddingTop:14,borderTop:`1px dashed ${C.line}`}}>
          <div style={{fontSize:13,fontWeight:700,marginBottom:6}}>📂 기존 가맹점 코드 불러오기</div>
          <div style={{fontSize:12,color:C.muted,marginBottom:9,lineHeight:1.55}}>이미 개설한 가맹점 코드와 관리자 PIN을 입력하면 그 매장의 설계를 불러와 수정할 수 있어요.</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>
            <input data-testid="load-code" aria-label="불러올 가맹점 코드" value={loadCode} onChange={e=>{ setLoadCode(e.target.value.toLowerCase().replace(/\s+/g,"")); setLoadErr(""); }} placeholder="가맹점 코드" style={{...inputStyle,flex:"1 1 150px",minWidth:0,fontFamily:MONO}}/>
            <input data-testid="load-pin" aria-label="불러올 가맹점 관리자 PIN" type="password" autoComplete="off" value={loadPin} onChange={e=>{ setLoadPin(e.target.value); setLoadErr(""); }} placeholder="관리자 PIN" style={{...inputStyle,flex:"0 1 130px",minWidth:0}}/>
            <button type="button" className="es-tool-btn" data-testid="load-store-btn" onClick={load} disabled={busy==="load"} style={{whiteSpace:"nowrap"}}>{busy==="load"?"불러오는 중…":"불러오기"}</button>
          </div>
          {localStores.length>0 && (
            <div style={{display:"flex",gap:5,flexWrap:"wrap",alignItems:"center",marginBottom:6}}>
              <span style={{fontSize:11,color:C.faint}}>이 브라우저에 저장된 가맹점:</span>
              {localStores.map(s=>(
                <button key={s.code} type="button" onClick={()=>{ setLoadCode(s.code); setLoadErr(""); }} style={{fontSize:11.5,padding:"3px 9px",borderRadius:99,border:`1px solid ${C.line}`,background:"#fff",color:C.ink,cursor:"pointer",fontFamily:MONO}}>{s.code}</button>
              ))}
            </div>
          )}
          {loadErr && <div style={{fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{loadErr}</div>}
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   STORE MODE — ?store={code} 손님 예약 화면 / ?store={code}&role=admin 점주 관리자
   가맹점 코드별로 저장소가 분리되어 서로의 예약·설정이 섞이지 않는다.
   ══════════════════════════════════════════════ */
function StoreMessage({code, title, message}){
  return <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
    <style>{GLOBAL_CSS}</style>
    <div className="es-nav">
      <div style={{display:"flex",gap:3}}><span style={{width:12,height:12,borderRadius:3,background:C.em}}/><span style={{width:12,height:12,borderRadius:3,background:C.ai}}/></div>
      <span style={{fontFamily:MONO,fontSize:13,fontWeight:700}}>Environment Studio</span>
    </div>
    <div className="es-wrap" style={{maxWidth:460}}>
      <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:18,padding:"26px 22px",marginTop:18,textAlign:"center"}}>
        <div style={{fontSize:34,marginBottom:10}}>🏪</div>
        <div style={{fontSize:17,fontWeight:700,marginBottom:8,overflowWrap:"anywhere"}}>{title}</div>
        <div style={{fontSize:13,color:C.muted,lineHeight:1.65,overflowWrap:"anywhere"}}>{message}</div>
        {code && <div style={{marginTop:12,fontFamily:MONO,fontSize:11.5,color:C.faint}}>가맹점 코드: {code}</div>}
      </div>
    </div>
  </div>;
}

function StoreMessageInline({message}){
  return <div style={{maxWidth:440,margin:"0 auto",background:C.panel,border:`1px solid ${C.line}`,borderRadius:16,padding:24,textAlign:"center",color:C.muted,fontSize:13,lineHeight:1.6}}>{message}</div>;
}

function StoreGuestHeader({store}){
  return <div style={{background:C.panel,borderBottom:`1px solid ${C.line}`,padding:"12px 20px",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
    <span style={{fontSize:16}}>🏪</span>
    <span style={{fontSize:15,fontWeight:700,overflowWrap:"anywhere",minWidth:0}}>{prettyName(store.name||store.code)}</span>
    <span data-testid="store-code-badge" style={{fontFamily:MONO,fontSize:11,padding:"3px 9px",borderRadius:99,background:C.emL,color:C.emD,fontWeight:700}}>가맹점 {store.code}</span>
    <span style={{marginLeft:"auto",fontSize:11,color:C.faint}}>온라인 예약</span>
  </div>;
}

function bookingErrorMessage(e, fallbackPrefix){
  if(e && ["SLOT_BLOCKED","DUPLICATE_SLOT","CAPACITY_EXCEEDED"].includes(e.code)) return e.message;
  return `${fallbackPrefix||"저장"} 실패: ${e?.message||String(e)}`;
}

function StoreApp({code, role, repo}){
  const [store,setStore]=useState(null);
  const [loading,setLoading]=useState(true);
  const [loadErr,setLoadErr]=useState("");
  const [authed,setAuthed]=useState(false);
  const [pin,setPin]=useState("");
  const [pinInput,setPinInput]=useState("");
  const [pinErr,setPinErr]=useState("");
  const [authBusy,setAuthBusy]=useState(false);
  const [screen,setScreen]=useState("admin");   // admin | design | preview
  const [toast,setToast]=useState("");
  const [saveLabel,setSaveLabel]=useState("");
  const [pick,setPick]=useState({});
  const [view,setView]=useState("book");
  const saveTimer=useRef(null);
  const pendingRef=useRef(null);
  const mountedRef=useRef(true);

  const validCode=isValidStoreCode(code);
  const nenv=useMemo(()=> store ? parseStoreEnv(store) : null, [store]);

  useEffect(()=>{
    mountedRef.current=true;
    return ()=>{ mountedRef.current=false; if(saveTimer.current) clearTimeout(saveTimer.current); };
  },[]);

  async function refresh(silent){
    if(!validCode){ setLoading(false); setLoadErr("가맹점 코드 형식이 올바르지 않아요. 영문 소문자·숫자·하이픈 2~30자로 입력해 주세요."); return; }
    try{
      const s=await repo.getStore(code);
      if(!mountedRef.current) return;
      if(s){ setStore(s); if(!silent) setLoadErr(""); }
      else if(!silent) setLoadErr(`가맹점 코드 '${code}'에 해당하는 매장을 찾을 수 없어요.`);
    }catch(e){
      if(!silent && mountedRef.current) setLoadErr(e?.message || "가맹점 정보를 불러오지 못했어요.");
    }finally{ if(!silent && mountedRef.current) setLoading(false); }
  }

  useEffect(()=>{ refresh(false); /* eslint-disable-next-line */ },[code]);

  useEffect(()=>{
    if(!validCode) return;
    const tick=()=>{ if(typeof document==="undefined" || !document.hidden) refresh(true); };
    const t=setInterval(tick, 2500);
    const onStorage=(e)=>{ if(!e || e.key===STORES_KEY || e.key==null) refresh(true); };
    const onVis=()=>{ if(typeof document==="undefined" || !document.hidden) refresh(true); };
    try{ window.addEventListener("storage", onStorage); document.addEventListener("visibilitychange", onVis); }catch(_){}
    return ()=>{ clearInterval(t); try{ window.removeEventListener("storage", onStorage); document.removeEventListener("visibilitychange", onVis); }catch(_){} };
    /* eslint-disable-next-line */
  },[code,validCode]);

  async function submitPin(e){
    if(e && e.preventDefault) e.preventDefault();
    if(authBusy) return;
    setPinErr("");
    const p=String(pinInput);
    if(!p){ setPinErr("관리자 PIN을 입력하세요."); return; }
    setAuthBusy(true);
    try{
      const s=await repo.verifyAdminPin(code, p);
      if(s) setStore(s);
      setPin(p); setAuthed(true); setScreen("admin"); setPinInput("");
    }catch(err){
      setPinErr(err?.code==="UNAUTHORIZED" || err?.status===401 ? "관리자 PIN이 맞지 않아요." : (err?.code==="NOT_FOUND" ? "가맹점을 찾을 수 없어요." : (err?.message || "확인하지 못했어요.")));
    }finally{ setAuthBusy(false); }
  }

  // 저장소 응답(가맹점 전체)을 화면 상태에 합칩니다. 응답에 예약 목록이 비어 있으면 기존 목록을 유지합니다.
  const applyStoreUpdate=(updated)=>{
    if(!updated || !mountedRef.current) return;
    setStore(s=>{
      if(!s) return updated;
      const merged={...s, ...updated};
      if((!Array.isArray(updated.bookings) || updated.bookings.length===0) && (s.bookings||[]).length>0) merged.bookings=s.bookings;
      if(!Array.isArray(updated.blockedSlots)) merged.blockedSlots=s.blockedSlots||[];
      return merged;
    });
  };

  const addBooking=async(b)=>{
    try{
      const created=await repo.addBooking(code, b);
      if(mountedRef.current) setStore(s=>{
        if(!s) return s;
        const list=(s.bookings||[]).filter(x=>x.id!==created.id);
        return {...s, bookings:[...list, created]};
      });
      return created;
    }catch(e){ if(mountedRef.current) setToast(bookingErrorMessage(e,"예약")); throw e; }
  };

  const updateBooking=async(id, patch, opts={})=>{
    try{
      const u=await repo.updateBooking(code, id, patch, { pin: opts.pin!==undefined ? opts.pin : pin });
      if(mountedRef.current) setStore(s=> s ? {...s, bookings:(s.bookings||[]).map(b=>b.id===id ? {...b, ...u} : b)} : s);
      return u;
    }catch(e){ if(mountedRef.current) setToast(bookingErrorMessage(e,"변경")); throw e; }
  };

  const updateConfig=async(key, val)=>{
    if(!store) return;
    const nextState={...(store.state||{}), cfgOverride:{...((store.state&&store.state.cfgOverride)||{}), [key]:val}};
    setStore(s=> s ? {...s, state:nextState} : s);
    try{
      const updated=await repo.updateStore(code, { pin, patch:{ state:nextState } });
      applyStoreUpdate(updated);
      setSaveLabel("요금 설정 저장됨 · "+new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
    }catch(e){ setToast("설정 저장 실패: "+(e?.message||e)); refresh(true); }
  };

  const applyRuleState=async({yaml,cfgOverride})=>{
    if(!store) return;
    const nextState={...(store.state||{}), ...(typeof yaml==="string"?{yaml}:{}), ...(cfgOverride&&typeof cfgOverride==="object"?{cfgOverride}:{})};
    setStore(s=> s ? {...s, state:nextState} : s);
    try{
      const updated=await repo.updateStore(code, { pin, patch:{ state:nextState } });
      applyStoreUpdate(updated);
      setSaveLabel("설계·규칙 저장됨 · "+new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
    }catch(e){ setToast("규칙 저장 실패: "+(e?.message||e)); refresh(true); throw e; }
  };

  const updateAddress=async(address)=>{
    try{
      const updated=await repo.updateStore(code, { pin, patch:{ address } });
      applyStoreUpdate(updated);
      setSaveLabel("주소 저장됨 · "+new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
    }catch(e){ setToast("주소 저장 실패: "+(e?.message||e)); }
  };

  const addBlockedSlot=async(input)=>{
    try{
      const updated=await repo.addBlockedSlot(code, input, { pin });
      applyStoreUpdate(updated);
      return updated;
    }catch(e){ setToast(bookingErrorMessage(e,"휴무 저장")); throw e; }
  };

  const removeBlockedSlot=async(id)=>{
    try{
      const updated=await repo.removeBlockedSlot(code, id, { pin });
      applyStoreUpdate(updated);
      return updated;
    }catch(e){ setToast(bookingErrorMessage(e,"휴무 해제")); throw e; }
  };

  const applyBlockedSlots=async(nextList)=>{
    try{
      const updated=await repo.updateStore(code, { pin, patch:{ blockedSlots: nextList } });
      applyStoreUpdate(updated);
      return updated;
    }catch(e){ setToast(bookingErrorMessage(e,"휴무 저장")); throw e; }
  };

  const applyRulePlan=async(plan)=>{
    const next=plan&&plan.next; if(!next) return false;
    await applyRuleState({yaml:next.yaml,cfgOverride:next.cfgOverride});
    if(Array.isArray(next.blockedSlots)) await applyBlockedSlots(next.blockedSlots);
    return true;
  };

  const persistState=(st)=>{
    if(!store) return;
    const nextState={...(store.state||{}), text:st.text, yaml:st.yaml, cfgOverride:st.cfgOverride||{}};
    pendingRef.current=nextState;
    setStore(s=> s ? {...s, state:nextState} : s);
    if(saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current=setTimeout(()=>{ saveTimer.current=null; flushSave(); }, 450);
  };

  async function flushSave(){
    const st=pendingRef.current;
    if(!st) return;
    pendingRef.current=null;
    try{
      const updated=await repo.updateStore(code, { pin, patch:{ state:st } });
      if(mountedRef.current) setStore(s=> s ? {...s, ...updated, state: updated.state || st} : updated);
      setSaveLabel("설계 저장됨 · "+new Date().toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",second:"2-digit"}));
    }catch(e){ if(mountedRef.current) setToast("설계 저장 실패: "+(e?.message||e)); }
  }

  const exitDesign=async()=>{
    if(saveTimer.current){ clearTimeout(saveTimer.current); saveTimer.current=null; }
    if(pendingRef.current) await flushSave();
    setScreen("admin");
  };

  if(loading){
    return <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
      <style>{GLOBAL_CSS}</style>
      <div className="es-wrap"><div style={{padding:60,textAlign:"center",color:C.muted,fontSize:13}}><Spin/> 가맹점 정보를 불러오는 중…</div></div>
    </div>;
  }
  if(!store){
    return <StoreMessage code={code} title="매장을 찾을 수 없어요" message={loadErr || `'${code}' 가맹점 코드로 개설된 매장이 없어요. 링크가 정확한지 다시 확인해 주세요.`}/>;
  }

  // ── 손님용 예약 화면 (?store={code}) — 스튜디오 설계 UI 없이 예약 화면만 ──
  if(role!=="admin"){
    return <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
      <style>{GLOBAL_CSS}</style>
      <StoreGuestHeader store={store}/>
      <div className="es-wrap">
        {toast && <div style={{maxWidth:440,margin:"0 auto 10px",background:C.warnL,color:C.warn,fontSize:12.5,padding:"8px 12px",borderRadius:9}}>{toast}</div>}
        {!nenv
          ? <StoreMessageInline message="이 매장의 예약 화면이 아직 준비되지 않았어요."/>
          : <UserScreen nenv={nenv} bookings={store.bookings||[]} blockedSlots={store.blockedSlots||[]} addBooking={addBooking}
              updateBooking={(id,patch)=>updateBooking(id,patch,{})} pick={pick} setPick={setPick} view={view} setView={setView}
              footerText={`${prettyName(store.name||store.code)} · 가맹점 코드 ${store.code}`}/>}
      </div>
    </div>;
  }

  // ── 점주용 관리자 링크: PIN 확인 ──
  if(!authed){
    return <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
      <style>{GLOBAL_CSS}</style>
      <StoreGuestHeader store={store}/>
      <div className="es-wrap" style={{maxWidth:440}}>
        <form onSubmit={submitPin} style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:18,padding:"22px 20px",marginTop:16}}>
          <div style={{fontSize:17,fontWeight:700,marginBottom:6}}>🔐 점주 관리자 확인</div>
          <div style={{fontSize:12.5,color:C.muted,lineHeight:1.65,marginBottom:14}}>'{prettyName(store.name||store.code)}' 관리자 화면을 열려면 개설할 때 정한 관리자 PIN을 입력하세요.</div>
          <input data-testid="admin-pin" aria-label="관리자 PIN" type="password" inputMode="numeric" autoComplete="off" value={pinInput} onChange={e=>{ setPinInput(e.target.value); setPinErr(""); }} placeholder="관리자 PIN" autoFocus style={inputStyle}/>
          {pinErr && <div style={{color:C.warn,fontSize:12.5,marginTop:8}}>{pinErr}</div>}
          <button type="submit" data-testid="admin-login-btn" disabled={authBusy} style={{...btnMain,background:authBusy?C.lineSoft:C.em,color:authBusy?C.faint:"#fff",cursor:authBusy?"default":"pointer"}}>{authBusy?"확인 중…":"관리자 화면 열기"}</button>
        </form>
      </div>
    </div>;
  }

  // ── 점주용 관리자: 설계 수정 (스튜디오 재사용, 가맹점 저장소에 자동 저장) ──
  if(screen==="design"){
    const st=store.state||{};
    const ctx={
      code: store.code, storeName: store.name,
      screen: "design",
      setScreen: (s)=>{ if(s==="admin") exitDesign(); else if(s==="user") setScreen("preview"); else setScreen(s); },
      bookings: store.bookings||[],
      blockedSlots: store.blockedSlots||[],
      addBooking: addBooking,
      updateBooking: (id,patch)=>updateBooking(id,patch,{pin}),
      cfgOverride: st.cfgOverride||{},
      updateConfig: (k,v)=>updateConfig(k,v),
      applyRuleState,
      applyBlockedSlots,
      onPersist: persistState,
      onExit: exitDesign,
      saveLabel: saveLabel,
    };
    return <StudioApp key={store.code} boot={{text: st.text||"", yaml: st.yaml||"", cfgOverride: st.cfgOverride||{}, blockedSlots: store.blockedSlots||[], screen:"design"}} repo={repo} storeCtx={ctx}/>;
  }

  // ── 점주용 관리자: 손님 화면 미리보기 ──
  if(screen==="preview"){
    return <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
      <style>{GLOBAL_CSS}</style>
      <div className="es-nav">
        <div style={{display:"flex",gap:3}}><span style={{width:12,height:12,borderRadius:3,background:C.em}}/><span style={{width:12,height:12,borderRadius:3,background:C.ai}}/></div>
        <span style={{fontFamily:MONO,fontSize:13,fontWeight:700}}>Environment Studio</span>
        <span className="store-badge">🏪 {store.name} · {store.code}</span>
        <span style={{fontSize:11,color:"#B7B8B1"}}>손님 화면 미리보기</span>
        <button className="es-tool-btn" style={{marginLeft:"auto"}} onClick={()=>setScreen("admin")}>← 관리자 화면</button>
      </div>
      <div className="es-wrap">
        {!nenv
          ? <StoreMessageInline message="이 매장의 예약 화면이 아직 준비되지 않았어요."/>
          : <UserScreen nenv={nenv} bookings={store.bookings||[]} blockedSlots={store.blockedSlots||[]} addBooking={addBooking}
              updateBooking={(id,patch)=>updateBooking(id,patch,{pin})} pick={pick} setPick={setPick} view={view} setView={setView}
              footerText={`${prettyName(store.name||store.code)} · 가맹점 코드 ${store.code}`}/>}
      </div>
    </div>;
  }

  // ── 점주용 관리자 화면 ──
  return <div style={{background:C.bg,minHeight:"100vh",fontFamily:KR,color:C.ink}}>
    <style>{GLOBAL_CSS}</style>
    <div className="es-nav">
      <div style={{display:"flex",gap:3}}><span style={{width:12,height:12,borderRadius:3,background:C.em}}/><span style={{width:12,height:12,borderRadius:3,background:C.ai}}/></div>
      <span style={{fontFamily:MONO,fontSize:13,fontWeight:700}}>Environment Studio</span>
      <span className="store-badge">🏪 {store.name} · {store.code}</span>
      <span style={{fontSize:11,color:"#B7B8B1"}}>점주 관리자</span>
      <span style={{marginLeft:"auto",display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
        {saveLabel && <span style={{fontSize:11,color:"#B7B8B1"}}>{saveLabel}</span>}
        <button className="es-tool-btn" data-testid="edit-design-btn" onClick={()=>setScreen("design")}>🛠 설계 수정</button>
        <button className="es-tool-btn" onClick={()=>setScreen("preview")}>👤 손님 화면 미리보기</button>
        <button className="es-tool-btn" onClick={async()=>{ await refresh(true); setToast("최신 상태로 새로고침했어요."); }} aria-label="새로고침">↻</button>
      </span>
    </div>
    <div className="es-wrap">
      {toast && <div style={{background:C.warnL,color:C.warn,fontSize:12.5,padding:"8px 12px",borderRadius:9,marginBottom:10,display:"flex",justifyContent:"space-between",gap:8,alignItems:"center"}}><span style={{minWidth:0,overflowWrap:"anywhere"}}>{toast}</span><button onClick={()=>setToast("")} style={{border:"none",background:"transparent",color:C.warn,fontWeight:700,cursor:"pointer"}}>×</button></div>}
      <div style={{fontSize:12,color:C.muted,marginBottom:8,lineHeight:1.55}}>여기서 바꾼 예약 상태·요금 설정은 손님용 링크(<b style={{fontFamily:MONO}}>?store={store.code}</b>)에 바로 반영됩니다.</div>
      {!nenv
        ? <StoreMessageInline message="이 매장의 환경 설계를 읽을 수 없어요. '설계 수정'에서 YAML을 확인해 주세요."/>
        : <AdminScreen nenv={nenv} bookings={store.bookings||[]} blockedSlots={store.blockedSlots||[]} updateBooking={(id,patch)=>updateBooking(id,patch,{pin})} addBooking={addBooking} updateConfig={updateConfig}
            yaml={(store.state||{}).yaml||""} cfgOverride={(store.state||{}).cfgOverride||{}} applyRulePlan={applyRulePlan}
            addBlockedSlot={addBlockedSlot} removeBlockedSlot={removeBlockedSlot}
            storeCode={store.code} storeName={store.name} storeAddress={store.address||""} onAddressSave={updateAddress}/>}
    </div>
  </div>;
}

/* ══════════════════════════════════════════════
   USER PREVIEW — 완성된 DSL을 읽어 실제 사용자 화면을 생성.
   도메인별 분기 없음. resources/occupancy/states/workflows/rules를 읽어서.
   ══════════════════════════════════════════════ */
/* ══════════════════════════════════════════════
   USER SCREEN — 완성된 DSL(정규화본)로 실제 예약/신청. 결과는 Runtime Store에 저장.
   점유 겹침은 진짜로 검사한다(이미 예약된 슬롯은 막힘).
   ══════════════════════════════════════════════ */
function UserScreen({nenv,bookings,blockedSlots=[],addBooking,updateBooking,pick,setPick,view,setView,footerText}){
  const kind=nenv.kind;                 // slot | day | range | none | approval
  const res=nenv.resources[0];
  const cfg=nenv.configuration||{};
  const spec=nenv.priceSpec||null;
  const [doneState,setDoneState]=useState(null);   // {msg, quote}
  const [editingId,setEditingId]=useState(null);   // 예약 변경 중인 예약 번호
  const [opErr,setOpErr]=useState("");
  const [mineQuery,setMineQuery]=useState("");
  const myBookings=bookings.filter(b=>b.kind!=="block");
  const labelOf=s=>prettyLabel(s,"예약 대상");

  async function cancelBooking(id){
    setOpErr("");
    try{ await updateBooking(id,{status:"취소"}); }
    catch(e){ setOpErr(e?.message||"취소하지 못했어요."); }
  }
  async function saveEditedBooking(id,patch){
    setOpErr("");
    try{ await updateBooking(id,patch); setEditingId(null); }
    catch(e){ setOpErr(e?.message||"변경하지 못했어요."); throw e; }
  }

  // 내 예약 목록 화면 (취소·변경 가능 + 결제 금액)
  const MineView=()=>{
    const q=mineQuery.trim().toLowerCase();
    const shown=myBookings.filter(b=>{
      if(!q) return true;
      const hay=[b.id,b.target,b.slotKey,...bookingInputLines(b),JSON.stringify(b.detail||{}),JSON.stringify(b.inputs||{})].join(" ").toLowerCase();
      return hay.includes(q);
    });
    return <div style={{marginTop:4}}>
      {opErr && <div data-testid="user-error" style={{fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:9,marginBottom:10,lineHeight:1.5}}>{opErr}</div>}
      {myBookings.length>1 && <input value={mineQuery} onChange={e=>setMineQuery(e.target.value)} placeholder="예약 번호·연락처로 찾기" aria-label="예약 번호 또는 연락처로 찾기" style={{width:"100%",padding:"9px 11px",borderRadius:9,border:`1px solid ${C.line}`,fontSize:12.5,marginBottom:10,background:"#fff",color:C.ink}}/>}
      {myBookings.length===0
        ? <div style={{fontSize:13,color:C.faint,textAlign:"center",padding:"30px 0"}}>아직 예약이 없습니다.</div>
        : shown.length===0
          ? <div style={{fontSize:12.5,color:C.faint,textAlign:"center",padding:"20px 0"}}>조건에 맞는 예약이 없습니다.</div>
          : shown.map(b=>{
            const cc=canCancel(b,cfg);
            const cancelled=isCancelledStatus(b.status);
            const inputs=bookingInputLines(b);
            const editing=editingId===b.id;
            return <div key={b.id} style={{border:`1px solid ${C.line}`,borderRadius:12,padding:"13px 15px",marginBottom:10,opacity:cancelled?.55:1}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                <div style={{minWidth:0}}>
                  <div style={{fontSize:14,fontWeight:700,overflowWrap:"anywhere"}}>{labelOf(b.target)}{b.slotKey?` · ${b.slotKey}`:""}</div>
                  <div style={{fontSize:11.5,color:C.faint,marginTop:2}}>{b.id} · {cancelled?"취소됨":prettyState(b.status)}</div>
                </div>
                {!cancelled && <div style={{display:"flex",gap:6,flexWrap:"wrap",justifyContent:"flex-end"}}>
                  {cc.allowed
                    ? <>
                        <button data-testid={`mine-edit-${b.id}`} onClick={()=>{ setOpErr(""); setEditingId(editing?null:b.id); }} style={{fontSize:12.5,padding:"7px 13px",borderRadius:8,border:`1px solid ${C.ink}33`,background:"#fff",color:C.ink,fontWeight:600,cursor:"pointer"}}>{editing?"변경 닫기":"예약 변경"}</button>
                        <button data-testid={`mine-cancel-${b.id}`} onClick={()=>cancelBooking(b.id)} style={{fontSize:12.5,padding:"7px 13px",borderRadius:8,border:`1px solid ${C.warn}55`,background:"#fff",color:C.warn,fontWeight:600,cursor:"pointer"}}>취소하기</button>
                      </>
                    : <span style={{fontSize:11,color:C.faint,textAlign:"right",maxWidth:150}}>취소 불가</span>}
                </div>}
              </div>
              {inputs.length>0 && <div style={{fontSize:11.5,color:C.muted,marginTop:5,overflowWrap:"anywhere"}}>{inputs.join(" · ")}</div>}
              {b.quote && <div style={{fontSize:12.5,color:C.emD,fontWeight:700,marginTop:6}}>결제 금액 {formatWon(b.quote.finalAmount)}</div>}
              {b.quote?.steps?.length>0 && <div style={{fontSize:11.5,color:C.muted,marginTop:2,overflowWrap:"anywhere"}}>{breakdownText(b.quote)}</div>}
              {!cancelled && cc.deadlineText && <div style={{fontSize:11.5,color:cc.allowed?C.emD:C.warn,marginTop:8,padding:"7px 10px",background:cc.allowed?C.emL:C.warnL,borderRadius:8,lineHeight:1.5}}>
                {cc.allowed?`✓ ${cc.deadlineText}`:`✕ ${cc.reason}`}
              </div>}
              {editing && <BookingEditForm booking={b} nenv={nenv} bookings={bookings} blockedSlots={blockedSlots} onSave={saveEditedBooking} onCancel={()=>setEditingId(null)}/>}
            </div>;
          })}
    </div>;
  };

  if(kind==="approval"){
    const ent=nenv.entities[0]||nenv.relationships[0];
    const entFields=(ent?.fields||[]).filter(f=>!/^id$/i.test(f.key)&&!RAW_TYPES.has(String(f.key).toLowerCase())&&fieldLabel(f));
    const approvalQuote=spec&&spec.basePrice!=null ? computeQuote(spec,{units:1,dates:null,inputs:{...pick,...(pick.inputs||{})}}) : null;
    return <ScreenFrame title={prettyName(nenv.meta.name)} sub="신청 화면" view={view} setView={setView} mineCount={myBookings.length} footer={footerText}>
      {view==="mine" ? MineView() : doneState
        ? <Success msg={doneState.msg} quote={doneState.quote} onMore={()=>{setDoneState(null);setPick({});}} onMine={()=>{setDoneState(null);setView("mine");}}/>
        : <>
          {opErr && <div data-testid="user-error" style={{fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:9,marginBottom:10,lineHeight:1.5}}>{opErr}</div>}
          <ApprovalForm nenv={nenv} pick={pick} setPick={setPick}/>
          <RuleNotes cfg={cfg} spec={spec}/>
          {approvalQuote && <PriceBreakdown quote={approvalQuote} title="예상 금액"/>}
          <button onClick={async()=>{
            setOpErr("");
            const label=prettyLabel((entFields[0]&&pick[entFields[0].key])||"신청","신청");
            const q=approvalQuote;
            try{
              await addBooking({kind:"approval",target:label,detail:{...pick},inputs:pick.inputs,when:Date.now(),status:(nenv.relationships[0]?.states?.list[0])||"제출됨",quote:q||undefined});
              setDoneState({msg:"신청이 접수되었습니다.",quote:q||null});
            }catch(e){ setOpErr(e?.message||"신청하지 못했어요."); }
          }} style={btnMain}>제출하기</button>
        </>}
    </ScreenFrame>;
  }

  // 예약형 — 이미 예약된 것 + 관리자 차단(block) 계산 (Runtime에서)
  const taken=(targetLabel,slotKey)=>bookings.some(b=>{
    if(isCancelledStatus(b.status)) return false;
    if(b.target!==targetLabel && b.target!=="__ALL__") return false;
    if(b.kind==="block" && b.blockFrom){
      return slotKey>=b.blockFrom && slotKey<=b.blockTo;
    }
    return b.slotKey===slotKey;
  });
  const isDayBlocked=(ts,time)=> ts!=null && !!blockedSlotOnDate(blockedSlots, ts, {time:time||null, now:Date.now()});

  const resources=nenv.resources;
  const multi=resources.length>1;
  const selRes = multi ? resources.find(r=>r.id===pick.resId) : resources[0];
  const unit = selRes?.unit || "slot";
  const alloc = selRes?.alloc || "exclusive";
  const unitTxt = u=>u==="slot"?"시간":u==="day"?"일":u==="range"?"기간":"수량";

  // range(기간)일 때 박 수 계산
  const nights = (pick.checkInTs!=null && pick.checkOutTs!=null) ? Math.max(1, Math.round((pick.checkOutTs-pick.checkInTs)/86400000)) : 0;

  // 현재 선택으로 견적(단가·할증·할인·최종 금액)을 계산 — 요약/완료/관리자 화면과 같은 함수.
  const inputFields = spec?.conditionFields || [];
  const setInput=(key,val)=>setPick(pp=>({...pp,inputs:{...(pp.inputs||{}),[key]:val}}));
  const quoteDates = (()=>{
    if(unit==="range"){
      if(pick.checkInTs!=null && pick.checkOutTs!=null && nights>0){
        const out=[]; for(let i=0;i<nights;i++) out.push(pick.checkInTs+i*86400000); return out;
      }
      return null;
    }
    if((unit==="day"||unit==="slot") && pick.dateTs!=null) return [pick.dateTs];
    return null;
  })();
  const quoteUnits = unit==="range" ? (nights>0?nights:1) : (unit==="none"&&alloc==="quantity") ? Math.max(1,+(pick.qty||1)) : 1;
  const quote = spec && spec.basePrice!=null ? computeQuote(spec,{units:quoteUnits,dates:quoteDates,inputs:pick.inputs||{}}) : null;

  return <ScreenFrame title={prettyName(nenv.meta.name)} sub="예약 화면" view={view} setView={setView} mineCount={myBookings.length} footer={footerText}>
    {view==="mine" ? MineView() : doneState
      ? <Success msg={doneState.msg} quote={doneState.quote} onMore={()=>{setDoneState(null);setPick({});}} onMine={()=>{setDoneState(null);setView("mine");}}/>
      : <>
        {/* 0단계: 시설 선택 (자원이 여러 종류일 때만) */}
        {multi && <>
          <Label>어떤 시설을 예약할까요?</Label>
          <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:18}}>
            {resources.map(r=>(
              <button key={r.id} onClick={()=>setPick({resId:r.id})} style={{padding:"10px 15px",borderRadius:99,border:`1.5px solid ${pick.resId===r.id?C.em:C.line}`,background:pick.resId===r.id?C.em:"#fff",cursor:"pointer",fontSize:13,fontWeight:600,color:pick.resId===r.id?"#fff":C.ink}}>
                {prettyLabel(r.label||r.id,"예약 대상")}<span style={{fontSize:10.5,opacity:.7,marginLeft:5}}>{unitTxt(r.unit)}</span>
              </button>
            ))}
          </div>
        </>}

        {/* 1단계: 대상 선택 */}
        {(!multi || pick.resId) && (selRes && selRes.instances.length>0 ? <>
          <Label>{multi?`${prettyLabel(selRes.label||selRes.id,"예약 대상")} — 무엇을 예약할까요?`:"무엇을 예약할까요?"}</Label>
          <InstancePicker resource={selRes} selectedLabel={pick.target} onPick={label=>setPick(pp=>({...pp,target:label}))}/>
        </> : (alloc==="quantity" && selRes) ? null : <div style={{fontSize:13,color:C.faint,marginBottom:16}}>예약 대상이 설정되지 않았습니다.</div>)}

        {/* 2단계 — Temporal unit에 따라 */}
        {/* slot: 날짜 + 시간 */}
        {pick.target && unit==="slot" && <>
          <Label>날짜를 선택하세요</Label>
          <DatePick pick={pick} setPick={setPick} field="date" taken={(lbl,ts)=> isDayBlocked(ts, pick.time)}/>
          {pick.date && <>
            <Label>시간을 선택하세요</Label>
            <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:7,marginBottom:8}}>
              {genTimeSlots(cfg).map((t,i)=>{
                const key=`${pick.date} ${t}`;
                const isTaken=taken(pick.target,key) || isDayBlocked(pick.dateTs,t);
                return <button key={i} disabled={isTaken} onClick={()=>setPick(pp=>({...pp,time:t,slotKey:key}))} style={{padding:"9px 0",borderRadius:9,border:`1px solid ${pick.time===t?C.em:C.line}`,background:isTaken?C.lineSoft:pick.time===t?C.em:"#fff",color:isTaken?C.faint:pick.time===t?"#fff":C.ink,fontSize:12.5,fontWeight:600,cursor:isTaken?"not-allowed":"pointer",textDecoration:isTaken?"line-through":"none"}}>{t}</button>;
              })}
            </div>
            <div style={{fontSize:11,color:C.faint,marginBottom:6}}>회색은 이미 예약되었거나 휴무·차단된 시간입니다</div>
          </>}
        </>}

        {/* day: 날짜 하나 */}
        {pick.target && unit==="day" && <>
          <Label>날짜를 선택하세요</Label>
          <DatePick pick={pick} setPick={setPick} field="date" taken={(d,ts)=> (alloc==="exclusive" && taken(pick.target,d)) || isDayBlocked(ts)}/>
        </>}

        {/* range: 체크인 ~ 체크아웃 */}
        {pick.target && unit==="range" && <>
          <Label>{pick.checkIn?"체크아웃 날짜를 선택하세요":"체크인 날짜를 선택하세요"}</Label>
          <RangePick pick={pick} setPick={setPick} isDisabled={ts=>isDayBlocked(ts)}/>
          {pick.checkIn && pick.checkOut && <div style={{marginTop:8,padding:"10px 12px",background:C.emL,borderRadius:9}}>
            <div style={{fontSize:13,color:C.emD,fontWeight:700}}>{pick.checkIn} → {pick.checkOut} · {nights}박</div>
            {spec&&spec.basePrice!=null && <div style={{fontSize:12.5,color:C.emD,marginTop:2}}>{spec.unitLabel} {formatWon(spec.basePrice)} × {nights}{spec.unitShort}</div>}
          </div>}
        </>}

        {/* quantity(수량제) — 수량 입력 */}
        {(pick.target || (alloc==="quantity" && selRes && selRes.instances.length===0)) && alloc==="quantity" && unit==="none" && <>
          <Label>수량을 입력하세요</Label>
          <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16,flexWrap:"wrap"}}>
            <button onClick={()=>setPick(pp=>({...pp,qty:Math.max(1,(pp.qty||1)-1)}))} style={qtyBtn}>−</button>
            <span style={{fontSize:18,fontWeight:700,minWidth:30,textAlign:"center"}}>{pick.qty||1}</span>
            <button onClick={()=>setPick(pp=>({...pp,qty:(pp.qty||1)+1}))} style={qtyBtn}>+</button>
            {selRes?.capacity!=null&&<span style={{fontSize:12,color:C.faint}}>재고 {selRes.capacity}개</span>}
          </div>
        </>}

        {/* 요금 조건 입력 (예: 회원 등급) — 규칙이 참조하는 필드만 */}
        {inputFields.length>0 && <div style={{marginBottom:14}}>
          {inputFields.map(f=>{
            const curVal=pick.inputs?.[f.key];
            const noneSel=curVal===undefined||curVal===""||curVal===null;
            const isSel=v=>!noneSel&&sameValue(curVal,v);
            return <div key={f.key} style={{marginBottom:12}}>
              <Label>{f.label}</Label>
              <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                <button onClick={()=>setInput(f.key,"")} style={optChip(noneSel)}>선택 안 함</button>
                {f.values.map((o,i)=>(
                  <button key={i} onClick={()=>setInput(f.key,o.value)} style={optChip(isSel(o.value))}>{`${o.label}${o.hint?` · ${o.hint}`:""}`}</button>
                ))}
              </div>
            </div>;
          })}
        </div>}

        <RuleNotes cfg={cfg} spec={spec}/>
        {quote && <PriceBreakdown quote={quote} title="요금 안내"/>}
        {opErr && <div data-testid="user-error" style={{fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:9,marginTop:10,lineHeight:1.5}}>{opErr}</div>}

        {(()=>{
          // 예약 완료 가능 여부
          const ready =
            unit==="slot" ? (pick.target && pick.date && pick.time)
          : unit==="day"  ? (pick.target && pick.date)
          : unit==="range"? (pick.target && pick.checkIn && pick.checkOut)
          : (alloc==="quantity") ? true
          : !!pick.target;
          const confirm=async()=>{
            setOpErr("");
            let slotKey, when=Date.now(), extra={};
            if(unit==="slot"){ slotKey=`${pick.date} ${pick.time}`;
              const [h,m]=String(pick.time).split(":").map(Number); const d=new Date(pick.dateTs||Date.now()); d.setHours(h||0,m||0,0,0); when=d.getTime(); }
            else if(unit==="day"){ slotKey=pick.date; when=pick.dateTs||Date.now(); }
            else if(unit==="range"){ slotKey=`${pick.checkIn}~${pick.checkOut}`; when=pick.checkInTs; extra={rangeFrom:pick.checkIn,rangeTo:pick.checkOut,fromTs:pick.checkInTs,toTs:pick.checkOutTs,nights}; }
            else { slotKey=`${pick.qty||1}개`; }
            const facility=multi?`${prettyLabel(selRes.label||selRes.id,"예약 대상")} · `:"";
            const q=quote;
            const payload={kind:unit,alloc,target:pick.target||selRes?.label,slotKey,facility:selRes?.label,detail:{...pick},inputs:pick.inputs,when,...extra,quote:q||undefined,capacity:selRes?.capacity!=null?selRes.capacity:1};
            if(alloc==="quantity" && unit==="none") payload.qty=Math.max(1,+(pick.qty||1));
            try{
              await addBooking(payload);
              setDoneState({msg:`${facility}${prettyLabel(pick.target||selRes?.label||selRes?.id,"예약 대상")} · ${slotKey} 예약이 확정되었습니다.`,quote:q||null});
            }catch(e){ setOpErr(e?.message||"예약하지 못했어요."); }
          };
          return <button disabled={!ready} onClick={confirm} style={{...btnMain,background:!ready?C.lineSoft:C.em,color:!ready?C.faint:"#fff",cursor:ready?"pointer":"default"}}>예약하기</button>;
        })()}
      </>}
  </ScreenFrame>;
}

/* ══════════════════════════════════════════════
   ADMIN SCREEN — Runtime을 관리 + 자원 기간 중지(block) + 설정(Configuration) 수정.
   원칙: 자원을 지우지 않고 '기간 차단'으로 비활성화. 차단은 Runtime의 block 예약(자원×기간 점유).
   그 기간에 걸친 기존 예약은 자동 취소하지 않고 관리자에게 경고로 보여준다.
   ══════════════════════════════════════════════ */
function AdminScreen({nenv,bookings,blockedSlots=[],updateBooking,addBooking,updateConfig,yaml="",cfgOverride={},applyRulePlan,addBlockedSlot,removeBlockedSlot,storeCode="",storeName="",storeAddress="",onAddressSave}){
  const cfg=nenv.configuration||{};
  const spec=nenv.priceSpec||null;
  const active=bookings.filter(b=>!isCancelledStatus(b.status) && b.kind!=="block");
  const machine = nenv.resources[0]?.states || nenv.relationships[0]?.states || nenv.entities.find(e=>e.states)?.states;
  const nextStates = machine?machine.list:[];
  const [tab,setTab]=useState("bookings");
  const [blockFor,setBlockFor]=useState(null);   // 중지 설정 중인 자원 label
  const [editingId,setEditingId]=useState(null); // 관리자 예약 변경 중인 번호
  const [opErr,setOpErr]=useState("");
  // 말로 규칙 수정
  const [ruleText,setRuleText]=useState("");
  const [rulePlan,setRulePlan]=useState(null);
  const [ruleErr,setRuleErr]=useState("");
  const [ruleOk,setRuleOk]=useState("");
  const [ruleBusy,setRuleBusy]=useState(false);
  // 휴무·차단 추가 폼
  const [blockMode,setBlockMode]=useState("date");   // date | weekday
  const [blockDate,setBlockDate]=useState("");
  const [blockWeekday,setBlockWeekday]=useState("2");
  const [blockTime,setBlockTime]=useState("");
  const [blockReason,setBlockReason]=useState("");
  const [blockErr,setBlockErr]=useState("");
  const [blockMsg,setBlockMsg]=useState("");
  const [blockBusy,setBlockBusy]=useState(false);

  const isLive=(k)=>{
    const s=k.toLowerCase();
    return /cancel|취소/.test(s)
      || /slotminutes|slotlength|slot_unit/.test(s)
      || /operating_hours|open|close|start|end|운영|영업|마감|시작|종료/.test(s)
      || /price|요금|가격|weekend|주말|peak|성수기|vip|discount|할인|surcharge|할증/.test(s);
  };
  const liveLabel=(k)=>{
    const s=k.toLowerCase();
    if(/cancel|취소/.test(s)) return "취소 안내에 반영";
    if(/price|요금|가격|weekend|주말|peak|성수기|vip|discount|할인|surcharge|할증/.test(s)) return "요금 계산에 반영";
    if(/slotminutes|slotlength|slot_unit|operating_hours|open|close|start|end|운영|영업|마감/.test(s)) return "예약 시간표에 반영";
    return "실시간 반영";
  };

  /* ── 말로 규칙 수정: 미리보기(Diff) → 적용/취소 ── */
  function previewRule(text){
    setRuleOk("");
    const p=planRuleChange({yaml:yaml||"",cfgOverride:cfgOverride||{},blockedSlots:blockedSlots||[]}, text);
    if(!p.ok){ setRulePlan(null); setRuleErr(p.message); return; }
    if(p.noop){ setRulePlan(null); setRuleErr(p.message); return; }
    setRuleErr("");
    setRulePlan(p);
  }
  async function applyRule(){
    if(!rulePlan || ruleBusy) return;
    setRuleBusy(true); setRuleErr(""); setRuleOk("");
    try{
      await applyRulePlan(rulePlan);
      setRulePlan(null); setRuleText("");
      setRuleOk("규칙을 적용했어요. 손님 화면과 저장소에 반영됐어요.");
    }catch(e){ setRuleErr(e?.message||"규칙을 적용하지 못했어요."); }
    finally{ setRuleBusy(false); }
  }
  function cancelRulePreview(){ setRulePlan(null); setRuleErr(""); }

  async function changeBooking(id,patch){
    setOpErr("");
    try{ await updateBooking(id,patch); return true; }
    catch(e){ setOpErr(e?.message||"변경하지 못했어요."); return false; }
  }
  async function saveEditedBooking(id,patch){
    setOpErr("");
    await updateBooking(id,patch);
    setEditingId(null);
  }
  async function submitBlockedSlot(){
    if(blockBusy) return;
    setBlockErr(""); setBlockMsg("");
    if(blockMode==="date" && !blockDate){ setBlockErr("막을 날짜를 선택하세요."); return; }
    setBlockBusy(true);
    try{
      const input=blockMode==="date"
        ? { date:blockDate, time:blockTime||undefined, reason:blockReason }
        : { weekday:Number(blockWeekday), time:blockTime||undefined, reason:blockReason };
      await addBlockedSlot(input);
      setBlockMsg("휴무·차단을 추가했어요.");
      setBlockDate(""); setBlockReason("");
    }catch(e){ setBlockErr(e?.message||"차단을 추가하지 못했어요."); }
    finally{ setBlockBusy(false); }
  }
  async function removeBlocked(id){
    setBlockErr(""); setBlockMsg("");
    try{ await removeBlockedSlot(id); setBlockMsg("차단을 해제했어요."); }
    catch(e){ setBlockErr(e?.message||"차단을 해제하지 못했어요."); }
  }

  const timeOptions=genTimeSlots(cfg);

  return <div>
    <div className="admin-head" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginBottom:14,flexWrap:"wrap"}}>
      <div style={{minWidth:0,flex:"1 1 220px"}}>
        <div style={{fontSize:12,color:C.muted}}>관리자 화면</div>
        <div style={{fontSize:22,fontWeight:700,lineHeight:1.25,wordBreak:"keep-all",overflowWrap:"anywhere"}}>{prettyName(nenv.meta.name)}</div>
      </div>
      <div className="admin-tabs" style={{display:"flex",gap:6,flexWrap:"wrap",minWidth:0}}>
        {[["bookings",`예약/신청 (${active.length})`],["block",`휴무·차단${blockedSlots.length?` (${blockedSlots.length})`:""}`],["resources","자원"],["config","설정"],["qr","QR 코드"]].map(([k,l])=>(
          <button key={k} data-testid={`admin-tab-${k}`} onClick={()=>setTab(k)} style={{fontSize:12.5,padding:"7px 13px",borderRadius:99,border:`1px solid ${tab===k?C.ink:C.line}`,background:tab===k?C.ink:"#fff",color:tab===k?"#fff":C.muted,fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"}}>{l}</button>
        ))}
      </div>
    </div>

    {/* 말로 규칙 수정하기 — 입력 → Diff 미리보기 → [적용]/[취소] */}
    <div data-testid="rule-editor" style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:"14px 16px",marginBottom:14}}>
      <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:4}}>
        <span style={{fontSize:14,fontWeight:700}}>말로 규칙 수정하기</span>
        <span style={{fontSize:11,color:C.ai,background:C.aiL,padding:"2px 8px",borderRadius:99,fontWeight:700}}>미리보기 후 적용</span>
      </div>
      <div style={{fontSize:12,color:C.muted,marginBottom:9,lineHeight:1.55}}>예시를 누르거나 문장을 입력하세요. 바뀌기 전 → 후를 먼저 보여 드리고, <b style={{color:C.ink}}>[적용]</b>을 눌러야 실제로 바뀝니다.</div>
      <div className="rule-chips" style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:9}}>
        {RULE_EXAMPLES.map((ex,i)=>(
          <button key={ex} type="button" data-testid={`rule-chip-${i}`} onClick={()=>{ setRuleText(ex); previewRule(ex); }} style={{fontSize:12,padding:"5px 11px",borderRadius:99,border:`1px solid ${C.ai}44`,background:"#fff",color:C.ai,fontWeight:600,cursor:"pointer"}}>{ex}</button>
        ))}
      </div>
      <form onSubmit={e=>{ e.preventDefault(); previewRule(ruleText); }} style={{display:"flex",gap:6,flexWrap:"wrap"}}>
        <input data-testid="rule-input" aria-label="말로 규칙 수정하기" value={ruleText} onChange={e=>{ setRuleText(e.target.value); setRuleErr(""); setRuleOk(""); if(rulePlan) setRulePlan(null); }} placeholder='예: "주말 할증 20%로"' style={{...inputStyle,flex:"1 1 220px",minWidth:0}}/>
        <button type="submit" data-testid="rule-preview-btn" disabled={!ruleText.trim()} style={{fontSize:12.5,padding:"9px 15px",borderRadius:9,border:"none",background:ruleText.trim()?C.ink:C.lineSoft,color:ruleText.trim()?"#fff":C.faint,fontWeight:700,cursor:ruleText.trim()?"pointer":"default",whiteSpace:"nowrap"}}>미리보기</button>
      </form>
      {ruleErr && <div data-testid="rule-error" style={{marginTop:9,fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{ruleErr}</div>}
      {ruleOk && <div data-testid="rule-ok" style={{marginTop:9,fontSize:12.5,color:C.emD,background:C.emL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{ruleOk}</div>}
      {rulePlan && <div data-testid="rule-diff" style={{marginTop:10,border:`1px solid ${C.ai}44`,background:C.aiL,borderRadius:12,padding:"12px 14px"}}>
        <div style={{fontSize:12.5,fontWeight:700,color:C.ai,marginBottom:8}}>변경 미리보기 · {rulePlan.title}</div>
        {rulePlan.changes.map((ch,i)=>(
          <div key={i} className="rule-diff-row" style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:6}}>
            <span style={{fontSize:12,fontWeight:700,color:C.muted,minWidth:64}}>{ch.label}</span>
            <span data-testid="rule-diff-before" style={{fontSize:13,color:C.warn,background:"#fff",padding:"4px 9px",borderRadius:8,textDecoration:"line-through",overflowWrap:"anywhere"}}>{ch.before}</span>
            <span style={{color:C.faint}}>→</span>
            <span data-testid="rule-diff-after" style={{fontSize:13,color:C.emD,background:"#fff",padding:"4px 9px",borderRadius:8,fontWeight:700,overflowWrap:"anywhere"}}>{ch.after}</span>
          </div>
        ))}
        <div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap"}}>
          <button type="button" data-testid="rule-apply-btn" disabled={ruleBusy} onClick={applyRule} style={{fontSize:12.5,padding:"8px 16px",borderRadius:8,border:"none",background:ruleBusy?C.lineSoft:C.em,color:ruleBusy?C.faint:"#fff",fontWeight:700,cursor:ruleBusy?"default":"pointer"}}>{ruleBusy?"적용 중…":"적용"}</button>
          <button type="button" data-testid="rule-cancel-btn" onClick={cancelRulePreview} style={{fontSize:12.5,padding:"8px 14px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,fontWeight:600,cursor:"pointer"}}>취소</button>
        </div>
        <div style={{fontSize:11,color:C.muted,marginTop:6,lineHeight:1.5}}>아직 적용 전이에요. [적용]을 누르면 저장되고 손님 화면에 반영됩니다.</div>
      </div>}
    </div>

    {tab==="bookings" && <>
      {opErr && <div data-testid="admin-error" style={{fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 12px",borderRadius:9,marginBottom:10,lineHeight:1.5}}>{opErr}</div>}
      <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,overflow:"hidden"}}>
      {bookings.length===0
        ? <div style={{padding:"40px 20px",textAlign:"center",color:C.faint,fontSize:13}}>아직 예약/신청이 없습니다. 사용자 화면에서 예약하면 여기에 실시간으로 나타납니다.</div>
        : bookings.map((b,i)=>{
          const isBlock=b.kind==="block";
          const cancelled=isCancelledStatus(b.status);
          const inputs=isBlock?[]:bookingInputLines(b);
          const q=b.quote;
          const editing=editingId===b.id;
          const targetTxt=isBlock
            ? `🚧 ${prettyLabel(b.target,"자원")} 사용 중지 · ${b.blockFrom}~${b.blockTo}`
            : `${prettyLabel(b.target,"예약 대상")}${b.slotKey?` · ${b.slotKey}`:""}`;
          const statusTxt=isBlock?(cancelled?"해제됨":"중지"):(cancelled?"취소":prettyState(b.status));
          return <React.Fragment key={b.id}>
            <div className="booking-row" style={{display:"flex",alignItems:"flex-start",gap:10,flexWrap:"wrap",padding:"14px 14px",borderBottom:(i<bookings.length-1||editing)?`1px solid ${C.lineSoft}`:"none",opacity:cancelled?.5:1,background:isBlock?C.amberL:"transparent"}}>
              <div style={{fontFamily:MONO,fontSize:11,color:C.faint,minWidth:40,paddingTop:2}}>{b.id}</div>
              <div style={{flex:"1 1 170px",minWidth:0}}>
                <div style={{fontSize:14,fontWeight:600,overflowWrap:"anywhere"}}>{targetTxt}</div>
                {!isBlock && q && <div style={{fontSize:12.5,color:C.emD,fontWeight:700,marginTop:3}}>결제 금액 {formatWon(q.finalAmount)}</div>}
                {!isBlock && q?.steps?.length>0 && <div style={{fontSize:11.5,color:C.muted,marginTop:1,overflowWrap:"anywhere"}}>{breakdownText(q)}</div>}
                {!isBlock && inputs.length>0 && <div style={{fontSize:11.5,color:C.muted,marginTop:2,overflowWrap:"anywhere"}}>{inputs.join(" · ")}</div>}
                <div style={{fontSize:11.5,color:C.faint,marginTop:2,overflowWrap:"anywhere"}}>{isBlock?(b.note||"관리자 차단"):new Date(b.createdAt).toLocaleString("ko-KR",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})}</div>
              </div>
              <div style={{display:"flex",alignItems:"center",gap:6,marginLeft:"auto",flexWrap:"wrap",maxWidth:"100%"}}>
                <span style={{fontSize:11,fontWeight:700,padding:"3px 9px",borderRadius:99,background:cancelled?C.warnL:isBlock?C.amber+"22":C.emL,color:cancelled?C.warn:isBlock?C.amber:C.emD,whiteSpace:"nowrap"}}>{statusTxt}</span>
                {!cancelled && <div className="booking-actions" style={{display:"flex",gap:5,flexWrap:"wrap",justifyContent:"flex-end"}}>
                  {!isBlock && nextStates.filter(s=>s!==b.status).slice(0,2).map(s=>(
                    <button key={s} onClick={()=>changeBooking(b.id,{status:s})} style={{fontSize:11,padding:"4px 9px",borderRadius:7,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,cursor:"pointer",whiteSpace:"nowrap"}}>{prettyState(s)}</button>
                  ))}
                  {!isBlock && <button data-testid={`admin-edit-${b.id}`} onClick={()=>{ setOpErr(""); setEditingId(editing?null:b.id); }} style={{fontSize:11,padding:"4px 9px",borderRadius:7,border:`1px solid ${C.ink}33`,background:"#fff",color:C.ink,cursor:"pointer",whiteSpace:"nowrap"}}>{editing?"닫기":"변경"}</button>}
                  <button onClick={()=>changeBooking(b.id,{status:"취소"})} style={{fontSize:11,padding:"4px 9px",borderRadius:7,border:`1px solid ${C.warn}44`,background:"#fff",color:C.warn,cursor:"pointer",whiteSpace:"nowrap"}}>{isBlock?"중지 해제":"취소"}</button>
                </div>}
              </div>
            </div>
            {editing && <div style={{padding:"0 14px 14px",borderBottom:i<bookings.length-1?`1px solid ${C.lineSoft}`:"none"}}>
              <BookingEditForm booking={b} nenv={nenv} bookings={bookings} blockedSlots={blockedSlots} onSave={saveEditedBooking} onCancel={()=>setEditingId(null)}/>
            </div>}
          </React.Fragment>;
        })}
      </div>
    </>}

    {tab==="block" && <div data-testid="blocked-tab" style={{display:"flex",flexDirection:"column",gap:12}}>
      <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:16}}>
        <div style={{fontSize:14,fontWeight:700,marginBottom:4}}>🚫 휴무·차단 날짜/시간 관리</div>
        <div style={{fontSize:12,color:C.muted,lineHeight:1.55,marginBottom:12}}>특정 날짜나 매주 반복되는 요일, 특정 시간대를 막아 두면 손님 예약·변경이 거절돼요. 막힌 날짜는 손님 화면에서 회색으로 표시됩니다.</div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:10}}>
          <button type="button" data-testid="block-mode-date" onClick={()=>{ setBlockMode("date"); setBlockErr(""); }} style={optChip(blockMode==="date")}>특정 날짜</button>
          <button type="button" data-testid="block-mode-weekday" onClick={()=>{ setBlockMode("weekday"); setBlockErr(""); }} style={optChip(blockMode==="weekday")}>매주 요일 반복</button>
        </div>
        <div className="ops-form" style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"flex-end"}}>
          {blockMode==="date"
            ? <label style={{fontSize:12,color:C.muted,display:"flex",flexDirection:"column",gap:4}}>날짜
                <input data-testid="block-date-input" type="date" value={blockDate} onChange={e=>{ setBlockDate(e.target.value); setBlockErr(""); }} style={{...inputStyle,padding:"8px 10px",fontSize:13}}/>
              </label>
            : <label style={{fontSize:12,color:C.muted,display:"flex",flexDirection:"column",gap:4}}>요일
                <select data-testid="block-weekday-select" value={blockWeekday} onChange={e=>{ setBlockWeekday(e.target.value); setBlockErr(""); }} style={{...inputStyle,padding:"8px 10px",fontSize:13,width:120}}>
                  {WEEKDAY_NAMES.map((w,i)=><option key={i} value={String(i)}>{i===0?"일요일":`${w}요일`}</option>)}
                </select>
              </label>}
          <label style={{fontSize:12,color:C.muted,display:"flex",flexDirection:"column",gap:4}}>시간대
            <select data-testid="block-time-select" value={blockTime} onChange={e=>{ setBlockTime(e.target.value); setBlockErr(""); }} style={{...inputStyle,padding:"8px 10px",fontSize:13,width:130}}>
              <option value="">종일</option>
              {timeOptions.map(t=><option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label style={{fontSize:12,color:C.muted,display:"flex",flexDirection:"column",gap:4,flex:"1 1 130px",minWidth:0}}>사유 (선택)
            <input data-testid="block-reason-input" value={blockReason} onChange={e=>{ setBlockReason(e.target.value); setBlockErr(""); }} placeholder="예: 정기 휴무" style={{...inputStyle,padding:"8px 10px",fontSize:13}}/>
          </label>
          <button type="button" data-testid="block-add-btn" disabled={blockBusy} onClick={submitBlockedSlot} style={{fontSize:12.5,padding:"9px 15px",borderRadius:9,border:"none",background:blockBusy?C.lineSoft:C.amber,color:blockBusy?C.faint:"#fff",fontWeight:700,cursor:blockBusy?"default":"pointer",whiteSpace:"nowrap"}}>{blockBusy?"추가 중…":"차단 추가"}</button>
        </div>
        {blockErr && <div data-testid="block-error" style={{marginTop:9,fontSize:12.5,color:C.warn,background:C.warnL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{blockErr}</div>}
        {blockMsg && <div data-testid="block-msg" style={{marginTop:9,fontSize:12.5,color:C.emD,background:C.emL,padding:"8px 11px",borderRadius:8,lineHeight:1.5}}>{blockMsg}</div>}
      </div>
      <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:"6px 16px"}}>
        {blockedSlots.length===0
          ? <div style={{padding:"20px 0",textAlign:"center",color:C.faint,fontSize:13}}>등록된 휴무·차단이 없습니다.</div>
          : blockedSlots.map((s,i)=>(
            <div key={s.id} data-testid={`blocked-row-${s.id}`} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:"11px 0",borderBottom:i<blockedSlots.length-1?`1px solid ${C.lineSoft}`:"none",flexWrap:"wrap"}}>
              <div style={{minWidth:0,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                <span style={{fontSize:13,fontWeight:700,color:C.amber,background:C.amberL,padding:"3px 9px",borderRadius:99,whiteSpace:"nowrap"}}>🚫 {blockedSlotLabel(s, Date.now())}</span>
                {s.reason && <span style={{fontSize:12,color:C.muted,overflowWrap:"anywhere"}}>{s.reason}</span>}
              </div>
              <button type="button" data-testid={`blocked-remove-${s.id}`} onClick={()=>removeBlocked(s.id)} style={{fontSize:12,padding:"6px 11px",borderRadius:8,border:`1px solid ${C.warn}44`,background:"#fff",color:C.warn,fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"}}>차단 해제</button>
            </div>
          ))}
      </div>
      <div style={{fontSize:11.5,color:C.faint,lineHeight:1.55}}>객실·의사 등 특정 대상을 기간으로 막으려면 <b style={{color:C.muted}}>자원</b> 탭에서 <b style={{color:C.muted}}>중지</b>를 누르세요.</div>
    </div>}

    {tab==="resources" && <div style={{display:"flex",flexDirection:"column",gap:10}}>
      {nenv.resources.length===0 && <div style={{fontSize:13,color:C.faint,padding:20,textAlign:"center",background:C.panel,borderRadius:14,border:`1px solid ${C.line}`}}>이 업무에는 예약 자원이 없습니다 (승인·신청형).</div>}
      {nenv.resources.map(r=>(
        <div key={r.id} style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:16,minWidth:0}}>
          <div style={{fontSize:15,fontWeight:700,marginBottom:8,lineHeight:1.4,wordBreak:"keep-all",overflowWrap:"anywhere"}}>
            {prettyLabel(r.label||r.id,"예약 대상")} <span style={{fontSize:12,fontWeight:400,color:C.faint}}>· {r.unit==="slot"?"시간 단위":r.unit==="range"?"기간 단위":r.unit==="day"?"하루 단위":"수량"} {r.alloc==="quantity"?`· 수량제(${r.capacity??"?"}개)`:"· 독점"} 점유{r.instances.length>0?` · 총 ${r.instances.length}개`:""}{r.patternInfo?` (${r.patternInfo.text})`:""}</span>
          </div>
          {r.instances.length>0
            ? <AdminInstanceList resource={r} bookings={bookings} blockFor={blockFor} setBlockFor={setBlockFor}/>
            : <span style={{fontSize:12.5,color:C.faint}}>{r.capacity!=null?`재고 ${r.capacity}개`:"등록된 대상 없음"}</span>}
          {blockFor && r.instances.some(it=>it.label===blockFor) &&
            <BlockForm target={blockFor} bookings={bookings} onCancel={()=>setBlockFor(null)}
              onConfirm={async(from,to,note)=>{
                try{ await addBooking({kind:"block",target:blockFor,blockFrom:from,blockTo:to,note}); setBlockFor(null); }
                catch(e){ setOpErr(e?.message||"차단하지 못했어요."); }
              }}/>}
        </div>
      ))}
    </div>}

    {tab==="config" && (()=>{
      const keys=Object.entries(cfg);
      const liveCount=keys.filter(([k])=>isLive(k)).length;
      const specSum=priceSpecSummary(spec);
      return <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:"6px 18px"}}>
        {specSum && <div style={{marginTop:12,marginBottom:2,padding:"10px 12px",background:C.emL,borderRadius:10,fontSize:12.5,color:C.emD,fontWeight:700,lineHeight:1.6}}>요금 구성: {specSum}</div>}
        {keys.length===0?<div style={{padding:20,textAlign:"center",color:C.faint,fontSize:13}}>설정 항목이 없습니다.</div>
        :keys.map(([k,v],i)=>{
          const live=isLive(k);
          const label=configLabel(k)||`설정 항목 ${i+1}`;
          const hint=configValueHint(k,v,spec);
          return <div key={i} className="cfg-row" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:"11px 0",borderBottom:i<keys.length-1?`1px solid ${C.lineSoft}`:"none",flexWrap:"wrap"}}>
            <div style={{flex:"1 1 180px",minWidth:0,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
              <span style={{fontSize:13.5,color:C.ink,fontWeight:600,overflowWrap:"anywhere"}}>{label}</span>
              {live
                ? <span style={{fontSize:10.5,fontWeight:700,color:C.emD,background:C.emL,padding:"1px 8px",borderRadius:99}}>● {liveLabel(k)}</span>
                : <span style={{fontSize:10.5,fontWeight:600,color:C.faint,background:C.lineSoft,padding:"1px 8px",borderRadius:99}}>참고용</span>}
              {hint && <span style={{fontSize:11.5,color:C.muted}}>{hint}</span>}
            </div>
            {Array.isArray(v)||typeof v==="object"
              ? <span style={{fontSize:13,fontWeight:600,color:C.faint,overflowWrap:"anywhere",minWidth:0}}>{Array.isArray(v)?v.map(prettyValue).join(", "):Object.values(v).map(prettyValue).join(", ")}</span>
              : <input key={`${k}-${String(v)}`} defaultValue={String(v)} onBlur={e=>{const nv=e.target.value.trim(); updateConfig(k, /^-?\d+(\.\d+)?$/.test(nv)?+nv:nv);}} className="cfg-input" style={{fontSize:13.5,fontWeight:600,textAlign:"right",padding:"5px 9px",borderRadius:7,border:`1px solid ${live?C.em:C.line}`,background:"#fff"}}/>}
          </div>;
        })}
        <div style={{fontSize:11,color:C.faint,padding:"11px 0 4px",lineHeight:1.55}}>
          <b style={{color:C.emD}}>● 반영</b> 표시된 값은 바꾸면 <b style={{color:C.muted}}>사용자 화면과 요금 계산에 즉시 적용</b>됩니다 (지금 {liveCount}개).{" "}
          <b style={{color:C.faint}}>참고용</b>은 기록·정책 관리용으로, 아직 사용자 화면에 연결되지 않았습니다.
        </div>
      </div>;
    })()}

    {tab==="qr" && (storeCode
      ? <StoreQrPanel code={storeCode} storeName={storeName||nenv.meta.name} address={storeAddress} onAddressSave={onAddressSave}/>
      : <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:"26px 20px",textAlign:"center",color:C.muted,fontSize:13,lineHeight:1.65}}>
          이 화면은 가맹점 코드 없이 설계만 보고 있어요. <b style={{color:C.ink}}>가맹점 코드로 개설</b>하면 이 곳에서 손님용 링크의 <b style={{color:C.ink}}>QR 코드·PNG 다운로드·인쇄용 카드</b>를 만들 수 있어요.
        </div>)}
  </div>;
}

// 자원 기간 중지 폼 — 기간 입력 + 그 기간에 걸친 기존 예약 경고
function BlockForm({target,bookings,onConfirm,onCancel}){
  const [from,setFrom]=useState("");const [to,setTo]=useState("");const [note,setNote]=useState("");
  // 이 자원에 걸린 기존 예약 (block 제외, 취소 제외)
  const affected=bookings.filter(b=>b.kind!=="block"&&b.status!=="취소"&&b.target===target);
  return <div style={{background:C.amberL,borderRadius:10,padding:13}}>
    <div style={{fontSize:13,fontWeight:700,color:C.amber,marginBottom:9}}>🚧 {target} 사용 중지 (공사·점검 등)</div>
    <div style={{display:"flex",gap:8,marginBottom:9,flexWrap:"wrap"}}>
      <label style={{fontSize:12,color:C.muted}}>시작 <input value={from} onChange={e=>setFrom(e.target.value)} placeholder="3/10" style={inp}/></label>
      <label style={{fontSize:12,color:C.muted}}>종료 <input value={to} onChange={e=>setTo(e.target.value)} placeholder="3/15" style={inp}/></label>
      <label style={{fontSize:12,color:C.muted,flex:1}}>사유 <input value={note} onChange={e=>setNote(e.target.value)} placeholder="인테리어 공사" style={{...inp,width:"auto",minWidth:120}}/></label>
    </div>
    {affected.length>0 && <div style={{background:"#fff",borderRadius:8,padding:10,marginBottom:9}}>
      <div style={{fontSize:12.5,fontWeight:700,color:C.warn,marginBottom:5}}>⚠ 이 자원에 예약 {affected.length}건이 있습니다</div>
      <div style={{fontSize:11.5,color:C.muted,lineHeight:1.6}}>중지해도 예약은 자동 취소되지 않습니다. 예약자에게 개별 연락해 재조정하세요:</div>
      {affected.map(b=><div key={b.id} style={{fontSize:11.5,color:C.ink,marginTop:3}}>· {b.id} {b.slotKey||""}</div>)}
    </div>}
    <div style={{display:"flex",gap:8}}>
      <button disabled={!from||!to} onClick={()=>onConfirm(from,to,note)} style={{fontSize:12.5,padding:"7px 14px",borderRadius:8,border:"none",background:(!from||!to)?C.lineSoft:C.amber,color:(!from||!to)?C.faint:"#fff",fontWeight:700,cursor:(!from||!to)?"default":"pointer"}}>중지 적용</button>
      <button onClick={onCancel} style={{fontSize:12.5,padding:"7px 12px",borderRadius:8,border:"none",background:"transparent",color:C.faint,cursor:"pointer"}}>취소</button>
    </div>
  </div>;
}
const inp={fontSize:12.5,width:70,padding:"4px 8px",borderRadius:6,border:`1px solid ${C.line}`,background:"#fff",marginLeft:4};

const btnMain={width:"100%",padding:"14px",borderRadius:12,border:"none",background:C.em,color:"#fff",fontSize:15,fontWeight:700,cursor:"pointer",marginTop:8};
const qtyBtn={width:38,height:38,borderRadius:9,border:`1px solid ${C.line}`,background:"#fff",fontSize:18,cursor:"pointer"};

function ScreenFrame({title,sub,children,view,setView,mineCount,footer}){
  return <div style={{maxWidth:440,margin:"0 auto",background:C.panel,borderRadius:20,overflow:"hidden",border:`1px solid ${C.line}`,boxShadow:"0 6px 24px rgba(0,0,0,.06)"}}>
    <div style={{background:C.ink,color:"#fff",padding:"16px 18px"}}>
      <div style={{fontSize:11,color:"#9B9C94",marginBottom:2}}>{sub}</div>
      <div style={{fontSize:16,fontWeight:700}}>{title}</div>
    </div>
    {setView && <div style={{display:"flex",borderBottom:`1px solid ${C.line}`}}>
      {[["book",sub.includes("신청")?"신청하기":"예약하기"],["mine",`내 ${sub.includes("신청")?"신청":"예약"}${mineCount?` (${mineCount})`:""}`]].map(([k,l])=>(
        <button key={k} onClick={()=>setView(k)} style={{flex:1,padding:"11px",border:"none",background:"transparent",borderBottom:`2px solid ${view===k?C.ink:"transparent"}`,color:view===k?C.ink:C.faint,fontSize:13,fontWeight:700,cursor:"pointer"}}>{l}</button>
      ))}
    </div>}
    <div style={{padding:18}}>{children}</div>
    <div style={{padding:"12px 18px",background:C.bg,borderTop:`1px solid ${C.line}`,fontSize:11,color:C.faint,textAlign:"center",overflowWrap:"anywhere"}}>{footer || "방금 만든 환경 설계로 자동 생성된 화면입니다."}</div>
  </div>;
}
function Success({msg,onMore,onMine,quote}){
  return <div style={{textAlign:"center",padding:"30px 10px"}}>
    <div style={{fontSize:40,marginBottom:12}}>✅</div>
    <div style={{fontSize:15,fontWeight:700,marginBottom:6,overflowWrap:"anywhere"}}>{msg}</div>
    {quote && <div style={{textAlign:"left",marginBottom:16}}><PriceBreakdown quote={quote} title="결제 금액 안내"/></div>}
    <div style={{fontSize:12.5,color:C.faint,marginBottom:18}}>'내 예약'에서 확인·취소할 수 있어요.</div>
    <div style={{display:"flex",gap:8,justifyContent:"center"}}>
      <button onClick={onMore} style={{fontSize:13,padding:"9px 18px",borderRadius:9,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,fontWeight:600,cursor:"pointer"}}>새로 예약</button>
      {onMine&&<button onClick={onMine} style={{fontSize:13,padding:"9px 18px",borderRadius:9,border:"none",background:C.ink,color:"#fff",fontWeight:600,cursor:"pointer"}}>내 예약 보기</button>}
    </div>
  </div>;
}
function genTimeSlots(cfg){
  const step=+(cfg.slotMinutes||cfg.slotLength||cfg.slot_unit_minutes||30);
  // 운영 시간 읽기 (key 이름 편차 흡수). "09:00" 또는 9 또는 "9" 모두 허용.
  const toMin=(v)=>{
    if(v==null) return null;
    const s=String(v).trim();
    const m=s.match(/^(\d{1,2})(?::(\d{2}))?/);
    if(!m) return null;
    return (+m[1])*60 + (m[2]?+m[2]:0);
  };
  const findVal=(re)=>{ for(const k of Object.keys(cfg)){ if(re.test(k.toLowerCase())){const t=toMin(cfg[k]); if(t!=null)return t;} } return null; };
  const start = findVal(/(open|start|begin|시작|운영.*시작|영업.*시작)/) ?? 9*60;
  const end   = findVal(/(close|end|finish|종료|마감|운영.*종료|영업.*종료)/) ?? 18*60;
  const s0 = Math.min(start,end), e0 = Math.max(start,end);
  const out=[];
  for(let m=s0; m<e0; m+=step){ const h=Math.floor(m/60), mm=m%60; out.push(`${h}:${mm===0?"00":String(mm).padStart(2,"0")}`); }
  // 과도하게 많으면 화면 보호용 상한(넉넉히 48개 = 하루를 30분 단위로 충분히 커버)
  return out.slice(0,48);
}
function Label({children}){return <div style={{fontSize:13,fontWeight:700,color:C.ink,marginBottom:9}}>{children}</div>;}
function DatePick({pick,setPick,taken,field="date"}){
  const days=Array.from({length:14},(_,i)=>i);
  const today=new Date();
  return <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:6,marginBottom:8}}>
    {days.map(d=>{const dt=new Date(today);dt.setDate(today.getDate()+d);dt.setHours(12,0,0,0);const lbl=`${dt.getMonth()+1}/${dt.getDate()}`;
      const isTaken=taken&&taken(lbl, dt.getTime());
      const sel=pick[field]===lbl;
      return <button key={d} disabled={isTaken} onClick={()=>setPick(p=>({...p,[field]:lbl,[field+"Ts"]:dt.getTime(),time:undefined,slotKey:undefined}))} style={{padding:"9px 0",borderRadius:8,border:`1px solid ${sel?C.em:C.line}`,background:isTaken?C.lineSoft:sel?C.em:"#fff",color:isTaken?C.faint:sel?"#fff":C.ink,fontSize:11.5,fontWeight:600,cursor:isTaken?"not-allowed":"pointer",textDecoration:isTaken?"line-through":"none"}}>{lbl}</button>;
    })}
  </div>;
}
// 기간 선택 — 체크인 먼저, 그다음 체크아웃(체크인 이후만 활성). 클릭으로 범위 잡음.
function RangePick({pick,setPick,isDisabled}){
  const days=Array.from({length:21},(_,i)=>i);
  const today=new Date();
  return <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:6,marginBottom:8}}>
    {days.map(d=>{const dt=new Date(today);dt.setDate(today.getDate()+d);dt.setHours(12,0,0,0);const ts=dt.getTime();const lbl=`${dt.getMonth()+1}/${dt.getDate()}`;
      const inRange = pick.checkInTs && pick.checkOutTs && ts>=pick.checkInTs && ts<=pick.checkOutTs;
      const isCI = pick.checkIn===lbl, isCO=pick.checkOut===lbl;
      const blocked = isDisabled&&isDisabled(ts);
      const disabled = blocked || (pick.checkIn && !pick.checkOut && ts<=pick.checkInTs);  // 체크아웃 고를 땐 체크인 이후만 · 휴무일은 막힘
      return <button key={d} disabled={disabled} onClick={()=>{
        setPick(p=>{
          if(!p.checkIn || (p.checkIn&&p.checkOut)){ return {...p,checkIn:lbl,checkInTs:ts,checkOut:undefined,checkOutTs:undefined}; }  // 새 체크인
          if(ts>p.checkInTs){ return {...p,checkOut:lbl,checkOutTs:ts}; }  // 체크아웃
          return {...p,checkIn:lbl,checkInTs:ts};  // 더 이른 날 누르면 체크인 갱신
        });
      }} style={{padding:"9px 0",borderRadius:8,border:`1px solid ${(isCI||isCO)?C.em:C.line}`,background:disabled?C.lineSoft:(isCI||isCO)?C.em:inRange?C.emL:"#fff",color:disabled?C.faint:(isCI||isCO)?"#fff":C.ink,fontSize:11.5,fontWeight:600,cursor:disabled?"not-allowed":"pointer"}}>{lbl}</button>;
    })}
  </div>;
}
function ApprovalForm({nenv,pick,setPick}){
  const ent=nenv.entities[0]||nenv.relationships[0];
  const rawFields=(ent?ent.fields:[]).filter(f=>!/^id$/i.test(f.key)&&!RAW_TYPES.has(String(f.key).toLowerCase())&&fieldLabel(f));
  const fields=rawFields.length?rawFields:[{key:"content",label:"신청 내용"}];
  return <div style={{marginBottom:8}}>
    {fields.map((f,i)=>(
      <div key={i} style={{marginBottom:13}}>
        <Label>{fieldLabel(f)}</Label>
        <input value={pick[f.key]||""} onChange={e=>setPick(p=>({...p,[f.key]:e.target.value}))} placeholder={`${fieldLabel(f)} 입력`} style={{width:"100%",padding:"11px 13px",borderRadius:10,border:`1px solid ${C.line}`,fontSize:14,background:"#fff"}}/>
      </div>
    ))}
  </div>;
}
function RuleNotes({cfg,spec}){
  const notes=ruleNoteLines(cfg,spec);
  if(notes.length===0) return null;
  return <div style={{marginTop:14,padding:"11px 13px",background:C.blueL,borderRadius:10}}>
    {notes.map((n,i)=><div key={i} style={{fontSize:12,color:C.blue,lineHeight:1.6}}>· {n}</div>)}
  </div>;
}
function optChip(active){
  return {fontSize:12.5,padding:"8px 13px",borderRadius:99,border:`1.5px solid ${active?C.em:C.line}`,background:active?C.emL:"#fff",color:active?C.emD:C.ink,fontWeight:active?700:600,cursor:"pointer"};
}
function PriceBreakdown({quote,title,compact}){
  if(!quote) return null;
  const b=quote.base;
  return <div style={{background:compact?C.emL:C.panel,border:`1px solid ${compact?C.em+"33":C.line}`,borderRadius:12,padding:"12px 14px",marginTop:12,textAlign:"left"}}>
    <div style={{fontSize:12.5,fontWeight:700,color:C.emD,marginBottom:6}}>{title||"요금 안내"}</div>
    <div style={{display:"flex",justifyContent:"space-between",gap:10,fontSize:12.5,color:C.ink,padding:"2px 0"}}>
      <span style={{minWidth:0,overflowWrap:"anywhere"}}>{b.unitLabel} {formatWon(b.perUnit)}{b.units!==1?` × ${b.units}${b.unitShort}`:""}</span>
      <span style={{fontWeight:600,whiteSpace:"nowrap"}}>{formatWon(b.amount)}</span>
    </div>
    {quote.steps.map((s,i)=>(
      <div key={i} style={{display:"flex",justifyContent:"space-between",gap:10,fontSize:12.5,padding:"2px 0",color:s.kind==="discount"?C.emD:C.amber}}>
        <span style={{minWidth:0,overflowWrap:"anywhere"}}>{s.label}{s.reason?<span style={{color:C.faint,fontSize:11.5}}> · {s.reason}</span>:null}</span>
        <span style={{fontWeight:600,whiteSpace:"nowrap"}}>{s.kind==="discount"?"−":"+"}{formatWon(s.amount)}</span>
      </div>
    ))}
    <div style={{display:"flex",justifyContent:"space-between",gap:10,marginTop:6,paddingTop:6,borderTop:`1px dashed ${C.line}`,fontSize:13.5,fontWeight:700}}>
      <span>최종 결제 금액</span><span style={{color:C.emD,whiteSpace:"nowrap"}}>{formatWon(quote.finalAmount)}</span>
    </div>
    {quote.steps.length===0 && quote.hasModifiers && quote.notes.length===0 && <div style={{fontSize:11.5,color:C.muted,marginTop:5}}>적용된 할인·할증이 없어 요금 변동이 없어요.</div>}
    {quote.notes.length>0 && <div style={{marginTop:7,paddingTop:6,borderTop:`1px solid ${C.lineSoft}`}}>
      {quote.notes.map((n,i)=><div key={i} style={{fontSize:11.5,color:C.muted,lineHeight:1.55}}>· {n.text}</div>)}
    </div>}
  </div>;
}
function useInstanceFilter(resource){
  const insts=useMemo(()=>resource?.instances||[],[resource]);
  const floors=useMemo(()=>[...new Set(insts.map(i=>i.floor).filter(v=>v!=null))].sort((a,b)=>a-b),[insts]);
  const [floor,setFloor]=useState("all");
  const [q,setQ]=useState("");
  const filtered=useMemo(()=>{
    const ql=q.trim().toLowerCase();
    return insts.filter(it=>{
      if(floor!=="all" && it.floor!==floor) return false;
      if(!ql) return true;
      if(String(it.label).toLowerCase().includes(ql)) return true;
      const m=ql.match(/^(\d+)\s*층?$/);
      return m ? Number(m[1])===it.floor : false;
    });
  },[insts,floor,q]);
  return {insts,floors,floor,setFloor,q,setQ,filtered};
}
function InstanceFilterBar({resource,f}){
  const total=f.insts.length;
  const pi=resource.patternInfo;
  const activeText=f.q.trim()?` · 검색 결과 ${f.filtered.length}개`:(f.floor!=="all"?` · ${f.floor}층 ${f.filtered.length}개`:"");
  return <>
    <div style={{fontSize:12,color:C.muted,marginBottom:8}}>전체 {total}개{pi?` · ${pi.text}`:""}{activeText}</div>
    {f.floors.length>0 && <div style={{display:"flex",gap:6,overflowX:"auto",paddingBottom:6,marginBottom:8,maxWidth:"100%"}}>
      <button onClick={()=>f.setFloor("all")} style={{...optChip(f.floor==="all"),whiteSpace:"nowrap",padding:"6px 11px",fontSize:12}}>전체</button>
      {f.floors.map(fl=>(
        <button key={fl} onClick={()=>f.setFloor(fl)} style={{...optChip(f.floor===fl),whiteSpace:"nowrap",padding:"6px 11px",fontSize:12}}>{fl}층</button>
      ))}
    </div>}
    {total>30 && <input value={f.q} onChange={e=>f.setQ(e.target.value)} placeholder="번호·층 검색 (예: 12층)" aria-label="대상 검색" style={{width:"100%",padding:"9px 11px",borderRadius:9,border:`1px solid ${C.line}`,fontSize:13,marginBottom:8,background:"#fff"}}/>}
  </>;
}
function InstancePicker({resource,selectedLabel,onPick}){
  const f=useInstanceFilter(resource);
  const big=f.insts.length>12;
  if(!big) return <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:18}}>
    {f.insts.map(it=>{
      const sel=selectedLabel===it.label;
      return <button key={it.id} onClick={()=>onPick(it.label)} style={{textAlign:"left",padding:"13px 15px",borderRadius:12,border:`1.5px solid ${sel?C.em:C.line}`,background:sel?C.emL:"#fff",cursor:"pointer",fontSize:14,fontWeight:600,color:C.ink,overflowWrap:"anywhere"}}>{prettyLabel(it.label,"대상")}</button>;
    })}
  </div>;
  return <div style={{marginBottom:18}}>
    <InstanceFilterBar resource={resource} f={f}/>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(118px,1fr))",gap:7,maxHeight:260,overflowY:"auto",padding:5,border:`1px solid ${C.line}`,borderRadius:10,background:C.bg}}>
      {f.filtered.map(it=>{
        const sel=selectedLabel===it.label;
        return <button key={it.id} onClick={()=>onPick(it.label)} style={{textAlign:"left",padding:"9px 10px",borderRadius:9,border:`1.5px solid ${sel?C.em:C.line}`,background:sel?C.emL:"#fff",cursor:"pointer",fontSize:12.5,fontWeight:sel?700:600,color:C.ink,overflowWrap:"anywhere"}}>{prettyLabel(it.label,"대상")}</button>;
      })}
    </div>
    {f.filtered.length===0 && <div style={{fontSize:12.5,color:C.faint,padding:"12px 0"}}>조건에 맞는 대상이 없습니다.</div>}
    {selectedLabel && <div style={{fontSize:12,color:C.emD,fontWeight:700,marginTop:8,overflowWrap:"anywhere"}}>선택: {prettyLabel(selectedLabel,"대상")}</div>}
  </div>;
}
function AdminInstanceList({resource,bookings,blockFor,setBlockFor}){
  const f=useInstanceFilter(resource);
  const big=f.insts.length>12;
  const chip=it=>{
    const blocked=bookings.some(b=>b.kind==="block"&&b.status!=="취소"&&b.target===it.label);
    return <span key={it.id} style={{fontSize:12.5,padding:"4px 10px",borderRadius:8,background:blocked?C.amberL:C.lineSoft,color:blocked?C.amber:C.ink,display:"inline-flex",alignItems:"center",gap:5,maxWidth:"100%"}}>
      {blocked&&"🚧 "}<span style={{overflowWrap:"anywhere"}}>{prettyLabel(it.label,"대상")}</span>
      <button onClick={()=>setBlockFor(blockFor===it.label?null:it.label)} style={{fontSize:10.5,padding:"1px 6px",borderRadius:6,border:"none",background:"#fff",color:C.muted,cursor:"pointer",whiteSpace:"nowrap"}}>중지</button>
    </span>;
  };
  if(!big) return <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:12}}>{f.insts.map(chip)}</div>;
  return <div style={{marginBottom:12}}>
    <InstanceFilterBar resource={resource} f={f}/>
    <div style={{display:"flex",flexWrap:"wrap",gap:6,maxHeight:240,overflowY:"auto",padding:6,border:`1px solid ${C.line}`,borderRadius:10,background:C.bg}}>{f.filtered.map(chip)}</div>
    {f.filtered.length===0 && <div style={{fontSize:12.5,color:C.faint,padding:"10px 0"}}>조건에 맞는 대상이 없습니다.</div>}
  </div>;
}
function SpinV(){return <span style={{display:"inline-block",width:11,height:11,border:`2px solid ${C.aiL}`,borderTopColor:C.ai,borderRadius:"50%",animation:"spin .6s linear infinite",verticalAlign:"middle",marginRight:5}}/>;}


const arr=x=>Array.isArray(x)?x:(x?[x]:[]);
function fmtVal(v){if(Array.isArray(v))return v.join(" → ");if(typeof v==="object"&&v)return Object.entries(v).map(([k,x])=>`${k}:${x}`).join(", ");return String(v);}
function fmtCond(w){return arr(w).map(c=>`${c.key} ${c.op} ${c.value??""}`.trim()).join(" & ");}
function fmtThen(t){if(!t)return"";return `${t.op} ${t.target||""} ${t.value??""}`.trim();}

function Section({title,color,count,children}){
  const has=count>0;
  return <div className="fade">
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
      <span style={{width:8,height:8,borderRadius:2,background:color}}/>
      <span style={{fontSize:13,fontWeight:700}}>{title}</span>
      <span style={{fontSize:11,color:C.faint,fontFamily:MONO}}>{count}</span>
    </div>
    {has ? <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:14}}>{children}</div>
         : <div style={{fontSize:12,color:C.faint,padding:"6px 0 14px",marginLeft:16}}>— 없음</div>}
  </div>;
}
function Card({c,children}){return <div style={{background:C.panel,border:`1px solid ${C.line}`,borderLeft:`3px solid ${c}`,borderRadius:10,padding:"11px 13px"}}>{children}</div>;}
function Name({children}){return <div style={{fontSize:14,fontWeight:700,fontFamily:MONO}}>{children}</div>;}
function Fields({items}){return <div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:5}}>{items.map((f,i)=><span key={i} style={{fontSize:11.5,padding:"2px 7px",borderRadius:5,background:C.lineSoft,color:C.muted}}>{typeof f==="string"?f:(f&&(f.name||f.id))||"항목"}</span>)}</div>;}
function Pill({c,children}){return <span style={{fontSize:11,padding:"2px 8px",borderRadius:99,background:c+"18",color:c,fontWeight:600}}>{children}</span>;}
function Machine({c,states}){
  const list=arr(states.list);const tr=arr(states.transitions);
  return <div style={{marginTop:8,padding:"8px 10px",background:c+"0D",borderRadius:8}}>
    <div style={{fontSize:11,color:c,fontWeight:700,marginBottom:6,fontFamily:MONO}}>STATE MACHINE</div>
    <div style={{display:"flex",gap:5,flexWrap:"wrap",alignItems:"center"}}>
      {list.map((s,i)=><React.Fragment key={i}>
        <span style={{fontSize:11.5,padding:"3px 8px",borderRadius:6,background:"#fff",border:`1px solid ${c}44`,color:C.ink,fontWeight:600}}>{typeof s==="string"?s:(s&&(s.name||s.id))||"상태"}</span>
        {i<list.length-1&&<span style={{color:c,fontSize:10}}>›</span>}
      </React.Fragment>)}
    </div>
    {tr.length>0&&<div style={{fontSize:11,color:C.faint,marginTop:6,fontFamily:MONO}}>{tr.length} transitions</div>}
  </div>;
}
function Flow({steps}){
  return <div style={{display:"flex",gap:5,flexWrap:"wrap",alignItems:"center",marginTop:6}}>
    {steps.map((s,i)=><React.Fragment key={i}>
      <div style={{padding:"5px 10px",borderRadius:7,background:C.amberL,border:`1px solid ${C.amber}44`,fontSize:12.5,fontWeight:600}}>
        {typeof s==="string"?s:(s&&(s.name||s.id))||"단계"}
        {arr(s.constraints).length>0&&<span style={{display:"block",fontSize:10,color:C.amber,fontWeight:400,marginTop:2}}>⚑ {arr(s.constraints).length} constraint</span>}
      </div>
      {i<steps.length-1&&<span style={{color:C.amber}}>→</span>}
    </React.Fragment>)}
  </div>;
}
function Spin(){return <span style={{display:"inline-block",width:12,height:12,border:"2px solid rgba(255,255,255,.4)",borderTopColor:"#fff",borderRadius:"50%",animation:"spin .6s linear infinite",verticalAlign:"middle",marginRight:4}}/>;}
function Empty(){return <div style={{padding:"50px 20px",textAlign:"center",border:`1.5px dashed ${C.line}`,borderRadius:14,color:C.faint}}>
  <div style={{fontSize:14,color:C.muted,marginBottom:4}}>위에 운영 방식을 말로 쓰고 "만들기"를 눌러보세요.</div>
  <div style={{fontSize:12.5}}>예: "이비인후과 예약. 의사 두 명, 30분 단위 진료…"</div>
</div>;}

/* ══════════════════════════════════════════════
   BOOKING EDIT — 손님('내 예약')·관리자 공용: 날짜/시간·인원·옵션 변경 폼
   ══════════════════════════════════════════════ */
function parseInitialEditPick(booking, unit){
  const now=Date.now();
  const parsed=parseSlotKey(booking.slotKey, now);
  const detail=booking.detail||{};
  const base={inputs:{...(booking.inputs||detail.inputs||{})}, detail:{...detail}, qty:Math.max(1, +(booking.qty||detail.qty||1))};
  if(unit==="slot"){
    if(parsed&&parsed.kind==="slot") return {...base,date:parsed.date.md,dateTs:parsed.date.ts,time:parsed.time};
    const d=parseDateToken(detail.date, now);
    return {...base,date:detail.date||"",dateTs:detail.dateTs||(d?d.ts:now),time:detail.time||""};
  }
  if(unit==="day"){
    if(parsed&&parsed.kind==="day") return {...base,date:parsed.date.md,dateTs:parsed.date.ts};
    const d=parseDateToken(detail.date, now);
    return {...base,date:detail.date||"",dateTs:detail.dateTs||(d?d.ts:now)};
  }
  if(unit==="range"){
    if(parsed&&parsed.kind==="range") return {...base,checkIn:parsed.from.md,checkInTs:parsed.from.ts,checkOut:parsed.to.md,checkOutTs:parsed.to.ts};
    const from=parseDateToken(detail.checkIn||booking.rangeFrom||booking.checkIn, now);
    const to=parseDateToken(detail.checkOut||booking.rangeTo||booking.checkOut, now);
    return {...base,checkIn:from?from.md:"",checkInTs:from?from.ts:undefined,checkOut:to?to.md:"",checkOutTs:to?to.ts:undefined};
  }
  return base;
}

function BookingEditForm({booking,nenv,bookings,blockedSlots=[],onSave,onCancel}){
  const res=nenv.resources.find(r=>(booking.facility&&(r.label===booking.facility||r.id===booking.facility))||r.instances.some(it=>it.label===booking.target))||nenv.resources[0];
  const unit=res?res.unit:(["slot","day","range"].includes(booking.kind)?booking.kind:"none");
  const alloc=res?.alloc||booking.alloc||"exclusive";
  const spec=nenv.priceSpec||null;
  const inputFields=spec?.conditionFields||[];
  const [ep,setEp]=useState(()=>parseInitialEditPick(booking, unit));
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState("");

  if(booking.kind==="approval"){
    const ent=nenv.entities[0]||nenv.relationships[0];
    const entFields=(ent?.fields||[]).filter(f=>!/^id$/i.test(f.key)&&!RAW_TYPES.has(String(f.key).toLowerCase())&&fieldLabel(f));
    const [detail,setDetail]=useState(()=>({...booking.detail||{}}));
    const saveApproval=async()=>{
      if(busy) return; setBusy(true); setErr("");
      try{ await onSave(booking.id,{detail:{...detail}}); }
      catch(e){ setErr(e?.message||"변경하지 못했어요."); }
      finally{ setBusy(false); }
    };
    return <div className="booking-edit" data-testid={`booking-edit-${booking.id}`} style={{marginTop:10,padding:"12px 13px",background:C.bg,border:`1px solid ${C.line}`,borderRadius:12}}>
      <div style={{fontSize:12.5,fontWeight:700,marginBottom:9}}>신청 내용 변경 · {booking.id}</div>
      {entFields.length===0 && <div style={{fontSize:12,color:C.faint,marginBottom:8}}>변경할 입력 항목이 없습니다.</div>}
      {entFields.map(f=>
        <div key={f.key} style={{marginBottom:9}}>
          <div style={{fontSize:12,fontWeight:700,marginBottom:4}}>{fieldLabel(f)}</div>
          <input value={detail[f.key]||""} onChange={e=>setDetail(d=>({...d,[f.key]:e.target.value}))} placeholder={`${fieldLabel(f)} 입력`} style={{...inputStyle,padding:"9px 11px",fontSize:13}}/>
        </div>
      )}
      {err && <div data-testid="booking-edit-error" style={{fontSize:12,color:C.warn,background:C.warnL,padding:"7px 10px",borderRadius:8,marginBottom:8}}>{err}</div>}
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <button type="button" disabled={busy} onClick={saveApproval} style={{fontSize:12.5,padding:"8px 14px",borderRadius:8,border:"none",background:busy?C.lineSoft:C.em,color:busy?C.faint:"#fff",fontWeight:700,cursor:busy?"default":"pointer"}}>{busy?"저장 중…":"변경 저장"}</button>
        <button type="button" onClick={onCancel} style={{fontSize:12.5,padding:"8px 12px",borderRadius:8,border:"none",background:"transparent",color:C.faint,cursor:"pointer"}}>닫기</button>
      </div>
    </div>;
  }

  const baseCandidate={...booking, capacity: booking.capacity!=null?booking.capacity:(res?.capacity!=null?res.capacity:1), alloc};
  const checkSlot=(slotKey)=>validateBookingCandidate(bookings, blockedSlots, {...baseCandidate, slotKey, status:"확정"}, {ignoreId:booking.id, now:Date.now()});
  const isBlockedDate=(ts,time)=>ts!=null && !!blockedSlotOnDate(blockedSlots, ts, {time:time||null, now:Date.now()});
  const nights=(ep.checkInTs!=null&&ep.checkOutTs!=null)?Math.max(1,Math.round((ep.checkOutTs-ep.checkInTs)/86400000)):0;
  const qUnits=unit==="range"?(nights||1):(alloc==="quantity"&&unit==="none")?Math.max(1,+(ep.qty||1)):1;
  const qDates=unit==="range"?(nights>0?Array.from({length:nights},(_,i)=>ep.checkInTs+i*86400000):null):((unit==="slot"||unit==="day")&&ep.dateTs!=null?[ep.dateTs]:null);
  const previewQuote=spec&&spec.basePrice!=null?computeQuote(spec,{units:qUnits,dates:qDates,inputs:ep.inputs||{}}):null;

  const save=async()=>{
    if(busy) return; setBusy(true); setErr("");
    try{
      let patch={};
      if(unit==="slot"){
        if(!ep.date||!ep.time) throw new Error("날짜와 시간을 선택하세요.");
        const slotKey=`${ep.date} ${ep.time}`;
        const [h,m]=String(ep.time).split(":").map(Number); const d=new Date(ep.dateTs||Date.now()); d.setHours(h||0,m||0,0,0);
        patch={slotKey, when:d.getTime(), date:ep.date, dateTs:ep.dateTs, time:ep.time, detail:{...(booking.detail||{}), date:ep.date, dateTs:ep.dateTs, time:ep.time, slotKey}};
      } else if(unit==="day"){
        if(!ep.date) throw new Error("날짜를 선택하세요.");
        patch={slotKey:ep.date, when:ep.dateTs, date:ep.date, dateTs:ep.dateTs, detail:{...(booking.detail||{}), date:ep.date, dateTs:ep.dateTs}};
      } else if(unit==="range"){
        if(!ep.checkIn||!ep.checkOut) throw new Error("체크인·체크아웃 날짜를 선택하세요.");
        const n=Math.max(1,Math.round((ep.checkOutTs-ep.checkInTs)/86400000));
        const slotKey=`${ep.checkIn}~${ep.checkOut}`;
        patch={slotKey, when:ep.checkInTs, checkIn:ep.checkIn, checkOut:ep.checkOut, checkInTs:ep.checkInTs, checkOutTs:ep.checkOutTs, rangeFrom:ep.checkIn, rangeTo:ep.checkOut, fromTs:ep.checkInTs, toTs:ep.checkOutTs, nights:n, detail:{...(booking.detail||{}), checkIn:ep.checkIn, checkOut:ep.checkOut, checkInTs:ep.checkInTs, checkOutTs:ep.checkOutTs, nights:n}};
      } else if(alloc==="quantity"){
        const qty=Math.max(1, +(ep.qty||1));
        patch={slotKey:`${qty}개`, qty, detail:{...(booking.detail||{}), qty}};
      }
      const inputs=ep.inputs||{};
      patch.inputs=inputs;
      patch.detail={...(patch.detail||booking.detail||{}), inputs};
      if(previewQuote) patch.quote=previewQuote;
      await onSave(booking.id, patch);
    }catch(e){ setErr(e?.message||"변경하지 못했어요."); }
    finally{ setBusy(false); }
  };

  return <div className="booking-edit" data-testid={`booking-edit-${booking.id}`} style={{marginTop:10,padding:"12px 13px",background:C.bg,border:`1px solid ${C.line}`,borderRadius:12}}>
    <div style={{fontSize:12.5,fontWeight:700,marginBottom:9}}>예약 변경 · {booking.id} {booking.target?`· ${prettyLabel(booking.target,"예약 대상")}`:""}</div>
    {unit==="slot" && <>
      <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:6}}>날짜</div>
      <DatePick pick={ep} setPick={setEp} field="date" taken={(lbl,ts)=> isBlockedDate(ts, ep.time) || (ep.time ? !checkSlot(`${lbl} ${ep.time}`).ok : false)}/>
      {ep.date && <>
        <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:6}}>시간</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:6,marginBottom:8}}>
          {genTimeSlots(nenv.configuration||{}).map((t,i)=>{
            const resChk=checkSlot(`${ep.date} ${t}`);
            const blocked=isBlockedDate(ep.dateTs,t);
            const dis=!resChk.ok||blocked;
            return <button key={i} type="button" disabled={dis} title={dis?(blocked?"휴무·차단된 시간":resChk.message):""} onClick={()=>setEp(p=>({...p,time:t}))} style={{padding:"8px 0",borderRadius:8,border:`1px solid ${ep.time===t?C.em:C.line}`,background:dis?C.lineSoft:ep.time===t?C.em:"#fff",color:dis?C.faint:ep.time===t?"#fff":C.ink,fontSize:12,fontWeight:600,cursor:dis?"not-allowed":"pointer",textDecoration:dis?"line-through":"none"}}>{t}</button>;
          })}
        </div>
      </>}
    </>}
    {unit==="day" && <>
      <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:6}}>날짜</div>
      <DatePick pick={ep} setPick={setEp} field="date" taken={(lbl,ts)=> isBlockedDate(ts) || !checkSlot(lbl).ok}/>
    </>}
    {unit==="range" && <>
      <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:6}}>{ep.checkIn&&!ep.checkOut?"체크아웃 날짜":"체크인 · 체크아웃 날짜"}</div>
      <RangePick pick={ep} setPick={setEp} isDisabled={ts=>isBlockedDate(ts)}/>
      {ep.checkIn && ep.checkOut && <div style={{fontSize:12,color:C.emD,fontWeight:700,marginBottom:8}}>{ep.checkIn} → {ep.checkOut} · {nights}박</div>}
    </>}
    {alloc==="quantity" && unit==="none" && <>
      <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:6}}>수량</div>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
        <button type="button" onClick={()=>setEp(p=>({...p,qty:Math.max(1,(p.qty||1)-1)}))} style={qtyBtn}>−</button>
        <span style={{fontSize:17,fontWeight:700,minWidth:28,textAlign:"center"}}>{ep.qty||1}</span>
        <button type="button" onClick={()=>setEp(p=>({...p,qty:(p.qty||1)+1}))} style={qtyBtn}>+</button>
        {res?.capacity!=null && <span style={{fontSize:11.5,color:C.faint}}>최대 {res.capacity}개</span>}
      </div>
    </>}
    {inputFields.length>0 && <div style={{marginBottom:8}}>
      {inputFields.map(f=>{
        const curVal=ep.inputs?.[f.key];
        const noneSel=curVal===undefined||curVal===""||curVal===null;
        const isSel=v=>!noneSel&&sameValue(curVal,v);
        return <div key={f.key} style={{marginBottom:9}}>
          <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:5}}>{f.label}</div>
          <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
            <button type="button" onClick={()=>setEp(p=>({...p,inputs:{...(p.inputs||{}),[f.key]:""}}))} style={optChip(noneSel)}>선택 안 함</button>
            {f.values.map((o,i)=>(
              <button key={i} type="button" onClick={()=>setEp(p=>({...p,inputs:{...(p.inputs||{}),[f.key]:o.value}}))} style={optChip(isSel(o.value))}>{`${o.label}${o.hint?` · ${o.hint}`:""}`}</button>
            ))}
          </div>
        </div>;
      })}
    </div>}
    {previewQuote && <PriceBreakdown quote={previewQuote} title="변경 후 요금" compact/>}
    {err && <div data-testid="booking-edit-error" style={{fontSize:12,color:C.warn,background:C.warnL,padding:"7px 10px",borderRadius:8,marginTop:8,lineHeight:1.5}}>{err}</div>}
    <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:10}}>
      <button type="button" data-testid={`booking-edit-save-${booking.id}`} disabled={busy} onClick={save} style={{fontSize:12.5,padding:"8px 14px",borderRadius:8,border:"none",background:busy?C.lineSoft:C.em,color:busy?C.faint:"#fff",fontWeight:700,cursor:busy?"default":"pointer"}}>{busy?"저장 중…":"변경 저장"}</button>
      <button type="button" onClick={onCancel} style={{fontSize:12.5,padding:"8px 12px",borderRadius:8,border:"none",background:"transparent",color:C.faint,cursor:"pointer"}}>닫기</button>
    </div>
  </div>;
}

/* ══════════════════════════════════════════════
   STORE QR — 가게 전용 QR 코드 · PNG 다운로드 · 인쇄용 카드 미리보기
   ══════════════════════════════════════════════ */
function StoreQrPanel({code, storeName, address, onAddressSave}){
  const base=(typeof window!=="undefined" ? window.location.origin+window.location.pathname : "");
  const guestUrl=storeGuestUrl(code, base);
  const [copied,setCopied]=useState("");
  const [addr,setAddr]=useState(address||"");
  useEffect(()=>{ setAddr(address||""); },[address]);
  const svgUrl=useMemo(()=>qrSvgDataUrl(guestUrl,{border:4,title:`${storeName||code} 예약 QR 코드`}),[guestUrl,storeName,code]);
  async function copyLink(){
    const ok=await copyText(guestUrl);
    setCopied(ok?"ok":"fail");
    setTimeout(()=>setCopied(""),2200);
  }
  function downloadPng(){
    try{ downloadQrPng(guestUrl, qrFileName(code)); }catch(_){}
  }
  return <div className="qr-panel" data-testid="qr-panel">
    <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:16,minWidth:0}}>
      <div style={{fontSize:14,fontWeight:700,marginBottom:4}}>🏪 가게 전용 QR 코드</div>
      <div style={{fontSize:12,color:C.muted,lineHeight:1.55,marginBottom:12}}>손님이 스캔하면 이 가게의 예약 화면으로 바로 연결돼요. 외부 서비스 없이 이 브라우저에서 바로 만들어요.</div>
      <div style={{display:"flex",gap:16,flexWrap:"wrap",alignItems:"center"}}>
        <div data-testid="qr-preview" style={{background:"#fff",border:`1px solid ${C.line}`,borderRadius:12,padding:8,width:168,height:168,flex:"0 0 auto"}}>
          <img src={svgUrl} alt={`${storeName||code} 손님용 예약 QR 코드`} width="152" height="152" style={{display:"block",width:"100%",height:"100%"}}/>
        </div>
        <div style={{minWidth:0,flex:"1 1 200px"}}>
          <div style={{fontSize:11.5,fontWeight:700,color:C.muted,marginBottom:4}}>손님용 예약 링크</div>
          <div className="store-link-row" style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
            <input data-testid="qr-guest-link" readOnly aria-label="손님용 예약 링크" value={guestUrl} onFocus={e=>e.target.select()} style={{flex:"1 1 180px",minWidth:0,padding:"8px 10px",borderRadius:8,border:`1px solid ${C.line}`,fontSize:11.5,fontFamily:MONO,color:C.ink,background:C.bg}}/>
            <button type="button" data-testid="qr-copy-btn" className="es-tool-btn" onClick={copyLink} style={{borderColor:C.em,color:C.emD,whiteSpace:"nowrap"}}>{copied==="ok"?"✓ 복사됨":"링크 복사"}</button>
          </div>
          <div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap"}}>
            <button type="button" data-testid="qr-download-btn" onClick={downloadPng} style={{fontSize:12.5,padding:"8px 13px",borderRadius:9,border:"none",background:C.em,color:"#fff",fontWeight:700,cursor:"pointer"}}>⬇ PNG 다운로드</button>
            <button type="button" data-testid="qr-print-btn" onClick={()=>{ try{ window.print(); }catch(_){} }} style={{fontSize:12.5,padding:"8px 13px",borderRadius:9,border:`1px solid ${C.line}`,background:"#fff",color:C.ink,fontWeight:600,cursor:"pointer"}}>🖨 인쇄하기</button>
          </div>
          <div style={{marginTop:12}}>
            <div style={{fontSize:11.5,fontWeight:700,color:C.muted,marginBottom:4}}>가게 주소 (인쇄 카드에 표시)</div>
            <input data-testid="qr-address-input" aria-label="가게 주소" value={addr} onChange={e=>setAddr(e.target.value)} onBlur={()=>{ if(onAddressSave && addr.trim()!==(address||"")) onAddressSave(addr.trim()); }} placeholder="예: 서울 강남구 테헤란로 123" style={{...inputStyle,padding:"8px 10px",fontSize:12.5}}/>
          </div>
        </div>
      </div>
    </div>
    <div style={{minWidth:0}}>
      <div style={{fontSize:12,fontWeight:700,color:C.muted,marginBottom:6}}>인쇄용 카드 미리보기</div>
      <div className="qr-print-card" data-testid="qr-print-card" style={{background:"#fff",border:`1px solid ${C.line}`,borderRadius:16,padding:"26px 24px",textAlign:"center",maxWidth:360,margin:"0 auto",boxShadow:"0 6px 24px rgba(0,0,0,.06)"}}>
        <div style={{fontSize:11,color:C.emD,fontWeight:700,letterSpacing:1,marginBottom:4}}>ONLINE RESERVATION</div>
        <div style={{fontSize:20,fontWeight:700,marginBottom:2,overflowWrap:"anywhere"}}>{storeName||code}</div>
        <div style={{fontSize:12,color:C.muted,marginBottom:14}}>온라인 예약</div>
        <img src={svgUrl} alt="예약 QR 코드" style={{width:190,height:190,display:"block",margin:"0 auto 12px"}}/>
        <div style={{fontSize:13.5,fontWeight:600,lineHeight:1.6,wordBreak:"keep-all"}}>휴대폰 카메라로<br/>위 QR을 찍어 예약하세요</div>
        <div style={{fontSize:11.5,color:C.muted,marginTop:10,lineHeight:1.55}}>QR을 찍으면 이 가게의 온라인 예약 페이지가 바로 열려요.</div>
        {addr.trim() && <div data-testid="qr-card-address" style={{fontSize:12.5,color:C.ink,fontWeight:600,marginTop:10,overflowWrap:"anywhere"}}>📍 {addr.trim()}</div>}
        <div style={{fontSize:10.5,color:C.faint,marginTop:12,fontFamily:MONO,overflowWrap:"anywhere"}}>{guestUrl}</div>
      </div>
    </div>
  </div>;
}
