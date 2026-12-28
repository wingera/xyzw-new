import path from "node:path";
import { bundledH5, localH5 } from "../../deploy/h5Dev.ts";
import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// 与生产 Nginx 行为保持一致：/game/ 下缺失的文件不回退到工作台 SPA 的 index.html
const gameAssets: Connect.NextHandleFunction = (req, _res, next) => {
  if (req.url?.startsWith("/game/")) req.headers.accept = "application/octet-stream";
  next();
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // 内置 H5 游戏客户端静态资源插件：构建时输出到 dist/game/，开发与预览时拦截处理 /game/ 请求
    {
      name: "game-static-files",
      generateBundle() {
        for (const [name, source] of bundledH5()) {
          this.emitFile({ type: "asset", fileName: "game/" + name, source });
        }
      },
      configureServer(server) {
        server.middlewares.use(localH5);
        server.middlewares.use(gameAssets);
      },
      configurePreviewServer(server) {
        server.middlewares.use(gameAssets);
      },
    },
  ],
  resolve: {
    alias: {
      // 将 @ 映射到前端源码目录 apps/web/src
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // 按第三方依赖拆分公共 chunk，提升浏览器缓存命中率
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/scheduler/") ||
            id.includes("/react-router/")
          ) {
            return "vendor-react";
          }
          if (id.includes("/@tanstack/")) {
            return "vendor-query";
          }
          if (id.includes("/zod/")) {
            return "vendor-zod";
          }
          if (id.includes("/@radix-ui/")) {
            return "vendor-radix";
          }
          if (id.includes("/lucide-react/")) {
            return "vendor-icons";
          }
          return undefined;
        },
      },
    },
  },
  // 本地开发服务器配置：将 /api 与 /ws 代理至本地后端（127.0.0.1:3001）
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:3001",
        ws: true,
      },
    },
  },
});
