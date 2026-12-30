const MAX_CANVAS_WIDTH = 4096;
const MAX_CANVAS_HEIGHT = 8192;

const ROOT_TOKEN_NAMES = [
  "--surface-canvas",
  "--surface-panel",
  "--surface-elevated",
  "--surface-tinted",
  "--surface-subtle",
  "--surface-fill",
  "--surface-fill-hover",
  "--surface-game-stage",
  "--border-subtle",
  "--border-strong",
  "--ink-primary",
  "--ink-secondary",
  "--ink-muted",
  "--accent-primary",
  "--accent-primary-hover",
  "--accent-primary-soft",
  "--accent-primary-ink",
  "--accent-hero-from",
  "--accent-hero-via",
  "--accent-hero-to",
  "--status-ok",
  "--status-ok-fill",
  "--status-ok-soft",
  "--status-info",
  "--status-info-soft",
  "--status-warn",
  "--status-warn-soft",
  "--status-danger",
  "--status-danger-soft",
  "--status-neutral",
  "--status-neutral-soft",
  "--glass-bg",
  "--glass-bg-dense",
  "--glass-border",
  "--glass-ring",
  "--glass-shadow",
] as const;

export function sanitizeScreenshotFilename(baseName: string): string {
  const cleaned = baseName
    .trim()
    .replace(/\.png$/i, "")
    .replace(/[/\\:*?"<>|\r\n]+/g, "_")
    .replace(/\s+/g, "-")
    .slice(0, 88);
  return `${cleaned || "xyzw-sparring-result"}.png`;
}

export function clampScreenshotScale(
  width: number,
  height: number,
  requestedScale = 2
): number {
  const base = Math.max(1, Math.min(3, requestedScale));
  const maxByW = width > 0 ? MAX_CANVAS_WIDTH / width : 1;
  const maxByH = height > 0 ? MAX_CANVAS_HEIGHT / height : 1;
  return Math.max(1, Math.min(base, maxByW, maxByH));
}

export function buildScreenshotSvgMarkup(params: {
  width: number;
  height: number;
  padding: number;
  isDark: boolean;
  backgroundColor: string;
  fontFamily: string;
  color: string;
  cssText: string;
  tokenVarsCss: string;
  innerXhtml: string;
}): string {
  const totalW = Math.ceil(params.width + params.padding * 2);
  const totalH = Math.ceil(params.height + params.padding * 2);
  const safeCss = params.cssText
    .replace(/\]\]>/g, "]]&gt;")
    .replace(/<\/style/gi, "<\\/style");
  const safeBg = params.backgroundColor.replace(/["<>]/g, "");
  const safeFont = params.fontFamily.replace(/["<>]/g, "'");
  const safeColor = params.color.replace(/["<>]/g, "");
  const darkClass = params.isDark ? "dark" : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">`,
    `<defs><style type="text/css"><![CDATA[${safeCss}]]></style></defs>`,
    `<foreignObject x="0" y="0" width="${totalW}" height="${totalH}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml" class="${darkClass}" style="${params.tokenVarsCss}width:${totalW}px;height:${totalH}px;padding:${params.padding}px;background-color:${safeBg};color:${safeColor};font-family:${safeFont};box-sizing:border-box;-webkit-font-smoothing:antialiased;">`,
    `<div style="width:${Math.ceil(params.width)}px;box-sizing:border-box;">${params.innerXhtml}</div>`,
    `</div>`,
    `</foreignObject>`,
    `</svg>`,
  ].join("");
}

function serializeCssRules(rules: CSSRuleList): string {
  const chunks: string[] = [];
  for (const rule of Array.from(rules)) {
    if (typeof CSSMediaRule !== "undefined" && rule instanceof CSSMediaRule) {
      try {
        if (window.matchMedia(rule.conditionText).matches) {
          chunks.push(serializeCssRules(rule.cssRules));
        }
      } catch {
        chunks.push(rule.cssText);
      }
      continue;
    }
    const nestedRules =
      "cssRules" in rule &&
      rule.cssRules &&
      typeof (rule.cssRules as CSSRuleList).length === "number"
        ? (rule.cssRules as CSSRuleList)
        : null;
    if (nestedRules && nestedRules.length > 0) {
      if (typeof CSSStyleRule !== "undefined" && rule instanceof CSSStyleRule) {
        chunks.push(
          `${rule.selectorText} { ${rule.style.cssText} ${serializeCssRules(nestedRules)} }`
        );
        continue;
      }
      const text = rule.cssText;
      const braceIdx = text.indexOf("{");
      if (braceIdx > 0) {
        const prelude = text.slice(0, braceIdx).trim();
        chunks.push(`${prelude} {\n${serializeCssRules(nestedRules)}\n}`);
        continue;
      }
    }
    chunks.push(rule.cssText);
  }
  return chunks.join("\n");
}

function collectDocumentCss(): string {
  const chunks: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      chunks.push(serializeCssRules(rules));
    } catch {
      // Cross-origin stylesheets cannot be read; project styles are same-origin.
    }
  }
  return chunks.join("\n");
}

function collectRootTokenVarsCss(): {
  isDark: boolean;
  backgroundColor: string;
  fontFamily: string;
  color: string;
  tokenVarsCss: string;
} {
  const rootStyle = getComputedStyle(document.documentElement);
  const bodyStyle = getComputedStyle(document.body);
  const isDark = document.documentElement.classList.contains("dark");
  const entries: string[] = [];
  for (const name of ROOT_TOKEN_NAMES) {
    const val = rootStyle.getPropertyValue(name).trim();
    if (val) {
      entries.push(`${name}:${val.replace(/["<>]/g, "")};`);
    }
  }
  const bg =
    rootStyle.getPropertyValue("--surface-canvas").trim() ||
    (isDark ? "#0e1411" : "#f5f9f7");
  return {
    isDark,
    backgroundColor: bg,
    fontFamily: bodyStyle.fontFamily || "system-ui, sans-serif",
    color: bodyStyle.color || (isDark ? "#f1f6f3" : "#1f2328"),
    tokenVarsCss: entries.join(""),
  };
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取图片内容"));
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

export function isSameOriginUrl(
  url: string,
  baseOrigin = typeof window !== "undefined" ? window.location.origin : ""
): boolean {
  if (!url || !baseOrigin) return false;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    return new URL(url, baseOrigin).origin === baseOrigin;
  } catch {
    return false;
  }
}

export function appendCorsCacheBust(
  url: string,
  token = String(Date.now())
): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    parsed.searchParams.set("_xyzw_cors", token);
    return parsed.toString();
  } catch {
    return null;
  }
}

export function computeCoverCropRect(
  naturalWidth: number,
  naturalHeight: number,
  targetWidth: number,
  targetHeight: number
): { sx: number; sy: number; sw: number; sh: number } {
  if (
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    targetWidth <= 0 ||
    targetHeight <= 0
  ) {
    return {
      sx: 0,
      sy: 0,
      sw: Math.max(1, naturalWidth),
      sh: Math.max(1, naturalHeight),
    };
  }
  const srcRatio = naturalWidth / naturalHeight;
  const dstRatio = targetWidth / targetHeight;
  if (srcRatio > dstRatio) {
    const sw = naturalHeight * dstRatio;
    return { sx: (naturalWidth - sw) / 2, sy: 0, sw, sh: naturalHeight };
  }
  const sh = naturalWidth / dstRatio;
  return { sx: 0, sy: (naturalHeight - sh) / 2, sw: naturalWidth, sh };
}

function drawImageElementToDataUrl(
  img: HTMLImageElement,
  rect: Pick<DOMRect, "width" | "height">,
  objectFit: string
): string | null {
  if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  try {
    const c = document.createElement("canvas");
    const useCover =
      objectFit === "cover" && rect.width > 0 && rect.height > 0;
    if (useCover) {
      const targetScale = Math.max(
        2,
        128 / Math.max(1, Math.max(rect.width, rect.height))
      );
      c.width = Math.max(1, Math.min(512, Math.round(rect.width * targetScale)));
      c.height = Math.max(
        1,
        Math.min(512, Math.round(rect.height * targetScale))
      );
      const ctx = c.getContext("2d");
      if (!ctx) return null;
      const crop = computeCoverCropRect(
        img.naturalWidth,
        img.naturalHeight,
        c.width,
        c.height
      );
      ctx.drawImage(
        img,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        0,
        0,
        c.width,
        c.height
      );
      return c.toDataURL("image/png");
    }

    const targetMax = Math.max(
      128,
      Math.ceil(Math.max(rect.width, rect.height) * 2)
    );
    const ratio = Math.min(
      1,
      targetMax / Math.max(img.naturalWidth, img.naturalHeight)
    );
    c.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    c.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

function loadCrossOriginImageAsDataUrl(
  url: string,
  rect: Pick<DOMRect, "width" | "height">,
  objectFit: string,
  timeoutMs = 4500
): Promise<string | null> {
  return new Promise((resolve) => {
    const corsImg = new Image();
    corsImg.crossOrigin = "anonymous";
    corsImg.referrerPolicy = "no-referrer";
    corsImg.decoding = "async";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    corsImg.onload = () => {
      const done = () =>
        finish(drawImageElementToDataUrl(corsImg, rect, objectFit));
      if (typeof corsImg.decode === "function") {
        corsImg.decode().catch(() => {}).finally(done);
      } else {
        done();
      }
    };
    corsImg.onerror = () => finish(null);
    corsImg.src = url;
  });
}

async function resolveImageDataUrl(img: HTMLImageElement): Promise<string | null> {
  const src = img.currentSrc || img.getAttribute("src") || "";
  if (!src) return null;
  if (src.startsWith("data:")) return src;

  const rect = img.getBoundingClientRect();
  const objectFit =
    typeof getComputedStyle === "function"
      ? getComputedStyle(img).objectFit || ""
      : "";

  if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
    const direct = drawImageElementToDataUrl(img, rect, objectFit);
    if (direct) return direct;
  }

  // Load via anonymous CORS Image element so CSP `img-src https:` permits
  // third-party game avatar CDNs without hitting `connect-src 'self'`.
  const fromCorsImg = await loadCrossOriginImageAsDataUrl(src, rect, objectFit);
  if (fromCorsImg) return fromCorsImg;

  // Retry once with a cache-busting query param when a non-CORS HTTP cache entry
  // from an earlier plain <img> blocked anonymous reuse on CDNs without Vary: Origin.
  if (!isSameOriginUrl(src) && !src.startsWith("blob:")) {
    const busted = appendCorsCacheBust(src);
    if (busted) {
      const fromBusted = await loadCrossOriginImageAsDataUrl(
        busted,
        rect,
        objectFit
      );
      if (fromBusted) return fromBusted;
    }
    return null;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(src, {
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await readBlobAsDataUrl(blob);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function createMonogramFallbackSpan(
  origImg: HTMLImageElement,
  cloneImg: HTMLImageElement
): HTMLSpanElement {
  const rect = origImg.getBoundingClientRect();
  const width = Math.max(24, Math.round(rect.width || origImg.width || 36));
  const height = Math.max(24, Math.round(rect.height || origImg.height || 36));
  const tone = origImg.dataset.avatarTone ?? cloneImg.dataset.avatarTone;
  const span = document.createElement("span");
  span.className = cloneImg.className;
  span.style.display = "inline-flex";
  span.style.alignItems = "center";
  span.style.justifyContent = "center";
  span.style.width = `${width}px`;
  span.style.height = `${height}px`;
  span.style.flexShrink = "0";
  span.style.fontWeight = "700";
  span.style.fontSize = `${Math.max(11, Math.round(width * 0.36))}px`;
  span.style.color = "#ffffff";
  span.style.backgroundColor =
    tone === "opponent"
      ? "var(--status-danger)"
      : "var(--accent-primary)";
  const label = (origImg.alt || "?").trim();
  span.textContent = label.slice(0, 1) || "?";
  return span;
}

async function prepareCloneForCapture(
  source: HTMLElement,
  clone: HTMLElement
): Promise<void> {
  const origProgress = source.querySelectorAll("progress");
  const cloneProgress = clone.querySelectorAll("progress");
  origProgress.forEach((el, idx) => {
    const target = cloneProgress[idx];
    if (!target) return;
    target.setAttribute("value", String(el.value));
    target.setAttribute("max", String(el.max));
  });

  const origDetails = source.querySelectorAll("details");
  const cloneDetails = clone.querySelectorAll("details");
  origDetails.forEach((el, idx) => {
    const target = cloneDetails[idx];
    if (!target) return;
    if (el.open) target.setAttribute("open", "");
    else target.removeAttribute("open");
  });

  const origImgs = Array.from(source.querySelectorAll("img"));
  const cloneImgs = Array.from(clone.querySelectorAll("img"));
  await Promise.all(
    origImgs.map(async (origImg, idx) => {
      const cloneImg = cloneImgs[idx];
      if (!cloneImg || cloneImg.closest('[data-capture-ignore="true"]')) return;
      const dataUrl = await resolveImageDataUrl(origImg);
      if (dataUrl) {
        cloneImg.setAttribute("src", dataUrl);
        cloneImg.removeAttribute("srcset");
        cloneImg.removeAttribute("loading");
        cloneImg.removeAttribute("crossorigin");
        cloneImg.removeAttribute("referrerpolicy");
      } else {
        cloneImg.replaceWith(createMonogramFallbackSpan(origImg, cloneImg));
      }
    })
  );

  for (const ignored of Array.from(
    clone.querySelectorAll('[data-capture-ignore="true"]')
  )) {
    ignored.remove();
  }
}

function measurePreparedCloneHeight(clone: HTMLElement, width: number): number {
  const probe = document.createElement("div");
  probe.style.position = "fixed";
  probe.style.left = "-99999px";
  probe.style.top = "0";
  probe.style.width = `${Math.ceil(width)}px`;
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.zIndex = "-1";
  probe.appendChild(clone);
  document.body.appendChild(probe);
  try {
    const measured = clone.getBoundingClientRect().height;
    return Math.ceil(measured > 0 ? measured : probe.scrollHeight);
  } finally {
    probe.remove();
  }
}

function loadSvgImage(svgMarkup: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = window.setTimeout(() => {
      reject(new Error("生成截图超时，请重试"));
    }, 8000);
    img.onload = () => {
      window.clearTimeout(timer);
      if (typeof img.decode === "function") {
        img
          .decode()
          .catch(() => {})
          .finally(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("浏览器渲染截图失败，请重试"));
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  });
}

function triggerPngDownload(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const clickLink = (href: string, revoke?: () => void) => {
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
        if (revoke) {
          window.setTimeout(revoke, 1000);
        }
      }
    };

    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((blob) => {
        if (!blob) {
          try {
            clickLink(canvas.toDataURL("image/png"));
            resolve();
          } catch {
            reject(new Error("导出 PNG 图片失败"));
          }
          return;
        }
        const objectUrl = URL.createObjectURL(blob);
        clickLink(objectUrl, () => URL.revokeObjectURL(objectUrl));
        resolve();
      }, "image/png");
      return;
    }

    try {
      clickLink(canvas.toDataURL("image/png"));
      resolve();
    } catch {
      reject(new Error("导出 PNG 图片失败"));
    }
  });
}

/**
 * Captures the exact frontend-rendered DOM subtree into a crisp PNG screenshot
 * using native browser SVG <foreignObject> rendering (Tailwind CSS v4 & dark-mode safe).
 */
export async function captureElementToPng(
  element: HTMLElement,
  options: {
    filename: string;
    scale?: number;
    padding?: number;
  }
): Promise<{ filename: string }> {
  if (typeof document === "undefined" || typeof window === "undefined") {
    throw new Error("当前环境不支持截图导出");
  }
  const rect = element.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  if (width <= 0 || rect.height <= 0) {
    throw new Error("待截图区域尚未渲染，请稍后重试");
  }

  const padding = options.padding ?? 14;
  const clone = element.cloneNode(true) as HTMLElement;
  await prepareCloneForCapture(element, clone);

  const height = measurePreparedCloneHeight(clone, width);
  if (height <= 0) {
    throw new Error("待截图内容为空，无法导出");
  }

  const serializer = new XMLSerializer();
  const innerXhtml = serializer.serializeToString(clone);
  const visual = collectRootTokenVarsCss();
  const cssText = collectDocumentCss();
  const svgMarkup = buildScreenshotSvgMarkup({
    width,
    height,
    padding,
    isDark: visual.isDark,
    backgroundColor: visual.backgroundColor,
    fontFamily: visual.fontFamily,
    color: visual.color,
    cssText,
    tokenVarsCss: visual.tokenVarsCss,
    innerXhtml,
  });

  const renderedImg = await loadSvgImage(svgMarkup);
  const totalW = Math.ceil(width + padding * 2);
  const totalH = Math.ceil(height + padding * 2);
  const scale = clampScreenshotScale(
    totalW,
    totalH,
    options.scale ?? Math.max(2, window.devicePixelRatio || 2)
  );

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(totalW * scale);
  canvas.height = Math.round(totalH * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("浏览器 Canvas 上下文不可用");
  }
  ctx.scale(scale, scale);
  ctx.fillStyle = visual.backgroundColor;
  ctx.fillRect(0, 0, totalW, totalH);
  ctx.drawImage(renderedImg, 0, 0, totalW, totalH);

  const filename = sanitizeScreenshotFilename(options.filename);
  await triggerPngDownload(canvas, filename);
  return { filename };
}
