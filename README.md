# Environment Studio — 로컬 실행 & AWS 배포 가이드

말로 운영 환경을 만드는 데모(3화면: 설계·사용자·관리자)를 **내 AWS(S3 + Lambda)**에 올리는 방법.

## 🏪 가맹점 코드(멀티테넌트) 모드

설계를 마친 뒤 스튜디오의 **"🏪 가맹점 코드로 개설하기"**에서 매장명·가맹점 코드(영문 소문자·숫자·하이픈, 자동 생성 가능)·관리자 PIN(4자 이상)을 정하면
현재 환경 설계와 요금 설정을 그 가맹점 코드로 저장하고 전용 링크 두 개를 만들어 준다.

| 링크 | 주소 | 화면 |
|---|---|---|
| 손님용 예약 링크 | `?store={code}` | 스튜디오 설계 UI 없이 해당 매장의 예약 화면만 (매장명·가맹점 코드 배지) |
| 점주용 관리자 링크 | `?store={code}&role=admin` | 관리자 PIN 확인 후 예약/신청·자원·요금 설정 + `🛠 설계 수정` |

- 손님 링크의 예약은 해당 `storeCode` 저장소에 누적되고, 점주가 상태를 바꾸거나 요금을 고치면 손님 화면에 바로 반영된다.
- 가맹점 코드끼리 데이터·설정·예약은 완전히 분리된다. `?store=` 가 없는 기존 스튜디오(설계→사용자→관리자, localStorage, `#state=` 공유)는 그대로 동작한다.
- 저장소 추상화: `VITE_STORE_API_BASE` 가 있으면 원격 REST API(`POST/GET/PUT /stores`, `POST /stores/:code/bookings`, `PATCH /stores/:code/bookings/:id`), 없으면 `localStorage` 키 `envstudio.stores.v1` 로 fallback.
- AWS 백엔드(SAM 템플릿·Lambda·DynamoDB 단일 테이블 `PK=STORE#{code}`·PIN 해시)는 [`aws/README.md`](./aws/README.md) 참고.

### 🆕 QR 코드 · 예약 운영 · 말로 규칙 수정

- **가게 전용 QR 코드**: 점주 관리자 화면의 `QR 코드` 탭(및 가맹점 개설 패널)에서 `?store={code}` 손님 링크의 QR을 즉시 렌더링한다(브라우저 로컬 생성 `qrcode-generator` — 외부 API 없음). 링크 복사·**PNG 다운로드**·가게명·QR·안내 문구·주소가 들어간 **인쇄용 카드 미리보기/인쇄**를 제공한다.
- **예약 취소·변경·휴무 차단**: 손님(`내 예약`, 예약 번호/연락처 검색)과 관리자 모두 예약을 취소(`취소`)하거나 날짜·시간·인원·옵션을 변경할 수 있다. 관리자는 `휴무·차단` 탭에서 특정 날짜·매주 요일·시간대를 막고 해제할 수 있다(`blockedSlots`). 차단된 날짜/시간이나 중복·정원 초과 예약은 저장소(Local·Lambda 공통 `aws/booking_ops.mjs`)가 한국어 메시지로 거절한다.
- **말로 규칙 수정**: 관리자 화면의 `말로 규칙 수정하기`에 예시 칩이나 문장(예: `주말 할증 20%로`, `주말 할증 빼줘`, `기본 요금 15만원`, `VIP 할인 15%`, `매주 화요일 휴무`, `2026-12-25 막아줘`)을 입력하면 **변경 전 → 변경 후 Diff 미리보기**를 먼저 보여 주고, `[적용]`을 눌러야 YAML·요금 설정·차단 목록과 저장소에 반영된다(결정적 로컬 파서 `src/rule_nlp.js`, 외부 API 키 없이 동작).

```
브라우저(React, S3에 정적 호스팅)
     │  fetch  /api/claude
     ▼
API Gateway → Lambda (여기에만 API 키)
     │
     ▼
Anthropic API
```
> **핵심 원칙:** API 키는 브라우저에 절대 넣지 않는다. Lambda(서버)에만 둔다.
> 프론트엔드에 키를 박으면 누구나 개발자도구로 볼 수 있어 도용당한다(= 내 돈으로 남이 API 사용).

