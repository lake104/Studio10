import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { RectAreaLightUniformsLib } from "three/addons/lights/RectAreaLightUniformsLib.js";
import { Reflector } from "three/addons/objects/Reflector.js";

const $ = (id) => document.getElementById(id);
const clone = (value) => structuredClone(value);
const bridge = window.chrome?.webview;
const dom = {
  viewport: $("viewport"),
  mount: $("threeMount"),
  presets: $("presetList"),
  customPresets: $("customPresetList"),
  lights: $("lightList"),
  renderProgress: $("renderProgress"),
  progressRing: document.querySelector(".progress-ring"),
  renderImage: $("renderImage"),
  renderVideo: $("renderVideo"),
  compareImage: $("compareImage"),
  comparePreview: $("comparePreview"),
  history: $("historyList"),
  dropOverlay: $("dropOverlay"),
  emptyState: $("emptyState"),
  toast: $("toast"),
};

const aspectSizes = {
  "1:1": [1080, 1080],
  "4:5": [1080, 1350],
  "16:9": [1920, 1080],
  "9:16": [1080, 1920],
};
const presetSwatches = {
  pure_commerce: "commerce",
  soft_pastel_minimal: "pastel",
  dark_tech_rim: "dark",
  warm_daylight: "sun",
  luxury_metal_glass: "luxury",
  gallery_pedestal: "gallery",
  cyber_neon: "cyber",
  transparent_shadow: "transparent",
  glass_floor: "glass",
  mirror_floor: "mirror",
  brick_studio: "brick",
};

let presets = [];
let currentState = null;
let selectedAsset = null;
let loadedModels = [];
let activeModelId = null;
let modelRoot = new THREE.Group();
let modelBounds = null;
let previewLights = [];
let resultUrl = null;
let renderStartedAt = 0;
let renderClock = 0;
let renderProgressState = null;
let lastStreamedFrameUrl = null;
let lastRenderIsAnimation = false;
let animPlaying = false;
let sceneAnimation = { hasAnimation: false, startFrame: 1, endFrame: 1, fps: 24 };
const animationClock = new THREE.Clock();
let activeView = "preview";
let cameraHome = null;
let customPresets = [];
let history = [];
let toastTimer = 0;
let workerReady = false;
let batchState = null;
let lookbookState = null;
let lastSingleRenderSeconds = 18;
const MAX_UNDO_STEPS = 50;
let undoStack = [];
let redoStack = [];
let isRestoringHistoryState = false;
let pendingGizmoSnapshot = null;
let pendingSliderSnapshot = null;

const scene = new THREE.Scene();
scene.background = new THREE.Color("#17191e");
const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 500);
camera.position.set(2.4, 1.65, 3.8);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor("#17191e", 1);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
dom.mount.appendChild(renderer.domElement);
RectAreaLightUniformsLib.init();
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();
let activeEnvTarget = null;
let loadedHdri = null; // { url, fileName, format, rawTexture, envTarget }
const rgbeLoader = new RGBELoader();
const exrLoader = new EXRLoader();

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.target.set(0, 0.5, 0);
controls.minDistance = 0.2;
controls.maxDistance = 40;
controls.addEventListener("change", updateCameraReadout);

const transformControls = new TransformControls(camera, renderer.domElement);
transformControls.setMode("translate");
transformControls.setSpace("world");
transformControls.setSize(0.85);
const transformHelper = transformControls.getHelper();
transformHelper.visible = false;
scene.add(transformHelper);
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
let gizmoMode = "translate";

transformControls.addEventListener("dragging-changed", (event) => {
  controls.enabled = !event.value;
  if (event.value) {
    pendingGizmoSnapshot = captureUndoSnapshot(gizmoMode === "rotate" ? "모델 회전" : "모델 이동");
  } else if (pendingGizmoSnapshot) {
    const active = getActiveModel();
    const prev = pendingGizmoSnapshot.models.find((item) => item.id === active?.id);
    const changed = active && prev && (
      active.position.some((v, idx) => Math.abs(v - prev.position[idx]) > 1e-4) ||
      active.rotationDeg.some((v, idx) => Math.abs(v - prev.rotationDeg[idx]) > 1e-2)
    );
    if (changed) {
      pushUndoSnapshot(pendingGizmoSnapshot);
    }
    pendingGizmoSnapshot = null;
  }
});
transformControls.addEventListener("objectChange", () => {
  const active = getActiveModel();
  if (!active || transformControls.object !== active.group) return;
  active.position = [
    active.group.position.x,
    active.group.position.y - (active.pivotOffsetY || 0),
    active.group.position.z,
  ];
  active.rotationDeg = [
    THREE.MathUtils.radToDeg(active.group.rotation.x),
    THREE.MathUtils.radToDeg(active.group.rotation.y),
    THREE.MathUtils.radToDeg(active.group.rotation.z),
  ];
  recomputeSceneModelMetrics();
});

function setGizmoMode(mode) {
  gizmoMode = mode === "rotate" ? "rotate" : "translate";
  transformControls.setMode(gizmoMode);
  document.querySelectorAll("[data-gizmo]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.gizmo === gizmoMode);
  });
}

function syncTransformGizmo() {
  const active = getActiveModel();
  const shouldShow = activeView === "preview" && Boolean(active?.group);
  if (shouldShow) {
    if (transformControls.object !== active.group) {
      transformControls.attach(active.group);
    }
    transformHelper.visible = true;
  } else {
    transformControls.detach();
    transformHelper.visible = false;
  }
}

function pickModelAtPointer(event) {
  if (!loadedModels.length) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);
  const hits = raycaster.intersectObjects(loadedModels.map((item) => item.group), true);
  if (!hits.length) return null;
  let current = hits[0].object;
  while (current) {
    const found = loadedModels.find((item) => item.group === current);
    if (found) return found;
    current = current.parent;
  }
  return null;
}

renderer.domElement.addEventListener("contextmenu", (event) => event.preventDefault());
renderer.domElement.addEventListener("pointerdown", (event) => {
  if (activeView !== "preview") return;
  if (transformControls.axis !== null) return;
  if (event.button !== 0 && event.button !== 2) return;
  const hit = pickModelAtPointer(event);
  if (!hit) return;
  activeModelId = hit.id;
  setGizmoMode(event.button === 2 ? "rotate" : "translate");
  renderModelList();
  updateTransformControls();
  syncTransformGizmo();
  if (event.button === 2) {
    event.stopImmediatePropagation();
  }
}, true);

const baseHemiLight = new THREE.HemisphereLight("#ffffff", "#303440", 1.05);
scene.add(baseHemiLight);
const keyFill = new THREE.Group();
scene.add(keyFill);
const studioGroup = new THREE.Group();
scene.add(studioGroup);
const lightGroup = new THREE.Group();
scene.add(lightGroup);

const loader = new GLTFLoader();
const resizeObserver = new ResizeObserver(resizeViewport);
resizeObserver.observe(dom.viewport);

function post(type, data = {}) {
  bridge?.postMessage(JSON.stringify({ type, ...data }));
}

function showToast(message, isError = false) {
  dom.toast.textContent = message;
  dom.toast.classList.toggle("error", isError);
  dom.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.add("hidden"), 3600);
}

function setWorkerStatus(message, ready = workerReady) {
  workerReady = ready;
  $("workerStatus").textContent = message;
  $("workerDot").classList.toggle("offline", !ready);
  updateRenderEnabled();
}

function setPresets(items) {
  presets = items;
  $("presetCount").textContent = String(items.length);
  dom.presets.replaceChildren();
  for (const preset of items) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "preset-card";
    card.dataset.presetId = preset.id;
    card.innerHTML = `<span class="preset-swatch ${presetSwatches[preset.id] || "commerce"}"></span>
      <span class="preset-info"><span class="preset-name"></span><span class="preset-description"></span></span>
      <span class="preset-check">✓</span>`;
    card.querySelector(".preset-name").textContent = preset.name;
    card.querySelector(".preset-description").textContent = preset.description;
    card.addEventListener("click", () => selectPreset(preset));
    dom.presets.appendChild(card);
  }
  if (!currentState && items.length) selectPreset(items[0], { skipUndo: true });
  else updatePresetSelection();
}

function selectPreset(preset, options = {}) {
  const { skipUndo = false } = options;
  if (currentState && !skipUndo && !isRestoringHistoryState) {
    pushUndoSnapshot("프리셋 변경");
  }
  currentState = {
    presetId: preset.id,
    name: preset.name,
    input: { autoNormalize: true, targetScaleMeters: 1.0, alignBottomToZero: true, modelRotationDeg: [0, 0, 0] },
    output: { transparentBackground: preset.transparentBackground, width: 1080, height: 1080 },
    renderEngine: { maxTimeBudgetSec: 12, samples: 20, adaptiveThreshold: 0.04, useDenoise: true, denoisePasses: "RGB_ALBEDO_NORMAL", maxBounces: 3, colorManagement: clone(preset.colorManagement) },
    camera: { position: [0, 0, 0], target: [0, 0.5, 0], focalLengthMm: preset.focalLengthMm, dofEnabled: false, fStop: 2.8 },
    studio: clone(preset.studio),
    lights: clone(preset.lights),
    assetUrl: selectedAsset?.url || "",
    fileName: selectedAsset?.fileName || "",
  };
  resultUrl = null;
  $("renderImage").removeAttribute("src");
  $("compareImage").removeAttribute("src");
  updatePresetSelection();
  updateControlsFromState();
  rebuildPreview();
  updateRenderEnabled();
}

function updatePresetSelection() {
  for (const card of dom.presets.querySelectorAll(".preset-card")) {
    card.classList.toggle("active", card.dataset.presetId === currentState?.presetId);
  }
}

function updateRenderEnabled() {
  const busy = Boolean(batchState?.running) || Boolean(renderStartedAt);
  const disabled = loadedModels.length === 0 || !currentState || !bridge || !workerReady || busy;
  $("renderButton").disabled = disabled;
  if ($("draftRenderButton")) $("draftRenderButton").disabled = disabled;
  if ($("openBatchButton")) $("openBatchButton").disabled = disabled;
  if ($("saveSceneButton")) $("saveSceneButton").disabled = loadedModels.length === 0 || !currentState || !bridge;
  updateUndoRedoButtons();
}

function captureUndoSnapshot(label = "작업") {
  if (!currentState) return null;
  updateCameraReadout();
  return {
    label,
    aspectRatio: $("aspectRatio")?.value || "1:1",
    activeModelId,
    state: clone(currentState),
    camera: {
      position: [camera.position.x, camera.position.y, camera.position.z],
      target: [controls.target.x, controls.target.y, controls.target.z],
    },
    models: loadedModels.map((item) => ({
      id: item.id,
      url: item.url,
      fileName: item.fileName,
      position: [...item.position],
      rotationDeg: [...item.rotationDeg],
      animation: clone(item.animation),
    })),
  };
}

function updateUndoRedoButtons() {
  const busy = Boolean(batchState?.running) || Boolean(renderStartedAt);
  if ($("undoButton")) $("undoButton").disabled = busy || undoStack.length === 0;
  if ($("redoButton")) $("redoButton").disabled = busy || redoStack.length === 0;
}

function pushUndoSnapshot(snapshotOrLabel) {
  if (isRestoringHistoryState || !currentState) return;
  const snapshot = typeof snapshotOrLabel === "string"
    ? captureUndoSnapshot(snapshotOrLabel)
    : snapshotOrLabel;
  if (!snapshot) return;
  undoStack.push(snapshot);
  if (undoStack.length > MAX_UNDO_STEPS) {
    undoStack.shift();
  }
  redoStack = [];
  updateUndoRedoButtons();
}

function applyUndoSnapshot(snapshot) {
  if (!snapshot) return;
  isRestoringHistoryState = true;
  try {
    if (snapshot.aspectRatio && aspectSizes[snapshot.aspectRatio]) {
      $("aspectRatio").value = snapshot.aspectRatio;
    }
    currentState = clone(snapshot.state);
    const targetIds = snapshot.models.map((item) => item.id);
    const currentIds = loadedModels.map((item) => item.id);
    const sameModelSet = targetIds.length === currentIds.length &&
      targetIds.every((id) => currentIds.includes(id));

    if (sameModelSet) {
      const byId = new Map(loadedModels.map((item) => [item.id, item]));
      loadedModels = snapshot.models.map((saved) => {
        const entry = byId.get(saved.id);
        entry.position = [...saved.position];
        entry.rotationDeg = [...saved.rotationDeg];
        applyModelTransform(entry);
        return entry;
      });
      activeModelId = snapshot.activeModelId && byId.has(snapshot.activeModelId)
        ? snapshot.activeModelId
        : (loadedModels[0]?.id || null);
    } else {
      const targetIdSet = new Set(targetIds);
      for (let i = loadedModels.length - 1; i >= 0; i--) {
        const item = loadedModels[i];
        if (!targetIdSet.has(item.id)) {
          item.mixer?.stopAllAction();
          modelRoot.remove(item.group);
          disposeObject3D(item.group);
          loadedModels.splice(i, 1);
        }
      }
      const existingById = new Map(loadedModels.map((item) => [item.id, item]));
      const missingModels = [];
      for (const saved of snapshot.models) {
        const existing = existingById.get(saved.id);
        if (existing) {
          existing.position = [...saved.position];
          existing.rotationDeg = [...saved.rotationDeg];
          applyModelTransform(existing);
        } else {
          missingModels.push(saved);
        }
      }
      activeModelId = snapshot.activeModelId || snapshot.models[0]?.id || null;
      let remaining = missingModels.length;
      for (const saved of missingModels) {
        loadModel(saved.url, saved.fileName, {
          id: saved.id,
          position: saved.position,
          rotationDeg: saved.rotationDeg,
          animation: saved.animation,
          skipUndo: true,
          skipFrame: true,
          activate: saved.id === activeModelId,
          onLoaded: () => {
            remaining -= 1;
            if (remaining <= 0) {
              const orderMap = new Map(targetIds.map((id, idx) => [id, idx]));
              loadedModels.sort((a, b) => (orderMap.get(a.id) ?? 999) - (orderMap.get(b.id) ?? 999));
              if (snapshot.activeModelId && loadedModels.some((m) => m.id === snapshot.activeModelId)) {
                activeModelId = snapshot.activeModelId;
              } else {
                activeModelId = loadedModels[0]?.id || null;
              }
              recomputeSceneModelMetrics();
              syncTransformGizmo();
            }
          },
        });
      }
    }

    updateControlsFromState();
    updateCameraFov();
    restoreCamera(snapshot.camera);
    updatePresetSelection();
    recomputeSceneModelMetrics();
    syncAnimationTimeline();
    syncTransformGizmo();
    rebuildPreview();
    updateRenderEnabled();
  } finally {
    isRestoringHistoryState = false;
    updateUndoRedoButtons();
  }
}

function performUndo() {
  if (!undoStack.length || renderStartedAt || batchState?.running) return;
  const currentSnap = captureUndoSnapshot("현재 상태");
  const previous = undoStack.pop();
  if (currentSnap) redoStack.push(currentSnap);
  applyUndoSnapshot(previous);
  showToast(`실행 취소: ${previous.label || "이전 작업"}`);
}

