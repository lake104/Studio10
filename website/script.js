/* Studio10 공식 배포 사이트 설정 (https://github.com/lake104/Studio10) */
const SITE_CONFIG = {
  githubOwner: "lake104",
  githubRepo: "Studio10",
  version: "1.0.4",
  installerFileName: "Studio10-Setup-1.0.4.exe",
  installerSizeMb: "495.7 MB",
  portableSizeMb: "457.0 MB",
  installerSha256: "9dd27daf8c0f7ecb2d6b191d37ca20b593cb89a4e2a5785eff6ece989191232c",
  notionDocsUrl: "https://github.com/lake104/Studio10#readme",
};

const STUDIO_PRESET_DETAILS = {
  commerce: {
    category: "E-COMMERCE STANDARD",
    title: "Pure Commerce (화이트 인피니티 호리존)",
    hudTitle: "Pure Commerce (Default)",
    badge: "CYCLES 4.2 · 3-POINT SOFTBOX",
    camera: "65 mm · AgX Base",
    desc: "가장 깔끔한 화이트 인피니티 사이클로라마와 3점 소프트박스 조명 세팅입니다. 쇼핑몰 메인 썸네일과 제품 카탈로그에 즉시 사용할 수 있는 정석 스튜디오입니다.",
    floor: "인피니티 호리존 · 매트 페이퍼",
    lights: "Key 650W + Fill 280W + Top Rim 420W (5600K)",
    bestFor: "가전, 화장품, 생활용품, 쇼핑몰 상세페이지 전반",
  },
  pastel: {
    category: "EDITORIAL & LIFESTYLE",
    title: "Soft Pastel Minimal (파스텔 그라데이션)",
    hudTitle: "Soft Pastel Minimal",
    badge: "CYCLES 4.2 · PASTEL GRADIENT",
    camera: "65 mm · AgX Base",
    desc: "부드러운 파스텔 핑크·라벤더 수직 그라데이션 호리존과 은은한 확산광으로 감각적인 브랜드 화보 분위기를 연출합니다.",
    floor: "인피니티 호리존 · 새틴 플라스터",
    lights: "Warm Key 540W + Cool Fill 260W + Rim 320W",
    bestFor: "뷰티·향수, 캐릭터 피규어, 디자인 굿즈, AI 생성 에셋",
  },
  glass: {
    category: "ENDLESS CRYSTAL PLAIN",
    title: "Crystal Glass Plain (끝없는 크리스탈 유리 평지)",
    hudTitle: "Glass Floor (Endless Plain)",
    badge: "CYCLES 4.2 · CRYSTAL IOR 1.52",
    camera: "70 mm · AgX Punchy",
    desc: "벽이 없는 끝없는 5.5cm 두께의 광학 크리스탈 유리 평지입니다. 빛 투과와 프레넬 미세 하이라이트 반사, 하늘 수평선 그라데이션이 어우러집니다.",
    floor: "끝없는 광학 유리 평지 (IOR 1.52 · 투명 굴절)",
    lights: "High Contrast Strip Key + Sky Horizon Gradient",
    bestFor: "스마트폰·워치, 주얼리, 향수병, 하이엔드 오브제",
  },
  mirror: {
    category: "ENDLESS MIRROR PLAIN",
    title: "Endless Mirror Plain (끝없는 거울 평지)",
    hudTitle: "Mirror Floor (Endless Plain)",
    badge: "CYCLES 4.2 · 1:1 PURE MIRROR",
    camera: "75 mm · AgX Punchy",
    desc: "스튜디오 벽 없이 지평선 끝까지 펼쳐진 1:1 완전 반사 거울 평지 위에 피사체가 드라마틱하게 비치는 쇼케이스 스튜디오입니다.",
    floor: "끝없는 순수 거울 평지 (Roughness 0.00)",
    lights: "Dramatic Top/Side Rim + Deep Horizon Sky",
    bestFor: "자동차, 스니커즈, 메카닉, 트로피, 히어로 키 비주얼",
  },
  brick: {
    category: "ARCHITECTURAL LOFT",
    title: "Brick Loft Studio (빈티지 벽돌 스튜디오)",
    hudTitle: "Brick Studio",
    badge: "CYCLES 4.2 · PROCEDURAL BRICK",
    camera: "65 mm · AgX Punchy",
    desc: "입체 범프 질감이 살아있는 적벽돌 배경벽과 다크 콘크리트 바닥으로 인더스트리얼 로프트 감성을 즉시 만들어 줍니다.",
    floor: "프로시저럴 벽돌 벽면 + 폴리싱 콘크리트 바닥",
    lights: "Warm Grazing Key 720W + Ambient Fill 220W",
    bestFor: "가구, 조명 기구, 가죽 제품, 스트릿 패션, 무기·소품",
  },
  darktech: {
    category: "TECH KEYNOTE LOOK",
    title: "Dark Tech Rim (다크 테크 림 라이트)",
    hudTitle: "Dark Tech Rim",
    badge: "CYCLES 4.2 · RIM HIGHLIGHT",
    camera: "75 mm · AgX High Contrast",
    desc: "깊은 차콜 다크 세트에서 제품의 실루엣과 엣지 라인만 날카로운 림 라이트로 살려주는 IT 키노트 스타일 스튜디오입니다.",
    floor: "다크 인피니티 호리존 · 세미 글로시 아크릴",
    lights: "Dual Edge Rim 780W + Soft Top Fill 240W",
    bestFor: "노트북·게이밍 기어, 헤드폰, 카메라, 하드서페이스 모델",
  },
  luxury: {
    category: "HIGH-END COMMERCIAL",
    title: "Luxury Metal & Glass (럭셔리 메탈 & 글래스)",
    hudTitle: "Luxury Metal & Glass",
    badge: "CYCLES 4.2 · STRIP SOFTBOX",
    camera: "85 mm · AgX High Contrast",
    desc: "금속과 유리의 재질감을 극대화하는 길쭉한 스트립 소프트박스 반사와 묵직한 다크 메탈 바닥 세팅입니다.",
    floor: "다크 그라데이션 + 브러시드 메탈 바닥",
    lights: "Vertical Strip Softboxes 820W + Gold Accent Rim",
    bestFor: "시계, 골드바·귀금속, 금속 공구, 프리미엄 패키지",
  },
  sunlight: {
    category: "NATURAL DAYLIGHT",
    title: "Sunlight & Gobo (자연광 & 창문 그림자)",
    hudTitle: "Sunlight & Gobo",
    badge: "CYCLES 4.2 · WARM SUNBEAM",
    camera: "65 mm · AgX Base",
    desc: "오후의 따뜻한 햇살이 코너 벽면을 대각선으로 비추는 자연광 스튜디오로 편안하고 사실적인 생활감을 전달합니다.",
    floor: "웜 플라스터 코너 벽 + 콘크리트 바닥",
    lights: "Warm Sun Spot (3800K) + Sky Bounce Fill",
    bestFor: "인테리어 소품, 원목 가구, 도자기, 식물, 식품 패키지",
  },
  pedestal: {
    category: "EXHIBITION GALLERY",
    title: "Gallery Pedestal (갤러리 단상 스튜디오)",
    hudTitle: "Gallery Pedestal",
    badge: "CYCLES 4.2 · MUSEUM SPOT",
    camera: "70 mm · AgX Base",
    desc: "미술관 전시 단상(Pedestal)과 상단 핀 스포트라이트가 어우러져 조각상이나 아트워크를 돋보이게 합니다.",
    floor: "갤러리 코너 세트 + 원형 전시 단상",
    lights: "Museum Overhead Spot 680W + Soft Room Fill",
    bestFor: "3D 스컬프팅 작품, 피규어, 트로피, 문화재·유물 스캔",
  },
  neon: {
    category: "CYBERPUNK & GAMING",
    title: "Cyber Neon Studio (사이버 네온 스튜디오)",
    hudTitle: "Cyber Neon Studio",
    badge: "CYCLES 4.2 · CYAN & MAGENTA",
    camera: "60 mm · AgX Punchy",
    desc: "시안(Cyan)과 마젠타(Magenta) 듀얼 컬러 네온 조명이 어두운 금속 바닥에 강렬하게 반사되는 사이버펑크 스튜디오입니다.",
    floor: "다크 메탈릭 세트 · 글로시 리플렉션 바닥",
    lights: "Cyan Neon Key (#00F0FF) + Magenta Rim (#FF2AE8)",
    bestFor: "게임 캐릭터·무기, 키보드, SF 메카닉, 유튜브 썸네일",
  },
  cutout: {
    category: "TRANSPARENT ALPHA PNG",
    title: "Transparent Shadow Catcher (투명 배경 누끼)",
    hudTitle: "Transparent Cutout",
    badge: "CYCLES 4.2 · ALPHA + SHADOW",
    camera: "65 mm · RGBA PNG",
    desc: "배경은 100% 투명하게 비우고 바닥의 자연스러운 접지 그림자만 알파 채널로 남겨 상세페이지·배너 합성에 바로 씁니다.",
    floor: "투명 Shadow Catcher 전용 바닥",
    lights: "Balanced 3-Point Studio Neutral (5600K)",
    bestFor: "웹사이트 배너 합성, 쇼핑몰 누끼 이미지, PPT·제안서 자료",
  },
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
  document.querySelectorAll(".ver-inline").forEach((el) => {
    el.textContent = el.tagName === "SMALL" ? `(v${cleanVer})` : `v${cleanVer}`;
  });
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
    const allRelRes = await fetch(`${baseApi}/releases?per_page=20`);
    if (allRelRes.ok) {
      const releases = await allRelRes.json();
      if (Array.isArray(releases) && releases.length > 0) {
        let totalDownloads = 0;
        for (const r of releases) {
          for (const a of (r.assets || [])) {
            totalDownloads += Number(a.download_count || 0);
          }
        }
        const dlBadge = document.getElementById("downloadCountBadge");
        if (dlBadge && totalDownloads > 0) {
          dlBadge.textContent = `🔥 누적 다운로드 ${totalDownloads.toLocaleString()}회`;
          dlBadge.classList.remove("hidden");
        }

        const rel = releases.find((r) => !r.draft && !r.prerelease) || releases[0];
        const tag = (rel.tag_name || SITE_CONFIG.version).replace(/^v/i, "");
        const releasePageUrl = rel.html_url || `https://github.com/${SITE_CONFIG.githubOwner}/${SITE_CONFIG.githubRepo}/releases/latest`;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];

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
      }
    }
  } catch {
    // Fallback safely points to /releases/latest (never 404)
  }
}