---

## 0. 준비물
- Node.js 20 이상
- Anthropic API 키 — https://console.anthropic.com → API Keys 에서 발급 (신규 계정 $5 크레딧)
- AWS 계정

---

## 1. 로컬에서 먼저 돌려보기

터미널 2개가 필요하다.

**터미널 A — 백엔드 프록시(키 보관):**
```bash
cd deploy
ANTHROPIC_API_KEY=sk-ant-본인키 node proxy-server.js
# ✅ 로컬 프록시 실행 중: http://localhost:8787
```

**터미널 B — 프론트엔드:**
```bash
cd deploy
npm install
npm run dev
# http://localhost:5173 접속
```

`vite.config.js`가 `/api` 요청을 자동으로 8787(프록시)로 넘긴다. "만들기"·"AI 추천"이 실제로 동작하면 성공.

> 모델은 기본 `claude-haiku-4-5-20251001`(저렴). 품질을 원하면 프록시 실행 시
> `ANTHROPIC_MODEL=claude-sonnet-4-5 ANTHROPIC_API_KEY=... node proxy-server.js`
> **주의:** 실제 유효한 모델명은 console.anthropic.com 문서에서 확인할 것(모델명은 수시로 바뀜).

---

## 2. AWS 배포

### 2-1. Lambda 함수 만들기 (백엔드)
1. AWS 콘솔 → **Lambda** → 함수 생성 → 새로 작성
   - 이름: `environment-studio-api`
   - 런타임: **Node.js 20.x** (또는 그 이상)
   - 아키텍처: **arm64** (x86보다 20% 저렴)
2. 코드: `lambda/index.mjs` 내용을 붙여넣기 (핸들러 이름 `index.handler` 유지)
3. **구성 → 환경 변수**에 추가:
   - `ANTHROPIC_API_KEY` = 본인 키   ← **여기에만 키** 	
   - `ANTHROPIC_MODEL` = `claude-haiku-4-5-20251001` (선택)
   - `ALLOW_ORIGIN` = 일단 `*`, 배포 끝나면 S3/CloudFront 주소로 좁히기(아래 2-5)
4. **구성 → 일반 구성**: 제한 시간(Timeout)을 **30초**로 (기본 3초는 짧음)
5. ⚠️ **VPC는 설정하지 말 것.** VPC에 넣으면 인터넷을 쓰려고 NAT Gateway(월 $32~)가 필요해진다. VPC 밖 Lambda는 기본으로 인터넷이 되고 무료.

### 2-2. 함수 URL 또는 API Gateway 연결
가장 간단한 방법 = **Lambda 함수 URL**:
1. Lambda → 구성 → **함수 URL** → 생성
   - 인증 유형: **NONE** (공개 데모용. 민감하면 뒤에서 오리진 제한)
   - **CORS 구성**: 허용 오리진에 배포할 S3/CloudFront 주소 (처음엔 `*`)
2. 생성된 URL(`https://xxxx.lambda-url.ap-northeast-2.on.aws/`)을 복사 → 다음 단계에서 사용.

> API Gateway를 써도 되지만, 이 데모엔 함수 URL이 더 간단하고 무료 한도도 넉넉하다.

### 2-3. 프론트엔드 빌드
`deploy/.env.production` 파일을 만든다:
```
VITE_API_BASE=https://xxxx.lambda-url.ap-northeast-2.on.aws
```
(끝에 `/` 없이. 프론트가 `${VITE_API_BASE}/api/claude`로 부른다.)

> 함수 URL은 경로가 없으므로, `lambda/index.mjs`는 경로와 무관하게 동작하도록 되어 있다.
> 만약 API Gateway로 `/api/claude` 경로를 만들었다면 `VITE_API_BASE`를 그 스테이지 URL로.

빌드:
```bash
npm run build
# dist/ 폴더가 생성됨 → 이걸 S3에 올린다
```