function performRedo() {
  if (!redoStack.length || renderStartedAt || batchState?.running) return;
  const currentSnap = captureUndoSnapshot("현재 상태");
  const next = redoStack.pop();
  if (currentSnap) undoStack.push(currentSnap);
  applyUndoSnapshot(next);
  showToast("다시 실행했습니다.");
}

function getActiveModel() {
  return loadedModels.find((item) => item.id === activeModelId) || loadedModels[0] || null;
}

function updateTransformControls() {
  const active = getActiveModel();
  const hasModel = Boolean(active);
  const pos = active ? active.position : [0, 0, 0];
  const rot = active ? active.rotationDeg : [0, 0, 0];
  for (const id of ["modelPosX", "modelPosY", "modelPosZ", "modelRotX", "modelRotY", "modelRotZ", "resetModelPos", "resetModelRot", "clearModelsButton", "duplicateModelButton", "deleteModelButton"]) {
    const el = $(id);
    if (el) el.disabled = !hasModel;
  }
  $("modelPosX").value = pos[0];
  $("modelPosY").value = pos[1];
  $("modelPosZ").value = pos[2];
  $("modelRotX").value = rot[0];
  $("modelRotY").value = rot[1];
  $("modelRotZ").value = rot[2];
  $("modelPosXValue").value = `${Number(pos[0]).toFixed(2)} m`;
  $("modelPosYValue").value = `${Number(pos[1]).toFixed(2)} m`;
  $("modelPosZValue").value = `${Number(pos[2]).toFixed(2)} m`;
  $("modelRotXValue").value = `${Math.round(rot[0])}°`;
  $("modelRotYValue").value = `${Math.round(rot[1])}°`;
  $("modelRotZValue").value = `${Math.round(rot[2])}°`;
}

function renderModelList() {
  const list = $("modelList");
  $("modelCount").textContent = String(loadedModels.length);
  if (!loadedModels.length) {
    list.innerHTML = `<p class="empty-note">불러온 모델이 없습니다.</p>`;
    return;
  }
  list.replaceChildren();
  loadedModels.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = `model-card${item.id === activeModelId ? " active" : ""}`;
    row.addEventListener("click", () => {
      activeModelId = item.id;
      renderModelList();
      updateTransformControls();
      syncTransformGizmo();
    });
    const label = document.createElement("span");
    label.className = "model-card-name";
    label.textContent = `${index + 1}. ${item.fileName}`;
    label.title = item.fileName;
    const del = document.createElement("button");
    del.className = "model-card-delete";
    del.type = "button";
    del.title = "모델 제거";
    del.textContent = "✕";
    del.addEventListener("click", (event) => {
      event.stopPropagation();
      removeModel(item.id);
    });
    row.append(label, del);
    list.appendChild(row);
  });
}

function updateControlsFromState() {
  if (!currentState) return;
  const { studio, camera: cameraState } = currentState;
  $("backdropType").value = studio.backdropType;
  $("curvature").value = studio.wall.curvatureRadius;
  $("backdropDistance").value = studio.wall.distanceFromCenter;
  $("wallColor").value = studio.wall.colorHex;
  $("wallTopColor").value = studio.wall.gradientTopHex;
  $("gradientEnabled").checked = studio.wall.gradientEnabled;
  $("floorMaterial").value = studio.floor.materialType;
  $("floorRoughness").value = studio.floor.roughness;
  $("floorSpecular").value = studio.floor.specular;
  $("shadowCatcher").checked = studio.floor.shadowCatcherOnly;
  $("hdriEnabled").checked = Boolean(studio.hdri.enabled);
  const hasHdriFile = Boolean(studio.hdri.assetUrl);
  $("hdriEnabled").disabled = !hasHdriFile;
  $("hdriStrength").disabled = !hasHdriFile;
  $("hdriRotation").disabled = !hasHdriFile;
  if ($("clearHdriButton")) $("clearHdriButton").disabled = !hasHdriFile;
  if ($("hdriFileBadge")) {
    $("hdriFileBadge").textContent = hasHdriFile ? (studio.hdri.fileName || "HDRI 로드됨") : "불러온 환경광 없음";
    $("hdriFileBadge").classList.toggle("active", hasHdriFile && Boolean(studio.hdri.enabled));
  }
  $("hdriStrength").value = studio.hdri.strength;
  $("hdriRotation").value = studio.hdri.rotationDeg;
  $("focalLength").value = cameraState.focalLengthMm;
  $("dofEnabled").checked = cameraState.dofEnabled;
  $("fStop").value = cameraState.fStop;
  $("colorLook").value = currentState.renderEngine.colorManagement.look;
  $("exposure").value = currentState.renderEngine.colorManagement.exposure;
  updateRangeLabels();
  renderLightEditors();
  updateCameraFov();
  updateCameraReadout();
}

function updateRangeLabels() {
  $("curvatureValue").value = `${Number($("curvature").value).toFixed(1)} m`;
  $("distanceValue").value = `${Number($("backdropDistance").value).toFixed(1)} m`;
  $("roughnessValue").value = Number($("floorRoughness").value).toFixed(2);
  $("specularValue").value = Number($("floorSpecular").value).toFixed(2);
  $("hdriStrengthValue").value = Number($("hdriStrength").value).toFixed(2);
  $("hdriRotationValue").value = `${$("hdriRotation").value}°`;
  $("focalLengthValue").value = `${$("focalLength").value} mm`;
  $("fStopValue").value = `f/${Number($("fStop").value).toFixed(1)}`;
  $("exposureValue").value = `${Number($("exposure").value).toFixed(2)} EV`;
  $("cameraReadout").textContent = `${$("focalLength").value} mm · ${$("aspectRatio").value}`;
}

function bindStudioControls() {
  $("backdropType").addEventListener("change", () => {
    currentState.studio.backdropType = $("backdropType").value;
    if ($("backdropType").value === "SHADOW_CATCHER") {
      currentState.output.transparentBackground = true;
      $("shadowCatcher").checked = true;
      currentState.studio.floor.shadowCatcherOnly = true;
    } else {
      currentState.output.transparentBackground = false;
    }
    rebuildPreview();
  });
  const bindings = [
    ["curvature", (v) => currentState.studio.wall.curvatureRadius = v],
    ["backdropDistance", (v) => currentState.studio.wall.distanceFromCenter = v],
    ["floorRoughness", (v) => currentState.studio.floor.roughness = v],
    ["floorSpecular", (v) => currentState.studio.floor.specular = v],
    ["hdriStrength", (v) => currentState.studio.hdri.strength = v],
    ["hdriRotation", (v) => currentState.studio.hdri.rotationDeg = v],
    ["exposure", (v) => currentState.renderEngine.colorManagement.exposure = v],
  ];
  for (const [id, setter] of bindings) {
    $(id).addEventListener("input", () => {
      setter(Number($(id).value));
      updateRangeLabels();
      rebuildPreview();
    });
  }
  for (const [id, key] of [["wallColor", "colorHex"], ["wallTopColor", "gradientTopHex"]]) {
    $(id).addEventListener("input", () => {
      currentState.studio.wall[key] = $(id).value.toUpperCase();
      rebuildPreview();
    });
  }
  $("gradientEnabled").addEventListener("change", () => {
    currentState.studio.wall.gradientEnabled = $("gradientEnabled").checked;
    rebuildPreview();
  });
  $("floorMaterial").addEventListener("change", () => {
    currentState.studio.floor.materialType = $("floorMaterial").value;
    rebuildPreview();
  });
  $("shadowCatcher").addEventListener("change", () => {
    currentState.studio.floor.shadowCatcherOnly = $("shadowCatcher").checked;
    currentState.output.transparentBackground = $("shadowCatcher").checked;
  });
  $("hdriEnabled").addEventListener("change", () => {
    const enabled = $("hdriEnabled").checked;
    if (enabled && !currentState.studio.hdri.assetUrl) {
      $("hdriEnabled").checked = false;
      post("openHdri");
      return;
    }
    currentState.studio.hdri.enabled = enabled;
    if (enabled) {
      currentState.lights = [];
      renderLightEditors();
    } else if (currentState.lights.length === 0) {
      const preset = presets.find((item) => item.id === currentState.presetId) || presets[0];
      if (preset) {
        currentState.lights = clone(preset.lights);
        renderLightEditors();
      }
    }
    updateControlsFromState();
    rebuildPreview();
  });
  $("loadHdriButton")?.addEventListener("click", () => post("openHdri"));
  $("clearHdriButton")?.addEventListener("click", clearLoadedHdri);
  $("focalLength").addEventListener("input", () => {
    currentState.camera.focalLengthMm = Number($("focalLength").value);
    updateRangeLabels();
    updateCameraFov();
    if (!modelRoot) placeDefaultCamera();
  });
  $("dofEnabled").addEventListener("change", () => currentState.camera.dofEnabled = $("dofEnabled").checked);
  $("fStop").addEventListener("input", () => {
    currentState.camera.fStop = Number($("fStop").value);
    updateRangeLabels();
  });
  $("colorLook").addEventListener("change", () => {
    currentState.renderEngine.colorManagement.look = $("colorLook").value;
    if ($("colorLook").value === "Filmic") {
      currentState.renderEngine.colorManagement.viewTransform = "Filmic";
    } else {
      currentState.renderEngine.colorManagement.viewTransform = "AgX";
    }
    rebuildPreview();
  });
  $("aspectRatio").addEventListener("change", () => {
    const [width, height] = aspectSizes[$("aspectRatio").value];
    currentState.output.width = width;
    currentState.output.height = height;
    updateCameraFov();
    resizeViewport();
    updateRangeLabels();
  });
  $("addLight").addEventListener("click", addLight);
  $("resetControls").addEventListener("click", () => {
    const preset = presets.find((item) => item.id === currentState?.presetId);
    if (preset) selectPreset(preset);
  });
}

function addLight() {
  if (!currentState || currentState.lights.length >= 6) {
    showToast("조명은 최대 6개까지 추가할 수 있습니다.");
    return;
  }
  const index = currentState.lights.length + 1;
  currentState.lights.push({
    id: `light_custom_${index}`,
    role: "FILL",
    enabled: true,
    shape: "RECTANGLE",
    powerWatts: 180,
    colorMode: "KELVIN",
    kelvin: 5500,
    colorHex: "#FFFFFF",
    sizeX: 1.5,
    sizeY: 1.2,
    azimuthDeg: 35,
    elevationDeg: 35,
    distance: 3,
    spreadDeg: 100,
  });
  renderLightEditors();
  rebuildPreview();
}

function renderLightEditors() {
  dom.lights.replaceChildren();
  $("lightCount").textContent = String(currentState.lights.length);
  $("addLight").disabled = currentState.lights.length >= 6;
  currentState.lights.forEach((light, index) => {
    const card = document.createElement("article");
    card.className = "light-card";
    const swatch = light.colorMode === "RGB" ? light.colorHex : kelvinHex(light.kelvin);
    card.innerHTML = `<div class="light-card-header">
      <input class="light-toggle" type="checkbox" aria-label="조명 켜기">
      <span class="light-swatch"></span><span class="light-title"></span>
      <span class="light-power"></span><button class="light-delete" type="button" title="조명 삭제">×</button></div>
      <div class="light-options">
        <label>형태<select data-field="shape"><option value="RECTANGLE">Rectangle</option><option value="DISK">Disk</option><option value="SPOT">Spot</option></select></label>
        <label>색상 모드<select data-field="colorMode"><option value="KELVIN">Kelvin</option><option value="RGB">RGB</option></select></label>
        <label class="light-color-control">Kelvin<input data-field="kelvin" type="range" min="2200" max="10000" step="100"></label>
        <label class="light-rgb-control">RGB<input data-field="colorHex" type="color"></label>
        <label>Power <output data-output="powerWatts"></output><input data-field="powerWatts" type="range" min="0" max="2000" step="10"></label>
        <label>Azimuth <output data-output="azimuthDeg"></output><input data-field="azimuthDeg" type="range" min="-180" max="180" step="1"></label>
        <label>Elevation <output data-output="elevationDeg"></output><input data-field="elevationDeg" type="range" min="0" max="90" step="1"></label>
        <label>Distance <output data-output="distance"></output><input data-field="distance" type="range" min="1" max="6" step="0.1"></label>
        <label>Size X <output data-output="sizeX"></output><input data-field="sizeX" type="range" min="0.1" max="4" step="0.1"></label>
        <label>Size Y <output data-output="sizeY"></output><input data-field="sizeY" type="range" min="0.1" max="4" step="0.1"></label>
        <label>Beam <output data-output="spreadDeg"></output><input data-field="spreadDeg" type="range" min="15" max="180" step="1"></label>
      </div>`;
    card.querySelector(".light-toggle").checked = light.enabled;
    card.querySelector(".light-swatch").style.background = swatch;
    card.querySelector(".light-swatch").style.color = swatch;
    card.querySelector(".light-title").textContent = `${light.role} · ${light.id.replaceAll("_", " ")}`;
    card.querySelector(".light-power").textContent = `${Math.round(light.powerWatts)} W`;
    card.querySelector('[data-field="shape"]').value = light.shape;
    card.querySelector('[data-field="colorMode"]').value = light.colorMode;
    card.querySelector('[data-field="kelvin"]').value = light.kelvin;
    card.querySelector('[data-field="colorHex"]').value = light.colorHex;
    for (const field of ["powerWatts", "azimuthDeg", "elevationDeg", "distance", "sizeX", "sizeY", "spreadDeg"]) {
      const input = card.querySelector(`[data-field="${field}"]`);
      input.value = light[field];
      card.querySelector(`[data-output="${field}"]`).textContent = field === "powerWatts"
        ? `${light[field]} W`
        : `${Number(light[field]).toFixed(field === "distance" || field.startsWith("size") ? 1 : 0)}${field === "distance" ? " m" : field.endsWith("Deg") ? "°" : ""}`;
    }
    card.querySelector(".light-rgb-control").classList.toggle("hidden", light.colorMode !== "RGB");
    card.querySelector(".light-color-control").classList.toggle("hidden", light.colorMode !== "KELVIN");
    card.querySelector(".light-toggle").addEventListener("change", (event) => {
      light.enabled = event.currentTarget.checked;
      rebuildPreview();
    });
    card.querySelector(".light-delete").addEventListener("click", () => {
      currentState.lights.splice(index, 1);
      renderLightEditors();
      rebuildPreview();
    });
    card.querySelector('[data-field="colorMode"]').addEventListener("change", (event) => {
      light.colorMode = event.currentTarget.value;
      renderLightEditors();
      rebuildPreview();
    });
    for (const input of card.querySelectorAll("[data-field]")) {
      const field = input.dataset.field;
      if (field === "colorMode") continue;
      input.addEventListener(input.type === "range" ? "input" : "change", (event) => {
        light[field] = input.type === "range" ? Number(event.currentTarget.value) : event.currentTarget.value;
        const output = card.querySelector(`[data-output="${field}"]`);
        if (output) output.textContent = field === "powerWatts" ? `${light[field]} W` : `${Number(light[field]).toFixed(1)}${field === "distance" ? " m" : field.endsWith("Deg") ? "°" : ""}`;
        if (field === "powerWatts") card.querySelector(".light-power").textContent = `${Math.round(light.powerWatts)} W`;
        if (field === "kelvin" || field === "colorHex") {
          const color = light.colorMode === "RGB" ? light.colorHex : kelvinHex(light.kelvin);
          card.querySelector(".light-swatch").style.background = color;
        }
        rebuildPreview();
      });
    }
    dom.lights.appendChild(card);
  });
}