let toastTimer = 0;
function showToast(message, durationMs = 3400) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), durationMs);
}

async function copySha256() {
  try {
    await navigator.clipboard.writeText(SITE_CONFIG.installerSha256);
    showToast("SHA-256 체크섬을 클립보드에 복사했습니다.");
  } catch {
    showToast("클립보드 복사에 실패했습니다. 화면의 SHA-256 값을 직접 복사해 주세요.");
  }
}

function initBeforeAfterSlider() {
  const slider = document.getElementById("baSlider");
  const beforeImg = document.getElementById("baBeforeImg");
  const afterImg = document.getElementById("baAfterImg");
  const divider = document.getElementById("baDivider");
  if (!slider || !afterImg || !divider) return;

  const updateSplit = (percent) => {
    const clamped = Math.max(5, Math.min(95, Number(percent) || 50));
    afterImg.style.clipPath = `inset(0 0 0 ${clamped}%)`;
    divider.style.left = `${clamped}%`;
  };
  slider.addEventListener("input", () => updateSplit(slider.value));
  updateSplit(slider.value);

  document.querySelectorAll(".ba-scene-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const src = btn.dataset.baSrc;
      if (!src) return;
      document.querySelectorAll(".ba-scene-btn").forEach((b) => b.classList.toggle("active", b === btn));
      if (beforeImg) beforeImg.src = src;
      afterImg.src = src;
    });
  });
}

