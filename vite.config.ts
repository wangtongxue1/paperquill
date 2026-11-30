import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base: './' 是关键：同一份产物既能被 Tauri 内嵌，也能在浏览器里离线运行。
// 两种构建模式：
//   - 默认（含 dev / 离线单文件）：IIFE + 单 chunk，file:// 双击可直接打开，
//     tools/make_singlefile.py 依赖固定文件名 assets/zhijian.js。
//   - desktop（pnpm build:desktop）：ESM + manualChunks，docx / html2canvas / docx-preview
//     等重依赖按需拆包，桌面版首屏不再把导出预览全量加载进内存。
export default defineConfig(({ mode }) => {
  const desktop = mode === 'desktop';
  return {
    plugins: [react()],
    base: './',
    clearScreen: false,
    server: { port: 1420, strictPort: true, host: '127.0.0.1' },
    build: {
      outDir: desktop ? 'dist-desktop' : 'dist',
      emptyOutDir: true,
      target: 'es2020',
      chunkSizeWarningLimit: 1200,
      rollupOptions: desktop
        ? {
            output: {
              format: 'es',
              manualChunks(id: string) {
                if (!id.includes('node_modules')) return undefined;
                if (id.includes('docx-preview')) return 'docx-preview';
                if (id.includes('/docx/')) return 'docx';
                if (id.includes('html2canvas')) return 'html2canvas';
                if (id.includes('jszip')) return 'jszip';
                if (id.includes('@tiptap') || id.includes('prosemirror')) return 'editor';
                if (id.includes('marked') || id.includes('turndown') || id.includes('dompurify')) return 'markdown';
                if (id.includes('lucide-react')) return 'icons';
                if (id.includes('react')) return 'react';
                return 'vendor';
              },
            },
          }
        : {
            output: {
              format: 'iife',
              inlineDynamicImports: true,
              entryFileNames: 'assets/zhijian.js',
              assetFileNames: 'assets/zhijian.[ext]',
            },
          },
    },
  };
});