function kelvinRgb(kelvin) {
  const temp = Math.max(1000, Math.min(40000, kelvin)) / 100;
  const red = temp <= 66 ? 255 : 329.6987 * Math.pow(temp - 60, -0.1332);
  const green = temp <= 66 ? 99.4708 * Math.log(temp) - 161.1196 : 288.1222 * Math.pow(temp - 60, -0.0755);
  const blue = temp >= 66 ? 255 : temp <= 19 ? 0 : 138.5177 * Math.log(temp - 10) - 305.0448;
  return [red, green, blue].map((value) => Math.round(Math.max(0, Math.min(255, value))));
}

function kelvinHex(kelvin) {
  return `#${kelvinRgb(kelvin).map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function disposeGroup(group) {
  while (group.children.length) {
    const child = group.children.pop();
    if (typeof child.getRenderTarget === "function") {
      child.getRenderTarget()?.dispose?.();
    }
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        material.map?.dispose?.();
        material.dispose();
      }
    }
  }
}

function createWoodCanvasTexture(baseHex) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  const base = new THREE.Color(baseHex || "#7E5B3E");
  for (let y = 0; y < 256; y++) {
    const grain = 0.78 + 0.24 * Math.sin(y * 0.22 + Math.sin(y * 0.05) * 2.5);
    const c = base.clone().multiplyScalar(grain);
    ctx.fillStyle = `#${c.getHexString()}`;
    ctx.fillRect(0, y, 256, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function updateStudioEnvironment(studio, lights) {
  const envScene = new THREE.Scene();
  const wallCol = new THREE.Color(studio.wall.colorHex);
  const topCol = studio.wall.gradientEnabled ? new THREE.Color(studio.wall.gradientTopHex) : wallCol.clone();
  const floorCol = new THREE.Color(studio.floor.colorHex);
  const domeGeo = new THREE.SphereGeometry(20, 24, 16);
  const posAttr = domeGeo.attributes.position;
  const colors = [];
  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i) / 20;
    const col = y < 0
      ? floorCol.clone().lerp(wallCol, 1 + y)
      : wallCol.clone().lerp(topCol, y);
    col.multiplyScalar(studio.hdri.enabled ? Math.max(0.35, Number(studio.hdri.strength)) : 0.55);
    colors.push(col.r, col.g, col.b);
  }
  domeGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const dome = new THREE.Mesh(
    domeGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }),
  );
  envScene.add(dome);

  for (const l of lights) {
    if (!l.enabled) continue;
    const az = THREE.MathUtils.degToRad(Number(l.azimuthDeg));
    const el = THREE.MathUtils.degToRad(Number(l.elevationDeg));
    const dist = Math.max(2, Number(l.distance)) * 3;
    const pCol = l.colorMode === "KELVIN"
      ? new THREE.Color(...kelvinRgb(l.kelvin).map((v) => v / 255))
      : new THREE.Color(l.colorHex);
    const intensity = Math.min(8, Math.max(0.4, Number(l.powerWatts) / 220));
    pCol.multiplyScalar(intensity);
    const emitter = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.max(1, Number(l.sizeX)) * 3, Math.max(1, Number(l.sizeY)) * 3),
      new THREE.MeshBasicMaterial({ color: pCol, side: THREE.DoubleSide }),
    );
    emitter.position.set(
      dist * Math.cos(el) * Math.sin(az),
      dist * Math.sin(el),
      dist * Math.cos(el) * Math.cos(az),
    );
    emitter.lookAt(0, 0, 0);
    envScene.add(emitter);
  }

  const nextTarget = pmremGenerator.fromScene(envScene, 0.035);
  if (activeEnvTarget) activeEnvTarget.dispose();
  activeEnvTarget = nextTarget;
  scene.environment = nextTarget.texture;
  disposeGroup(envScene);
}

function createBrickCanvasTexture(baseHex) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#3a322d";
  ctx.fillRect(0, 0, 256, 256);
  const base = new THREE.Color(baseHex || "#8C4A38");
  const rows = 8;
  const cols = 4;
  const rowH = 256 / rows;
  const colW = 256 / cols;
  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (colW / 2);
    for (let c = -1; c <= cols; c++) {
      const shade = 0.82 + (((r * 7 + c * 13) & 7) / 7) * 0.28;
      const color = base.clone().multiplyScalar(shade);
      ctx.fillStyle = `#${color.getHexString()}`;
      ctx.fillRect(c * colW + offset + 3, r * rowH + 3, colW - 6, rowH - 6);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function isHdriActive(studio) {
  return Boolean(studio?.hdri?.enabled && studio?.hdri?.assetUrl);
}

function clearLoadedHdri() {
  if (!currentState) return;
  if (loadedHdri) {
    loadedHdri.rawTexture?.dispose?.();
    loadedHdri.envTarget?.dispose?.();
    loadedHdri = null;
  }
  currentState.studio.hdri = { enabled: false, assetId: "", assetUrl: "", fileName: "", strength: 0.4, rotationDeg: 0 };
  if (currentState.lights.length === 0) {
    const preset = presets.find((item) => item.id === currentState.presetId) || presets[0];
    if (preset) currentState.lights = clone(preset.lights);
  }
  updateControlsFromState();
  rebuildPreview();
  showToast("HDRI 환경광을 해제하고 스튜디오 조명을 복원했습니다.");
}

function loadHdriEnvironment(hdriUrl, fileName, format) {
  if (!currentState || !hdriUrl) return;
  const isExr = String(format || "").toUpperCase() === "EXR" || hdriUrl.toLowerCase().endsWith(".exr");
  const activeLoader = isExr ? exrLoader : rgbeLoader;
  showToast(`HDRI 환경광 불러오는 중: ${fileName}`);
  activeLoader.load(hdriUrl, (texture) => {
    texture.mapping = THREE.EquirectangularReflectionMapping;
    const envTarget = pmremGenerator.fromEquirectangular(texture);
    if (loadedHdri) {
      loadedHdri.rawTexture?.dispose?.();
      loadedHdri.envTarget?.dispose?.();
    }
    loadedHdri = { url: hdriUrl, fileName, format, rawTexture: texture, envTarget };
    currentState.studio.hdri = {
      enabled: true,
      assetId: "",
      assetUrl: hdriUrl,
      fileName,
      strength: 1.0,
      rotationDeg: 0,
    };
    // Remove all other lights so only the HDRI environment lights and backgrounds the scene.
    currentState.lights = [];
    updateControlsFromState();
    rebuildPreview();
    showToast(`HDRI 환경광 적용 완료: ${fileName} (기존 조명 제거됨)`);
  }, undefined, (error) => {
    showToast(`HDRI 환경광 로드 실패: ${error?.message || "지원되지 않는 파일 형식"}`, true);
  });
}

function rebuildPreview() {
  if (!currentState) return;
  disposeGroup(studioGroup);
  disposeGroup(lightGroup);
  const { studio } = currentState;
  const hdriActive = isHdriActive(studio);
  const cm = currentState.renderEngine?.colorManagement || {};
  renderer.toneMapping = cm.viewTransform === "Filmic" ? THREE.ACESFilmicToneMapping : THREE.AgXToneMapping;
  renderer.toneMappingExposure = Math.pow(2, Number(cm.exposure || 0));

  if (hdriActive && loadedHdri && loadedHdri.url === studio.hdri.assetUrl) {
    const rotRad = THREE.MathUtils.degToRad(Number(studio.hdri.rotationDeg || 0));
    const strength = Number(studio.hdri.strength ?? 1.0);
    scene.environment = loadedHdri.envTarget.texture;
    scene.background = loadedHdri.rawTexture;
    if (scene.environmentRotation) scene.environmentRotation.set(0, rotRad, 0);
    if (scene.backgroundRotation) scene.backgroundRotation.set(0, rotRad, 0);
    scene.environmentIntensity = strength;
    scene.backgroundIntensity = strength;
    baseHemiLight.intensity = 0;
  } else {
    scene.background = new THREE.Color("#17191e");
    scene.environmentIntensity = 1.0;
    scene.backgroundIntensity = 1.0;
    baseHemiLight.intensity = 1.05;
    updateStudioEnvironment(studio, currentState.lights);
  }

  const distance = Number(studio.wall.distanceFromCenter);
  const wallColor = new THREE.Color(studio.wall.colorHex);
  const floorColor = new THREE.Color(studio.floor.colorHex);
  const floorType = studio.floor.materialType;
  const isShadowCatcher = Boolean(studio.floor.shadowCatcherOnly) ||
    studio.backdropType === "SHADOW_CATCHER" ||
    (hdriActive && !["GLASS", "MIRROR"].includes(floorType));

  if (floorType === "MIRROR" && !isShadowCatcher) {
    const mirrorSize = ["FLOOR_ONLY", "FLAT"].includes(studio.backdropType) ? 400 : 60;
    const mirror = new Reflector(new THREE.PlaneGeometry(mirrorSize, mirrorSize), {
      clipBias: 0.002,
      textureWidth: 1024,
      textureHeight: 1024,
      color: new THREE.Color("#f0f4fa"),
    });
    mirror.rotation.x = -Math.PI / 2;
    mirror.position.y = -0.001;
    studioGroup.add(mirror);
  } else if (floorType === "GLASS" && !isShadowCatcher) {
    const glassSize = ["FLOOR_ONLY", "FLAT"].includes(studio.backdropType) ? 400 : 200;
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color("#ffffff"),
      roughness: 0.0,
      metalness: 0.0,
      transmission: 0.98,
      ior: 1.52,
      thickness: 0.3,
      attenuationColor: new THREE.Color("#b4f4ee"),
      attenuationDistance: 2.4,
      clearcoat: 1.0,
      clearcoatRoughness: 0.0,
      reflectivity: 1.0,
      envMapIntensity: 2.2,
      transparent: true,
      side: THREE.DoubleSide,
    });
    const glassPlane = new THREE.Mesh(new THREE.PlaneGeometry(glassSize, glassSize), glassMat);
    glassPlane.rotation.x = -Math.PI / 2;
    glassPlane.position.y = -0.001;
    glassPlane.receiveShadow = true;
    studioGroup.add(glassPlane);

    const basePlane = new THREE.Mesh(
      new THREE.PlaneGeometry(glassSize, glassSize),
      new THREE.MeshStandardMaterial({ color: "#3d536e", roughness: 0.35, metalness: 0.05, side: THREE.DoubleSide }),
    );
    basePlane.rotation.x = -Math.PI / 2;
    basePlane.position.y = -0.18;
    basePlane.receiveShadow = true;
    studioGroup.add(basePlane);
  } else {
    const floorMaterial = isShadowCatcher
      ? new THREE.ShadowMaterial({ opacity: 0.38 })
      : new THREE.MeshStandardMaterial({
        color: floorType === "WOOD_FLOOR" ? new THREE.Color("#ffffff") : floorColor,
        map: floorType === "WOOD_FLOOR" ? createWoodCanvasTexture(studio.floor.colorHex) : null,
        roughness: Number(studio.floor.roughness),
        metalness: floorType === "BRUSHED_METAL" ? 0.85 : 0,
        envMapIntensity: floorType === "GLOSSY_ACRYLIC" ? 1.35 : 0.9,
        side: THREE.DoubleSide,
      });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.001;
    floor.receiveShadow = true;
    studioGroup.add(floor);
  }

  const material = new THREE.MeshStandardMaterial({
    color: studio.backdropType === "BRICK_WALL" ? new THREE.Color("#ffffff") : wallColor,
    map: studio.backdropType === "BRICK_WALL" ? createBrickCanvasTexture(studio.wall.colorHex) : null,
    roughness: Number(studio.wall.roughness),
    side: THREE.DoubleSide,
  });
  const type = studio.backdropType;
  if (hdriActive) {
    // Keep backdrop unobstructed so the HDRI world background is fully visible.
  } else if (["FLOOR_ONLY", "FLAT"].includes(type) && !isShadowCatcher) {
    const skyGeo = new THREE.SphereGeometry(180, 32, 20);
    const posAttr = skyGeo.attributes.position;
    const skyColors = [];
    const horizonCol = wallColor.clone();
    const zenithCol = new THREE.Color(studio.wall.gradientTopHex || "#0E121A");
    for (let i = 0; i < posAttr.count; i++) {
      const t = THREE.MathUtils.clamp(posAttr.getY(i) / 140, 0, 1);
      const col = horizonCol.clone().lerp(zenithCol, Math.pow(t, 0.7));
      skyColors.push(col.r, col.g, col.b);
    }
    skyGeo.setAttribute("color", new THREE.Float32BufferAttribute(skyColors, 3));
    const skyDome = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    studioGroup.add(skyDome);
  } else if (!["FLOOR_ONLY", "FLAT", "SHADOW_CATCHER", "TRANSPARENT_SHADOW"].includes(type)) {
    if (type === "CORNER" || type === "BRICK_WALL") {
      const back = new THREE.Mesh(new THREE.PlaneGeometry(12, 6), material);
      back.position.set(0, 3, -distance);
      back.receiveShadow = true;
      studioGroup.add(back);
      const side = new THREE.Mesh(new THREE.PlaneGeometry(12, 6), material.clone());
      side.rotation.y = -Math.PI / 2;
      side.position.set(distance, 3, 0);
      side.receiveShadow = true;
      studioGroup.add(side);
    } else {
      const radius = Number(studio.wall.curvatureRadius);
      const profile = floorType !== "MATTE_PAPER"
        ? [[-(distance - radius), 0]]
        : [[distance * 2, 0], [-(distance - radius), 0]];
      for (let step = 1; step <= 28; step++) {
        const angle = Math.PI * 0.5 * step / 28;
        profile.push([-(distance - radius + radius * Math.sin(angle)), radius - radius * Math.cos(angle)]);
      }
      profile.push([-distance, Math.max(6, distance * 2)]);
      const positions = [];
      const colors = [];
      const indices = [];
      const topColor = new THREE.Color(studio.wall.gradientTopHex);
      const gradientEnabled = Boolean(studio.wall.gradientEnabled);
      for (const x of [-10, 10]) {
        for (const [z, y] of profile) {
          positions.push(x, y, z);
          const factor = gradientEnabled ? THREE.MathUtils.clamp(y / 3, 0, 1) : 0;
          const color = wallColor.clone().lerp(topColor, factor);
          colors.push(color.r, color.g, color.b);
        }
      }
      const count = profile.length;
      for (let i = 0; i < count - 1; i++) {
        indices.push(i, count + i, count + i + 1, i, count + i + 1, i + 1);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      const gradientMaterial = material.clone();
      gradientMaterial.color.set("#ffffff");
      gradientMaterial.vertexColors = true;
      const cycMesh = new THREE.Mesh(geometry, gradientMaterial);
      cycMesh.receiveShadow = true;
      studioGroup.add(cycMesh);
    }
  }
  if (type === "PEDESTAL") {
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.48, 0.48, 0.6, 48),
      new THREE.MeshStandardMaterial({ color: floorColor, roughness: Number(studio.floor.roughness) }),
    );
    plinth.position.y = -0.3;
    plinth.receiveShadow = true;
    studioGroup.add(plinth);
    const arch = new THREE.Mesh(
      new THREE.TorusGeometry(1.65, 0.16, 8, 48, Math.PI),
      new THREE.MeshStandardMaterial({ color: wallColor, roughness: Number(studio.wall.roughness) }),
    );
    arch.position.set(0, 2.4, -distance + 0.05);
    arch.rotation.z = Math.PI;
    studioGroup.add(arch);
  }

  previewLights = [];
  if (!hdriActive) {
    const ambient = new THREE.AmbientLight("#ffffff", studio.hdri.enabled ? Number(studio.hdri.strength) * 0.65 : 0.24);
    lightGroup.add(ambient);
    let shadowCasterAssigned = false;
    for (const lightState of currentState.lights) {
      if (!lightState.enabled) continue;
      const azimuth = THREE.MathUtils.degToRad(Number(lightState.azimuthDeg));
      const elevation = THREE.MathUtils.degToRad(Number(lightState.elevationDeg));
      const distanceFromTarget = Number(lightState.distance);
      const position = new THREE.Vector3(
        distanceFromTarget * Math.cos(elevation) * Math.sin(azimuth),
        distanceFromTarget * Math.sin(elevation),
        distanceFromTarget * Math.cos(elevation) * Math.cos(azimuth),
      );
      const color = lightState.colorMode === "KELVIN"
        ? new THREE.Color(...kelvinRgb(lightState.kelvin).map((v) => v / 255))
        : new THREE.Color(lightState.colorHex);
      let light;
      if (lightState.shape === "SPOT") {
        light = new THREE.SpotLight(
          color,
          Number(lightState.powerWatts) * 0.085,
          0,
          THREE.MathUtils.degToRad(Number(lightState.spreadDeg)),
          0.25,
          1,
        );
        light.position.copy(position);
        light.target.position.set(0, 0.5, 0);
        if (!shadowCasterAssigned) {
          light.castShadow = true;
          light.shadow.mapSize.set(1024, 1024);
          light.shadow.bias = -0.0004;
          light.shadow.radius = 3;
          shadowCasterAssigned = true;
        }
        lightGroup.add(light.target);
      } else {
        light = new THREE.RectAreaLight(
          color,
          Number(lightState.powerWatts) * 0.11,
          Number(lightState.sizeX),
          lightState.shape === "DISK" ? Number(lightState.sizeX) : Number(lightState.sizeY),
        );
        light.position.copy(position);
        light.lookAt(0, 0.5, 0);
        if (!shadowCasterAssigned && (lightState.role === "KEY" || currentState.lights[0] === lightState)) {
          const shadowProxy = new THREE.DirectionalLight(color, Math.min(1.2, Number(lightState.powerWatts) / 650));
          shadowProxy.position.copy(position);
          shadowProxy.target.position.set(0, 0.35, 0);
          shadowProxy.castShadow = true;
          shadowProxy.shadow.mapSize.set(1024, 1024);
          shadowProxy.shadow.camera.near = 0.2;
          shadowProxy.shadow.camera.far = 16;
          shadowProxy.shadow.camera.left = -3.2;
          shadowProxy.shadow.camera.right = 3.2;
          shadowProxy.shadow.camera.top = 3.2;
          shadowProxy.shadow.camera.bottom = -3.2;
          shadowProxy.shadow.bias = -0.0005;
          shadowProxy.shadow.radius = 5;
          lightGroup.add(shadowProxy, shadowProxy.target);
          shadowCasterAssigned = true;
        }
      }
      lightGroup.add(light);
      previewLights.push(light);
    }
  }
  updatePreviewBackground();
}

