# Whisper 실시간 자막 데모

브라우저에서 Whisper tiny를 실행하는 마이크 자막 데모입니다. 한국어 또는 영어를 선택하고 **마이크 시작**을 누르세요. 발화 중에는 임시 자막을, 잠깐 쉬거나 중지하면 확정 자막을 표시합니다. 속도와 정확도는 PC와 마이크 환경에 따라 달라집니다. 최신 Chrome/Edge를 권장합니다.

첫 실행에는 공개 모델 및 런타임 파일을 다운로드합니다. 마이크 오디오는 로컬 브라우저에서만 처리하며 앱이 서버로 전송하지 않습니다. HTTPS 또는 localhost가 필요합니다.

- 테스트: `node --test test.mjs`
- 로컬 실행: `python -m http.server 8080 --bind 127.0.0.1` → `http://127.0.0.1:8080/`
- 배포: GitHub Pages, `main` 브랜치의 `/`.
- 런타임: Hugging Face Transformers.js 3.8.1, Xenova/whisper-tiny (WASM q8).
