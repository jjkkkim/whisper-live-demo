# Whisper Studio

브라우저의 Whisper tiny로 한국어 또는 영어 질문을 전사하고, 동의하면 OpenAI 답변을 받는 데모입니다. 최신 Chrome/Edge를 권장합니다.

## 로컬 실행

AI 답변을 사용하려면 서버를 실행할 셸에서만 `OPENAI_API_KEY` 환경 변수를 설정하세요.

```powershell
$env:OPENAI_API_KEY = Read-Host 'OpenAI API 키' -MaskInput
node server.mjs
```

위 예시는 PowerShell 7에서 실행합니다. 브라우저에서 [http://127.0.0.1:8080/](http://127.0.0.1:8080/)을 여세요. 서버 키가 없거나 정적 페이지에 Worker 주소가 설정되어 있지 않으면 같은 화면에서 로컬 전사를 사용할 수 있습니다.

AI 답변을 사용할 수 있으면 처음 **말하기**를 눌렀을 때 동의 창이 열립니다. **동의하고 시작**을 선택하면 녹음을 시작합니다. **취소**나 Esc로 닫으면 녹음과 전송이 시작되지 않습니다. 로컬 전사만 사용할 수 있으면 **말하기**로 바로 녹음을 시작합니다.

질문한 뒤 약 2초 쉬면 자동으로 녹음을 마칩니다. 전송에 동의하면 모든 구간의 전사가 준비된 뒤 현재 질문의 전사 텍스트와 이전 대화 최대 5턴의 텍스트를 OpenAI로 한 번 보냅니다. 마이크 원본 음성은 브라우저에서만 처리합니다. 후속 질문은 다시 **말하기**를 누르세요. 동의는 페이지를 떠나거나 새로고침하면 초기화됩니다. 답변의 **읽어주기**는 선택입니다.

말소리를 6초 동안 감지하지 못하거나 녹음이 45초를 넘기면 전송 없이 종료합니다. 전사 중까지 **취소**할 수 있습니다. 처음 마이크를 켤 때 공개 모델과 런타임을 다운로드합니다. 마이크 사용에는 HTTPS 또는 로컬 주소가 필요합니다.

## GitHub Pages에서 AI 답변 활성화

프런트엔드는 기존 [GitHub Pages](https://jjkkkim.github.io/whisper-live-demo/)를 사용합니다. `index.html`의 `whisper-chat-endpoint`가 배포된 Worker를 가리킵니다. 공개 페이지에서 초대 코드를 입력하고 **로그인**을 누르면 같은 Worker의 `POST /api/auth`가 코드를 확인합니다. 확인이 끝나면 같은 페이지에 마이크와 대화 화면이 열립니다.

1. 배포 승인을 받은 뒤 Cloudflare Workers 프로젝트를 구성합니다. 모듈 진입점은 `worker.mjs`이며 `chat-api.mjs`와 `core.mjs`를 함께 번들링합니다. 이 저장소에는 Wrangler 설정 파일이 없습니다.
2. Worker Secrets에 `OPENAI_API_KEY`와 `WHISPER_INVITE_CODE`를 등록합니다. 초대 코드는 암호학적으로 안전한 난수로 만든 24자 이상의 영문자, 숫자, `_`, `-` 조합을 사용하고 초대 대상에게만 전달합니다.
3. Cloudflare Rate Limiting 바인딩 `INVITE_LIMIT`과 `CHAT_LIMIT`을 서로 다른 네임스페이스로 설정합니다. 두 경로는 인증 전에 `INVITE_LIMIT`을 `CF-Connecting-IP`별로 검사하고, 해당 헤더를 사용할 수 없으면 고정 키를 공유합니다. 인증에 성공한 `/api/chat` 요청에는 공용 `CHAT_LIMIT` 키를 적용합니다. 카운터는 Cloudflare 위치별로 집계되며 제한은 근사치입니다. [Cloudflare Rate Limiting 문서](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
4. Worker를 배포하고 Cloudflare에서 실제 `workers.dev` 주소를 확인합니다. `/api/chat`의 `OPTIONS` 응답이 정확히 `https://jjkkkim.github.io` 출처에 `POST`, `Authorization`, `Content-Type`을 허용하는지 확인합니다. 같은 출처에서 초대 코드 없이 보낸 `POST /api/chat`이 `401`을 반환하는지 확인하면 OpenAI를 호출하지 않고 연결과 설정을 점검할 수 있습니다.
5. `index.html`의 `whisper-chat-endpoint`에 확인한 전체 HTTPS `/api/chat` URL을 입력한 뒤 GitHub Pages를 게시합니다. 표준 `workers.dev` 주소에 `/api/chat` 경로를 붙인 URL을 사용합니다. 초대 코드나 쿼리 문자열은 URL에 넣지 않습니다.

로그인 후 처음 **말하기**를 누르면 위와 같은 동의 창이 열립니다. 확인된 초대 코드는 페이지 메모리에만 저장되며, Worker에 `Authorization` 헤더로 전달됩니다. 로그아웃하거나 페이지를 떠나면 초대 코드, 동의 상태, 대화가 초기화됩니다. Worker가 OpenAI에 전달하는 데이터는 대화 텍스트이며 Responses 요청에는 `store: false`를 지정합니다.

테스트는 `node --test`로 실행합니다. Worker와 로컬 서버 테스트는 OpenAI 응답을 모의 처리합니다.