### 2-4. S3 정적 호스팅 (프론트)
1. S3 → 버킷 생성 (이름 예: `environment-studio-web`), 리전은 서울(ap-northeast-2)
2. **속성 → 정적 웹 사이트 호스팅 → 활성화**, 인덱스 문서 `index.html`
3. **권한 → 퍼블릭 액세스 차단 해제** + 버킷 정책으로 읽기 공개:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Sid": "PublicRead",
       "Effect": "Allow",
       "Principal": "*",
       "Action": "s3:GetObject",
       "Resource": "arn:aws:s3:::environment-studio-web/*"
     }]
   }
   ```
4. `dist/` 안의 **모든 파일**을 버킷에 업로드
5. 정적 웹 사이트 호스팅 화면의 **엔드포인트 URL**로 접속 → 데모가 뜬다

> (선택) CloudFront를 앞에 두면 https + 빠른 캐싱. 처음엔 생략 가능.

### 2-5. 마무리 — 오리진 좁히기
데모가 뜨면, 보안을 위해 CORS 오리진을 `*` → 실제 S3 주소로 바꾼다:
- Lambda 환경변수 `ALLOW_ORIGIN` = `http://environment-studio-web.s3-website.ap-northeast-2.amazonaws.com`
- 함수 URL의 CORS 허용 오리진도 동일하게

---

## 3. 비용 — 걱정 안 해도 되는 수준 + 꼭 할 것

**AWS 인프라:** 이 데모 사용량이면 사실상 **무료**.
- Lambda: 월 100만 요청 + 40만 GB-초 **영구 무료**. 시연·실험은 이 근처도 안 감.
- S3: 5GB 무료(프론트는 수 MB).
- **NAT Gateway를 안 만들면**(2-1의 5번) 숨은 비용 없음.

**진짜 비용 = Anthropic API.** 시연/개발 수준이면 월 몇 천 원~2만 원, 신규 $5 크레딧으로 한동안 커버.
- 절약: 모델을 **Haiku**로(기본값이 이미 Haiku). Sonnet은 품질↑ 비용↑.
- 절약: "반영"은 전체 DSL을 재생성하므로 토큰이 큼. 자주 안 누르면 됨.

**⚠️ 배포 첫날 반드시:**
- AWS **Billing → 예산(Budgets)**에서 청구 알림(billing alarm)을 건다 (예: 월 $5 넘으면 메일).
  12개월 무료 항목이 조용히 유료 전환되거나, 예상 못 한 요금을 조기에 잡는다.
- Anthropic 콘솔에서도 **사용량 한도(usage limit)**를 걸어둔다.

---

## 4. 파일 구조
```
deploy/
├── index.html            프론트 진입점
├── package.json          의존성(React + Vite만)
├── vite.config.js        로컬 /api 프록시 설정
├── proxy-server.js       로컬 개발용 백엔드(키 보관)
├── src/
│   ├── main.jsx          React 마운트
│   └── dsl_studio.jsx    데모 본체 (callClaude가 /api/claude를 부름)
├── lambda/
│   └── index.mjs         배포용 Lambda 함수(키는 환경변수)
├── aws/
│   ├── template.yaml     가맹점 멀티테넌트 SAM 템플릿(HTTP API + Lambda + DynamoDB)
│   ├── stores.mjs        가맹점 API Lambda 핸들러(PIN 해시 검증 포함)
│   ├── stores.test.mjs   가맹점 핸들러·DynamoDB 키 설계 단위 테스트
│   └── README.md         가맹점 백엔드 배포 안내
├── .env.example          환경변수 예시
└── .gitignore            .env·dist 등 제외(키 커밋 방지)
```

## 5. 자주 막히는 곳
- **CORS 에러**: Lambda 함수 URL의 CORS 허용 오리진과 `ALLOW_ORIGIN` 환경변수가 S3 주소와 일치하는지 확인. 처음엔 둘 다 `*`로 두고 되는지 본 뒤 좁힌다.
- **500 "API 키 없음"**: Lambda 환경변수 `ANTHROPIC_API_KEY` 오타 확인.
- **모델 오류(404 모델)**: `ANTHROPIC_MODEL`이 현재 유효한 이름인지 console.anthropic.com에서 확인.
- **"만들기" 눌러도 무응답**: 브라우저 콘솔(F12) → Network에서 `/api/claude` 응답 코드 확인.
