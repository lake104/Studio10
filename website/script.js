/* Studio10 공식 배포 사이트 설정 (https://github.com/lake104/Studio10) */
const SITE_CONFIG = {
  githubOwner: "lake104",
  githubRepo: "Studio10",
  version: "1.0.0",
  installerFileName: "Studio10-Setup-1.0.0.exe",
  installerSizeMb: "495.7 MB",
  portableSizeMb: "457.0 MB",
  installerSha256: "206e2b378361fae6c768eb030a25ce9a92a1726bb39b07c30de33164472f7bf7",
  notionDocsUrl: "https://github.com/lake104/Studio10#readme",
};

const PRESET_META = {
  commerce: { name: "Pure Commerce (Default)", meta: "65 mm · 1920×1080 · AgX" },
  glass: { name: "Glass Floor (Endless Plain)", meta: "70 mm · Crystal IOR 1.52 · AgX" },
  mirror: { name: "Mirror Floor (Endless Plain)", meta: "75 mm · 1:1 Mirror · AgX" },
  brick: { name: "Brick Studio", meta: "65 mm · Loft Brick · AgX" },
  luxury: { name: "Luxury Metal & Glass", meta: "85 mm · Strip Rim · AgX" },
  neon: { name: "Cyber Neon Studio", meta: "65 mm · Cyan/Magenta · AgX" },
};

function applySiteLinks(version = SITE_CONFIG.version, installerName = null, installerUrlOverride = null, portableUrlOverride = null) {
  const repoUrl = `https://github.com/${SITE_CONFIG.githubOwner}/${SITE_CONFIG.githubRepo}`;
  const releasesLatestUrl = `${repoUrl}/releases/latest`;
  const cleanVer = String(version).replace(/^v/i, "");
  const resolvedInstaller = installerName || `Studio10-Setup-${cleanVer}.exe`;
  const installerUrl = installerUrlOverride || releasesLatestUrl;
  const portableUrl = portableUrlOverride || releasesLatestUrl;

  document.querySelectorAll("[data-github-repo]").forEach((el) => { el.href = repoUrl; });
  document.querySelectorAll("[data-github-releases]").forEach((el) => { el.href = `${repoUrl}/releases`; });
  document.querySelectorAll("[data-github-issues]").forEach((el) => { el.href = `${repoUrl}/issues`; });
  document.querySelectorAll("[data-download-installer]").forEach((el) => { el.href = installerUrl; });
  document.querySelectorAll("[data-download-portable]").forEach((el) => { el.href = portableUrl; });
  document.querySelectorAll("[data-notion-docs]").forEach((el) => { el.href = SITE_CONFIG.notionDocsUrl; });

  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText("versionTag", `(v${cleanVer})`);
  setText("navVersion", `v${cleanVer}`);
  setText("ssAppName", resolvedInstaller);
  setText("cardInstallerName", resolvedInstaller);
  setText("psHashCmd", `Get-FileHash ${resolvedInstaller} -Algorithm SHA256`);
  setText("shaValue", SITE_CONFIG.installerSha256);
}

async function syncGitHubMetadata() {
  const baseApi = `https://api.github.com/repos/${SITE_CONFIG.githubOwner}/${SITE_CONFIG.githubRepo}`;
  try {
    const repoRes = await fetch(baseApi);
    if (repoRes.ok) {
      const repoData = await repoRes.json();
      if (typeof repoData.stargazers_count === "number") {
        const starEl = document.getElementById("navStars");
        if (starEl) {
          starEl.textContent = `★ ${repoData.stargazers_count.toLocaleString()}`;
          starEl.classList.remove("hidden");
        }
      }
    }
  } catch {
    // Ignore offline / API rate limit
  }

  try {
    const relRes = await fetch(`${baseApi}/releases/latest`);
    if (!relRes.ok) return;
    const rel = await relRes.json();
    const tag = (rel.tag_name || SITE_CONFIG.version).replace(/^v/i, "");
    const releasePageUrl = rel.html_url || `https://github.com/${SITE_CONFIG.githubOwner}/${SITE_CONFIG.githubRepo}/releases/latest`;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];

    // Prefer a setup/installer EXE; fall back to any EXE in the release, or the release page (never 404).
    const setupAsset =
      assets.find((a) => /(setup|installer).*\.exe$/i.test(a.name)) ||
      assets.find((a) => /\.exe$/i.test(a.name));
    const portableAsset =
      assets.find((a) => /^Studio10\.exe$/i.test(a.name)) ||
      assets.find((a) => /\.exe$/i.test(a.name) && a !== setupAsset) ||
      setupAsset;

    applySiteLinks(
      tag,
      setupAsset?.name || `Studio10-Setup-${tag}.exe`,
      setupAsset?.browser_download_url || releasePageUrl,
      portableAsset?.browser_download_url || releasePageUrl,
    );

    if (setupAsset?.size) {
      const sizeMb = `${(setupAsset.size / (1024 * 1024)).toFixed(1)} MB`;
      const metaEl = document.getElementById("installerMeta");
      if (metaEl) metaEl.textContent = `${setupAsset.name} · Windows 10/11 (x64) · ${sizeMb}`;
      const cardSize = document.getElementById("cardInstallerSize");
      if (cardSize) cardSize.textContent = `${sizeMb} · Windows 10/11 x64`;
    }
    if (portableAsset?.size) {
      const sizeMb = `${(portableAsset.size / (1024 * 1024)).toFixed(1)} MB`;
      const cardPort = document.getElementById("cardPortableSize");
      if (cardPort) cardPort.textContent = `${sizeMb} · Windows 10/11 x64`;
    }
  } catch {
    // Fallback safely points to /releases/latest (never 404)
  }
}

let toastTimer = 0;
function showToast(message) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 2800);
}

async function copySha256() {
  try {
    await navigator.clipboard.writeText(SITE_CONFIG.installerSha256);
    showToast("Studio10-Setup-1.0.0.exe SHA-256 체크섬을 복사했습니다.");
  } catch {
    showToast("클립보드 복사에 실패했습니다. 화면의 SHA-256 값을 직접 복사해 주세요.");
  }
}

function initInteractions() {
  const frame = document.getElementById("screenshotFrame");
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightboxImg");
  const closeBtn = document.getElementById("lightboxClose");

  const openLightbox = (src, alt) => {
    if (lightboxImg && src) {
      lightboxImg.src = src;
      lightboxImg.alt = alt || "Studio10 확대 이미지";
    }
    lightbox?.classList.remove("hidden");
  };
  const closeLightbox = () => lightbox?.classList.add("hidden");

  const bindZoomTrigger = (el, getSrc, getAlt) => {
    if (!el) return;
    el.addEventListener("click", () => openLightbox(getSrc(), getAlt()));
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openLightbox(getSrc(), getAlt());
      }
    });
  };

  bindZoomTrigger(
    frame,
    () => "./assets/studio10-app-preview.png",
    () => "Studio10 실제 실행 화면 원본",
  );
  document.querySelectorAll("[data-lightbox-src]").forEach((card) => {
    bindZoomTrigger(
      card,
      () => card.dataset.lightboxSrc,
      () => card.dataset.lightboxAlt,
    );
  });

  closeBtn?.addEventListener("click", closeLightbox);
  lightbox?.addEventListener("click", (event) => {
    if (event.target === lightbox) closeLightbox();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeLightbox();
  });

  document.getElementById("copyShaBtn")?.addEventListener("click", copySha256);
  document.getElementById("copyShaBtn2")?.addEventListener("click", copySha256);
}

applySiteLinks();
initInteractions();
syncGitHubMetadata();
