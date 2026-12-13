import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 的项目站点挂在 /<仓库名>/ 下面，所以 base 从环境变量取；本机默认 /。
const base = process.env.WEB_BASE ?? '/';

export default defineConfig({
  base: base.endsWith('/') ? base : `${base}/`,
  plugins: [react()],
  // 评论后端的两项配置（VITE_SUPABASE_URL、VITE_SUPABASE_ANON_KEY）放在本目录（packages/web）的 .env.local 里，
  // 样子见本目录的 .env.example；发布时由 pages.yml 从仓库变量传进来。两项都不配就是「评论暂未开放」。
  server: { port: 5173 },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