function updatePreviewBackground() {
  const transparent = Boolean(currentState?.output?.transparentBackground);
  renderer.setClearColor(transparent ? "#17191e" : "#17191e", transparent ? 0 : 1);
}

function syncCameraProjectionAndFrame() {
  const rect = dom.viewport.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  const viewportAspect = rect.width / rect.height;
  const ratioKey = $("aspectRatio")?.value || "1:1";
  const [renderW, renderH] = aspectSizes[ratioKey] || [1080, 1080];
  const renderAspect = renderW / renderH;
  const focal = Math.max(12, Number($("focalLength")?.value || currentState?.camera?.focalLengthMm || 65));

  const halfTanX = 18 / focal;
  const halfTanY = halfTanX / renderAspect;
  const frameFill = activeView === "compare" ? 1.0 : 0.88;
  const requiredHalfTanY = Math.max(halfTanY, halfTanX / viewportAspect);
  const viewHalfTanY = requiredHalfTanY / frameFill;
  const viewHalfTanX = viewHalfTanY * viewportAspect;

  camera.aspect = viewportAspect;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(viewHalfTanY));
  camera.updateProjectionMatrix();

  const overlay = $("cameraFrameOverlay");
  const box = $("cameraFrameBox");
  const label = $("cameraFrameLabel");
  if (overlay && box) {
    overlay.classList.toggle("hidden", activeView !== "preview");
    let frameWidth = rect.width * (halfTanX / viewHalfTanX);
    let frameHeight = rect.height * (halfTanY / viewHalfTanY);
    const maxW = Math.max(24, rect.width - 12);
    const maxH = Math.max(24, rect.height - 12);
    const clampScale = Math.min(1, maxW / frameWidth, maxH / frameHeight);
    frameWidth *= clampScale;
    frameHeight *= clampScale;
    box.style.width = `${frameWidth.toFixed(1)}px`;
    box.style.height = `${frameHeight.toFixed(1)}px`;
    if (label) {
      label.textContent = `CAMERA ${ratioKey}`;
    }
  }
}

function updateCameraFov() {
  syncCameraProjectionAndFrame();
}

function frameModel() {
  if (!modelBounds) return placeDefaultCamera();
  const sphere = modelBounds.getBoundingSphere(new THREE.Sphere());
  const focal = Number(currentState.camera.focalLengthMm || 65);
  const [width, height] = aspectSizes[$("aspectRatio").value] || [1080, 1080];
  const sensorHeight = 36 * height / width;
  const fovMin = Math.min(2 * Math.atan(36 / (2 * focal)), 2 * Math.atan(sensorHeight / (2 * focal)));
  const distance = Math.max(sphere.radius, 0.05) / Math.sin(fovMin / 2) * 1.25;
  const target = new THREE.Vector3(0, sphere.center.y, 0);
  const azimuth = THREE.MathUtils.degToRad(35);
  const elevation = THREE.MathUtils.degToRad(18);
  camera.position.set(
    target.x + distance * Math.cos(elevation) * Math.sin(azimuth),
    target.y + distance * Math.sin(elevation),
    target.z + distance * Math.cos(elevation) * Math.cos(azimuth),
  );
  controls.target.copy(target);
  controls.update();
  cameraHome = { position: camera.position.clone(), target: controls.target.clone() };
  updateCameraFov();
  updateCameraReadout();
}

function placeDefaultCamera() {
  const distance = 4;
  camera.position.set(distance * 0.52, 1.8, distance);
  controls.target.set(0, 0.5, 0);
  controls.update();
  cameraHome = { position: camera.position.clone(), target: controls.target.clone() };
}

function updateCameraReadout() {
  if (!currentState) return;
  currentState.camera.position = [camera.position.x, camera.position.y, camera.position.z];
  currentState.camera.target = [controls.target.x, controls.target.y, controls.target.z];
  currentState.camera.rotation = camera.quaternion.toArray();
  currentState.camera.focalLengthMm = Number($("focalLength").value || 65);
  $("cameraReadout").textContent = `${Math.round(currentState.camera.focalLengthMm)} mm · ${$("aspectRatio").value}`;
}

function resizeViewport() {
  const rect = dom.viewport.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  renderer.setSize(rect.width, rect.height, false);
  syncCameraProjectionAndFrame();
}

function disposeObject3D(root) {
  root?.traverse((object) => {
    if (object.geometry) object.geometry.dispose();
    if (object.material) {
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    }
  });
}

function recomputeSceneModelMetrics() {
  if (!loadedModels.length) {
    modelBounds = null;
    selectedAsset = null;
    $("emptyState").classList.remove("hidden");
    $("assetLabel").textContent = "NO MODEL LOADED";
    $("triangleReadout").textContent = "— TRIANGLES";
    $("modelDimensions").textContent = "—";
    if (currentState) {
      currentState.assetUrl = "";
      currentState.fileName = "";
      currentState.models = [];
    }
    renderModelList();
    updateTransformControls();
    updateRenderEnabled();
    return;
  }

  modelRoot.updateMatrixWorld(true);
  modelBounds = new THREE.Box3().setFromObject(modelRoot);
  const finalSize = modelBounds.getSize(new THREE.Vector3());
  const totalTriangles = loadedModels.reduce((sum, item) => sum + item.triangles, 0);
  const primary = loadedModels[0];
  selectedAsset = { url: primary.url, fileName: primary.fileName };
  $("emptyState").classList.add("hidden");
  $("assetLabel").textContent = loadedModels.length === 1
    ? primary.fileName.toUpperCase()
    : `${primary.fileName.toUpperCase()} 외 ${loadedModels.length - 1}개`;
  $("triangleReadout").textContent = `${totalTriangles.toLocaleString()} TRIANGLES`;
  $("modelDimensions").textContent = `${finalSize.x.toFixed(2)} × ${finalSize.z.toFixed(2)} × ${finalSize.y.toFixed(2)} m`;
  if (currentState) {
    currentState.assetUrl = primary.url;
    currentState.fileName = primary.fileName;
    currentState.models = loadedModels.map((item) => ({
      id: item.id,
      url: item.url,
      fileName: item.fileName,
      position: [...item.position],
      rotationDeg: [...item.rotationDeg],
    }));
  }
  renderModelList();
  updateTransformControls();
  updateRenderEnabled();
}

function applyModelTransform(item) {
  if (!item?.group) return;
  item.group.position.set(
    item.position[0],
    item.position[1] + (item.pivotOffsetY || 0),
    item.position[2],
  );
  item.group.rotation.set(
    THREE.MathUtils.degToRad(item.rotationDeg[0]),
    THREE.MathUtils.degToRad(item.rotationDeg[1]),
    THREE.MathUtils.degToRad(item.rotationDeg[2]),
    "XYZ",
  );
  recomputeSceneModelMetrics();
  syncTransformGizmo();
}

function syncAnimationTimeline() {
  const animated = loadedModels.filter((item) => item.animation?.hasAnimation);
  if (!animated.length) {
    sceneAnimation = { hasAnimation: false, startFrame: 1, endFrame: 1, fps: 24 };
    animPlaying = false;
    $("animPlayToggle").textContent = "▶ 재생";
    $("miniTimeline").classList.add("hidden");
    requestAnimationFrame(resizeViewport);
    return;
  }
  const startFrame = Math.min(...animated.map((item) => item.animation.startFrame));
  const endFrame = Math.max(...animated.map((item) => item.animation.endFrame));
  const fps = animated[0].animation.fps || 24;
  sceneAnimation = { hasAnimation: true, startFrame, endFrame, fps };
  $("animStartFrame").value = String(startFrame);
  $("animEndFrame").value = String(endFrame);
  $("animFpsBadge").textContent = `${fps} FPS`;
  $("miniTimeline").classList.remove("hidden");
  requestAnimationFrame(resizeViewport);
}

function removeModel(id, options = {}) {
  const { skipUndo = false, announce = true } = options;
  const index = loadedModels.findIndex((item) => item.id === id);
  if (index === -1) return;
  if (!skipUndo) {
    pushUndoSnapshot("모델 삭제");
  }
  const [removed] = loadedModels.splice(index, 1);
  removed.mixer?.stopAllAction();
  modelRoot.remove(removed.group);
  disposeObject3D(removed.group);
  if (activeModelId === id) {
    activeModelId = loadedModels[Math.min(index, loadedModels.length - 1)]?.id || null;
  }
  recomputeSceneModelMetrics();
  syncAnimationTimeline();
  syncTransformGizmo();
  rebuildPreview();
  if (announce) {
    showToast(`'${removed.fileName}' 삭제됨 (Ctrl+Z로 복구)`);
  }
}

function deleteActiveModel() {
  if (renderStartedAt || batchState?.running) return;
  const active = getActiveModel();
  if (!active) return;
  removeModel(active.id);
}

function duplicateActiveModel() {
  if (renderStartedAt || batchState?.running) return;
  const active = getActiveModel();
  if (!active) return;
  pushUndoSnapshot("모델 복제");
  loadModel(active.url, active.fileName, {
    position: [
      Number((active.position[0] + 0.6).toFixed(3)),
      active.position[1],
      Number((active.position[2] + 0.25).toFixed(3)),
    ],
    rotationDeg: [...active.rotationDeg],
    animation: clone(active.animation),
    skipUndo: true,
    skipFrame: true,
  });
  showToast(`'${active.fileName}' 모델을 복제했습니다.`);
}

function clearModels(options = {}) {
  const { skipUndo = false } = options;
  if (!skipUndo && loadedModels.length > 0) {
    pushUndoSnapshot("전체 모델 비우기");
  }
  for (const item of loadedModels) {
    item.mixer?.stopAllAction();
    modelRoot.remove(item.group);
    disposeObject3D(item.group);
  }
  loadedModels = [];
  activeModelId = null;
  recomputeSceneModelMetrics();
  syncAnimationTimeline();
  syncTransformGizmo();
  placeDefaultCamera();
  rebuildPreview();
}

function resetSceneToNew() {
  if (renderStartedAt || batchState?.running) return;
  if (loadedModels.length > 0 || currentState) {
    pushUndoSnapshot("새 씬 초기화");
  }
  clearModels({ skipUndo: true });
  if ($("aspectRatio")) $("aspectRatio").value = "1:1";
  if (presets.length) {
    selectPreset(presets[0], { skipUndo: true });
  }
  placeDefaultCamera();
  switchView("preview");
  showToast("새 씬으로 초기화했습니다. (Ctrl+Z로 복구 가능)");
}

function frameActiveOrAllModels() {
  if (activeView !== "preview") {
    switchView("preview");
  }
  const active = getActiveModel();
  if (!active?.group) {
    frameModel();
    return;
  }
  if (loadedModels.length <= 1) {
    frameModel();
    return;
  }
  active.group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(active.group);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const focal = Number(currentState?.camera?.focalLengthMm || 65);
  const [width, height] = aspectSizes[$("aspectRatio").value] || [1080, 1080];
  const sensorHeight = 36 * height / width;
  const fovMin = Math.min(2 * Math.atan(36 / (2 * focal)), 2 * Math.atan(sensorHeight / (2 * focal)));
  const distance = Math.max(sphere.radius, 0.05) / Math.sin(fovMin / 2) * 1.3;
  const target = sphere.center.clone();
  const azimuth = THREE.MathUtils.degToRad(35);
  const elevation = THREE.MathUtils.degToRad(18);
  camera.position.set(
    target.x + distance * Math.cos(elevation) * Math.sin(azimuth),
    target.y + distance * Math.sin(elevation),
    target.z + distance * Math.cos(elevation) * Math.cos(azimuth),
  );
  controls.target.copy(target);
  controls.update();
  updateCameraFov();
  updateCameraReadout();
}

