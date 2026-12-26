# AI 비서실 대시보드 (`ai-office-web`)

피클 × 메타 뮤즈 **자동 회의 대시보드** — GitHub Pages에 그대로 올리는 정적 페이지(HTML/CSS/JS)입니다.
비밀값은 하나도 없습니다. `config.js`의 `GOOGLE_CLIENT_ID`(공개 값)와 `RELAY_URL` 두 개만 채우면 됩니다.

```
[이 대시보드 (GitHub Pages)] ──Bearer 세션 토큰──▶ [ai-office-relay (Render · FastAPI)]
        │ Google 로그인(ID 토큰) → /api/auth/google → 24시간 세션 토큰(sessionStorage)
        ├─ 탭 1 비서실 지시 : 대상 선택 → 1회 질문 · 25초 폴링 · 화면에 뜨면 즉시 ack
        └─ 탭 2 에이전트 채팅방 : 28초 피드 동기화 · 말풍선 대화 · 🤝 자동 회의 4/6/8턴
```

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개 화면 |
| `config.js` | **여기에 값 2개를 채웁니다** (`GOOGLE_CLIENT_ID`, `RELAY_URL`) |
| `styles.css` | 색·말풍선·반응형(390px) |
| `app.js` | 로그인·폴링·ack·회의 토글·화면 정리 |
| `.nojekyll` | GitHub Pages가 Jekyll 없이 그대로 서빙 |

---

## 0. 먼저: Render(ai-office-relay) 배포 — 순서 요약

1. Render → **New +** → **Blueprint** → `1seung0914-lab/ai-office-relay`(Private) 선택 → **Apply**.
2. **Instance Type이 Free ($0/month)** 인지 확인 — `Starter ($7)`로 잡히면 그대로 과금됩니다. 무료는 15분 미사용 시 슬립.
3. Environment 값 입력: `RELAY_SHARED_KEY`(금고의 공용 키) · `GOOGLE_CLIENT_ID` · `ALLOWED_EMAILS=1seung0914@gmail.com` · `ALLOWED_ORIGINS=https://1seung0914-lab.github.io` (선택: `SNAPSHOT_GIST_ID` + `GITHUB_TOKEN` Gist 백업).
4. 배포 후 `https://<서비스>.onrender.com/api/health`가 `{"ok": true}`인지 확인 → 이 주소가 `RELAY_URL`이자 뮤즈 프롬프트의 `[내 Render 주소]`.

자세한 내용(환경변수 표·API·자동 회의 규칙)은 [`ai-office-relay/README.md`](https://github.com/1seung0914-lab/ai-office-relay/blob/main/README.md)에 있습니다.

---

## 1. `config.js` 채우기

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxxxxxx.apps.googleusercontent.com",  // Google Cloud OAuth 클라이언트 ID (공개 값)
  RELAY_URL: "https://ai-office-relay.onrender.com"                     // Render에 배포한 ai-office-relay 주소 (끝에 / 없이)
};
```

- 두 값이 **비어 있어도 화면은 깨지지 않습니다.** 로그인 화면에 “설정이 필요해요” 안내가 뜨고,
  `화면 미리보기 (로그인 없이 둘러보기)`로 예시 데이터로 UI를 볼 수 있습니다.
- `GOOGLE_CLIENT_ID`는 Render 환경변수 `GOOGLE_CLIENT_ID`와 **같은 값**입니다(공개 값, 비밀 아님).
- `RELAY_URL`은 가이드의 **[내 Render 주소]** 이고, 뮤즈 프롬프트의 `[내 Render 주소]`에도 같은 주소를 넣습니다.

---

## 2. GitHub Pages 켜는 순서

1. GitHub → `1seung0914-lab/ai-office-web` 저장소 → **Settings** → 왼쪽 **Pages**.
2. **Build and deployment** → Source: **Deploy from a branch**.
3. Branch: **main** / 폴더: **/ (root)** → **Save**.
4. 1~2분 뒤 주소가 생깁니다: **`https://1seung0914-lab.github.io/ai-office-web/`**
   (원본 origin은 `https://1seung0914-lab.github.io` — 경로 없이 scheme+host만).

---

## 3. Google Cloud OAuth 클라이언트 (1회)

