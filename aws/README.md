# Environment Studio — 가맹점 멀티테넌트 백엔드 (AWS SAM)

가맹점 코드(`storeCode`) 별로 예약·요금 설정·환경 설계를 격리 저장하는 서버리스 API.
프론트엔드는 `VITE_STORE_API_BASE` 가 있으면 이 API를 부르고, 없으면 브라우저 `localStorage`
(`envstudio.stores.v1`)로 자동 fallback 한다(데모·테스트 즉시 가능).

## 구성

```
aws/
├── template.yaml   SAM 템플릿 (HTTP API + Lambda + DynamoDB 단일 테이블)
├── stores.mjs      Lambda 핸들러(Node.js 20+, ESM)
├── booking_ops.mjs 예약 취소·변경·차단·정원 검증 공용 규칙 (프론트 `src/store_repository.js` 와 함께 사용)
├── stores.test.mjs 단위 테스트 (npm test 에 포함)
├── booking_ops.test.mjs 예약 운영·DynamoDB 검증 테스트
└── README.md
```

### API

| Method | Path | 설명 | PIN |
|---|---|---|---|
| POST | `/stores` | 가맹점 개설 `{ code, name, pin, state, address? }` | – |
| GET | `/stores/{code}` | 가맹점 조회(공개, PIN 해시 제외 · `bookings`·`blockedSlots` 포함) | – |
| PUT | `/stores/{code}` | 매장명·주소·차단 목록·환경 설계·요금 설정 수정 `{ pin, name?, address?, blockedSlots?, state? }` | 필요 |
| POST | `/stores/{code}/bookings` | 예약/신청 추가 `{ booking }` — 차단·중복·정원 초과면 409 | – |
| PATCH | `/stores/{code}/bookings/{id}` | 예약 취소·변경 `{ pin?, patch }` | 관리자 변경 시 필요 · 손님은 `"취소"`/`cancelled` 와 날짜/시간·인원/옵션 변경 허용 |

- `PUT` 을 `{ pin }` 만 보내면 PIN 확인(점주 관리자 링크 인증)으로 쓸 수 있다.
- 관리자 PIN 은 PBKDF2-SHA256(100,000회, 16바이트 salt) 해시로만 저장하며 원문은 저장·응답하지 않는다.
- 차단(휴무) `blockedSlots`: `[{ id, date?: "YYYY-MM-DD", weekday?: 0~6, time?: "HH:MM"|null, allDay, reason, createdAt }]` — 특정 날짜·매주 요일·특정 시간대를 막는다.
- 예약 생성·변경 시 `validateBookingCandidate` 가 차단된 날짜/시간(`SLOT_BLOCKED`), 같은 대상·시간대 중복(`DUPLICATE_SLOT`), 정원/수량 초과(`CAPACITY_EXCEEDED`)를 409 와 한국어 메시지로 거절한다.
- 예약 변경 권한(`patchNeedsPin`): 손님은 PIN 없이 상태 `취소`(별칭 `cancelled` → `취소` 저장)와 날짜/시간(`slotKey`, `when`, `qty`, `inputs` 등)을 바꿀 수 있고, 대상(`target`)·다른 상태(`사용 중` 등)·기간 차단 해제는 관리자 PIN 이 필요하다.

### DynamoDB 단일 테이블 설계

| 항목 | PK | SK | 주요 속성 |
|---|---|---|---|
| 가맹점 메타 | `STORE#{code}` | `META` | name, address, pinHash, state(JSON 문자열), blockedSlots(JSON 문자열), bookingSeq, createdAt, updatedAt |
| 예약/신청 | `STORE#{code}` | `BOOKING#{id}` | id, status, data(JSON 문자열), createdAt |

- `PK = STORE#{code}` 로 가맹점을 파티션 단위로 나눠 서로의 데이터가 완전히 격리된다.
- 예약 ID 는 가맹점별 `bookingSeq` 를 원자적으로 증가시켜 `R1001…`(관리자 차단은 `B1001…`) 형식으로 만든다.
- `POST /stores` 는 `attribute_not_exists(PK)` 조건으로 같은 가맹점 코드 중복 개설을 409 로 막는다.
- 조회는 `PK = STORE#{code}` 와 `begins_with(SK, "BOOKING#")` 조건의 단일 Query 로 가맹점 예약만 가져온다.

## 배포

요구사항: [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)

```bash
cd aws
sam build

# 첫 배포 (가이드형)
sam deploy --guided \
  --stack-name environmentstudio-stores \
  --region ap-northeast-2 \
  --parameter-overrides AllowOrigin="*" \
  --capabilities CAPABILITY_IAM

# 이후 배포
sam deploy --stack-name environmentstudio-stores --region ap-northeast-2
```

배포가 끝나면 출력값 **`StoreApiUrl`** (예: `https://abc123.execute-api.ap-northeast-2.amazonaws.com`)을 복사한다.

### 프론트엔드 연결

프로젝트 루트 `.env.production` 에 추가하고 다시 빌드한다.

```dotenv
VITE_STORE_API_BASE=https://abc123.execute-api.ap-northeast-2.amazonaws.com
```

```bash
npm run build   # dist/ 를 S3/CloudFront 에 업로드
```

> `VITE_STORE_API_BASE` 가 비어 있으면 빌드본은 localStorage 멀티테넌트 저장소(`envstudio.stores.v1`)로 동작한다.
> 같은 브라우저 안에서 손님·점주 링크 데모는 되지만, 다른 기기·다른 브라우저끼리 공유하려면 위 API 주소를 연결해야 한다.

### CORS 좁히기

배포 후 CloudFront/S3 주소가 정해지면 스택 파라미터로 오리진을 좁힌다.

```bash
sam deploy --stack-name environmentstudio-stores \
  --parameter-overrides AllowOrigin="https://dxxxx.cloudfront.net"
```

## 로컬 테스트

```bash
npm test       # src/*.test.mjs + aws/*.test.mjs (핸들러·DynamoDB 키 설계·PIN 검증 포함)
```

AWS 없이 핸들러를 테스트하려면 `createHandler({ repo })` 에 `LocalStoreRepository` 같은 저장소를
주입한다(`stores.test.mjs` 참고). DynamoDB 저장소는 `createDynamoRepository({ client, commands, tableName })`
로 커맨드 클래스를 주입할 수 있어 키 설계(`PK=STORE#{code}`, `SK=META|BOOKING#{id}`)를 단위 테스트로 검증한다.

## 비용

- DynamoDB: 온디맨드(PAY_PER_REQUEST) — 소규모 매장 수십 곳은 사실상 무료 한도(월 25GB·25RCU/WCU) 안.
- Lambda / HTTP API: 월 100만 요청 무료 한도 내.
- VPC·NAT Gateway 는 만들지 않는다(숨은 비용 방지).
- 배포 첫날 AWS **Budgets** 알림(예: 월 $5)을 걸어두는 것을 권장한다.