function cycleActiveModel(reverse = false) {
  if (loadedModels.length < 2) return;
  const currentIdx = Math.max(0, loadedModels.findIndex((item) => item.id === activeModelId));
  const nextIdx = (currentIdx + (reverse ? -1 : 1) + loadedModels.length) % loadedModels.length;
  const next = loadedModels[nextIdx];
  activeModelId = next.id;
  renderModelList();
  updateTransformControls();
  syncTransformGizmo();
  showToast(`선택 모델 (${nextIdx + 1}/${loadedModels.length}): ${next.fileName}`);
}

function resetActiveModelPosition() {
  const active = getActiveModel();
  if (!active) return;
  if (active.position.every((v) => Math.abs(v) < 1e-4)) return;
  pushUndoSnapshot("위치 초기화");
  active.position = [0, 0, 0];
  applyModelTransform(active);
}

function resetActiveModelRotation() {
  const active = getActiveModel();
  if (!active) return;
  if (active.rotationDeg.every((v) => Math.abs(v) < 1e-2)) return;
  pushUndoSnapshot("회전 초기화");
  active.rotationDeg = [0, 0, 0];
  applyModelTransform(active);
}

function loadModel(url, fileName, options = {}) {
  if (!url) return;
  const {
    cameraSnapshot = null,
    position = null,
    rotationDeg = null,
    replaceAll = false,
    id = null,
    animation = null,
    skipUndo = false,
    skipFrame = false,
    activate = true,
    onLoaded = null,
  } = options;
  if (replaceAll) {
    if (!skipUndo && !isRestoringHistoryState && loadedModels.length > 0) {
      pushUndoSnapshot("모델 교체");
    }
    for (const item of loadedModels) {
      item.mixer?.stopAllAction();
      modelRoot.remove(item.group);
      disposeObject3D(item.group);
    }
    loadedModels = [];
    activeModelId = null;
  }
  setWorkerStatus("모델 로드 중");
  loader.load(url, (gltf) => {
    gltf.scene.traverse((child) => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    const inner = new THREE.Group();
    inner.add(gltf.scene);
    inner.updateMatrixWorld(true);
    const localBounds = new THREE.Box3().setFromObject(inner);
    const size = localBounds.getSize(new THREE.Vector3());
    const longest = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(longest) || longest < 1e-8) {
      disposeObject3D(inner);
      showToast("모델의 크기가 0이거나 유효하지 않습니다.", true);
      return;
    }
    if (!skipUndo && !replaceAll && !isRestoringHistoryState) {
      pushUndoSnapshot("모델 불러오기");
    }
    inner.scale.setScalar(1 / longest);
    inner.updateMatrixWorld(true);
    const scaledBounds = new THREE.Box3().setFromObject(inner);
    const center = scaledBounds.getCenter(new THREE.Vector3());
    const halfHeight = (scaledBounds.max.y - scaledBounds.min.y) / 2;
    inner.position.x -= center.x;
    inner.position.y -= center.y;
    inner.position.z -= center.z;

    const outer = new THREE.Group();
    outer.add(inner);
    if (!modelRoot.parent) scene.add(modelRoot);
    modelRoot.add(outer);

    let mixer = null;
    let derivedAnim = animation;
    if (gltf.animations?.length) {
      mixer = new THREE.AnimationMixer(gltf.scene);
      let maxDuration = 0;
      for (const clip of gltf.animations) {
        maxDuration = Math.max(maxDuration, clip.duration || 0);
        mixer.clipAction(clip).play();
      }
      mixer.setTime(0);
      if (!derivedAnim?.hasAnimation && maxDuration > 0) {
        derivedAnim = { hasAnimation: true, startFrame: 1, endFrame: Math.max(2, Math.round(maxDuration * 24)), fps: 24, keyframeCount: gltf.animations.length };
      }
    }

    const defaultPos = position ? position.map(Number) : [loadedModels.length * 1.1, 0, 0];
    const defaultRot = rotationDeg ? rotationDeg.map(Number) : [0, 0, 0];
    const entry = {
      id: id || crypto.randomUUID(),
      url,
      fileName,
      position: defaultPos,
      rotationDeg: defaultRot,
      pivotOffsetY: halfHeight,
      triangles: gltf.scene.traverse ? countTriangles(gltf.scene) : 0,
      group: outer,
      mixer,
      animation: derivedAnim || { hasAnimation: false, startFrame: 1, endFrame: 1, fps: 24, keyframeCount: 0 },
    };
    loadedModels.push(entry);
    if (activate || !activeModelId) {
      activeModelId = entry.id;
    }
    applyModelTransform(entry);
    syncAnimationTimeline();
    if (cameraSnapshot) restoreCamera(cameraSnapshot);
    else if (!skipFrame) frameModel();
    rebuildPreview();
    setWorkerStatus("모델 준비됨");
    if (typeof onLoaded === "function") onLoaded(entry);
  }, undefined, (error) => {
    setWorkerStatus("GLB 로드 실패");
    showToast(`GLB 로드 실패: ${error.message}`, true);
    if (typeof onLoaded === "function") onLoaded(null);
  });
}

function restoreCamera(cameraState) {
  const { position, target } = cameraState || {};
  if (!Array.isArray(position) || position.length !== 3 ||
      !Array.isArray(target) || target.length !== 3 ||
      [...position, ...target].some((value) => !Number.isFinite(Number(value)))) return;
  camera.position.fromArray(position.map(Number));
  controls.target.fromArray(target.map(Number));
  controls.update();
  updateCameraReadout();
}

function countTriangles(root) {
  let triangles = 0;
  root.traverse((object) => {
    if (!object.isMesh) return;
    const position = object.geometry.attributes.position;
    triangles += object.geometry.index
      ? object.geometry.index.count / 3
      : position.count / 3;
  });
  return Math.round(triangles);
}