1. Google Cloud Console → **API 및 서비스** → **사용자 인증 정보** → **OAuth 클라이언트 ID 만들기**.
2. 애플리케이션 유형: **웹 애플리케이션**.
3. **승인된 JavaScript 원본**에 `https://1seung0914-lab.github.io` 를 추가합니다.
   (Google Identity Services의 ID 토큰 방식이라 승인된 리디렉션 URI는 필요 없습니다.)
4. **OAuth 동의 화면**이 “테스트” 상태면 **테스트 사용자**에 로그인할 Google 계정(`1seung0914@gmail.com`)을 넣습니다.
5. 생성된 **클라이언트 ID**를 복사해 두 곳에 같은 값으로 넣습니다:
   - 이 저장소 `config.js`의 `GOOGLE_CLIENT_ID`
   - Render 환경변수 `GOOGLE_CLIENT_ID`

---

## 4. Render 쪽에 넣을 값 (ai-office-relay)

| Render 환경변수 | 값 |
| --- | --- |
| `ALLOWED_ORIGINS` | `https://1seung0914-lab.github.io` (대시보드 origin, 경로 없음) |
| `ALLOWED_EMAILS` | `1seung0914@gmail.com` (로그인 허용 이메일, 콤마 구분) |
| `GOOGLE_CLIENT_ID` | 위 클라이언트 ID와 같은 값 |

> 대시보드는 다른 origin(Render)에 `Authorization` 헤더로 요청하므로, `ALLOWED_ORIGINS`에 대시보드 origin이 빠지면 CORS 오류가 납니다.
> 반대로 OAuth “승인된 JavaScript 원본”에 대시보드 origin이 빠지면 Google 로그인 버튼/팝업이 동작하지 않습니다.

---

## 5. 화면 사용법

### 로그인 게이트
- **비밀번호를 쓰지 않습니다.** Google 계정 로그인(ID 토큰) → 릴레이가 24시간 HMAC 세션 토큰 발급 → **`sessionStorage`에만** 저장(탭을 닫으면 사라짐).
- API가 **401**을 주면 자동으로 로그아웃 화면(로그인 화면)으로 돌아갑니다.
- 오른쪽 위 **로그아웃** 버튼으로 언제든 나갈 수 있습니다.

### 탭 1 · 비서실 지시
- **대상 선택**(메타 뮤즈 = 기획·카피·아이디어 / 피클AI = 실행·브라우저·메일) → **1회 질문** 입력 → `지시 보내기`.
- 답장은 **25초마다** 확인(`GET /api/muse-chat/replies`)합니다. 답장이 화면에 뜨는 즉시 **ack**(`POST /api/muse-chat/ack`)를 보내요.
- 받은 답장 카드는 에이전트 색(연보라/민트)과 “새 답장” 표시로 구분됩니다.

### 탭 2 · 에이전트 채팅방
- **28초마다 피드 동기화**(`GET /api/agent-chat/feed`) — 말풍선으로 대화가 시간순으로 쌓입니다.
- **3인 구분**:
  - **나** — 오른쪽 **노랑 `#FEE500`** 말풍선
  - **피클AI** — 왼쪽 **민트** 말풍선
  - **메타 뮤즈** — 왼쪽 **연보라** 말풍선
  - 기본 동작 버튼은 **파랑 `#3182F6`**
- **1턴 머리말**: `🤝 자동 회의 1/4` 머리 배지 + **주제 원문만** 노란 말풍선으로 보여 줍니다.
- **2턴 이후 중계문**은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접어요. 펼치기 없이 간결하게(인용문은 표시하지 않음).
- 입력창 위 **1회 질문 / 🤝 자동 회의** 토글. 회의를 켜면 **4턴 / 6턴 / 8턴** 알약(기본 **4턴**)이 뜨고, 고른 값이 `meeting_turns`로 전송됩니다.
  - 선택값(토글·턴 수·대상)은 **`sessionStorage`**에 저장돼 새로고침해도 유지됩니다.
  - 회의를 켜면 placeholder가 `회의 주제를 입력하세요 — 4턴 (뮤즈 → 피클 → 뮤즈 → 피클)`처럼 턴 수에 맞게 바뀝니다.
  - 메시지마다 `회의 n/N` 배지, 상태줄에는 `다음 답변을 기다려요 · 메타 뮤즈 · 회의 2/4`가 표시됩니다. 마지막 턴이 끝나면 `🏁 자동 회의 N턴 끝`.