function initPresetExplorer() {
  const stage = document.getElementById("explorerStage");
  const tabs = document.querySelectorAll(".exp-tab");
  if (!stage || !tabs.length) return;

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const key = tab.dataset.exp;
      const detail = STUDIO_PRESET_DETAILS[key];
      if (!detail) return;
      tabs.forEach((t) => t.classList.toggle("active", t === tab));
      stage.dataset.preset = key;
      setText("expBadge", detail.badge);
      setText("expTitleHud", detail.hudTitle);
      setText("expCameraHud", detail.camera);
      setText("expCategory", detail.category);
      setText("expTitle", detail.title);
      setText("expDesc", detail.desc);
      setText("expFloor", detail.floor);
      setText("expLights", detail.lights);
      setText("expBestFor", detail.bestFor);
    });
  });
}

function initStickyBarAndDownloadAssist() {
  const stickyBar = document.getElementById("stickyDlBar");
  const hero = document.getElementById("download");
  if (stickyBar && hero) {
    const onScroll = () => {
      const threshold = hero.offsetTop + Math.min(520, hero.offsetHeight * 0.55);
      stickyBar.classList.toggle("visible", window.scrollY > threshold);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  document.querySelectorAll("[data-download-installer], [data-download-portable]").forEach((link) => {
    link.addEventListener("click", () => {
      showToast("다운로드를 시작합니다! 실행 시 파란 보호창이 뜨면 [추가 정보 → 실행]을 눌러주세요.", 5200);
    });
  });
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

  initBeforeAfterSlider();
  initPresetExplorer();
  initStickyBarAndDownloadAssist();
}

applySiteLinks();
initInteractions();
syncGitHubMetadata();