function switchView(view) {
  activeView = view;
  document.querySelectorAll(".view-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === view));
  $("renderLayer").classList.toggle("hidden", view !== "render");
  $("compareLayer").classList.toggle("hidden", view !== "compare");
  $("lookbookLayer")?.classList.toggle("hidden", view !== "lookbook");
  if (view === "preview") {
    dom.mount.appendChild(renderer.domElement);
  } else if (view === "compare") {
    dom.comparePreview.appendChild(renderer.domElement);
  }
  if (view === "render" && !resultUrl) showToast("먼저 Cycles 렌더를 실행하세요.");
  if (view === "lookbook" && !lookbookState) showToast("⊞ 배치 / 룩북을 실행하면 룩북이 여기에 표시됩니다.");
  syncTransformGizmo();
  resizeViewport();
}

function setCameraPreset(preset) {
  if (!modelBounds) {
    if (preset === "reset" || preset === "threeQuarter") placeDefaultCamera();
    return;
  }
  const target = new THREE.Vector3(0, modelBounds.getCenter(new THREE.Vector3()).y, 0);
  const homeDistance = cameraHome ? camera.position.distanceTo(controls.target) : 4;
  const distance = preset === "reset" ? homeDistance : Math.max(homeDistance, 2.4);
  if (preset === "front") camera.position.set(target.x, target.y, target.z + distance);
  else if (preset === "top") camera.position.set(target.x, target.y + distance, target.z + 0.001);
  else if (preset === "threeQuarter" || preset === "reset") {
    const azimuth = THREE.MathUtils.degToRad(35);
    const elevation = THREE.MathUtils.degToRad(18);
    camera.position.set(
      target.x + distance * Math.cos(elevation) * Math.sin(azimuth),
      target.y + distance * Math.sin(elevation),
      target.z + distance * Math.cos(elevation) * Math.cos(azimuth),
    );
  }
  controls.target.copy(target);
  controls.update();
  document.querySelectorAll("[data-camera]").forEach((button) => button.classList.toggle("selected", button.dataset.camera === preset));
}

function createRequest(options = {}) {
  const { draft = false, overrideCamera = null, overrideState = null } = options;
  const stateSource = overrideState || currentState;
  const [baseWidth, baseHeight] = aspectSizes[$("aspectRatio").value];
  const width = draft ? Math.max(320, Math.round(baseWidth * 0.5)) : baseWidth;
  const height = draft ? Math.max(320, Math.round(baseHeight * 0.5)) : baseHeight;
  const position = [camera.position.x, camera.position.y, camera.position.z];
  const target = [controls.target.x, controls.target.y, controls.target.z];
  const inputs = loadedModels.map((item) => ({
    glbPath: "",
    assetUrl: item.url,
    autoNormalize: true,
    targetScaleMeters: 1,
    alignBottomToZero: true,
    modelPosition: [...item.position],
    modelRotationDeg: [...item.rotationDeg],
  }));
  let animation = null;
  if (!draft && !overrideCamera && !overrideState && sceneAnimation.hasAnimation) {
    const startFrame = Math.max(0, Math.round(Number($("animStartFrame").value) || sceneAnimation.startFrame));
    const endFrame = Math.max(startFrame, Math.round(Number($("animEndFrame").value) || sceneAnimation.endFrame));
    const frameStep = [1, 2, 4].includes(Number($("animFrameStep").value)) ? Number($("animFrameStep").value) : 1;
    const outputFormat = $("animOutputFormat").value === "PNG_SEQUENCE" ? "PNG_SEQUENCE" : "MP4";
    animation = {
      startFrame,
      endFrame,
      frameStep,
      fps: sceneAnimation.fps || 24,
      outputFormat,
    };
  }
  const renderEngine = draft
    ? {
      ...clone(stateSource.renderEngine),
      samples: 6,
      maxTimeBudgetSec: 2.8,
      adaptiveThreshold: 0.05,
    }
    : clone(stateSource.renderEngine);
  const cameraPayload = overrideCamera
    ? clone(overrideCamera)
    : {
      position,
      target,
      rotation: camera.quaternion.toArray(),
      focalLengthMm: Number(stateSource.camera?.focalLengthMm || $("focalLength").value || 65),
      dofEnabled: Boolean(stateSource.camera?.dofEnabled ?? $("dofEnabled").checked),
      fStop: Number(stateSource.camera?.fStop || $("fStop").value || 2.8),
    };
  return {
    jobId: `req_${Date.now()}_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`,
    input: inputs[0] || { glbPath: "", autoNormalize: true, targetScaleMeters: 1, alignBottomToZero: true, modelPosition: [0, 0, 0], modelRotationDeg: [0, 0, 0] },
    inputs,
    animation,
    output: { filePath: "", format: "PNG", colorDepth: 8, transparentBackground: Boolean(stateSource.output?.transparentBackground), width, height },
    renderEngine,
    camera: cameraPayload,
    studio: clone(stateSource.studio),
    lights: clone(stateSource.lights),
  };
}

function formatSeconds(seconds) {
  return `${Math.max(0, Number(seconds) || 0).toFixed(1).padStart(4, "0")}s`;
}

function formatDuration(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  if (value >= 60) {
    const mins = Math.floor(value / 60);
    const secs = Math.round(value % 60);
    return `${mins}분 ${secs}초`;
  }
  return `${value.toFixed(1)}초`;
}

function startRender(isDraft = false) {
  const draft = isDraft === true;
  if (batchState?.running || renderStartedAt) return;
  if (!selectedAsset || !currentState || !bridge || $("renderButton").disabled) return;
  const request = createRequest({ draft });
  currentState.camera = clone(request.camera);
  if (!draft) {
    currentState.output = { ...currentState.output, ...request.output };
  }
  renderStartedAt = performance.now();
  renderProgressState = null;
  lastStreamedFrameUrl = null;
  $("renderButton").disabled = true;
  if ($("draftRenderButton")) $("draftRenderButton").disabled = true;
  if ($("openBatchButton")) $("openBatchButton").disabled = true;
  $("progressStage").textContent = draft
    ? "빠른 Cycles 드래프트 렌더링 중"
    : (request.animation ? "애니메이션 렌더 준비 중" : "렌더 준비 중");
  $("renderProgress").classList.remove("hidden", "streaming");
  updateRenderClock();
  renderClock = window.setInterval(updateRenderClock, 100);
  const presetLabel = draft ? `${currentState.name} (Draft)` : currentState.name;
  post("render", { assetUrl: selectedAsset.url, request, snapshot: clone(currentState), isDraft: draft, presetLabel });
}

function finishRender() {
  if (renderClock) {
    window.clearInterval(renderClock);
    renderClock = 0;
  }
  renderStartedAt = 0;
  renderProgressState = null;
  lastStreamedFrameUrl = null;
  $("renderProgress").classList.add("hidden");
  $("renderProgress").classList.remove("streaming");
  updateRenderEnabled();
}

function updateRenderClock() {
  if (!renderStartedAt) return;
  const localElapsed = (performance.now() - renderStartedAt) / 1000;
  if (renderProgressState) {
    if (renderProgressState.isAnimation && renderProgressState.totalFrames > 0) {
      const completed = Number(renderProgressState.completedFrames || 0);
      const totalFrames = Number(renderProgressState.totalFrames || 1);
      const progress = Math.min(99, Math.max(0, Number(renderProgressState.progressPercent || 0)));
      const roundedPercent = Math.round(progress);
      const remText = typeof renderProgressState.remainingSeconds === "number" && Number.isFinite(renderProgressState.remainingSeconds)
        ? formatDuration(renderProgressState.remainingSeconds)
        : "계산 중";
      const summary = `${completed} / ${totalFrames} 프레임 완료 (${roundedPercent}% · 남은 ${remText})`;
      $("renderTimer").textContent = summary;
      $("progressElapsed").textContent = summary;
      $("progressPercent").textContent = `${roundedPercent}%`;
      dom.progressRing.style.background = `conic-gradient(var(--accent) ${progress}%, #343740 ${progress}%)`;
      if (renderProgressState.stage) {
        $("progressStage").textContent = withBatchLabel(renderProgressState.stage);
      }
      if (renderProgressState.latestFrameUrl && renderProgressState.latestFrameUrl !== lastStreamedFrameUrl) {
        lastStreamedFrameUrl = renderProgressState.latestFrameUrl;
        dom.renderVideo.classList.add("hidden");
        dom.renderVideo.pause();
        dom.renderImage.classList.remove("hidden");
        fitRenderImageToViewport(dom.renderImage);
        dom.renderImage.src = lastStreamedFrameUrl;
        $("renderProgress").classList.add("streaming");
        $("renderLayer").classList.remove("hidden");
        $("compareLayer").classList.add("hidden");
      }
      return;
    }

    const elapsed = Math.max(localElapsed, Number(renderProgressState.elapsedSeconds || 0));
    const total = renderProgressState.estimatedTotalSeconds;
    const hasTotal = typeof total === "number" && Number.isFinite(total) && total > 0;
    const progress = hasTotal
      ? Math.min(99, Math.max(0, (elapsed / total) * 100))
      : Math.min(99, Math.max(0, Number(renderProgressState.progressPercent || 0)));
    const roundedPercent = Math.round(progress);
    const timeText = hasTotal ? `${formatSeconds(elapsed)} / ${formatSeconds(total)}` : formatSeconds(elapsed);
    $("renderTimer").textContent = `${timeText} · ${roundedPercent}%`;
    $("progressElapsed").textContent = timeText;
    $("progressPercent").textContent = `${roundedPercent}%`;
    dom.progressRing.style.background = `conic-gradient(var(--accent) ${progress}%, #343740 ${progress}%)`;
    if (renderProgressState.stage) {
      $("progressStage").textContent = withBatchLabel(renderProgressState.stage);
    }
    return;
  }

  const shown = formatSeconds(localElapsed);
  $("renderTimer").textContent = `${shown} · 0%`;
  $("progressElapsed").textContent = shown;
  $("progressPercent").textContent = "0%";
  dom.progressRing.style.background = "conic-gradient(var(--accent) 0%, #343740 0%)";
}

function withBatchLabel(stage) {
  return batchState?.running && batchState.label ? `${batchState.label} · ${stage}` : stage;
}

function fitRenderImageToViewport(imgElement) {
  if (!imgElement) return;
  imgElement.style.maxWidth = "100%";
  imgElement.style.maxHeight = "100%";
  imgElement.style.width = "100%";
  imgElement.style.height = "100%";
  imgElement.style.objectFit = "contain";
  imgElement.style.display = "block";
}

function completeRender(message) {
  finishRender();
  lastRenderIsAnimation = false;
  resultUrl = message.imageUrl;
  dom.renderVideo.pause();
  dom.renderVideo.classList.add("hidden");
  dom.renderVideo.removeAttribute("src");
  dom.renderImage.classList.remove("hidden");
  dom.renderImage.crossOrigin = "anonymous";
  dom.compareImage.crossOrigin = "anonymous";
  fitRenderImageToViewport(dom.renderImage);
  dom.renderImage.src = resultUrl;
  dom.compareImage.src = resultUrl;
  const actualElapsed = Number(message.elapsedSeconds);
  if (Number.isFinite(actualElapsed) && actualElapsed > 0 && !String(message.presetName || "").includes("(Draft)")) {
    lastSingleRenderSeconds = actualElapsed;
  }
  $("renderTimer").textContent = `${formatSeconds(actualElapsed)} · 100%`;
  $("progressPercent").textContent = "100%";
  $("progressElapsed").textContent = formatSeconds(actualElapsed);
  const analysis = message.analysis;
  $("triangleReadout").textContent = `${Number(analysis.triangleCount).toLocaleString()} TRIANGLES`;
  if (analysis.warnings?.length) showToast(analysis.warnings.join(" · "));
  setWorkerStatus(message.cacheHit ? "워커 준비됨 · 모델 캐시" : "워커 준비됨");
  addHistory(message.imageUrl, message.snapshot || currentState, message.presetName || currentState.name);
  switchView("render");
}

function completeAnimation(message) {
  finishRender();
  lastRenderIsAnimation = true;
  resultUrl = message.imageUrl;
  dom.compareImage.crossOrigin = "anonymous";
  dom.compareImage.src = resultUrl;
  if (message.outputFormat === "MP4" && message.videoUrl) {
    dom.renderImage.classList.add("hidden");
    dom.renderVideo.classList.remove("hidden");
    dom.renderVideo.src = message.videoUrl;
    dom.renderVideo.play().catch(() => {});
  } else {
    dom.renderVideo.pause();
    dom.renderVideo.classList.add("hidden");
    dom.renderVideo.removeAttribute("src");
    dom.renderImage.classList.remove("hidden");
    fitRenderImageToViewport(dom.renderImage);
    dom.renderImage.src = resultUrl;
  }
  const actualElapsed = Number(message.elapsedSeconds);
  $("renderTimer").textContent = `${message.frameCount} / ${message.frameCount} 프레임 완료 (100% · ${formatDuration(actualElapsed)})`;
  const analysis = message.analysis;
  if (analysis) {
    $("triangleReadout").textContent = `${Number(analysis.triangleCount).toLocaleString()} TRIANGLES`;
  }
  setWorkerStatus("워커 준비됨");
  addHistory(message.imageUrl, message.snapshot || currentState, `${message.presetName || currentState.name} (${message.outputFormat})`);
  switchView("render");
  showToast(
    message.outputFormat === "MP4"
      ? `MP4 애니메이션(${message.frameCount}프레임) 렌더링 완료 — '내보내기'로 저장하세요.`
      : `PNG 시퀀스(${message.frameCount}프레임) 렌더링 완료 — '내보내기'로 폴더에 저장하세요.`,
  );
}


function addHistory(url, snapshot, name) {
  const entry = { id: crypto.randomUUID(), url, snapshot: clone(snapshot), name, createdAt: new Date().toISOString() };
  history.unshift(entry);
  $("historyCount").textContent = String(history.length);
  if (history.length === 1) dom.history.replaceChildren();
  const button = document.createElement("button");
  button.className = "history-item";
  button.type = "button";
  button.title = `${name} · ${new Date(entry.createdAt).toLocaleTimeString()}`;
  const image = document.createElement("img");
  image.src = url;
  image.alt = name;
  const caption = document.createElement("span");
  caption.textContent = name;
  button.append(image, caption);
  button.addEventListener("click", () => restoreHistory(entry));
  dom.history.prepend(button);
}

function restoreHistory(entry) {
  currentState = clone(entry.snapshot);
  const cameraSnapshot = clone(currentState.camera);
  const modelsSnapshot = Array.isArray(currentState.models) && currentState.models.length
    ? currentState.models
    : (currentState.assetUrl ? [{ url: currentState.assetUrl, fileName: currentState.fileName, position: [0, 0, 0], rotationDeg: [0, 0, 0] }] : []);
  if (modelsSnapshot.length) {
    modelsSnapshot.forEach((model, idx) => {
      loadModel(model.url, model.fileName, {
        cameraSnapshot,
        position: model.position,
        rotationDeg: model.rotationDeg,
        replaceAll: idx === 0,
        id: model.id,
      });
    });
  }
  updateControlsFromState();
  if (modelsSnapshot.length) restoreCamera(cameraSnapshot);
  updatePresetSelection();
  resultUrl = entry.url;
  dom.renderImage.src = resultUrl;
  dom.compareImage.src = resultUrl;
  switchView("render");
  showToast(`${entry.name} 스냅샷을 복원했습니다.`);
}

async function exportImage(copyToClipboard = false) {
  if (!copyToClipboard && lastRenderIsAnimation && bridge) {
    post("saveAnimation");
    return;
  }
  if (!resultUrl || !bridge) {
    showToast("내보낼 렌더 결과가 없습니다.");
    return;
  }
  try {
    const response = await fetch(resultUrl);
    if (!response.ok) throw new Error(`이미지를 읽지 못했습니다 (${response.status}).`);
    const sourceBlob = await response.blob();
    const format = copyToClipboard ? "PNG" : $("exportFormat").value;
    let blob = sourceBlob;
    if (format === "WEBP") {
      const image = await createImageBitmap(sourceBlob);
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("WebP 인코딩 실패")), "image/webp", 0.96));
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const base64 = bytesToBase64(bytes);
    post(copyToClipboard ? "copyImage" : "saveImage", { format, base64, fileName: selectedAsset?.fileName || "render" });
  } catch (error) {
    showToast(error.message, true);
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function handleHostMessage(message) {
  if (message.type === "initialize") {
    setPresets(message.presets);
    $("cpuThreads").textContent = String(message.cpuThreads);
    setWorkerStatus(message.workerReady ? "워커 준비됨" : "워커 시작 중", message.workerReady);
    return;
  }
  if (message.type === "assetStaged") {
    loadModel(message.assetUrl, message.fileName, { animation: message.animation || null });
    return;
  }
  if (message.type === "hdriStaged") {
    loadHdriEnvironment(message.hdriUrl, message.fileName, message.format);
    return;
  }
  if (message.type === "renderProgress") {
    renderProgressState = message;
    updateRenderClock();
    return;
  }
  if (message.type === "renderComplete") {
    if (batchState?.running) {
      onBatchItemComplete(message);
      return;
    }
    completeRender(message);
    return;
  }
  if (message.type === "animationComplete") {
    completeAnimation(message);
    return;
  }
  if (message.type === "animationSaved") {
    showToast(message.count ? `PNG 시퀀스 ${message.count}프레임을 저장했습니다.` : "애니메이션 MP4를 저장했습니다.");
    return;
  }
  if (message.type === "renderCancelled") {
    if (batchState?.running) {
      stopBatch("배치 렌더가 취소되었습니다.");
      return;
    }
    finishRender();
    $("renderTimer").textContent = "취소됨";
    showToast("렌더 요청이 취소되었습니다.");
    return;
  }
  if ((message.type === "renderError" || message.type === "error") && batchState?.running) {
    stopBatch(`배치 렌더 중 오류: ${message.message || "알 수 없는 오류"}`, true);
    return;
  }
  if (message.type === "sceneLoaded") {
    applyLoadedScene(message);
    return;
  }
  if (message.type === "sceneSaved") {
    showToast(`장면(.s10)을 저장했습니다 · 모델 ${message.count}개`);
    return;
  }
  if (message.type === "batchFolderSaved") {
    showToast(`개별 컷 ${message.count}장과 룩북 시트를 폴더에 저장했습니다.`);
    return;
  }
  if (message.type === "renderError" || message.type === "error") {
    finishRender();
    showToast(message.message || "요청 처리에 실패했습니다.", true);
    return;
  }
  if (message.type === "workerStatus") {
    setWorkerStatus(message.status, message.ready);
    return;
  }
  if (message.type === "presetSaved") {
    customPresets.push(message.preset);
    renderCustomPresets();
    showToast("커스텀 프리셋을 저장했습니다.");
    return;
  }
  if (message.type === "presetImported") {
    customPresets.push(message.preset);
    renderCustomPresets();
    applyCustomPreset(message.preset);
    showToast("커스텀 프리셋을 불러왔습니다.");
    return;
  }
  if (message.type === "clipboardComplete") showToast("이미지를 클립보드에 복사했습니다.");
  if (message.type === "imageSaved") showToast("이미지를 저장했습니다.");
  if (message.type === "textCopied") showToast(message.label || "클립보드에 복사했습니다.");
  if (message.type === "clipboardPresetText") applyPastedS10PresetText(message.text);
}

function renderCustomPresets() {
  dom.customPresets.replaceChildren();
  $("customEmpty").classList.toggle("hidden", customPresets.length > 0);
  for (const preset of customPresets) {
    const card = document.createElement("button");
    card.className = "preset-card";
    card.type = "button";
    card.innerHTML = `<span class="preset-swatch"></span><span class="preset-info"><span class="preset-name"></span><span class="preset-description">CUSTOM PRESET</span></span><span class="preset-check">↗</span>`;
    card.querySelector(".preset-name").textContent = preset.name;
    card.addEventListener("click", () => applyCustomPreset(preset));
    dom.customPresets.appendChild(card);
  }
}

function applyCustomPreset(preset, options = {}) {
  if (!preset.state) return;
  if (currentState && !options.skipUndo && !isRestoringHistoryState) {
    pushUndoSnapshot("커스텀 프리셋 적용");
  }
  currentState = clone(preset.state);
  const cameraSnapshot = clone(currentState.camera);
  currentState.assetUrl = selectedAsset?.url || "";
  currentState.fileName = selectedAsset?.fileName || "";
  updateControlsFromState();
  restoreCamera(cameraSnapshot);
  updatePresetSelection();
  rebuildPreview();
  updateRenderEnabled();
}

function saveCustomPreset() {
  if (!currentState) return;
  const preset = {
    version: "1.0",
    name: `${currentState.name || "Custom"} ${new Date().toLocaleDateString()}`,
    state: clone(currentState),
  };
  post("savePreset", { preset });
}

function loadCustomPreset() {
  post("loadPreset");
}

function encodeS10PresetUri(state) {
  updateCameraReadout();
  const payload = {
    version: "1.0",
    name: state.name || "Shared Preset",
    state: {
      presetId: state.presetId || "custom_shared",
      name: state.name || "Shared Preset",
      studio: clone(state.studio),
      lights: clone(state.lights),
      camera: clone(state.camera),
      renderEngine: clone(state.renderEngine),
      output: clone(state.output),
      input: clone(state.input || { autoNormalize: true, targetScaleMeters: 1.0, alignBottomToZero: true, modelRotationDeg: [0, 0, 0] }),
      assetUrl: "",
      fileName: "",
    },
  };
  const utf8 = new TextEncoder().encode(JSON.stringify(payload));
  const b64url = bytesToBase64(utf8)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return `S10://preset/${b64url}`;
}

function decodeS10PresetUri(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("클립보드에 S10:// 프리셋 링크가 없습니다.");
  }
  const match = rawText.trim().match(/s10:\/\/preset\/([A-Za-z0-9_+=\/-]+)/i);
  if (!match) {
    throw new Error("유효한 S10://preset/... 형식의 링크가 아닙니다.");
  }
  let b64 = match[1].replaceAll("-", "+").replaceAll("_", "/");
  while (b64.length % 4 !== 0) b64 += "=";
  let binary;
  try {
    binary = atob(b64);
  } catch {
    throw new Error("S10:// 프리셋 인코딩 데이터가 손상되었습니다.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  const resolvedState = parsed?.state || parsed;
  if (!parsed || parsed.version !== "1.0" || !resolvedState?.studio || !Array.isArray(resolvedState?.lights)) {
    throw new Error("지원되지 않는 S10:// 프리셋 버전이거나 필수 스튜디오 설정이 누락되었습니다.");
  }
  const name = parsed.name || resolvedState.name || "Shared Preset";
  return {
    version: "1.0",
    name,
    state: {
      presetId: resolvedState.presetId || `shared_${Date.now()}`,
      name,
      studio: resolvedState.studio,
      lights: resolvedState.lights,
      camera: resolvedState.camera || { position: [0, 0, 0], target: [0, 0.5, 0], focalLengthMm: 65, dofEnabled: false, fStop: 2.8 },
      renderEngine: resolvedState.renderEngine || clone(currentState?.renderEngine),
      output: resolvedState.output || clone(currentState?.output),
      input: resolvedState.input || { autoNormalize: true, targetScaleMeters: 1.0, alignBottomToZero: true, modelRotationDeg: [0, 0, 0] },
      assetUrl: "",
      fileName: "",
    },
  };
}

function copyS10PresetLink() {
  if (!currentState) return;
  try {
    const uri = encodeS10PresetUri(currentState);
    if (bridge) {
      post("copyText", { text: uri, label: "S10:// 프리셋 링크를 클립보드에 복사했습니다." });
    } else if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(uri).then(() => showToast("S10:// 프리셋 링크를 클립보드에 복사했습니다."));
    }
  } catch (error) {
    showToast(`S10:// 링크 생성 실패: ${error.message}`, true);
  }
}

function requestPasteS10PresetLink() {
  if (bridge) {
    post("requestPastePreset");
  } else if (navigator.clipboard?.readText) {
    navigator.clipboard.readText()
      .then((text) => applyPastedS10PresetText(text))
      .catch(() => showToast("클립보드 읽기 권한이 없습니다.", true));
  }
}

function applyPastedS10PresetText(rawText) {
  try {
    const preset = decodeS10PresetUri(rawText);
    customPresets.push(preset);
    renderCustomPresets();
    applyCustomPreset(preset);
    showToast(`'${preset.name}' S10:// 프리셋을 적용했습니다.`);
  } catch (error) {
    showToast(error.message, true);
  }
}

const SUPPORTED_MODEL_EXTENSIONS = [
  ".glb", ".gltf", ".fbx", ".obj", ".stl", ".ply", ".dae", ".abc", ".usd", ".usda", ".usdc", ".usdz", ".blend", ".s10",
];

/* ---------- .s10 Scene packaging ---------- */

function saveScene() {
  if (!currentState || !loadedModels.length || !bridge) return;
  updateCameraReadout();
  const state = {
    presetId: currentState.presetId,
    name: currentState.name,
    studio: clone(currentState.studio),
    lights: clone(currentState.lights),
    camera: clone(currentState.camera),
    renderEngine: clone(currentState.renderEngine),
    output: clone(currentState.output),
    input: clone(currentState.input),
    aspectRatio: $("aspectRatio").value,
    animationRange: sceneAnimation.hasAnimation
      ? {
        startFrame: Number($("animStartFrame").value),
        endFrame: Number($("animEndFrame").value),
        frameStep: Number($("animFrameStep").value),
        outputFormat: $("animOutputFormat").value,
      }
      : null,
  };
  post("saveScene", {
    scene: {
      name: loadedModels[0]?.fileName || "studio10_scene",
      state,
      models: loadedModels.map((item) => ({
        id: item.id,
        assetUrl: item.url,
        fileName: item.fileName,
        position: [...item.position],
        rotationDeg: [...item.rotationDeg],
      })),
    },
  });
}

function applyLoadedScene(message) {
  const state = message.state;
  if (!state?.studio || !Array.isArray(state.lights)) {
    showToast("장면 패키지의 스튜디오 설정이 올바르지 않습니다.", true);
    return;
  }
  if (currentState && (loadedModels.length > 0 || undoStack.length > 0)) {
    pushUndoSnapshot("씬 불러오기");
  }
  if (state.aspectRatio && aspectSizes[state.aspectRatio]) {
    $("aspectRatio").value = state.aspectRatio;
  }
  currentState = {
    presetId: state.presetId || "scene",
    name: state.name || message.name || "Scene",
    input: state.input || { autoNormalize: true, targetScaleMeters: 1.0, alignBottomToZero: true, modelRotationDeg: [0, 0, 0] },
    output: state.output || { transparentBackground: false, width: 1080, height: 1080 },
    renderEngine: state.renderEngine,
    camera: state.camera,
    studio: state.studio,
    lights: state.lights,
    assetUrl: "",
    fileName: "",
  };
  const cameraSnapshot = clone(state.camera);
  const models = Array.isArray(message.models) ? message.models : [];
  if (!models.length) clearModels({ skipUndo: true });
  models.forEach((model, idx) => {
    loadModel(model.assetUrl, model.fileName, {
      cameraSnapshot,
      position: model.position,
      rotationDeg: model.rotationDeg,
      replaceAll: idx === 0,
      id: model.id || null,
      animation: model.animation || null,
      skipUndo: true,
    });
  });
  updateControlsFromState();
  restoreCamera(cameraSnapshot);
  updatePresetSelection();
  rebuildPreview();
  if (state.animationRange) {
    window.setTimeout(() => {
      $("animStartFrame").value = String(state.animationRange.startFrame);
      $("animEndFrame").value = String(state.animationRange.endFrame);
      $("animFrameStep").value = String(state.animationRange.frameStep || 1);
      $("animOutputFormat").value = state.animationRange.outputFormat || "MP4";
    }, 1200);
  }
  switchView("preview");
  showToast(`장면(.s10)을 복원했습니다 · 모델 ${models.length}개`);
}

/* ---------- Batch render & Lookbook ---------- */

const ANGLE_LABELS = { current: "CURRENT VIEW", threeQuarter: "3/4 VIEW", front: "FRONT", top: "TOP" };
const RECOMMENDED_PRESET_IDS = ["pure_commerce", "soft_pastel_minimal", "dark_tech_rim", "luxury_metal_glass"];

function buildStateFromPreset(preset) {
  if (preset.state) {
    const state = clone(preset.state);
    state.name = preset.name || state.name;
    return state;
  }
  return {
    presetId: preset.id,
    name: preset.name,
    input: clone(currentState.input),
    output: { transparentBackground: Boolean(preset.transparentBackground), width: currentState.output.width, height: currentState.output.height },
    renderEngine: { ...clone(currentState.renderEngine), colorManagement: clone(preset.colorManagement) },
    camera: { ...clone(currentState.camera), focalLengthMm: Number(currentState.camera.focalLengthMm || preset.focalLengthMm || 65) },
    studio: clone(preset.studio),
    lights: clone(preset.lights),
  };
}

function getBatchPresetOptions() {
  const options = [{ key: "__current__", name: `현재 설정 (${currentState?.name || "Current"})`, getState: () => clone(currentState) }];
  for (const preset of presets) {
    options.push({ key: `builtin:${preset.id}`, presetId: preset.id, name: preset.name, getState: () => buildStateFromPreset(preset) });
  }
  customPresets.forEach((preset, index) => {
    options.push({ key: `custom:${index}`, name: `★ ${preset.name}`, getState: () => buildStateFromPreset(preset) });
  });
  return options;
}

function computeCameraPoseForAngle(angle, focalMm, dofEnabled, fStop) {
  const base = { focalLengthMm: Number(focalMm) || 65, dofEnabled: Boolean(dofEnabled), fStop: Number(fStop) || 2.8 };
  if (angle === "current" || !modelBounds) {
    return {
      ...base,
      position: [camera.position.x, camera.position.y, camera.position.z],
      target: [controls.target.x, controls.target.y, controls.target.z],
      rotation: camera.quaternion.toArray(),
    };
  }
  const sphere = modelBounds.getBoundingSphere(new THREE.Sphere());
  const focal = base.focalLengthMm;
  const [width, height] = aspectSizes[$("aspectRatio").value] || [1080, 1080];
  const sensorHeight = 36 * height / width;
  const fovMin = Math.min(2 * Math.atan(36 / (2 * focal)), 2 * Math.atan(sensorHeight / (2 * focal)));
  const distance = Math.max(sphere.radius, 0.05) / Math.sin(fovMin / 2) * 1.2;
  const target = sphere.center.clone();
  const [azDeg, elDeg] = angle === "front" ? [0, 6] : angle === "top" ? [0, 88] : [35, 18];
  const azimuth = THREE.MathUtils.degToRad(azDeg);
  const elevation = THREE.MathUtils.degToRad(elDeg);
  const pos = new THREE.Vector3(
    target.x + distance * Math.cos(elevation) * Math.sin(azimuth),
    target.y + distance * Math.sin(elevation),
    target.z + distance * Math.cos(elevation) * Math.cos(azimuth),
  );
  const probe = new THREE.PerspectiveCamera();
  probe.position.copy(pos);
  probe.up.set(0, 1, 0);
  probe.lookAt(target);
  return { ...base, position: pos.toArray(), target: target.toArray(), rotation: probe.quaternion.toArray() };
}

function openBatchModal() {
  if (!currentState || !loadedModels.length) return;
  const container = $("batchPresetChecks");
  container.replaceChildren();
  for (const option of getBatchPresetOptions()) {
    const label = document.createElement("label");
    label.className = "check-chip";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = option.key;
    input.dataset.presetId = option.presetId || "";
    input.checked = option.key === "__current__";
    const span = document.createElement("span");
    span.textContent = option.name;
    span.title = option.name;
    label.append(input, span);
    container.appendChild(label);
  }
  updateBatchSummary();
  $("batchModal").classList.remove("hidden");
}

function closeBatchModal() {
  $("batchModal").classList.add("hidden");
}

function getBatchSelection() {
  const angles = Array.from(document.querySelectorAll("#batchAngleChecks input:checked")).map((input) => input.value);
  const presetKeys = Array.from(document.querySelectorAll("#batchPresetChecks input:checked")).map((input) => input.value);
  return { angles, presetKeys };
}

function updateBatchSummary() {
  const { angles, presetKeys } = getBatchSelection();
  const total = angles.length * presetKeys.length;
  const perShot = $("batchDraft").checked ? 4.5 : Math.max(8, lastSingleRenderSeconds);
  $("batchSummary").textContent = total > 60
    ? `총 ${total}컷 · 최대 60컷까지 가능합니다`
    : `총 ${total}컷 · 예상 약 ${formatDuration(total * perShot)}`;
  $("batchStart").disabled = total === 0 || total > 60;
}

function setBatchPresetChecks(predicate) {
  document.querySelectorAll("#batchPresetChecks input").forEach((input) => {
    input.checked = predicate(input);
  });
  updateBatchSummary();
}

function startBatch() {
  const { angles, presetKeys } = getBatchSelection();
  if (!angles.length || !presetKeys.length || !selectedAsset || !bridge) return;
  updateCameraReadout();
  const options = getBatchPresetOptions();
  const queue = [];
  for (const key of presetKeys) {
    const option = options.find((item) => item.key === key);
    if (!option) continue;
    const state = option.getState();
    for (const angle of angles) {
      const cameraPose = computeCameraPoseForAngle(
        angle,
        state.camera?.focalLengthMm || currentState.camera.focalLengthMm,
        state.camera?.dofEnabled,
        state.camera?.fStop,
      );
      queue.push({ state, angle, angleLabel: ANGLE_LABELS[angle] || angle, presetName: state.name || option.name, camera: cameraPose });
    }
  }
  if (!queue.length) return;
  closeBatchModal();
  batchState = { running: true, queue, index: 0, results: [], draft: $("batchDraft").checked, label: "", startedAt: performance.now() };
  updateRenderEnabled();
  runNextBatchItem();
}

function runNextBatchItem() {
  if (!batchState?.running) return;
  if (batchState.index >= batchState.queue.length) {
    completeBatch();
    return;
  }
  const item = batchState.queue[batchState.index];
  const request = createRequest({ draft: batchState.draft, overrideCamera: item.camera, overrideState: item.state });
  if (renderClock) window.clearInterval(renderClock);
  renderStartedAt = performance.now();
  renderProgressState = null;
  lastStreamedFrameUrl = null;
  batchState.label = `배치 ${batchState.index + 1} / ${batchState.queue.length} · ${item.presetName} (${item.angleLabel})`;
  $("progressStage").textContent = batchState.label;
  $("renderProgress").classList.remove("hidden");
  updateRenderClock();
  renderClock = window.setInterval(updateRenderClock, 100);
  const snapshot = { ...clone(item.state), camera: clone(item.camera), models: clone(currentState.models || []) };
  post("render", {
    assetUrl: selectedAsset.url,
    request,
    snapshot,
    presetLabel: `${item.presetName} · ${item.angleLabel}`,
  });
}

function onBatchItemComplete(message) {
  const item = batchState.queue[batchState.index];
  const shotNumber = batchState.results.length + 1;
  batchState.results.push({
    imageUrl: message.imageUrl,
    presetName: item.presetName,
    angleLabel: item.angleLabel,
    elapsedSeconds: Number(message.elapsedSeconds) || 0,
    fileName: `${String(shotNumber).padStart(2, "0")}_${item.presetName}_${item.angleLabel}`.replace(/[^\w\-가-힣]+/g, "_"),
  });
  resultUrl = message.imageUrl;
  lastRenderIsAnimation = false;
  dom.renderVideo.pause();
  dom.renderVideo.classList.add("hidden");
  dom.renderImage.classList.remove("hidden");
  fitRenderImageToViewport(dom.renderImage);
  dom.renderImage.crossOrigin = "anonymous";
  dom.compareImage.crossOrigin = "anonymous";
  dom.renderImage.src = message.imageUrl;
  dom.compareImage.src = message.imageUrl;
  if (activeView !== "render") switchView("render");
  $("renderProgress").classList.add("streaming");
  batchState.index += 1;
  runNextBatchItem();
}

function stopBatch(reason, isError = false) {
  const partial = batchState?.results || [];
  if (batchState) batchState.running = false;
  batchState = null;
  finishRender();
  showToast(partial.length ? `${reason} · 완료된 ${partial.length}컷으로 룩북을 만듭니다.` : reason, isError);
  if (partial.length) buildLookbook(partial);
}

function completeBatch() {
  const results = batchState.results;
  const totalSeconds = (performance.now() - batchState.startedAt) / 1000;
  batchState.running = false;
  batchState = null;
  finishRender();
  $("renderTimer").textContent = `배치 ${results.length}컷 완료 · ${formatDuration(totalSeconds)}`;
  buildLookbook(results);
}

async function buildLookbook(results) {
  try {
    const blob = await composeLookbookSheet(results);
    if (lookbookState?.sheetUrl) URL.revokeObjectURL(lookbookState.sheetUrl);
    const sheetUrl = URL.createObjectURL(blob);
    lookbookState = { results, blob, sheetUrl };
    const img = $("lookbookSheetImage");
    img.src = sheetUrl;
    img.classList.remove("hidden");
    $("lookbookSummary").textContent = `룩북 · ${results.length}컷 · ${new Date().toLocaleString()}`;
    $("saveLookbookSheet").disabled = false;
    $("saveBatchFolder").disabled = false;
    addHistory(sheetUrl, currentState, `LOOKBOOK ${results.length}`);
    switchView("lookbook");
    showToast(`배치 렌더 ${results.length}컷 완료 — 룩북 시트를 생성했습니다.`);
  } catch (error) {
    showToast(`룩북 생성 실패: ${error.message}`, true);
  }
}

async function composeLookbookSheet(results) {
  const bitmaps = await Promise.all(results.map(async (result) => {
    const response = await fetch(result.imageUrl);
    if (!response.ok) throw new Error(`컷 이미지를 읽지 못했습니다 (${response.status}).`);
    return createImageBitmap(await response.blob());
  }));
  const count = bitmaps.length;
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const cellW = cols === 1 ? 1200 : cols === 2 ? 900 : 720;
  const aspect = bitmaps[0].height / bitmaps[0].width;
  const cellH = Math.round(cellW * aspect);
  const pad = 64;
  const gap = 36;
  const header = 150;
  const captionH = 52;
  const width = pad * 2 + cols * cellW + (cols - 1) * gap;
  const height = header + rows * (cellH + captionH) + (rows - 1) * gap + pad;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#121419";
  ctx.fillRect(0, 0, width, height);

  const modelName = (loadedModels[0]?.fileName || "MODEL").replace(/\.[^.]+$/, "").toUpperCase();
  const dateText = new Date().toISOString().slice(0, 10);
  ctx.fillStyle = "#3b82f6";
  ctx.fillRect(pad, 56, 6, 48);
  ctx.fillStyle = "#eef1f6";
  ctx.font = "800 40px 'Segoe UI', 'Malgun Gothic', sans-serif";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("STUDIO10 LOOKBOOK", pad + 24, 92);
  ctx.fillStyle = "#8b91a0";
  ctx.font = "500 20px Consolas, 'Cascadia Code', 'Malgun Gothic', monospace";
  const meta = `${modelName}  ·  ${count} SHOTS  ·  ${dateText}`;
  ctx.fillText(meta, width - pad - ctx.measureText(meta).width, 92);
  ctx.fillStyle = "#262a33";
  ctx.fillRect(pad, 124, width - pad * 2, 1);

  bitmaps.forEach((bitmap, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = pad + col * (cellW + gap);
    const y = header + row * (cellH + captionH + gap);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, cellW, cellH, 14);
    ctx.clip();
    ctx.fillStyle = "#1c1f26";
    ctx.fillRect(x, y, cellW, cellH);
    const scale = Math.min(cellW / bitmap.width, cellH / bitmap.height);
    const drawW = bitmap.width * scale;
    const drawH = bitmap.height * scale;
    ctx.drawImage(bitmap, x + (cellW - drawW) / 2, y + (cellH - drawH) / 2, drawW, drawH);
    ctx.restore();
    ctx.strokeStyle = "#2c303a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, cellW, cellH, 14);
    ctx.stroke();
    const result = results[index];
    ctx.fillStyle = "#d4d8e0";
    ctx.font = "600 19px Consolas, 'Cascadia Code', 'Malgun Gothic', monospace";
    ctx.fillText(`${String(index + 1).padStart(2, "0")} · ${String(result.presetName).toUpperCase()} · ${result.angleLabel}`, x + 4, y + cellH + 34);
    bitmap.close?.();
  });
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG 인코딩 실패"))), "image/png"));
}