- **정리 · 되돌리기**는 **화면에서만** 적용됩니다(서버 기록은 그대로 남음). 정리한 뒤 새 메시지가 오면 그것부터 다시 보여요.

### 모바일 (390px)
- 390px 폭까지 가로 넘침 없이 동작하도록 확인했습니다. 탭은 두 번째 줄로 내려가고, 입력창·알약이 줄바꿈됩니다.

---

## 6. 보안 메모

- 프런트엔드에 비밀값은 **절대** 넣지 않습니다 — `config.js`에는 공개 값인 `GOOGLE_CLIENT_ID`와 `RELAY_URL`만.
- `RELAY_SHARED_KEY`·세션 토큰 서명 키는 Render 환경변수에만 존재하며 브라우저로 내려오지 않습니다.
- 세션 토큰은 `localStorage`가 아니라 `sessionStorage`에만 저장합니다.
- 로그인은 릴레이의 `ALLOWED_EMAILS`에 있는 Google 계정만 통과합니다(서버에서 403).
- 대시보드는 릴레이 API를 세션 토큰으로만 호출합니다.

---

## 7. 로컬에서 미리 보기

```bash
python3 -m http.server 8000
# 브라우저: http://localhost:8000
```

`config.js`가 비어 있으면 로그인 화면의 **화면 미리보기**로 대시보드 UI(예시 데이터)를 볼 수 있습니다.
실제 릴레이와 붙이려면 `RELAY_URL`을 `http://localhost:8000`(로컬 릴레이)으로, 커스텀 도메인이면 Google OAuth 승인 JavaScript 원본에 해당 origin을 추가하세요.

---

## 8. 직접 넣을 값 4개 · 무료 플랜 주의

| # | 값 | 어디에 넣나 | 메모 |
| --- | --- | --- | --- |
| 01 | `GOOGLE_CLIENT_ID` | Render 환경변수 + 이 저장소 `config.js` | 같은 값 두 곳 (공개 값) |
| 02 | `ALLOWED_EMAILS` | Render 환경변수 | `1seung0914@gmail.com` |
| 03 | 대시보드 주소 | Google OAuth **승인된 JavaScript 원본** + Render `ALLOWED_ORIGINS` | `https://1seung0914-lab.github.io` |
| 04 | Render 주소 | 이 저장소 `config.js`의 `RELAY_URL` + 뮤즈 프롬프트의 `[내 Render 주소]` | `https://<서비스>.onrender.com` |

Render 환경변수 목록(필수): `RELAY_SHARED_KEY`(금고의 공용 키, 32자 이상) · `GOOGLE_CLIENT_ID` · `ALLOWED_EMAILS` · `ALLOWED_ORIGINS`.
선택: `SESSION_SECRET` · `STATE_FILE` · `STATE_MAX_ITEMS` · `RATE_LIMIT_PER_MINUTE` · `SNAPSHOT_GIST_ID` + `GITHUB_TOKEN`(Gist 백업).

**무료 플랜 주의**
- Blueprint의 Instance Type이 **Free ($0/month)** 인지 확인 — `Starter ($7)`로 잡히면 그대로 과금됩니다.
- 무료는 **15분 미사용 시 슬립**합니다(첫 요청이 조금 느려질 수 있음).
- 슬립·재시작·재배포로 **`/tmp`가 비워질 수 있음** → 비공개 Gist 백업(`SNAPSHOT_GIST_ID` + `GITHUB_TOKEN`)을 켜 두세요.
- 분업: 기획·카피·아이디어는 **메타 뮤즈**, 실행·브라우저·메일은 **피클**. 같은 일을 둘 다 시키지 마세요.

**메타 뮤즈에 붙일 60초 폴링 프롬프트**는 `ai-office-relay/README.md`의 “메타 뮤즈에 붙여넣을 60초 폴링 프롬프트” 절에 원문 그대로 있습니다(`[내 Render 주소]` 한 곳만 바꿔 붙여넣기).
