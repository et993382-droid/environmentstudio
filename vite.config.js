import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 로컬 개발 시: /api 요청을 로컬 프록시 서버(포트 8787)로 넘긴다.
// 배포(S3) 시에는 이 proxy가 안 쓰이고, 프론트가 API Gateway URL을 직접 부른다(.env.production 참고).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
  },
});