async function saveLookbookSheet() {
  if (!lookbookState?.blob || !bridge) return;
  const base64 = bytesToBase64(new Uint8Array(await lookbookState.blob.arrayBuffer()));
  post("saveImage", { format: "PNG", base64, fileName: "studio10_lookbook" });
}

async function saveBatchFolder() {
  if (!lookbookState?.results?.length || !bridge) return;
  const sheetBase64 = lookbookState.blob ? bytesToBase64(new Uint8Array(await lookbookState.blob.arrayBuffer())) : undefined;
  post("saveBatchFolder", {
    items: lookbookState.results.map((result) => ({ imageUrl: result.imageUrl, fileName: result.fileName })),
    sheetBase64,
  });
}

function stageDroppedFile(file) {
  const lowerName = file?.name?.toLowerCase() || "";
  if (!file || !SUPPORTED_MODEL_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
    showToast("지원되는 3D 모델(.glb, .gltf, .fbx, .obj, .stl, .ply, .dae, .abc, .usd*, .blend)만 열 수 있습니다.", true);
    return;
  }
  if (file.size > 200 * 1024 * 1024) {
    showToast("3D 모델 파일은 200MB 이하만 열 수 있습니다.", true);
    return;
  }
  file.arrayBuffer().then((buffer) => {
    post("stageDroppedFile", { fileName: file.name, base64: bytesToBase64(new Uint8Array(buffer)) });
  }).catch((error) => showToast(`파일을 읽지 못했습니다: ${error.message}`, true));
}

