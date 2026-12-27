// AI 비서실 대시보드 설정 — 아래 두 값만 채우면 됩니다. (비밀값 아님: 클라이언트 ID는 공개 값)
//
// 1) GOOGLE_CLIENT_ID : Google Cloud OAuth "웹 애플리케이션" 클라이언트 ID
//                       (Render 환경변수 GOOGLE_CLIENT_ID 와 같은 값)
// 2) RELAY_URL        : Render에 배포한 ai-office-relay 주소 (끝에 / 없이)
//                       예) "https://ai-office-relay.onrender.com"
//
// 비워 두어도 화면은 깨지지 않고, 로그인 화면에 설정 안내가 뜹니다.
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "793515805555-ps35bkqha8a1qlso8n5c8autbqgiqlar.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay-1nk9.onrender.com"
};
