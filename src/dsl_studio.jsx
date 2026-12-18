import React, { useState, useMemo } from "react";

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
- "체크인/체크아웃", "N박", "숙박" 같은 말이 있으면 temporal.unit=range. "시간 예약", "30분 단위"면 slot. "하루 대관"이면 day.
- State Machine은 반드시 Owner(entity/relationship/resource 중 하나)에 넣는다. 최상위 states는 쓰지 않는다.
- 슬롯길이/할인율/안전재고/결재선/우선순위 같은 '조직마다 다른 값'은 configuration에 넣는다. rules엔 구조만.
- op은 다음만: truthy,falsy,eq,neq,gte,lte,in / then.op은 set,multiply,increment,filter,emit,sort,boost.
- YAML만 출력. 코드펜스(\`\`\`)나 설명 없이 순수 YAML만.`;

/* ── 아주 작은 YAML 파서 (이 스키마 전용, 결정론적) ── */
function parseYaml(text){
  const lines=text.replace(/\r/g,"").split("\n").filter(l=>l.trim()&&!l.trim().startsWith("#"));
  const root={};const stack=[{indent:-1,node:root,key:null}];
  const scalar=v=>{v=v.trim();if(v==="")return "";
    if(/^\[.*\]$/.test(v))return v.slice(1,-1).split(",").map(s=>s.trim()).filter(Boolean);
    if(/^\{.*\}$/.test(v)){const o={};v.slice(1,-1).split(",").forEach(p=>{const i=p.indexOf(":");if(i>0)o[p.slice(0,i).trim()]=scalar(p.slice(i+1));});return o;}
    if(/^-?\d+(\.\d+)?$/.test(v))return +v;
    if(v==="true")return true;if(v==="false")return false;
    return v.replace(/^["']|["']$/g,"");};
  for(const raw of lines){
    const indent=raw.match(/^ */)[0].length;
    let line=raw.trim();
    while(stack.length>1&&indent<=stack[stack.length-1].indent)stack.pop();
    const parent=stack[stack.length-1].node;
    if(line.startsWith("- ")){
      line=line.slice(2).trim();
      if(!Array.isArray(parent._arr)) parent._arr=[];
      const ci=line.indexOf(": ");
      if(line.startsWith("{")||(!line.includes(":"))){parent._arr.push(scalar(line));}
      else{const item={};parent._arr.push(item);
        const k=line.slice(0,line.indexOf(":")).trim();const v=line.slice(line.indexOf(":")+1);
        item[k]=v.trim()===""?{}:scalar(v);
        stack.push({indent,node:item,key:null});
        if(v.trim()==="")stack.push({indent:indent+1,node:item[k],key:k});
      }
      continue;
    }
    const ci=line.indexOf(":");
    if(ci<0)continue;
    const key=line.slice(0,ci).trim();const val=line.slice(ci+1);
    if(val.trim()===""){const node={};parent[key]=node;stack.push({indent,node,key});}
    else parent[key]=scalar(val);
  }
  // _arr 정리: 배열을 가진 노드를 배열로 승격
  const fix=n=>{if(n&&typeof n==="object"){if(n._arr){const a=n._arr.map(fix);return a;}for(const k in n)n[k]=fix(n[k]);}return n;};
  return fix(root);
}

/* ══════════════════════════════════════════════
   VALIDATION ENGINE — 결정론적. AI 판단 없음.
   DSL(env)을 읽어 규칙으로만 판정한다. 같은 입력 → 같은 결과.
   반환: [{level:"error"|"warn"|"ok", cat, msg, fix?}]
   ══════════════════════════════════════════════ */
// 개발자 필드명 → 사람이 읽을 한국어. 사전에 없으면 밑줄 제거해 최대한 읽기 좋게.
function humanizeField(f){
  const M={
    payment_method:"결제 수단", paymentmethod:"결제 수단", payment:"결제 수단",
    id_number:"신분증 번호", idnumber:"신분증 번호", passport:"여권 번호", passport_number:"여권 번호",
    special_request:"특별 요청사항", specialrequest:"특별 요청사항", request:"요청사항",
    room_type:"객실 유형", roomtype:"객실 유형", room_id:"객실",
    membership_level:"회원 등급", membership:"회원 등급", member_grade:"회원 등급",
    phone:"연락처", contact:"연락처", email:"이메일", name:"이름",
    adult_count:"성인 인원", child_count:"아동 인원", headcount:"인원 수",
    breakfast_included:"조식 포함 여부", checkin_date:"체크인 날짜", checkout_date:"체크아웃 날짜",
    start_time:"시작 시간", end_time:"종료 시간", duration:"이용 시간",
    change_count:"변경 횟수", user_id:"신청자", request_user_id:"신청자",
    department:"부서", reason:"사유", leave_type:"휴가 종류", duration_days:"기간(일)",
    visit_type:"초진/재진", visittype:"초진/재진", birth_date:"생년월일", birthdate:"생년월일",
    scheduled_at:"예약 시각", symptom:"증상", symptoms:"증상", note:"메모", memo:"메모",
  };
  const k=String(f).toLowerCase();
  if(M[k]) return M[k];
  // 사전에 없으면: 밑줄→공백, 흔한 접미사 정리
  let s=k.replace(/_/g," ").replace(/\bid\b/,"").replace(/\bcount\b/,"수").replace(/\bdate\b/,"날짜").replace(/\btime\b/,"시간").trim();
  return s||"필요한 정보";
}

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

  A(env.entities).forEach(e=>done.push(e.id));
  A(env.relationships).forEach(r=>done.push(r.id));
  A(env.resources).forEach(r=>{
    const insts=A(r.instances).length;
    const hasPattern=r.pattern && (r.pattern.floors||r.pattern.roomsPerFloor||r.pattern.count);
    if(insts>0||hasPattern||occOf(r).isQty) done.push(r.label||r.id);   // 실체가 있어야 완료로 셈
  });
  A(env.workflows).forEach(w=>done.push(`${w.id} 진행 순서`));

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
      out.push({level:"error",title:`${r.label||r.id}`,msg:`예약받을 ${r.label||r.id}이(가) 구체적으로 정해지지 않았어요. (예: 의사 이름, 객실 목록)`,reason:"실제로 예약을 잡으려면 무엇을/누구를 예약할지가 있어야 해요.",tech:`resource '${r.id}' instances/pattern 비어있음`});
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
    if(list.length===0) out.push({level:"error",title:"진행 상태",msg:`${o.id||o.label}이(가) 어떤 단계들을 거치는지 아직 정하지 않았어요.`,reason:"예: 접수 → 진행중 → 완료. 지금 어느 단계인지 추적하려면 필요해요.",tech:`${o.id} states.list 비어있음`});
  });
  workflows.forEach(w=>{ if(A(w.steps).length===0) out.push({level:"warn",title:"진행 단계",msg:`'${w.id}'의 세부 단계를 아직 정하지 않았어요.`,reason:"각 단계가 있어야 어디까지 진행됐는지 보여줄 수 있어요.",tech:`workflow ${w.id} steps 비어있음`}); });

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
  const say=f=>LABEL[f]||`'${f}'`;  // 런타임에 '시간 경과'로 계산되는 값들 — 필드로 저장 안 됨. 대신 '기준 시각'이 있어야 계산 가능.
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
        msg: `${human}${/[을를]$/.test(human)?"":"을(를)"} 규칙에서 사용하는데, 예약 시 받는 입력 항목으로 아직 정하지 않았어요.`,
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

/* ══════════════════════════════════════════════
   정규화 레이어 — 파싱된 DSL을 화면들이 믿을 수 있는 '일정한 형태'로.
   문자열/객체가 섞여 들어와도 여기서 한 번만 정리하면, 세 화면은 형태를 넘겨짚지 않아도 됨.
   ══════════════════════════════════════════════ */
function normalizeEnv(env){
  if(!env) return null;
  const A=x=>Array.isArray(x)?x:(x?[x]:[]);
  const strOf=x=>x==null?"":(typeof x==="string"||typeof x==="number")?String(x):(x.label||x.name||x.id||x.title||"항목");
  const fieldsOf=o=>A(o.fields).map(f=>typeof f==="string"?{key:f,label:f}:{key:f.name||f.id||"field",label:f.label||f.name||f.id||"field"});
  const machineOf=o=>o.states?{list:A(o.states.list).map(strOf),transitions:A(o.states.transitions).map(t=>({from:strOf(t.from),event:strOf(t.event),to:strOf(t.to)}))}:null;

  const cfg=env.configuration||{};
  const resources=A(env.resources).map(r=>{
    const occ=r.occupancy||{};
    // ── 2축 정규화 ──
    // Temporal: 언제/얼마나 점유하나 (none|slot|day|range)
    // 신형(occupancy.temporal.unit) 우선, 없으면 구형(dimension)에서 매핑
    const legacyDim = occ.dimension;  // 구형: minute|day|quantity
    let unit = occ.temporal?.unit || occ.unit;
    if(!unit){
      if(legacyDim==="minute") unit="slot";
      else if(legacyDim==="day") unit="day";
      else if(legacyDim==="quantity") unit="none";
      else unit="slot";
    }
    if(!["none","slot","day","range"].includes(unit)) unit="slot";
    // Allocation: 어떻게 점유하나 (exclusive|quantity)
    let allocType = occ.allocation?.type || occ.allocation;
    let capacity = occ.allocation?.capacity;
    if(capacity==null) capacity = occ.capacity;  // 구형 위치도 허용
    if(!allocType){
      // 구형 추론: quantity 차원이거나 capacity가 2 이상이면 수량제, 아니면 배타
      if(legacyDim==="quantity") allocType="quantity";
      else if(capacity!=null && +capacity>1) allocType="quantity";
      else allocType="exclusive";
    }
    if(!["exclusive","quantity"].includes(allocType)) allocType="exclusive";
    capacity = capacity!=null ? +capacity : (allocType==="exclusive"?1:null);

    // 인스턴스 정규화: 문자열/객체 → {id,label}
    let insts=A(r.instances).map((x,i)=>({id:(x&&x.id)||`${r.id||"res"}_${i}`,label:strOf(x)}));
    if(insts.length===0 && r.pattern){
      const n = r.pattern.count?+r.pattern.count
        : (r.pattern.floors&&r.pattern.roomsPerFloor)?Math.min(+r.pattern.floors*+r.pattern.roomsPerFloor,40)
        : r.pattern.floors?+r.pattern.floors:0;
      insts=Array.from({length:n},(_,i)=>({id:`${r.id||"res"}_${i}`,label:`${r.label||r.id} ${i+1}`}));
    }
    return {
      id:r.id||"resource", label:r.label||r.id||"자원",
      unit,                              // none|slot|day|range  (Temporal)
      alloc:allocType,                   // exclusive|quantity   (Allocation)
      capacity,                          // 수량제일 때 총량, 배타는 1
      // 구형 화면 호환용 파생값 (점진 전환용): 기존 코드가 dim을 참조해도 안 깨지게
      dim: unit==="slot"?"minute" : unit==="range"?"day" : unit==="day"?"day" : (allocType==="quantity"?"quantity":"none"),
      size:occ.size!=null?+occ.size:null,
      instances:insts, states:machineOf(r)};
  });

  const workflows=A(env.workflows).map(w=>({id:w.id||"workflow",steps:A(w.steps).map(s=>typeof s==="string"?{name:s}:{name:s.name||s.id||"단계",constraints:A(s.constraints)})}));
  const entities=A(env.entities).map(e=>({id:e.id||"entity",fields:fieldsOf(e),states:machineOf(e)}));
  const relationships=A(env.relationships).map(r=>({id:r.id||"relationship",participants:A(r.participants).map(strOf),fields:fieldsOf(r),states:machineOf(r)}));

  return {
    meta:{name:env.meta?.name||"내 시스템",domain:env.meta?.domain||""},
    entities, relationships, resources, workflows,
    rules:A(env.rules),
    configuration:cfg,
    kind: resources.length===0 ? "approval" : resources[0].unit,  // 화면 형태 결정 (none/slot/day/range)
  };
}

// occupancy 겹침 검사 (예약 = 자원을 구간 점유). 시간/날짜 공통.
function overlaps(aS,aE,bS,bE){ return bS<aE && aS<bE; }

// DSL(정규화본)을 사람의 말로 요약 — AI 없이 템플릿 조합(공짜). 입력창에 '현재 상태'로 보여줌.
function envToText(nenv){
  if(!nenv) return "";
  const L=[];
  const name=nenv.meta?.name;
  if(name) L.push(`${name}.`);
  // 자원 + 인스턴스
  nenv.resources.forEach(r=>{
    const dimTxt = r.unit==="slot"?"시간 단위 예약" : r.unit==="range"?"기간(체크인~체크아웃) 예약" : r.unit==="day"?"하루 단위 예약" : r.alloc==="quantity"?"수량 관리" : "예약";
    const insts = r.instances.map(i=>i.label);
    if(insts.length) L.push(`${r.label}(${dimTxt}): ${insts.join(", ")}.`);
    else if(r.capacity!=null) L.push(`${r.label}(${dimTxt}), 재고 ${r.capacity}개.`);
    else L.push(`${r.label}(${dimTxt}).`);
  });
  // 입력 항목 (예약형·신청형 모두) — 자동 계산/시스템 필드는 제외하고 '사용자가 주는 정보'만
  const AUTO=/^(id|state|status|age|duration|scheduled|created|total_price|.*_ts)$/i;
  const inputEnt = nenv.resources.length===0 ? (nenv.entities[0]||nenv.relationships[0]) : nenv.entities[0];
  if(inputEnt && inputEnt.fields.length){
    const fs=inputEnt.fields.map(f=>f.label).filter(x=>!AUTO.test(x)).map(x=>humanizeField(x));
    if(fs.length) L.push(`${nenv.resources.length===0?"신청":"예약"} 시 받는 정보: ${[...new Set(fs)].join(", ")}.`);
  }
  // 진행 흐름 (workflow 우선, 없으면 상태기계)
  const wf=nenv.workflows[0];
  if(wf && wf.steps.length) L.push(`진행 순서: ${wf.steps.map(s=>s.name).join(" → ")}.`);
  else {
    const m = nenv.relationships.find(r=>r.states)?.states || nenv.resources.find(r=>r.states)?.states || nenv.entities.find(e=>e.states)?.states;
    if(m && m.list?.length>1) L.push(`상태 흐름: ${m.list.join(" → ")}.`);
  }
  // 규칙을 사람 말로 (확실히 옮길 수 있는 계산 규칙만)
  const ruleTxt=[];
  (nenv.rules||[]).forEach(rl=>{
    const A=x=>Array.isArray(x)?x:(x?[x]:[]);
    const w=A(rl.when)[0], t=rl.then;
    if(!t) return;
    // "~일 때 ~을 N으로" 형태의 계산 규칙
    if(rl.type==="calculation" && t.op==="set" && w && w.value!=null && t.value!=null){
      const cond=`${humanizeField(String(w.key).split(".").pop())}가 '${w.value}'이면`;
      const tgt=humanizeField(String(t.target).split(".").pop());
      ruleTxt.push(`${cond} ${tgt} ${t.value}${/min|분|duration/i.test(t.target)?"분":""}`);
    }
  });
  if(ruleTxt.length) L.push(`규칙: ${ruleTxt.join("; ")}.`);
  // 설정값을 사람 말로 (중복 제거, 중첩 객체·샘플 키 제외)
  const cfg=nenv.configuration||{};
  const cfgTxt=[]; const seen=new Set();
  const add=(x)=>{ if(x&&!seen.has(x)){seen.add(x);cfgTxt.push(x);} };
  Object.entries(cfg).forEach(([k,v])=>{
    const s=k.toLowerCase();
    if(/^sample_|_sample|예시|example/.test(s)) return;                 // 샘플 값은 요약 안 함
    if(Array.isArray(v)) return;
    if(typeof v==="object" && v){                                       // 중첩 객체(운영시간 등)
      if(/operating|운영|영업|hours/.test(s)) add(`운영시간 설정 있음`);
      return;
    }
    if(/new_patient_slot|초진.*분/.test(s)) add(`초진 ${v}분`);
    else if(/returning_patient_slot|재진.*분/.test(s)) add(`재진 ${v}분`);
    else if(/slot.*min|slot_unit|slotlength/.test(s)) add(`${v}분 단위로 예약`);
    else if(/price|rate.*night|요금|가격/.test(s) && /night|박|per_night/.test(s+String(v))) add(`1박 ${Number(v).toLocaleString()}원`);
    else if(/price|요금|가격|amount|fee/.test(s)) add(`가격 ${Number(v).toLocaleString?Number(v).toLocaleString():v}원`);
    else if(/discount|할인/.test(s)){ const pct=(+v<1)?Math.round((1-(+v))*100):+v; add(`할인 ${pct}%`); }
    else if(/cancel.*day|취소.*일|deadline_days/.test(s)) add(`예약 ${v}일 전까지 취소 가능`);
    else if(/cancel.*hour|취소.*시간|deadline_hours/.test(s)) add(`예약 ${v}시간 전까지 취소 가능`);
    else if(/(open|start|운영.*시작|영업.*시작)/.test(s)) add(`운영 시작 ${v}`);
    else if(/(close|end|운영.*종료|영업.*종료|마감)/.test(s)) add(`운영 종료 ${v}`);
    else if(/weekend|주말/.test(s)){ const pct=(+v>1)?Math.round(((+v)-1)*100):null; if(pct)add(`주말 ${pct}% 인상`); }
    else if(/peak|성수기/.test(s)){ const pct=(+v>1)?Math.round(((+v)-1)*100):null; if(pct)add(`성수기 ${pct}% 인상`); }
  });
  if(cfgTxt.length) L.push(cfgTxt.join(", ")+".");
  return L.join("\n");
}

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

export default function App(){
  const [text,setText]=useState(EXAMPLES["병원"]);
  const [yaml,setYaml]=useState("");
  const [busy,setBusy]=useState(false);const [err,setErr]=useState("");
  const [suggestions,setSuggestions]=useState([]);const [sugBusy,setSugBusy]=useState(false);
  const [filling,setFilling]=useState(null);   // DSL 반영 중인 항목
  const [reco,setReco]=useState(null);         // AI 추천 받는 중인 항목
  const [drafts,setDrafts]=useState({});        // {label: 사용자가 편집 중인 추천안 텍스트}
  const [preview,setPreview]=useState(false);
  const [screen,setScreen]=useState("design");      // design | user | admin
  const [bookings,setBookings]=useState([]);          // Runtime Store — 실제 예약/신청 건
  const [cfgOverride,setCfgOverride]=useState({});    // 관리자가 수정한 Configuration 값
  function addBooking(b){ setBookings(list=>[...list,{...b,id:(b.kind==="block"?"B":"R")+String(1001+list.length),createdAt:Date.now(),status:b.status||"확정"}]); }
  function updateBooking(id,patch){ setBookings(list=>list.map(b=>b.id===id?{...b,...patch}:b)); }
  function updateConfig(key,val){ setCfgOverride(o=>({...o,[key]:val})); }

  const model=useMemo(()=>{try{return yaml?parseYaml(yaml):null;}catch(e){return null;}},[yaml]);
  const env=model?.environment||null;
  const nenv0=useMemo(()=>normalizeEnv(env),[env]);
  // 관리자 설정 수정 반영
  const nenv=useMemo(()=>nenv0?{...nenv0,configuration:{...nenv0.configuration,...cfgOverride}}:null,[nenv0,cfgOverride]);
  const result=useMemo(()=>validate(env),[env]);
  const checks=result.items||[]; const done=result.done||[];
  const [advanced,setAdvanced]=useState(false);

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
      <style>{`*{box-sizing:border-box}button,textarea{font-family:${KR}}
        textarea:focus{outline:none;border-color:${C.ink}}
        .fade{animation:fade .3s ease both}@keyframes fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
        @keyframes spin{to{transform:rotate(360deg)}}
        @media(prefers-reduced-motion:reduce){.fade{animation:none}}
        .gen:hover:not(:disabled){background:${C.emD}}
        .col::-webkit-scrollbar{width:8px}.col::-webkit-scrollbar-thumb{background:${C.line};border-radius:4px}`}</style>

      <div style={{background:C.nav,color:"#fff",padding:"12px 20px",display:"flex",alignItems:"center",gap:10}}>
        <div style={{display:"flex",gap:3}}><span style={{width:12,height:12,borderRadius:3,background:C.em}}/><span style={{width:12,height:12,borderRadius:3,background:C.ai}}/></div>
        <span style={{fontFamily:MONO,fontSize:13,fontWeight:700}}>Environment Studio</span>
        {nenv && checks.filter(c=>c.level==="error").length===0
          ? <div style={{display:"flex",gap:4,marginLeft:12}}>
              {[["design","설계"],["user","사용자 화면"],["admin","관리자 화면"]].map(([k,l])=>(
                <button key={k} onClick={()=>setScreen(k)} style={{fontSize:12,padding:"5px 13px",borderRadius:99,border:"none",background:screen===k?"#fff":"#2A2C29",color:screen===k?C.ink:"#B7B8B1",fontWeight:700,cursor:"pointer"}}>{l}</button>
              ))}
            </div>
          : <span style={{fontSize:11,padding:"2px 8px",borderRadius:99,background:"#2A2C29",color:"#B7B8B1",fontFamily:MONO}}>말로 만드는 운영 환경</span>}
        {bookings.length>0 && <span style={{marginLeft:"auto",fontSize:11,color:"#B7B8B1"}}>예약/신청 {bookings.length}건</span>}
      </div>

      {/* 사용자/관리자 화면 */}
      {screen==="user" && nenv && <div style={{maxWidth:1180,margin:"0 auto",padding:"18px 20px 50px"}}><UserScreen nenv={nenv} bookings={bookings} addBooking={addBooking} updateBooking={updateBooking}/></div>}
      {screen==="admin" && nenv && <div style={{maxWidth:1180,margin:"0 auto",padding:"18px 20px 50px"}}><AdminScreen nenv={nenv} bookings={bookings} updateBooking={updateBooking} addBooking={addBooking} updateConfig={updateConfig}/></div>}

      {screen==="design" && 

      <div style={{maxWidth:1180,margin:"0 auto",padding:"18px 20px 50px"}}>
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
            {advanced && <div className="fade" style={{display:"grid",gridTemplateColumns:"1fr 0.85fr",gap:16,alignItems:"start",marginTop:16}}>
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
    </div>
  );
}
/* ══════════════════════════════════════════════
   USER PREVIEW — 완성된 DSL을 읽어 실제 사용자 화면을 생성.
   도메인별 분기 없음. resources/occupancy/states/workflows/rules를 읽어서.
   ══════════════════════════════════════════════ */
/* ══════════════════════════════════════════════
   USER SCREEN — 완성된 DSL(정규화본)로 실제 예약/신청. 결과는 Runtime Store에 저장.
   점유 겹침은 진짜로 검사한다(이미 예약된 슬롯은 막힘).
   ══════════════════════════════════════════════ */
function UserScreen({nenv,bookings,addBooking,updateBooking}){
  const kind=nenv.kind;                 // minute | day | quantity | approval
  const res=nenv.resources[0];
  const cfg=nenv.configuration||{};
  const [pick,setPick]=useState({});
  const [doneMsg,setDoneMsg]=useState(null);
  const [view,setView]=useState("book");   // book | mine
  const myBookings=bookings.filter(b=>b.kind!=="block");

  // 내 예약 목록 화면 (취소 가능)
  const MineView=()=>(
    <div style={{marginTop:4}}>
      {myBookings.length===0
        ? <div style={{fontSize:13,color:C.faint,textAlign:"center",padding:"30px 0"}}>아직 예약이 없습니다.</div>
        : myBookings.map(b=>{
            const cc=canCancel(b,cfg);
            const cancelled=b.status==="취소";
            return <div key={b.id} style={{border:`1px solid ${C.line}`,borderRadius:12,padding:"13px 15px",marginBottom:10,opacity:cancelled?.55:1}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{fontSize:14,fontWeight:700}}>{b.target}{b.slotKey?` · ${b.slotKey}`:""}</div>
                  <div style={{fontSize:11.5,color:C.faint,marginTop:2}}>{b.id} · {cancelled?"취소됨":b.status}</div>
                </div>
                {!cancelled && (cc.allowed
                  ? <button onClick={()=>updateBooking(b.id,{status:"취소"})} style={{fontSize:12.5,padding:"7px 13px",borderRadius:8,border:`1px solid ${C.warn}55`,background:"#fff",color:C.warn,fontWeight:600,cursor:"pointer"}}>취소하기</button>
                  : <span style={{fontSize:11,color:C.faint,textAlign:"right",maxWidth:150}}>취소 불가</span>)}
              </div>
              {!cancelled && cc.deadlineText && <div style={{fontSize:11.5,color:cc.allowed?C.emD:C.warn,marginTop:8,padding:"7px 10px",background:cc.allowed?C.emL:C.warnL,borderRadius:8,lineHeight:1.5}}>
                {cc.allowed?`✓ ${cc.deadlineText}`:`✕ ${cc.reason}`}
              </div>}
            </div>;
          })}
    </div>
  );

  if(kind==="approval"){
    return <ScreenFrame title={nenv.meta.name} sub="신청 화면" view={view} setView={setView} mineCount={myBookings.length}>
      {view==="mine" ? <MineView/> : doneMsg
        ? <Success msg={doneMsg} onMore={()=>{setDoneMsg(null);setPick({});}} onMine={()=>{setDoneMsg(null);setView("mine");}}/>
        : <>
          <ApprovalForm nenv={nenv} pick={pick} setPick={setPick}/>
          <RuleNotes cfg={cfg}/>
          <button onClick={()=>{
            const label=nenv.entities[0]?.fields.map(f=>pick[f.key]).filter(Boolean)[0]||"신청";
            addBooking({kind:"approval",target:label,detail:{...pick},when:Date.now(),status:(nenv.relationships[0]?.states?.list[0])||"제출됨"});
            setDoneMsg(`신청이 접수되었습니다.`);
          }} style={btnMain}>제출하기</button>
        </>}
    </ScreenFrame>;
  }

  // 예약형 — 이미 예약된 것 + 관리자 차단(block) 계산 (Runtime에서)
  const taken=(targetLabel,slotKey)=>bookings.some(b=>{
    if(b.status==="취소") return false;
    if(b.target!==targetLabel && b.target!=="__ALL__") return false;
    if(b.kind==="block" && b.blockFrom){
      return slotKey>=b.blockFrom && slotKey<=b.blockTo;
    }
    return b.slotKey===slotKey;
  });

  const resources=nenv.resources;
  const multi=resources.length>1;
  const selRes = multi ? resources.find(r=>r.id===pick.resId) : resources[0];
  const unit = selRes?.unit || "slot";        // none|slot|day|range (Temporal)
  const alloc = selRes?.alloc || "exclusive"; // exclusive|quantity (Allocation)
  const unitTxt = u=>u==="slot"?"시간":u==="day"?"일":u==="range"?"기간":"수량";

  // range(기간)일 때 박 수 계산
  const nights = (pick.checkIn!=null && pick.checkOut!=null) ? Math.max(1, Math.round((pick.checkOutTs-pick.checkInTs)/86400000)) : 0;
  const priceN = Number(cfg.pricePerNight||cfg.price||0);

  return <ScreenFrame title={nenv.meta.name} sub="예약 화면" view={view} setView={setView} mineCount={myBookings.length}>
    {view==="mine" ? <MineView/> : doneMsg
      ? <Success msg={doneMsg} onMore={()=>{setDoneMsg(null);setPick({});}} onMine={()=>{setDoneMsg(null);setView("mine");}}/>
      : <>
        {/* 0단계: 시설 선택 (자원이 여러 종류일 때만) */}
        {multi && <>
          <Label>어떤 시설을 예약할까요?</Label>
          <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:18}}>
            {resources.map(r=>(
              <button key={r.id} onClick={()=>setPick({resId:r.id})} style={{padding:"10px 15px",borderRadius:99,border:`1.5px solid ${pick.resId===r.id?C.em:C.line}`,background:pick.resId===r.id?C.em:"#fff",cursor:"pointer",fontSize:13,fontWeight:600,color:pick.resId===r.id?"#fff":C.ink}}>
                {r.label}<span style={{fontSize:10.5,opacity:.7,marginLeft:5}}>{unitTxt(r.unit)}</span>
              </button>
            ))}
          </div>
        </>}

        {/* 1단계: 대상 선택 */}
        {(!multi || pick.resId) && (selRes && selRes.instances.length>0 ? <>
          <Label>{multi?`${selRes.label} — 무엇을 예약할까요?`:"무엇을 예약할까요?"}</Label>
          <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:18}}>
            {selRes.instances.map(it=>(
              <button key={it.id} onClick={()=>setPick(pp=>({...pp,target:it.label}))} style={{textAlign:"left",padding:"13px 15px",borderRadius:12,border:`1.5px solid ${pick.target===it.label?C.em:C.line}`,background:pick.target===it.label?C.emL:"#fff",cursor:"pointer",fontSize:14,fontWeight:600,color:C.ink}}>{it.label}</button>
            ))}
          </div>
        </> : (alloc==="quantity" && selRes) ? null : <div style={{fontSize:13,color:C.faint,marginBottom:16}}>예약 대상이 설정되지 않았습니다.</div>)}

        {/* 2단계 — Temporal unit에 따라 */}
        {/* slot: 날짜 + 시간 */}
        {pick.target && unit==="slot" && <>
          <Label>날짜를 선택하세요</Label>
          <DatePick pick={pick} setPick={setPick} field="date"/>
          {pick.date && <>
            <Label>시간을 선택하세요</Label>
            <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:7,marginBottom:8}}>
              {genTimeSlots(cfg).map((t,i)=>{
                const key=`${pick.date} ${t}`;
                const isTaken=taken(pick.target,key);
                return <button key={i} disabled={isTaken} onClick={()=>setPick(pp=>({...pp,time:t,slotKey:key}))} style={{padding:"9px 0",borderRadius:9,border:`1px solid ${pick.time===t?C.em:C.line}`,background:isTaken?C.lineSoft:pick.time===t?C.em:"#fff",color:isTaken?C.faint:pick.time===t?"#fff":C.ink,fontSize:12.5,fontWeight:600,cursor:isTaken?"not-allowed":"pointer",textDecoration:isTaken?"line-through":"none"}}>{t}</button>;
              })}
            </div>
            <div style={{fontSize:11,color:C.faint,marginBottom:6}}>회색은 이미 예약된 시간입니다</div>
          </>}
        </>}

        {/* day: 날짜 하나 */}
        {pick.target && unit==="day" && <>
          <Label>날짜를 선택하세요</Label>
          <DatePick pick={pick} setPick={setPick} field="date" taken={alloc==="exclusive"?(d=>taken(pick.target,d)):null}/>
          {pick.date && priceN>0 && <div style={{fontSize:13,color:C.emD,fontWeight:700,marginTop:8}}>{priceN.toLocaleString()}원</div>}
        </>}

        {/* range: 체크인 ~ 체크아웃 */}
        {pick.target && unit==="range" && <>
          <Label>{pick.checkIn?"체크아웃 날짜를 선택하세요":"체크인 날짜를 선택하세요"}</Label>
          <RangePick pick={pick} setPick={setPick}/>
          {pick.checkIn && pick.checkOut && <div style={{marginTop:8,padding:"10px 12px",background:C.emL,borderRadius:9}}>
            <div style={{fontSize:13,color:C.emD,fontWeight:700}}>{pick.checkIn} → {pick.checkOut} · {nights}박</div>
            {priceN>0 && <div style={{fontSize:12.5,color:C.emD,marginTop:2}}>1박 {priceN.toLocaleString()}원 × {nights}박 = {(priceN*nights).toLocaleString()}원</div>}
          </div>}
        </>}

        {/* quantity(수량제) — 수량 입력 */}
        {(pick.target || (alloc==="quantity" && selRes && selRes.instances.length===0)) && alloc==="quantity" && unit==="none" && <>
          <Label>수량을 입력하세요</Label>
          <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16}}>
            <button onClick={()=>setPick(pp=>({...pp,qty:Math.max(1,(pp.qty||1)-1)}))} style={qtyBtn}>−</button>
            <span style={{fontSize:18,fontWeight:700,minWidth:30,textAlign:"center"}}>{pick.qty||1}</span>
            <button onClick={()=>setPick(pp=>({...pp,qty:(pp.qty||1)+1}))} style={qtyBtn}>+</button>
            {selRes?.capacity!=null&&<span style={{fontSize:12,color:C.faint}}>재고 {selRes.capacity}개</span>}
          </div>
        </>}

        <RuleNotes cfg={cfg}/>

        {(()=>{
          // 예약 완료 가능 여부
          const ready =
            unit==="slot" ? (pick.target && pick.date && pick.time)
          : unit==="day"  ? (pick.target && pick.date)
          : unit==="range"? (pick.target && pick.checkIn && pick.checkOut)
          : (alloc==="quantity") ? true
          : !!pick.target;
          const confirm=()=>{
            let slotKey, when=Date.now(), extra={};
            if(unit==="slot"){ slotKey=`${pick.date} ${pick.time}`;
              const [h,m]=String(pick.time).split(":").map(Number); const d=new Date(pick.dateTs||Date.now()); d.setHours(h||0,m||0,0,0); when=d.getTime(); }
            else if(unit==="day"){ slotKey=pick.date; when=pick.dateTs||Date.now(); }
            else if(unit==="range"){ slotKey=`${pick.checkIn}~${pick.checkOut}`; when=pick.checkInTs; extra={rangeFrom:pick.checkIn,rangeTo:pick.checkOut,fromTs:pick.checkInTs,toTs:pick.checkOutTs,nights}; }
            else { slotKey=`${pick.qty||1}개`; }
            const facility=multi?`${selRes.label} · `:"";
            addBooking({kind:unit,alloc,target:pick.target||selRes?.label,slotKey,facility:selRes?.label,detail:{...pick},when,...extra});
            setDoneMsg(`${facility}${pick.target||selRes?.label} · ${slotKey} 예약이 확정되었습니다.`);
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
function AdminScreen({nenv,bookings,updateBooking,addBooking,updateConfig}){
  const cfg=nenv.configuration||{};
  const active=bookings.filter(b=>b.status!=="취소" && b.kind!=="block");
  const machine = nenv.resources[0]?.states || nenv.relationships[0]?.states || nenv.entities.find(e=>e.states)?.states;
  const nextStates = machine?machine.list:[];
  const [tab,setTab]=useState("bookings");
  const [blockFor,setBlockFor]=useState(null);   // 중지 설정 중인 자원 label

  return <div>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
      <div><div style={{fontSize:12,color:C.muted}}>관리자 화면</div><div style={{fontSize:22,fontWeight:700}}>{nenv.meta.name}</div></div>
      <div style={{display:"flex",gap:6}}>
        {[["bookings",`예약/신청 (${active.length})`],["resources","자원"],["config","설정"]].map(([k,l])=>(
          <button key={k} onClick={()=>setTab(k)} style={{fontSize:12.5,padding:"7px 13px",borderRadius:99,border:`1px solid ${tab===k?C.ink:C.line}`,background:tab===k?C.ink:"#fff",color:tab===k?"#fff":C.muted,fontWeight:600,cursor:"pointer"}}>{l}</button>
        ))}
      </div>
    </div>

    {tab==="bookings" && <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,overflow:"hidden"}}>
      {bookings.length===0
        ? <div style={{padding:"40px 20px",textAlign:"center",color:C.faint,fontSize:13}}>아직 예약/신청이 없습니다. 사용자 화면에서 예약하면 여기에 실시간으로 나타납니다.</div>
        : bookings.map((b,i)=>{
          const isBlock=b.kind==="block";
          return <div key={b.id} style={{display:"flex",alignItems:"center",gap:12,padding:"14px 16px",borderBottom:i<bookings.length-1?`1px solid ${C.lineSoft}`:"none",opacity:b.status==="취소"?.5:1,background:isBlock?C.amberL:"transparent"}}>
            <div style={{fontFamily:MONO,fontSize:11,color:C.faint,minWidth:44}}>{b.id}</div>
            <div style={{flex:1}}>
              <div style={{fontSize:14,fontWeight:600}}>{isBlock?`🚧 ${b.target} 사용 중지`:b.target}{!isBlock&&b.slotKey?` · ${b.slotKey}`:""}{isBlock?` · ${b.blockFrom}~${b.blockTo}`:""}</div>
              <div style={{fontSize:11.5,color:C.faint}}>{isBlock?(b.note||"관리자 차단"):new Date(b.createdAt).toLocaleString("ko-KR",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})}</div>
            </div>
            <span style={{fontSize:11,fontWeight:700,padding:"3px 9px",borderRadius:99,background:b.status==="취소"?C.warnL:isBlock?C.amber+"22":C.emL,color:b.status==="취소"?C.warn:isBlock?C.amber:C.emD}}>{isBlock?"중지":b.status}</span>
            {b.status!=="취소" && <div style={{display:"flex",gap:5}}>
              {!isBlock && nextStates.filter(s=>s!==b.status).slice(0,2).map(s=>(
                <button key={s} onClick={()=>updateBooking(b.id,{status:s})} style={{fontSize:11,padding:"4px 9px",borderRadius:7,border:`1px solid ${C.line}`,background:"#fff",color:C.muted,cursor:"pointer"}}>{s}</button>
              ))}
              <button onClick={()=>updateBooking(b.id,{status:"취소"})} style={{fontSize:11,padding:"4px 9px",borderRadius:7,border:`1px solid ${C.warn}44`,background:"#fff",color:C.warn,cursor:"pointer"}}>{isBlock?"중지 해제":"취소"}</button>
            </div>}
          </div>;
        })}
    </div>}

    {tab==="resources" && <div style={{display:"flex",flexDirection:"column",gap:10}}>
      {nenv.resources.length===0 && <div style={{fontSize:13,color:C.faint,padding:20,textAlign:"center",background:C.panel,borderRadius:14,border:`1px solid ${C.line}`}}>이 업무에는 예약 자원이 없습니다 (승인·신청형).</div>}
      {nenv.resources.map(r=>(
        <div key={r.id} style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:16}}>
          <div style={{fontSize:15,fontWeight:700,marginBottom:8}}>{r.label} <span style={{fontSize:12,fontWeight:400,color:C.faint}}>· {r.unit==="slot"?"시간 단위":r.unit==="range"?"기간 단위":r.unit==="day"?"하루 단위":"수량"} {r.alloc==="quantity"?`· 수량제(${r.capacity??"?"}개)`:"· 독점"} 점유</span></div>
          <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:12}}>
            {r.instances.length>0?r.instances.map(it=>{
              const blocked=bookings.some(b=>b.kind==="block"&&b.status!=="취소"&&b.target===it.label);
              return <span key={it.id} style={{fontSize:12.5,padding:"4px 10px",borderRadius:8,background:blocked?C.amberL:C.lineSoft,color:blocked?C.amber:C.ink,display:"inline-flex",alignItems:"center",gap:5}}>
                {blocked&&"🚧 "}{it.label}
                <button onClick={()=>setBlockFor(blockFor===it.label?null:it.label)} style={{fontSize:10.5,padding:"1px 6px",borderRadius:6,border:"none",background:"#fff",color:C.muted,cursor:"pointer"}}>중지</button>
              </span>;
            }):<span style={{fontSize:12.5,color:C.faint}}>{r.capacity!=null?`재고 ${r.capacity}개`:"등록된 대상 없음"}</span>}
          </div>
          {blockFor && r.instances.some(it=>it.label===blockFor) &&
            <BlockForm target={blockFor} bookings={bookings} onCancel={()=>setBlockFor(null)}
              onConfirm={(from,to,note)=>{ addBooking({kind:"block",target:blockFor,blockFrom:from,blockTo:to,note}); setBlockFor(null); }}/>}
        </div>
      ))}
    </div>}

    {tab==="config" && (()=>{
      // 사용자 화면이 실제로 소비하는 key만 '실시간 반영'. 코드의 소비 지점과 정확히 일치시킴.
      const isLive=(k)=>{
        const s=k.toLowerCase();
        return /cancel|취소/.test(s)              // 취소 정책 → 내 예약 취소 안내
          || /slotminutes|slotlength|slot_unit|slot_unit_minutes/.test(s)  // 슬롯 간격 → 시간표
          || /(open|close|start|end|begin|finish|운영|영업|마감|시작|종료).*(hour|time|시간)?|operating_hours/.test(s)  // 운영시간 → 시간표 범위
          || /price|pricepernight|요금|가격/.test(s) // 가격 → 1박 N원
          || /discount|할인/.test(s);             // 할인 → 안내 문구
      };
      const liveLabel=(k)=>{
        const s=k.toLowerCase();
        if(/cancel|취소/.test(s)) return "취소 안내에 반영";
        if(/slotminutes|slotlength|slot_unit/.test(s)) return "예약 시간표에 반영";
        if(/operating_hours|open|close|start|end|운영|영업|마감/.test(s)) return "예약 시간표에 반영";
        if(/price|요금|가격/.test(s)) return "예약 금액에 반영";
        if(/discount|할인/.test(s)) return "할인 안내에 반영";
        return "실시간 반영";
      };
      const keys=Object.entries(cfg);
      const liveCount=keys.filter(([k])=>isLive(k)).length;
      return <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:"6px 18px"}}>
        {keys.length===0?<div style={{padding:20,textAlign:"center",color:C.faint,fontSize:13}}>설정 항목이 없습니다.</div>
        :keys.map(([k,v],i)=>{
          const live=isLive(k);
          return <div key={i} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:"11px 0",borderBottom:i<keys.length-1?`1px solid ${C.lineSoft}`:"none"}}>
            <div style={{flex:1,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
              <span style={{fontSize:13.5,color:C.muted}}>{k}</span>
              {live
                ? <span style={{fontSize:10.5,fontWeight:700,color:C.emD,background:C.emL,padding:"1px 8px",borderRadius:99}}>● {liveLabel(k)}</span>
                : <span style={{fontSize:10.5,fontWeight:600,color:C.faint,background:C.lineSoft,padding:"1px 8px",borderRadius:99}}>참고용</span>}
            </div>
            {Array.isArray(v)||typeof v==="object"
              ? <span style={{fontSize:13,fontWeight:600,color:C.faint}}>{Array.isArray(v)?v.join(", "):Object.values(v).join(", ")}</span>
              : <input defaultValue={String(v)} onBlur={e=>{const nv=e.target.value; updateConfig(k, /^-?\d+(\.\d+)?$/.test(nv)?+nv:nv);}} style={{fontSize:13.5,fontWeight:600,textAlign:"right",width:140,padding:"5px 9px",borderRadius:7,border:`1px solid ${live?C.em:C.line}`,background:"#fff"}}/>}
          </div>;
        })}
        <div style={{fontSize:11,color:C.faint,padding:"11px 0 4px",lineHeight:1.55}}>
          <b style={{color:C.emD}}>● 반영</b> 표시된 값은 바꾸면 <b style={{color:C.muted}}>사용자 화면에 즉시 적용</b>됩니다 (지금 {liveCount}개).
          {" "}<b style={{color:C.faint}}>참고용</b>은 기록·정책 관리용으로, 아직 사용자 화면에 연결되지 않았습니다.
        </div>
      </div>;
    })()}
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