function setupDropHandling() {
  let dragDepth = 0;
  window.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    dom.dropOverlay.classList.remove("hidden");
  });
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("dragleave", (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dom.dropOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    dom.dropOverlay.classList.add("hidden");
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.length) return;
    if (bridge?.postMessageWithAdditionalObjects) {
      bridge.postMessageWithAdditionalObjects(JSON.stringify({ type: "stageDroppedFiles" }), files);
      return;
    }
    for (const file of files) {
      stageDroppedFile(file);
    }
  });
}

function saveCurrentState() {
  if (!currentState) return;
  const snapshot = {
    version: "1.0",
    name: currentState.name,
    state: {
      presetId: currentState.presetId,
      name: currentState.name,
      studio: clone(currentState.studio),
      lights: clone(currentState.lights),
      camera: clone(currentState.camera),
      renderEngine: clone(currentState.renderEngine),
      output: clone(currentState.output),
      input: clone(currentState.input),
      assetUrl: "",
      fileName: "",
    },
  };
  post("savePreset", { preset: snapshot });
}

function toggleAdvancedPanel() {
  const button = $("toggleAdvanced");
  if (!button) return;
  const isOpen = button.getAttribute("aria-expanded") !== "true";
  button.setAttribute("aria-expanded", String(isOpen));
  button.classList.toggle("active", isOpen);
  $("advancedToggleLabel").textContent = isOpen ? "고급 설정 닫기" : "고급 설정";
  $("advancedPanel").classList.toggle("hidden", !isOpen);
  document.querySelector(".main-layout").classList.toggle("advanced-open", isOpen);
  requestAnimationFrame(resizeViewport);
}

function openShortcutsModal() {
  $("shortcutsModal")?.classList.remove("hidden");
}

function closeShortcutsModal() {
  $("shortcutsModal")?.classList.add("hidden");
}

function toggleShortcutsModal() {
  const modal = $("shortcutsModal");
  if (!modal) return;
  modal.classList.toggle("hidden");
}

function setupEvents() {
  $("newSceneButton")?.addEventListener("click", resetSceneToNew);
  $("openFile").addEventListener("click", () => post("openFile"));
  $("emptyOpenFile").addEventListener("click", () => post("openFile"));
  $("addModelButton").addEventListener("click", () => post("openFile"));
  $("clearModelsButton").addEventListener("click", () => clearModels());
  $("undoButton")?.addEventListener("click", performUndo);
  $("redoButton")?.addEventListener("click", performRedo);
  $("duplicateModelButton")?.addEventListener("click", duplicateActiveModel);
  $("deleteModelButton")?.addEventListener("click", deleteActiveModel);
  $("openShortcutsButton")?.addEventListener("click", openShortcutsModal);
  $("shortcutsClose")?.addEventListener("click", closeShortcutsModal);
  $("shortcutsModal")?.addEventListener("click", (event) => {
    if (event.target === $("shortcutsModal")) closeShortcutsModal();
  });

  const bindTransformInput = (elementId, targetKey, index) => {
    const el = $(elementId);
    el.addEventListener("pointerdown", () => {
      if (!pendingSliderSnapshot) {
        pendingSliderSnapshot = captureUndoSnapshot(targetKey === "rotationDeg" ? "모델 회전" : "모델 이동");
      }
    });
    el.addEventListener("input", () => {
      const active = getActiveModel();
      if (!active) return;
      active[targetKey][index] = Number(el.value);
      applyModelTransform(active);
    });
    el.addEventListener("change", () => {
      if (pendingSliderSnapshot) {
        pushUndoSnapshot(pendingSliderSnapshot);
        pendingSliderSnapshot = null;
      }
    });
  };
  bindTransformInput("modelPosX", "position", 0);
  bindTransformInput("modelPosY", "position", 1);
  bindTransformInput("modelPosZ", "position", 2);
  bindTransformInput("modelRotX", "rotationDeg", 0);
  bindTransformInput("modelRotY", "rotationDeg", 1);
  bindTransformInput("modelRotZ", "rotationDeg", 2);
  $("resetModelPos").addEventListener("click", resetActiveModelPosition);
  $("resetModelRot").addEventListener("click", resetActiveModelRotation);
  updateTransformControls();
  $("toggleAdvanced").addEventListener("click", toggleAdvancedPanel);
  $("animPlayToggle").addEventListener("click", () => {
    if (!sceneAnimation.hasAnimation) return;
    animPlaying = !animPlaying;
    $("animPlayToggle").textContent = animPlaying ? "⏸ 일시정지" : "▶ 재생";
    animationClock.getDelta();
  });
  $("draftRenderButton")?.addEventListener("click", () => startRender(true));
  $("renderButton").addEventListener("click", () => startRender(false));
  $("openSceneButton")?.addEventListener("click", () => post("loadScene"));
  $("saveSceneButton")?.addEventListener("click", saveScene);
  $("openBatchButton")?.addEventListener("click", openBatchModal);
  $("batchClose").addEventListener("click", closeBatchModal);
  $("batchCancel").addEventListener("click", closeBatchModal);
  $("batchStart").addEventListener("click", startBatch);
  $("batchModal").addEventListener("change", updateBatchSummary);
  $("batchModal").addEventListener("click", (event) => {
    if (event.target === $("batchModal")) closeBatchModal();
  });
  $("batchPickCurrent").addEventListener("click", () => setBatchPresetChecks((input) => input.value === "__current__"));
  $("batchPickRecommended").addEventListener("click", () => setBatchPresetChecks((input) => RECOMMENDED_PRESET_IDS.includes(input.dataset.presetId)));
  $("batchPickAll").addEventListener("click", () => setBatchPresetChecks((input) => input.value !== "__current__"));
  $("saveLookbookSheet").addEventListener("click", saveLookbookSheet);
  $("saveBatchFolder").addEventListener("click", saveBatchFolder);
  $("cancelRender").addEventListener("click", () => post("cancelRender"));
  $("saveImage").addEventListener("click", () => exportImage(false));
  $("copyImage").addEventListener("click", () => exportImage(true));
  $("savePreset").addEventListener("click", saveCurrentState);
  $("loadPreset").addEventListener("click", loadCustomPreset);
  $("copyS10Link")?.addEventListener("click", copyS10PresetLink);
  $("pasteS10Link")?.addEventListener("click", requestPasteS10PresetLink);
  $("quickCopyS10")?.addEventListener("click", copyS10PresetLink);
  $("quickPasteS10")?.addEventListener("click", requestPasteS10PresetLink);
  $("compareSlider").addEventListener("input", (event) => {
    dom.compareImage.style.clipPath = `inset(0 0 0 ${event.currentTarget.value}%)`;
  });
  document.querySelectorAll(".view-tab").forEach((tab) => tab.addEventListener("click", () => switchView(tab.dataset.view)));
  document.querySelectorAll("[data-gizmo]").forEach((button) => {
    button.addEventListener("click", () => {
      setGizmoMode(button.dataset.gizmo);
      syncTransformGizmo();
    });
  });
  document.querySelectorAll("[data-camera]").forEach((button) => {
    button.addEventListener("click", () => setCameraPreset(button.dataset.camera));
  });
  document.querySelectorAll(".tab-button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab-button").forEach((item) => {
        item.classList.toggle("active", item === button);
        item.setAttribute("aria-selected", item === button ? "true" : "false");
      });
      $("presetView").classList.toggle("hidden", button.dataset.tab !== "presets");
      $("customView").classList.toggle("hidden", button.dataset.tab !== "custom");
    });
  });
  window.addEventListener("keydown", (event) => {
    const target = event.target;
    const isTextEditing = (target instanceof HTMLTextAreaElement) ||
      (target instanceof HTMLSelectElement) ||
      (target instanceof HTMLInputElement && !["range", "checkbox", "color", "button"].includes(target.type)) ||
      Boolean(target?.isContentEditable);

    const shortcutsOpen = $("shortcutsModal") && !$("shortcutsModal").classList.contains("hidden");
    if (shortcutsOpen) {
      if (event.key === "Escape" || event.key === "F1" || event.key === "?") {
        event.preventDefault();
        closeShortcutsModal();
      }
      return;
    }

    if (!$("batchModal").classList.contains("hidden")) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeBatchModal();
      }
      return;
    }

    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (event.key === "F1" || (!mod && !event.altKey && !isTextEditing && (event.key === "?" || (event.shiftKey && event.code === "Slash")))) {
      event.preventDefault();
      toggleShortcutsModal();
      return;
    }

    if (event.key === "Escape") {
      if (renderStartedAt) {
        event.preventDefault();
        post("cancelRender");
      }
      return;
    }

    if (mod && !event.altKey) {
      if (!isTextEditing && key === "z" && !event.shiftKey) {
        event.preventDefault();
        performUndo();
      } else if (!isTextEditing && (key === "y" || (key === "z" && event.shiftKey))) {
        event.preventDefault();
        performRedo();
      } else if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        resetSceneToNew();
      } else if (key === "o" && event.shiftKey) {
        event.preventDefault();
        post("loadScene");
      } else if (key === "o" && !event.shiftKey) {
        event.preventDefault();
        post("openFile");
      } else if (key === "s" && !event.shiftKey) {
        event.preventDefault();
        if (loadedModels.length) saveScene();
        else saveCurrentState();
      } else if ((key === "s" && event.shiftKey) || (key === "e" && !event.shiftKey)) {
        event.preventDefault();
        if (resultUrl) exportImage(false);
        else showToast("내보낼 렌더 결과가 아직 없습니다.");
      } else if (!isTextEditing && key === "d" && !event.shiftKey) {
        event.preventDefault();
        duplicateActiveModel();
      } else if (!isTextEditing && key === "b" && !event.shiftKey) {
        event.preventDefault();
        if (!$("openBatchButton")?.disabled) openBatchModal();
      } else if (event.key === ",") {
        event.preventDefault();
        toggleAdvancedPanel();
      } else if (!isTextEditing && key === "c" && event.shiftKey) {
        event.preventDefault();
        copyS10PresetLink();
      } else if (!isTextEditing && key === "c" && !event.shiftKey && resultUrl) {
        event.preventDefault();
        exportImage(true);
      } else if (!isTextEditing && key === "v" && !event.shiftKey) {
        event.preventDefault();
        requestPasteS10PresetLink();
      } else if (event.key === "Enter") {
        event.preventDefault();
        startRender(false);
      }
      return;
    }

    if (event.altKey && !mod && !isTextEditing) {
      if (key === "g") {
        event.preventDefault();
        resetActiveModelPosition();
      } else if (key === "r") {
        event.preventDefault();
        resetActiveModelRotation();
      }
      return;
    }

    if (isTextEditing) return;

    if (event.code === "Space") {
      event.preventDefault();
      startRender(event.shiftKey);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteActiveModel();
    } else if (key === "g" || key === "w") {
      setGizmoMode("translate");
      syncTransformGizmo();
    } else if (key === "r" || key === "e") {
      setGizmoMode("rotate");
      syncTransformGizmo();
    } else if (key === "f") {
      event.preventDefault();
      frameActiveOrAllModels();
    } else if (event.key === "Tab" && activeView === "preview" && loadedModels.length > 1) {
      event.preventDefault();
      cycleActiveModel(event.shiftKey);
    } else if (event.key === "1") {
      if (activeView !== "preview") switchView("preview");
      setCameraPreset("front");
    } else if (event.key === "3") {
      if (activeView !== "preview") switchView("preview");
      setCameraPreset("threeQuarter");
    } else if (event.key === "7") {
      if (activeView !== "preview") switchView("preview");
      setCameraPreset("top");
    } else if (event.key === "0") {
      if (activeView !== "preview") switchView("preview");
      setCameraPreset("reset");
    }
  });
  bindStudioControls();
  setupDropHandling();
}

function animate() {
  requestAnimationFrame(animate);
  const delta = animationClock.getDelta();
  if (animPlaying) {
    for (const item of loadedModels) {
      item.mixer?.update(delta);
    }
  }
  controls.update();
  renderer.render(scene, camera);
}

bridge?.addEventListener("message", (event) => handleHostMessage(event.data));
setupEvents();
placeDefaultCamera();
resizeViewport();
animate();
post("ready");

if (!bridge) {
  fetch("./studio_presets.json")
    .then((response) => response.json())
    .then(setPresets)
    .catch(() => showToast("WebView2 호스트 브릿지 없이 미리보기 모드로 실행 중입니다."));
  $("cpuThreads").textContent = String(navigator.hardwareConcurrency || "—");
  setWorkerStatus("호스트 연결 대기", false);
}
