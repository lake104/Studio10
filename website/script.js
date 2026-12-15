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

function applySiteLinks(version = SITE_CONFIG.version, installerName = null) {
  const repoUrl = `https://github.com/${SITE_CONFIG.githubOwner}/${SITE_CONFIG.githubRepo}`;
  const cleanVer = String(version).replace(/^v/i, "");
  const resolvedInstaller = installerName || `Studio10-Setup-${cleanVer}.exe`;
  const installerUrl = `${repoUrl}/releases/latest/download/${resolvedInstaller}`;
  const portableUrl = `${repoUrl}/releases/latest/download/Studio10.exe`;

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
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const setupAsset = assets.find((a) => /Studio10-Setup-.*\.exe$/i.test(a.name));
    const portableAsset = assets.find((a) => /^Studio10\.exe$/i.test(a.name));

    applySiteLinks(tag, setupAsset?.name || `Studio10-Setup-${tag}.exe`);

    if (setupAsset?.browser_download_url) {
      document.querySelectorAll("[data-download-installer]").forEach((el) => {
        el.href = setupAsset.browser_download_url;
      });
      const sizeMb = `${(setupAsset.size / (1024 * 1024)).toFixed(1)} MB`;
      const metaEl = document.getElementById("installerMeta");
      if (metaEl) metaEl.textContent = `${setupAsset.name} · Windows 10/11 (x64) · ${sizeMb}`;
      const cardSize = document.getElementById("cardInstallerSize");
      if (cardSize) cardSize.textContent = `${sizeMb} · Windows 10/11 x64`;
    }
    if (portableAsset?.browser_download_url) {
      document.querySelectorAll("[data-download-portable]").forEach((el) => {
        el.href = portableAsset.browser_download_url;
      });
      const sizeMb = `${(portableAsset.size / (1024 * 1024)).toFixed(1)} MB`;
      const cardPort = document.getElementById("cardPortableSize");
      if (cardPort) cardPort.textContent = `${sizeMb} · Windows 10/11 x64`;
    }
  } catch {
    // Fallback to static SITE_CONFIG links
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
  const stage = document.getElementById("previewStage");
  const stageName = document.getElementById("stagePresetName");
  const stageMeta = document.getElementById("stagePresetMeta");

  document.querySelectorAll("[data-stage-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.stagePreset;
      const info = PRESET_META[key];
      document.querySelectorAll("[data-stage-preset]").forEach((b) => b.classList.toggle("active", b === btn));
      if (stage) stage.dataset.preset = key;
      if (stageName && info) stageName.textContent = info.name;
      if (stageMeta && info) stageMeta.textContent = info.meta;
    });
  });

  document.getElementById("copyShaBtn")?.addEventListener("click", copySha256);
  document.getElementById("copyShaBtn2")?.addEventListener("click", copySha256);
}

applySiteLinks();
initInteractions();
syncGitHubMetadata();