function ScreenFrame({title,sub,children,view,setView,mineCount}){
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
    <div style={{padding:"12px 18px",background:C.bg,borderTop:`1px solid ${C.line}`,fontSize:11,color:C.faint,textAlign:"center"}}>방금 만든 환경 설계로 자동 생성된 화면입니다.</div>
  </div>;
}
function Success({msg,onMore,onMine}){
  return <div style={{textAlign:"center",padding:"30px 10px"}}>
    <div style={{fontSize:40,marginBottom:12}}>✅</div>
    <div style={{fontSize:15,fontWeight:700,marginBottom:6}}>{msg}</div>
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
      const isTaken=taken&&taken(lbl);
      const sel=pick[field]===lbl;
      return <button key={d} disabled={isTaken} onClick={()=>setPick(p=>({...p,[field]:lbl,[field+"Ts"]:dt.getTime(),time:undefined,slotKey:undefined}))} style={{padding:"9px 0",borderRadius:8,border:`1px solid ${sel?C.em:C.line}`,background:isTaken?C.lineSoft:sel?C.em:"#fff",color:isTaken?C.faint:sel?"#fff":C.ink,fontSize:11.5,fontWeight:600,cursor:isTaken?"not-allowed":"pointer",textDecoration:isTaken?"line-through":"none"}}>{lbl}</button>;
    })}
  </div>;
}
// 기간 선택 — 체크인 먼저, 그다음 체크아웃(체크인 이후만 활성). 클릭으로 범위 잡음.
function RangePick({pick,setPick}){
  const days=Array.from({length:21},(_,i)=>i);
  const today=new Date();
  return <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:6,marginBottom:8}}>
    {days.map(d=>{const dt=new Date(today);dt.setDate(today.getDate()+d);dt.setHours(12,0,0,0);const ts=dt.getTime();const lbl=`${dt.getMonth()+1}/${dt.getDate()}`;
      const inRange = pick.checkInTs && pick.checkOutTs && ts>=pick.checkInTs && ts<=pick.checkOutTs;
      const isCI = pick.checkIn===lbl, isCO=pick.checkOut===lbl;
      const disabled = pick.checkIn && !pick.checkOut && ts<=pick.checkInTs;  // 체크아웃 고를 땐 체크인 이후만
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
  const fields=ent?ent.fields.filter(f=>!/^id$/i.test(f.key)):[{key:"content",label:"신청 내용"}];
  return <div style={{marginBottom:8}}>
    {fields.map((f,i)=>(
      <div key={i} style={{marginBottom:13}}>
        <Label>{fieldLabel(f.key)}</Label>
        <input value={pick[f.key]||""} onChange={e=>setPick(p=>({...p,[f.key]:e.target.value}))} placeholder={`${fieldLabel(f.key)} 입력`} style={{width:"100%",padding:"11px 13px",borderRadius:10,border:`1px solid ${C.line}`,fontSize:14,background:"#fff"}}/>
      </div>
    ))}
  </div>;
}
function fieldLabel(f){
  const s=typeof f==="string"?f:(f&&(f.name||f.id))||"항목";
  const M={name:"이름",dept:"부서",department:"부서",reason:"사유",days:"일수",duration_days:"일수",start_date:"시작일",end_date:"종료일",startDate:"시작일",endDate:"종료일",annualLeaveRemaining:"연차 잔여",annual_leave_remaining:"연차 잔여",grade:"등급",visitType:"초진/재진",visit_type:"초진/재진",leave_type:"휴가 종류",qty:"수량"};
  return M[s]||s;
}
function RuleNotes({cfg}){
  const notes=[];
  Object.keys(cfg||{}).forEach(k=>{
    if(/cancel|취소/i.test(k)) notes.push(`취소는 예약 ${cfg[k]}${/day|일/i.test(k)?"일":"시간"} 전까지 가능합니다.`);
    if(/discount|할인/i.test(k)) notes.push(`일부 조건에서 ${cfg[k]}% 할인이 적용됩니다.`);
  });
  if(notes.length===0) return null;
  return <div style={{marginTop:14,padding:"11px 13px",background:C.blueL,borderRadius:10}}>
    {notes.map((n,i)=><div key={i} style={{fontSize:12,color:C.blue,lineHeight:1.6}}>· {n}</div>)}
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
