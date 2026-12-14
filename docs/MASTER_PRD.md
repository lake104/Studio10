# [제품 기획서 및 기술 설계서] Studio10 (가칭)
**CPU 전용 10초 초고속 GLB 자동 스튜디오 렌더링 솔루션**

| 문서 항목 | 내용 |
| :--- | :--- |
| **문서 버전** | v1.0.0 (Initial Master PRD) |
| **작성일** | 2026-12-13 |
| **대상 플랫폼** | Windows 10 / 11 (64-bit Desktop Application) |
| **핵심 기술 스택** | HTML5 / CSS3 / Three.js (UI & 프리뷰), C# .NET 8 / WebView2 (호스트 & 백엔드), Headless Blender Cycles CPU + Intel OIDN (렌더 엔진) |
| **핵심 목표** | `.glb` 파일 드래그 앤 드롭만으로 고성능 GPU 없이 CPU 환경에서 10초 이내에 상업용 스튜디오 품질의 패스트레이싱 이미지 생성 |

---

## 1. 문서 개요 및 프로젝트 비전 (Executive Summary)

### 1.1 프로젝트 배경 및 시장 문제 정의
3D 에셋 표준 포맷인 `.glb`(glTF Binary)의 보급으로 이커머스 제품 모델링, AI 3D 생성(Text-to-3D / Image-to-3D), 인디 게임 에셋 제작, 건축·인테리어 소품 카탈로그 등 다양한 산업군에서 3D 데이터의 생산량이 폭발적으로 증가하고 있습니다. 그러나 생산된 `.glb` 파일을 마케팅용 고품질 정지 이미지(Product Shot)나 포트폴리오 썸네일로 변환하는 과정에는 여전히 높은 진입 장벽이 존재합니다.

1. **전문 3D 툴의 높은 학습 곡선:** Blender, Cinema 4D, KeyShot 등의 전문 툴은 스튜디오 배경(호리존) 구축, 3점 조명 배치, 카메라 초점 거리 설정, 컬러 매니지먼트(AgX/Filmic) 등 숙련된 기술이 필요하여 비전문가나 마케터가 직접 다루기 어렵습니다.
2. **하드웨어(GPU) 의존성:** 고품질 패스트레이싱 렌더링은 통상 NVIDIA RTX 계열의 고가 외장 GPU(OptiX/CUDA)를 요구합니다. 일반 사무용 노트북이나 내장 그래픽 환경(CPU 전용)에서는 렌더링에 수 분 이상이 소요되거나 아예 구동이 불가능합니다.
3. **실시간 뷰포트 렌더링의 품질 한계:** 웹 기반 Three.js나 일반 래스터화(Rasterization) 엔진은 속도는 빠르지만, 물리 기반의 부드러운 영역광 그림자(Soft Area Shadow), 다중 반사(Global Illumination), 유리·금속 재질의 사실적인 굴절 및 환경 반사 표현에서 Cycles 같은 오프라인 패스트레이서에 비해 현저히 떨어집니다.

### 1.2 제품 비전 및 핵심 가치 제안 (Value Proposition)
**Studio10**은 **"누구나 일반 PC(CPU)에서 3D 파일을 던져 넣기만 하면, 10초 만에 전문 포토 스튜디오에서 촬영한 듯한 상업용 제품 컷을 얻을 수 있는 데스크톱 앱"**을 지향합니다.

* **Zero-Setup 자동화:** `.glb` 파일을 드롭하는 즉시 모델의 크기·중심·재질을 분석하여 최적의 스튜디오 환경과 카메라 구도를 자동 완성합니다.
* **CPU-Only 10초 컷 패스트레이싱:** 상주형 Headless Blender 워커, Intel Embree 커널, 저샘플 적응형 샘플링(Adaptive Sampling), 그리고 Intel OIDN(Open Image Denoise) 멀티패스 디노이징을 결합하여 고가 GPU 없이도 Cycles급 품질을 10초 내에 도출합니다.
* **프리셋의 간편함과 전문가용 고급 제어의 공존:** 원클릭으로 분위기를 바꾸는 큐레이션 스튜디오 프리셋을 제공하면서도, 고급 설정 패널을 통해 스튜디오 벽의 곡률·재질·색상 및 개별 조명의 색온도·크기·위치를 정밀하게 제어할 수 있습니다.

### 1.3 핵심 목표 KPI (Key Performance Indicators)
| 영역 | 측정 지표 | 목표 수치 (Target) | 비고 |
| :--- | :--- | :--- | :--- |
| **렌더링 속도** | 1080x1080 기준 최종 렌더링 완료 시간 | **10.0초 이내** | 8코어 16스레드 중급 CPU (예: Intel i5-13400 / Ryzen 5 7600) 기준 |
| **초기 반응성** | GLB 드롭 후 3D 프리뷰 및 자동 세팅 완료 | **1.5초 이내** | 50MB 이하 표준 GLB 모델 기준 |
| **렌더링 품질** | Cycles 256샘플 레퍼런스 대비 시각적 유사도 (SSIM) | **0.92 이상** | Albedo + Normal 패스 기반 OIDN 적용 |
| **사용성** | 최초 실행부터 첫 결과물 저장까지 클릭 수 | **3회 이내** | 파일 드롭 $\rightarrow$ 프리셋 선택(선택) $\rightarrow$ 렌더 및 저장 |
| **안정성** | 연속 100회 렌더링 시 크래시 및 메모리 누수율 | **크래시 0건 / 누수 < 5%** | 워커 메모리 가드 및 자동 리사이클 적용 |

### 1.4 용어 정의 (Glossary)
* **GLB (glTF Binary):** 3D 모델의 메시, PBR 텍스처, 재질 정보를 단일 바이너리 파일로 패키징한 Khronos 표준 포맷.
* **호리존 (Cyclorama / Infinity Cove):** 스튜디오 촬영 시 바닥과 뒷벽의 경계선을 둥글게 곡면 처리하여 무한한 배경처럼 보이게 만드는 구조물.
* **상주 워커 (Warm Worker):** 렌더링 요청마다 엔진 프로세스를 새로 실행하지 않고, 백그라운드에 엔진을 미리 띄워둔 채 통신(IPC/HTTP)으로 작업만 수신하는 아키텍처 패턴.
* **OIDN (Intel Open Image Denoise):** CPU 환경에 최적화된 AI 기반 레이트레이싱 노이즈 제거 라이브러리.
* **Look-Dev Parity:** 실시간 프리뷰(Three.js)와 최종 오프라인 렌더러(Cycles) 간의 카메라 구도, 조명 방향, 색상 톤이 일치하는 정도.

---

## 2. 타겟 사용자 및 페르소나 분석 (Target Audience & Personas)

### 2.1 핵심 타겟 세그먼트
1. **이커머스 & 브랜드 디자인 팀:** 신제품 시제품이나 3D CAD/GLB 데이터를 바탕으로 상세페이지용 컷, SNS 홍보 이미지를 빠르게 다량 생산해야 하는 실무자.
2. **AI 3D 크리에이터 및 인디 개발자:** Meshy, Tripo, Rodin 등 AI 3D 생성 툴이나 Blender로 제작한 `.glb` 에셋을 에셋 스토어(Fab, Sketchfab, Unity Asset Store)에 등록하기 위해 고품질 썸네일이 필요한 창작자.
3. **제품 기획자 및 영업/마케팅 담당자:** 고사양 워크스테이션 없이 일반 사무용 노트북을 사용하며, 3D 툴을 배우지 않고도 보고서·제안서용 깔끔한 제품 렌더링 이미지가 필요한 비전문가.

### 2.2 대표 페르소나 (Personas)

#### 페르소나 A: 김지현 (31세, 코스메틱/소비재 브랜드 그래픽 디자이너)
* **환경:** Windows 11 사무용 노트북 (Intel Core Ultra 7, 내장 그래픽, RAM 16GB).
* **Pain Point:** 패키지 팀에서 넘겨준 화장품 용기 `.glb` 파일을 받아 상세페이지 컷을 만들어야 함. Blender를 설치해 봤지만 조명 세팅과 유리 재질 노이즈 잡는 데 반나절이 걸리고, 노트북 팬이 미친 듯이 돌면서 1장 뽑는 데 15분씩 걸려 포기함.
* **니즈:** 배경 벽 색상과 그림자 방향만 브랜드 톤앤매너에 맞게 살짝 조절하고, 10초 안에 깔끔한 PNG 이미지를 바로 뽑아 포토샵으로 넘기고 싶음.

#### 페르소나 B: 박민수 (27세, 1인 인디 게임 개발자 / 3D 에셋 판매자)
* **환경:** 데스크톱 PC (AMD Ryzen 7, RAM 32GB).
* **Pain Point:** 매주 20~30개의 프롭(Prop) 에셋을 마켓플레이스에 올리는데, 매번 씬을 열고 카메라를 맞추고 조명 구도를 잡는 반복 작업이 너무 지루함.
* **니즈:** 내가 좋아하는 '다크 림라이트' 스튜디오 설정을 커스텀 프리셋으로 저장해 두고, `.glb` 파일만 바꿔가며 통일된 구도와 퀄리티의 썸네일을 10초 단위로 찍어내고 싶음.

### 2.3 사용자 여정 지도 (User Journey Map)
1. **진입 및 로딩 (0~2초):** 앱 실행 시 백그라운드에서 C# 호스트가 Blender 상주 워커를 자동 초기화. 사용자는 깔끔한 드롭존(Drop Zone) UI를 마주함.
2. **에셋 투입 (2~3초):** 탐색기에서 `.glb` 파일을 앱 중앙으로 드래그 앤 드롭. 모델이 바닥($Z=0$)에 자동 안착하고 카메라가 황금비율로 자동 프레이밍됨.
3. **탐색 및 커스터마이징 (5~30초):** 좌측에서 '소프트 호리존', '자연광 고보' 등 프리셋을 클릭하며 실시간 3D 프리뷰로 구도를 잡음. 필요시 우측 고급 설정에서 벽 색상, 바닥 반사도, 주광원(Key Light)의 각도와 색온도를 미세 조정.
4. **고속 렌더링 (10초 이내):** `[Render]` 버튼 클릭. 상단 진행률 바에 단계별 상태(씬 동기화 $\rightarrow$ 패스트레이싱 $\rightarrow$ AI 디노이징)가 표시되며 10초 내 최종 이미지 완성.
5. **검토 및 내보내기:** 슬라이더로 프리뷰와 최종 렌더링 결과를 비교하고, 원클릭으로 PNG/WebP 저장 또는 클립보드 복사.

---

## 3. 시스템 아키텍처 및 기술 스택 설계 (System Architecture)

### 3.1 전체 하이브리드 아키텍처 개요
본 애플리케이션은 **프레젠테이션(HTML/JS)**, **애플리케이션 코어(C# .NET 8)**, **고성능 연산 워커(Headless Blender Python)**의 3계층(3-Tier) 로컬 하이브리드 아키텍처로 설계됩니다.

```text
+-------------------------------------------------------------------------+
| [Tier 1: Presentation Layer]  HTML5 / CSS3 / TypeScript / Three.js      |
|  - 실시간 3D 뷰포트 (카메라, 스튜디오 호리존, 조명 기즈모 프리뷰)             |
|  - 스튜디오/조명 프리셋 갤러리 및 고급 설정 인스펙터 UI                        |
|  - 렌더링 결과 비교 뷰어 (Split Slider) 및 히스토리                           |
+------------------------------------+------------------------------------+
                                     | WebView2 JS Bridge (JSON PostMessage)
                                     | Virtual Host Mapping (https://local.app/)
+------------------------------------v------------------------------------+
| [Tier 2: Host & Backend Layer]  C# (.NET 8) + WPF (WebView2 Runtime)    |
|  - Window Host, 파일 다이얼로그, OS 클립보드/탐색기 연동                     |
|  - Render Job Queue & Cancellation 관리 (비동기 Task)                     |
|  - 프리셋 JSON CRUD, 앱 설정 관리, 텔레메트리/로깅                           |
|  - Blender Warm Worker 프로세스 매니저 (시작/헬스체크/자동 재시작/종료)       |
+------------------------------------+------------------------------------+
                                     | Localhost HTTP (127.0.0.1:DynamicPort)
                                     | 또는 Windows Named Pipe (IPC)
+------------------------------------v------------------------------------+
| [Tier 3: Rendering Engine Layer]  Headless Blender 4.2+ (bpy Worker)    |
|  - 내장 경량 HTTP 서버 상주 대기 (Cold Start 2~3초 제거)                    |
|  - GLB 동적 임포트, 정규화(Normalize), 재질 분석 및 예외 처리                |
|  - 절차적 스튜디오 호리존 생성 및 조명/카메라 동기화                          |
|  - Cycles CPU (Intel Embree) + Adaptive Sampling + Intel OIDN 실행       |
+-------------------------------------------------------------------------+
```

### 3.2 레이어별 책임 및 기술 선정 사유
1. **UI 레이어 (HTML + Three.js):**
   * **선정 사유:** WPF XAML만으로 모던한 다크 테마 프로페셔널 툴 UI와 3D 실시간 뷰포트를 구현하는 것은 생산성이 떨어집니다. HTML/CSS로 세련된 UI를 빠르게 구축하고, `Three.js`를 통해 사용자가 카메라를 돌리거나 조명 위치를 바꿀 때 60fps의 즉각적인 피드백을 제공합니다.
2. **백엔드 및 호스트 레이어 (C# .NET 8 + WebView2):**
   * **선정 사유:** Electron과 달리 Windows OS에 기본 내장된 Edge WebView2 런타임을 활용하므로 설치 파일 크기를 100MB 이상 절감하고 메모리 점유율을 낮출 수 있습니다. 또한 C#의 강력한 `System.Diagnostics.Process`, `HttpClient`, `Channel<T>` 기반 비동기 파이프라인을 통해 백그라운드 Blender 프로세스를 안정적으로 통제할 수 있습니다.
3. **렌더링 엔진 레이어 (Headless Blender `bpy`):**
   * **선정 사유:** PBR 재질(Metallic, Roughness, Clearcoat, Sheen, Transmission, Normal/Bump)을 포함한 `.glb` 스펙을 100%에 가깝게 해석하고, CPU 기반 최강 성능의 레이트레이싱 커널(Intel Embree)과 AI 디노이저(Intel OIDN)가 기본 통합되어 있습니다.

### 3.3 상주 워커(Warm Worker) 프로세스 생명주기 및 장애 복구 전략
10초 컷 달성의 가장 큰 적은 프로세스 기동 시간(Cold Start)입니다.

* **사전 기동 (Pre-warming):** C# 앱 실행 즉시 백그라운드에서 `blender.exe --background --factory-startup --python worker_server.py -- --port {동적포트} --token {보안토큰}`을 실행합니다.
* **동적 포트 및 인증 토큰:** 포트 충돌을 막기 위해 C#이 OS로부터 사용 가능한 임의의 로컬 포트를 할당받아 인자로 넘기며, 타 프로세스의 무단 접근을 막기 위해 매 실행마다 생성되는 일회성 GUID 토큰을 HTTP 헤더(`X-Auth-Token`)로 검증합니다.
* **헬스체크 (Heartbeat):** C# 백엔드가 5초 간격으로 `/health` 엔드포인트를 핑(Ping)하여 워커의 응답 여부와 메모리 사용량을 감시합니다.
* **메모리 가드 및 자동 리사이클:** Blender 프로세스의 Private Working Set 메모리가 설정 임계치(예: 4GB)를 초과하거나 연속 50회 렌더링이 완료되면, 유휴 상태(Idle)일 때 워커를 조용히 재시작하여 메모리 파편화를 원천 차단합니다.
* **좀비 프로세스 방지:** Windows **Job Object API**(`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)를 C#에서 P/Invoke로 바인딩하여, C# 메인 앱이 비정상 종료(크래시)되더라도 OS 커널 수준에서 백그라운드 Blender 프로세스가 즉시 함께 종료되도록 보장합니다.

### 3.4 데이터 통신 프로토콜 및 JSON 스키마 규격
HTML(Three.js)에서 조작된 상태는 C#을 거쳐 Blender 워커로 전달됩니다. **좌표계 변환**은 C# 백엔드에서 일괄 정규화하여 혼선을 방지합니다.
* Three.js는 **Y-Up 오른손 좌표계**, Blender는 **Z-Up 오른손 좌표계**를 사용합니다.
* 변환 공식: Blender 좌표 $(x_b, y_b, z_b)$는 Three.js 좌표 $(x_t, y_t, z_t)$로부터 다음과 같이 변환됩니다.
  $$(x_b, y_b, z_b) = (x_t, -z_t, y_t)$$

#### 렌더링 요청 JSON 페이로드 표준 (RenderRequest v1.0)
```json
{
  "jobId": "req_20261213_001",
  "input": {
    "glbPath": "C:\\Users\\Studio\\Assets\\headphone_v2.glb",
    "autoNormalize": true,
    "targetScaleMeters": 1.0,
    "alignBottomToZero": true,
    "modelRotationDeg": [0.0, 0.0, 25.0]
  },
  "output": {
    "filePath": "C:\\Users\\Studio\\AppData\\Local\\Studio10\\Cache\\req_20261213_001.png",
    "format": "PNG",
    "colorDepth": 8,
    "transparentBackground": false,
    "width": 1080,
    "height": 1080
  },
  "renderEngine": {
    "maxTimeBudgetSec": 10.0,
    "samples": 24,
    "adaptiveThreshold": 0.03,
    "useDenoise": true,
    "denoisePasses": "RGB_ALBEDO_NORMAL",
    "maxBounces": 4,
    "colorManagement": {
      "viewTransform": "AgX",
      "look": "AgX - Punchy",
      "exposure": 0.15
    }
  },
  "camera": {
    "position": [0.0, -2.4, 0.95],
    "target": [0.0, 0.0, 0.42],
    "focalLengthMm": 65.0,
    "dofEnabled": false,
    "fStop": 2.8
  },
  "studio": {
    "presetId": "soft_cyclorama",
    "backdropType": "CYCLORAMA",
    "wall": {
      "colorHex": "#E6E8EC",
      "gradientEnabled": true,
      "gradientTopHex": "#CBD2DF",
      "curvatureRadius": 1.2,
      "distanceFromCenter": 3.5,
      "roughness": 0.85
    },
    "floor": {
      "materialType": "MATTE_PLASTER",
      "colorHex": "#E6E8EC",
      "roughness": 0.45,
      "specular": 0.35,
      "shadowCatcherOnly": false
    },
    "hdri": {
      "enabled": true,
      "assetId": "studio_small_08",
      "strength": 0.4,
      "rotationDeg": 120.0
    }
  },
  "lights": [
    {
      "id": "light_key",
      "role": "KEY",
      "enabled": true,
      "shape": "RECTANGLE",
      "powerWatts": 180.0,
      "colorMode": "KELVIN",
      "kelvin": 5500,
      "colorHex": "#FFFFFF",
      "sizeX": 1.8,
      "sizeY": 1.2,
      "azimuthDeg": 40.0,
      "elevationDeg": 38.0,
      "distance": 2.8,
      "spreadDeg": 110.0
    },
    {
      "id": "light_rim",
      "role": "RIM",
      "enabled": true,
      "shape": "RECTANGLE",
      "powerWatts": 120.0,
      "colorMode": "KELVIN",
      "kelvin": 6500,
      "colorHex": "#E5F0FF",
      "sizeX": 0.6,
      "sizeY": 2.0,
      "azimuthDeg": -140.0,
      "elevationDeg": 22.0,
      "distance": 2.5,
      "spreadDeg": 85.0
    }
  ]
}
```

### 3.5 로컬 파일 보안 및 WebView2 가상 호스트 매핑 전략
HTML/Three.js 환경에서 로컬 디스크의 `.glb` 파일이나 렌더링된 `.png` 파일을 `file://` 프로토콜로 직접 읽으면 브라우저 CORS 보안 정책에 의해 차단됩니다.
* **해결책:** C# WebView2 초기화 시 `SetVirtualHostNameToFolderMapping`을 사용하여 2개의 전용 가상 도메인을 매핑합니다.
  * `https://app.studio10.local/` $\rightarrow$ 앱 정적 UI 리소스 폴더 (`wwwroot`)
  * `https://cache.studio10.local/` $\rightarrow$ 임시 렌더링 결과물 및 스테이징된 GLB 캐시 폴더 (`%LocalAppData%\Studio10\Cache`)
* 사용자가 임의 경로의 `.glb`를 드롭하면 C#이 해당 파일을 캐시 폴더로 심볼릭 링크 또는 복사(또는 메모리 스트림 중계)한 뒤 가상 URL을 HTML에 반환하여 보안과 편의성을 동시에 확보합니다.

---

## 4. 핵심 기술 전략: CPU 전용 10초 컷 렌더링 파이프라인

### 4.1 CPU 패스트레이싱의 물리적 한계와 돌파 전략
일반적인 기본 설정의 Cycles CPU 렌더링은 1080p 해상도, 128~512샘플, Max Bounces 12로 설정되어 있어 8코어 CPU 기준 **45초~3분**이 소요됩니다. 이를 **10초 이내**로 단축하면서도 육안상 상업용 퀄리티를 유지하기 위해 **4단계 연산 감축 파이프라인**을 적용합니다.

1. **초기화 오버헤드 제거 (Warm Worker + 인메모리 캐싱):** 직전 렌더링과 동일한 `.glb` 파일에 대해 조명이나 카메라만 수정한 경우, 워커는 메시를 다시 임포트하지 않고 **메모리에 유지된 기존 오브젝트를 재사용**하여 파싱/BVH 빌드 시간을 0.1초 수준으로 단축합니다.
2. **지능형 샘플링 (Adaptive Sampling + Scrambling Distance):** 균일한 배경 벽면처럼 노이즈가 빨리 수렴하는 픽셀은 8~12샘플에서 연산을 조기 종료하고, 모델의 곡면·그림자 경계면에만 최대 24~32샘플을 집중 투여합니다.
3. **광선 반사(Bounce) 가지치기:** 스튜디오 제품 촬영은 복잡한 실내 건축물과 달리 빛이 여러 번 튕길 필요가 없습니다. 바운스 횟수를 엄격히 제한하여 레이(Ray) 계산량을 60% 이상 절감합니다.
4. **멀티패스 AI 디노이징 (Intel OIDN):** 저샘플(16~32spp)에서 필연적으로 발생하는 몬테카를로 노이즈를 단순 블러가 아닌, **Color + Albedo + Normal** 보조 패스를 함께 입력받는 OIDN 신경망으로 복원하여 텍스처 디테일과 엣지 선명도를 보존합니다.

### 4.2 시간 예산 배분 (Time Budget Allocation: 총 10.0초)
중급 8코어 16스레드 CPU, $1080 \times 1080$ 해상도, 신규 GLB 로드 기준의 엄격한 시간 예산표입니다.

$$T_{\text{total}} = T_{\text{ipc}} + T_{\text{import}} + T_{\text{bvh}} + T_{\text{trace}} + T_{\text{denoise}} + T_{\text{io}} \le 10.0\text{s}$$

| 단계 | 세부 작업 | 목표 시간 (초) | 최적화 기법 |
| :--- | :--- | :---: | :--- |
| **1. 통신 및 씬 정리 ($T_{\text{ipc}}$)** | JSON 수신, 이전 임시 데이터 초기화 | **0.2s** | 상주 워커 HTTP Keep-Alive, 데이터 블록 즉시 해제 |
| **2. GLB 임포트 및 배치 ($T_{\text{import}}$)** | `.glb` 파싱, 바운딩 박스 정규화, 호리존/조명 세팅 | **0.8s** | 동일 파일 캐시 히트 시 **0.05s**로 단축 |
| **3. BVH 가속 구조 빌드 ($T_{\text{bvh}}$)** | Intel Embree 가속 트리 생성 및 셰이더 컴파일 | **0.6s** | Embree Compact BVH 활성화, 스튜디오 셰이더 사전 컴파일 |
| **4. 패스트레이싱 연산 ($T_{\text{trace}}$)** | Cycles CPU + Adaptive Sampling (16~28spp) | **6.8s** | CPU 하드 타임아웃(`time_limit = 6.8s`) 강제 설정으로 10초 초과 원천 차단 |
| **5. AI 디노이징 ($T_{\text{denoise}}$)** | Intel OIDN (CPU AVX2/AVX-512 가속, Prefilter Accurate) | **1.2s** | Albedo + Normal 패스 결합, 타일링 없이 풀프레임 처리 |
| **6. 인코딩 및 반환 ($T_{\text{io}}$)** | PNG 압축(Compression 15%) 저장 및 UI 표시 | **0.4s** | 빠른 압축 레벨 적용 (PNG 무손실 유지하되 CPU 인코딩 부하 최소화) |
| **합계 ($T_{\text{total}}$)** | **최종 사용자 체감 대기 시간** | **10.0s** | **재렌더링(조명/벽 수정) 시 약 7.5~8.5초 소요** |

* **하드 타임 리밋(Hard Time Limit) 메커니즘:** Cycles의 `scene.cycles.time_limit` 속성에 동적으로 계산된 잔여 시간(예: 6.8초)을 주입합니다. 만약 매우 복잡한 50만 폴리곤 모델이나 저사양 4코어 CPU가 들어오더라도 패스트레이싱이 6.8초에 도달하면 즉시 연산을 멈추고 OIDN 디노이징으로 넘어가 **어떤 환경에서도 "10초 이내 완료" 약속을 지킵니다.**

### 4.3 Cycles CPU 최적화 파라미터 매트릭스
| 파라미터 | 기본값 (Blender Default) | Studio10 최적화 값 | 효과 및 근거 |
| :--- | :--- | :--- | :--- |
| `device` | CPU | CPU (Embree + All Logical Threads - 1) | OS 및 UI 프리징 방지를 위해 논리 스레드 1개 여유 확보 |
| `use_adaptive_sampling` | True (Threshold 0.01) | **True (Threshold 0.03~0.04)** | 배경 영역 연산량 대폭 절감 |
| `samples` | 4096 | **24 (Standard) / 16 (Fast)** | OIDN과 결합 시 제품 샷에서 24spp가 속도/품질 최적점 |
| `use_light_tree` | True | **True** | 다중 스튜디오 조명(3~6개) 환경에서 중요도 샘플링 효율 극대화 |
| `max_bounces` | 12 | **4** | 스튜디오 오픈 공간에서 5회 이상 바운스는 시각적 차이 미미 |
| `diffuse_bounces` | 4 | **2** | 부드러운 간접광 유지하면서 연산량 40% 절감 |
| `glossy_bounces` | 4 | **3** | 금속/플라스틱 반사 품질 유지 |
| `transmission_bounces` | 8 | **4 (유리 감지 시 6)** | 투명 재질 동적 대응 |
| `caustics_reflective/refractive` | True | **False** | CPU 저샘플 환경에서 파이어플라이(흰 점 노이즈)의 주범 제거 |
| `sample_clamp_indirect` | 10.0 | **4.0** | 강한 조명 반사로 인한 극단적 노이즈 억제 |
| `use_fast_gi` | False | **False (저사양 모드 시 True)** | 필요시 AO 기반 근사 GI로 추가 가속 |

### 4.4 Intel OIDN 멀티패스 디노이징 파이프라인
단순 RGB 이미지만 디노이징하면 모델의 미세한 가죽 질감이나 로고 텍스트가 뭉개집니다. Studio10은 렌더링 시 Cycles 뷰 레이어에서 `use_pass_diffuse_color`(Albedo)와 `use_pass_normal`(Normal) 패스를 강제 활성화하고, OIDN의 `input_passes = 'RGB_ALBEDO_NORMAL'` 및 `prefilter = 'ACCURATE'` 옵션을 적용하여 텍스처 선명도와 기하학적 모서리를 날카롭게 보존합니다.

### 4.5 예외 재질 및 고폴리곤 감지 자동 안전장치 (Fallback)
`.glb` 파일은 외부에서 제작되므로 예측 불가능한 데이터가 유입될 수 있습니다. 임포트 직후 Python 워커의 `ModelAnalyzer`가 다음을 검사합니다.
1. **유리/투명 재질 (`Transmission > 0.1` 또는 `Alpha Blend`):** 감지 시 `transparent_max_bounces`를 6으로 상향하고 `filter_glossy = 1.0`을 적용해 굴절 노이즈를 완화합니다.
2. **초고밀도 폴리곤 (Triangle > 300,000):** BVH 빌드 시간 초과를 방지하기 위해 사용자에게 알림 배지를 표시하고, 프리뷰용 경량 메시와 렌더용 원본을 분리 관리하며, 필요시 샘플 수를 16으로 자동 하향 조정합니다.
3. **노멀 맵/스무딩 누락:** `Auto Smooth` 각도 오류가 감지되면 셰이딩 보정 옵션을 UI에서 원클릭 토글할 수 있도록 제안합니다.

### 4.6 Three.js 프리뷰와 Cycles 최종 렌더 간의 시각적 일관성 (Look-Dev Parity)
사용자가 Three.js 뷰포트에서 맞춘 구도와 느낌이 Cycles 결과물과 완전히 다르면 UX가 붕괴됩니다. 이를 일치시키기 위해 다음 규격을 강제합니다.
* **카메라 동기화:** Three.js `PerspectiveCamera`의 수직 시야각(Vertical FOV)과 Blender 카메라의 `lens`(초점 거리 mm) 및 `sensor_width`(36mm 풀프레임 기준)를 수학적으로 정확히 매핑합니다.
  $$\text{FOV}_{\text{vertical}} = 2 \cdot \arctan\left(\frac{h_{\text{sensor}}}{2 \cdot f}\right) \cdot \frac{180}{\pi}$$
  여기서 $h_{\text{sensor}}$는 출력 종횡비($W/H$)에 따른 유효 센서 높이, $f$는 초점 거리(mm)입니다.
* **조명 에너지 보정 테이블:** Three.js의 `RectAreaLight` 강도와 Blender Cycles의 `AREA` 라이트 Watt 값은 단위가 다릅니다. 사전 캘리브레이션된 변환 계수($K_{\text{lux}}$)를 적용하여 프리뷰와 최종 렌더의 밝기 비율을 90% 이상 일치시킵니다.
* **컬러 매니지먼트 통일:** Three.js 렌더러의 `toneMapping`을 `THREE.AgXToneMapping`으로 설정하여 Blender 4.x의 기본 `AgX` 컬러 스페이스와 하이라이트 롤오프(Highlight Roll-off) 특성을 맞춥니다.

---

## 5. 상세 기능 명세서 (Functional Requirements)

### 5.1 GLB 임포트 및 자동 최적화 엔진
사용자가 `.glb` 파일을 드롭하면 개입 없이 1.5초 내에 다음 4단계 자동화가 실행됩니다.

1. **바운딩 박스 정규화 (Auto-Normalization):**
   * 모델의 전체 월드 바운딩 박스 크기 $(W_m, D_m, H_m)$를 계산합니다.
   * 가장 긴 변 $L_{\max} = \max(W_m, D_m, H_m)$가 표준 스튜디오 스케일($1.0\text{m}$)이 되도록 균일 스케일 인자 $s = \frac{1.0}{L_{\max}}$를 적용합니다. (스튜디오 조명 거리와 감쇠가 물리적으로 항상 일정하게 작동하도록 보장하기 위함)
2. **바닥 안착 (Ground Snap):**
   * 정규화된 모델의 X, Y 중심을 원점 $(0, 0)$에 맞추고, 최하단 Z 좌표 $Z_{\min}$이 정확히 $0.0$에 닿도록 이동시켜 모델이 공중에 뜨거나 바닥에 파묻히는 현상을 방지합니다.
3. **자동 카메라 프레이밍 (Auto-Framing):**
   * 모델의 바운딩 구(Bounding Sphere) 반지름 $R$과 선택된 초점 거리(기본 65mm, 제품 왜곡 최소화)를 바탕으로 화면 여백(Padding)이 약 20% 남도록 최적 카메라 거리 $d$를 산출합니다.
     $$d = \frac{R}{\sin(\text{FOV}_{\min} / 2)} \times 1.25$$
   * 기본 앵글은 제품 입체감이 가장 잘 드러나는 **3/4 뷰(방위각 $35^\circ$, 고도각 $18^\circ$)**로 자동 설정됩니다.
4. **재질 프로파일 분석 및 스마트 프리셋 추천:**
   * 모델 내 모든 머티리얼의 평균 `Metallic`과 `Roughness`를 집계합니다.
   * 고광택/금속 비중이 50% 이상이면 리플렉션이 예쁘게 맺히는 **[Dark Rim Studio]** 또는 **[Luxury Softbox]**를 추천 배지로 띄우고, 매트/패브릭 비중이 높으면 입체감을 살리는 **[Warm Daylight]**를 추천합니다.

### 5.2 스튜디오 & 조명 프리셋 시스템 (기본 8종)
원클릭으로 스튜디오 구조, 벽/바닥 재질, 조명 배치, 컬러 그레이딩을 일괄 변경합니다.

| 번호 | 프리셋명 | 스튜디오 구조 | 조명 컨셉 | 추천 대상 모델 |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Pure Commerce (기본)** | 화이트 인피니티 호리존 | 대형 상단 소프트박스 + 좌우 3:1 필라이트 | 일반 이커머스 제품, 패키지 |
| **2** | **Soft Pastel Minimal** | 파스텔 그라데이션 호리존 | 부드러운 45도 키라이트 + 은은한 환경광 | 화장품, 라이프스타일 소품 |
| **3** | **Dark Tech Rim** | 딥 차콜 무광 벽 + 반사형 다크 아크릴 바닥 | 좌우 날카로운 림라이트(엣지 강조) + 약한 탑라이트 | 전자제품, 헤드폰, 시계, 게임 무기 |
| **4** | **Sunlight & Gobo** | 웜 베이지 회벽 + 콘크리트 바닥 | 강한 태양광 스팟 + 창문 블라인드/나뭇잎 고보(Gobo) 그림자 | 가구, 도자기, 감성 굿즈 |
| **5** | **Luxury Metal & Glass** | 블랙 그라데이션 호리존 | 그라데이션 소프트박스(스트립 라이트)로 금속 하이라이트 연출 | 주얼리, 향수병, 자동차 모형 |
| **6** | **Gallery Pedestal** | 아치형 벽면 + 원형/사각 전시 단상(Pedestal) | 갤러리 천장 스포트라이트 집중 조명 | 피규어, 아트토이, 스니커즈 |
| **7** | **Cyber Neon Studio** | 어두운 그리드/메탈릭 스튜디오 | 시안(Cyan) + 마젠타(Magenta) 듀얼 컬러 림라이트 | SF 에셋, 게이밍 기어, 캐릭터 |
| **8** | **Transparent Shadow** | 배경 투명(Alpha 0) + 바닥 Shadow Catcher 전용 | 뉴트럴 3점 조명 (합성용 자연스러운 접지 그림자만 출력) | 웹/상세페이지 배너 합성용 |

### 5.3 고급 설정 (Advanced Studio & Lighting Controls)
우측 인스펙터 패널에서 아코디언 형태로 제공되며, 모든 변경 사항은 실시간 3D 뷰포트에 즉시 반영됩니다.

#### 5.3.1 스튜디오 벽 및 호리존(Cyclorama) 제어
* **배경 유형 선택:** `인피니티 호리존 (L자 곡면)` / `코너 스튜디오 (2면 직각 벽)` / `평면 스튜디오 (바닥만)` / `단상(Pedestal) 포함` / `투명 배경 (Shadow Catcher)`.
* **호리존 기하학 파라미터:**
  * **곡률 반경 (Curvature Radius):** `0.1m` (날카로운 벽 모서리) ~ `3.0m` (부드러운 무한 배경).
  * **벽면 거리 (Backdrop Distance):** `1.5m` ~ `8.0m` (모델과 벽 사이 거리를 조절해 벽에 떨어지는 그림자의 크기와 배경 밝기 감쇠 제어).
* **벽면 컬러 및 그라데이션:**
  * 단색 컬러 피커(HEX/RGB/HSV) 또는 **수직 2-Stop 그라데이션** (바닥 색상 $\rightarrow$ 상단 벽 색상) 및 **비네팅(Vignette) 강도** 조절.
* **벽/바닥 재질(Material) 프로파일:**
  * 프리셋 텍스처: `매트 페이퍼(무광 종이)`, `스튜디오 플라스터(회벽)`, `폴리싱 콘크리트`, `글로시 아크릴(거울 반사)`, `브러시드 메탈`, `우드 플로어`.
  * 세부 슬라이더: **거칠기(Roughness: 0.0~1.0)**, **반사 강도(Specular: 0.0~1.0)**, **바닥 반사 페이드(Reflection Fade)**.

#### 5.3.2 다중 조명(Lighting) 정밀 제어
사용자는 기본 3점 조명(Key, Fill, Rim) 외에 최대 6개까지 조명을 추가/삭제/비활성화할 수 있습니다.
* **조명 형태(Shape):** `사각형 소프트박스(Rectangle)`, `원형 옥타박스(Disk)`, `스포트라이트(Spot)`, `고보 프로젝터(Gobo Pattern)`.
* **광원 위치 (구면 좌표계 직관 제어):**
  * **방위각 (Azimuth):** $-180^\circ \sim +180^\circ$ (모델 주위를 360도 회전)
  * **고도각 (Elevation):** $0^\circ \sim 90^\circ$ (바닥 수평부터 천장 수직까지)
  * **거리 (Distance):** $1.0\text{m} \sim 6.0\text{m}$
  * *보조 UI:* 뷰포트 상단 미니 2D 라이트 맵(Top-down Radar)에서 조명 아이콘을 마우스로 드래그해 직관적으로 배치 가능.
* **광원 특성:**
  * **출력 강도 (Power):** `0W` ~ `2000W` (또는 EV 단위 슬라이더)
  * **색상 제어:** **색온도(Kelvin: 2200K 촛불색 ~ 10000K 푸른빛)** 모드 또는 **자유 RGB 컬러** 모드 전환.
  * **광원 크기 (Size X / Y):** 광원이 클수록 그림자 경계가 부드러워지고(Soft Shadow), 작을수록 날카로워짐(Hard Shadow).
  * **빔 확산각 (Beam Spread):** $15^\circ$ (집중광, 배경에 빛이 덜 닿아 드라마틱함) ~ $180^\circ$ (전체 확산).
* **고보(Gobo) 텍스처 슬롯:** 창문 블라인드, 아치형 창틀, 야자수 잎, 원형 도트 등 10종 내장 패턴 선택 및 패턴 선명도(Focus)/회전 조절.
* **HDRI 환경광 보조 제어:** 내장 스튜디오 HDRI 12종 선택, 강도(Strength), Z축 회전(Rotation) 조절.

#### 5.3.3 카메라 광학 및 컬러 매니지먼트
* **초점 거리 (Focal Length):** `24mm`(광각/역동적) ~ `135mm`(망원/제품 왜곡 제로). 기본값 `65mm`.
* **종횡비 (Aspect Ratio):** `1:1 (1080x1080)`, `4:5 (1080x1350 인스타)`, `16:9 (1920x1080 유튜브/배너)`, `9:16 (1080x1920 쇼츠)`, `사용자 지정`.
* **피사계 심도 (Depth of Field):** 활성화 토글, 조리개 값(`f/1.4` ~ `f/16`), 자동 초점(모델 중심) 또는 뷰포트 클릭 포커스 지정.
* **컬러 그레이딩 (Look):** `AgX - Base`, `AgX - Punchy`, `AgX - High Contrast`, `Filmic` 선택 및 노출(Exposure), 감마(Gamma) 미세 조정.

### 5.4 렌더링 큐, 비교 뷰어 및 내보내기 (Export)
* **실시간 진행률 피드백:** 렌더링 중 1초 단위로 남은 예상 시간과 현재 단계를 표시하며, `[취소(Cancel)]` 버튼 클릭 시 C#이 워커에 중단 신호를 보내 즉시 복귀.
* **Before / After 비교 슬라이더:** 렌더링 완료 후 중앙 뷰포트에서 좌측은 Three.js 실시간 프리뷰(또는 이전 렌더), 우측은 최신 Cycles 렌더링 결과를 드래그 슬라이더로 비교.
* **세션 히스토리 스트립:** 하단 바에 현재 세션에서 렌더링한 결과물 썸네일이 누적되며, 과거 썸네일을 클릭하면 해당 시점의 **스튜디오·조명·카메라 설정값을 그대로 복원(Snapshot Restore)**할 수 있음.
* **내보내기 옵션:** PNG (8/16-bit, 투명 배경 지원), JPEG, WebP 저장, 원클릭 클립보드 이미지 복사(`Ctrl+C`), 고해상도(2K/4K) 렌더링 모드(시간 제한 해제 옵션 명시).

### 5.5 사용자 커스텀 프리셋 관리
* 현재 세팅한 벽 색상, 바닥 재질, 조명 배치, 카메라 앵글을 `.s10preset`(JSON 기반) 파일로 저장.
* 좌측 프리셋 패널의 `[My Presets]` 탭에 썸네일과 함께 자동 등록되며, 팀원에게 파일을 공유해 임포트할 수 있음.

---

## 6. UI/UX 설계 및 화면 구성 (Wireframe & Interaction Design)

### 6.1 메인 워크스페이스 레이아웃
전문 그래픽 툴(Figma, Blender, Lightroom)에 익숙한 사용자와 초보자 모두 직관적으로 이해할 수 있는 **4-영역 고정 프레임**을 채택합니다.

```text
+------------------------------------------------------------------------------+
| [Top Bar]  Studio10 | [파일 열기] | 종횡비: 1:1 | 품질: 10초 모드 | [RENDER] |
+-----------------+----------------------------------------+-------------------+
| [Left Panel]    | [Center Viewport (Three.js / Result)]  | [Right Inspector] |
|  (260px)        |                                        |  (320px)          |
|                 |       +------------------------+       |  [스튜디오 벽/바닥] |
|  [프리셋 탭]     |       |                        |       |   - 호리존 곡률    |
|  - Pure Comm.   |       |    3D 모델 실시간 뷰    |       |   - 벽 컬러/그라데 |
|  - Soft Pastel  |       |   (마우스 드래그 회전)   |       |   - 바닥 재질/거침 |
|  - Dark Rim     |       |                        |       |  [조명 설정 (3)]   |
|  - Sunlight     |       +------------------------+       |   - Key (180W)    |
|  - Luxury Metal |                                        |   - Rim (120W)    |
|  - Gallery      |  [뷰 모드: 3D 프리뷰 | 최종 렌더 | 비교] |   - HDRI (0.4)    |
|                 |  [카메라: 정면 | 3/4 | 탑 | 리셋]       |  [카메라 & 컬러]   |
|  [내 프리셋]     |                                        |   - 65mm / AgX    |
+-----------------+----------------------------------------+-------------------+
| [Bottom Strip]  렌더 히스토리: [Img1] [Img2] [Img3]  | CPU: 16T | 워커: 준비됨 |
+------------------------------------------------------------------------------+
```

### 6.2 핵심 인터랙션 플로우
1. **드래그 앤 드롭 피드백:** 사용자가 OS 탐색기에서 `.glb` 파일을 앱 위로 끌어오면 전체 화면에 반투명 가이드 오버레이("여기에 GLB 파일을 놓으세요")가 표시됩니다.
2. **비파괴 실시간 조작:** 우측 슬라이더(예: 조명 방위각)를 드래그하는 동안 Three.js 씬이 60fps로 부드럽게 갱신됩니다. 슬라이더 더블 클릭 시 해당 항목만 프리셋 기본값으로 초기화됩니다.
3. **10초 렌더 경험 디자인:** `[RENDER]` 버튼(단축키 `Space` 또는 `Ctrl+Enter`)을 누르면 뷰포트 중앙에 원형 프로그레스 링과 경과 시간 타이머(`04.2s / 10.0s`)가 표시되며, 렌더링이 끝나는 순간 부드러운 크로스페이드(Cross-fade) 애니메이션과 함께 고품질 이미지가 나타납니다.

### 6.3 디자인 시스템 가이드라인
* **컬러 팔레트:** 렌더링 결과물의 색감 왜곡을 막기 위해 UI 전체를 중립 무채색 다크 테마로 통일합니다.
  * Background Primary: `#121316` / Panel Surface: `#1B1D22` / Border: `#2A2D35`
  * Accent Primary (Render CTA): `#3B82F6` (Electric Blue) / Success: `#10B981`
* **타이포그래피:** 한글 가독성이 뛰어난 `Pretendard`와 수치 표기용 고정폭 폰트 `JetBrains Mono` 조합.

---

## 7. 비기능적 요구사항 (Non-Functional Requirements)

### 7.1 성능 및 하드웨어 사양 매트릭스
| 구분 | 최소 사양 (Minimum) | 권장 사양 (Recommended) | 고성능 사양 (Pro) |
| :--- | :--- | :--- | :--- |
| **OS** | Windows 10 64-bit (21H2+) | Windows 11 64-bit | Windows 11 64-bit |
| **CPU** | 4코어 8스레드 (AVX2 지원 필수) | **8코어 16스레드** (i5-13400 / R5 7600급) | 12~16코어 이상 (i7/i9, R9) |
| **RAM** | 8 GB | **16 GB** | 32 GB 이상 |
| **GPU** | WebGL 2.0 지원 내장 그래픽 | WebGL 2.0 지원 내장/외장 그래픽 | 무관 (프리뷰용) |
| **디스크 여유** | 1.5 GB (SSD 권장) | 2.0 GB SSD | 5.0 GB NVMe SSD |
| **예상 1080p 렌더** | 10초 (16spp 동적 제한) | **7~9초 (24spp 완전 수렴)** | **3~5초 (32spp 고품질)** |

*주의: Intel OIDN CPU 버전은 **AVX2 명령어 셋**을 지원하는 CPU(2013년 Intel Haswell / AMD Excavator 이후 출시된 거의 모든 x86-64 CPU)를 요구하므로 앱 최초 실행 시 C#에서 CPU AVX2 지원 여부를 체크합니다.*

### 7.2 메모리 관리 및 리소스 누수 방지
* Blender 상주 워커는 매 렌더링 요청이 완료될 때마다 `bpy.data.orphans_purge(do_recursive=True)`를 실행하여 사용이 끝난 임시 메시, 이미지 텍스처, 머티리얼 데이터 블록을 메모리에서 즉시 해제합니다.
* C# 호스트는 `cache` 폴더의 용량이 1GB를 초과하면 LRU(Least Recently Used) 정책에 따라 오래된 임시 렌더링 PNG를 자동 삭제합니다.

### 7.3 패키징, 배포 및 오픈소스 라이선스(GPL v3) 준수 전략
Blender는 **GNU GPL v3** 라이선스를 따르므로 상업용 앱에 통합할 때 법적 구조 설계가 매우 중요합니다.

* **프로세스 격리(Aggregate) 아키텍처의 법적 이점:**
  * 본 기획서의 구조는 C# 앱과 Blender를 정적/동적 링크(DLL)로 결합하지 않고, **별도의 독립 실행 프로세스(`blender.exe`)**로 실행하며 표준 프로토콜(로컬 HTTP JSON)로 통신합니다.
  * 이에 따라 HTML/JS UI 및 C# 백엔드 코드는 독점(Proprietary) 라이선스로 안전하게 보호할 수 있습니다.
  * 단, Blender 내부에서 실행되는 `worker_server.py` (`import bpy` 사용) 및 번들링된 Blender 바이너리 자체는 GPL v3 규정에 따라 설치 폴더 내 라이선스 고지서와 해당 Python 스크립트 소스를 투명하게 제공(또는 사용자 PC에 설치된 Blender 경로 연동 옵션 병행)합니다.
* **경량 번들링 최적화:**
  * Blender 포터블 배포판에서 불필요한 애드온, Grease Pencil, Video Sequencer, 번역 파일 등을 다이어트하여 번들 크기를 기본 900MB에서 **약 350~400MB(압축 설치 파일 기준 ~160MB)** 수준으로 경량화합니다.

### 7.4 안정성, 로깅 및 예외 처리 정책
* **손상된 GLB 방어:** 포맷이 깨졌거나 텍스처가 누락된 `.glb`가 들어와도 앱이 크래시되지 않도록 Three.js 로더와 Blender 임포터 양쪽에서 Try-Catch 격리 처리 및 명확한 한국어 오류 메시지 제공.
* **구조화된 로깅:** C# 백엔드(Serilog)와 Blender 워커의 표준 출력/오류(`stdout/stderr`)를 `%LocalAppData%\Studio10\Logs\app_YYYYMMDD.log`에 통합 기록하여 장애 발생 시 원인 추적이 가능하도록 구성.

---

## 8. 개발 로드맵 및 마일스톤 (Development Roadmap)

총 **16주 (4개월)** 개발 일정을 3개 Phase로 분할하여 추진합니다.

### Phase 1: 코어 파이프라인 및 MVP 구축 (1주차 ~ 6주차)
* **목표:** GLB 드롭 $\rightarrow$ 기본 호리존 자동 배치 $\rightarrow$ Cycles CPU 10초 렌더링 완료까지의 End-to-End 파이프라인 검증.
* **주요 산출물:**
  * C# .NET 8 WPF + WebView2 호스트 및 가상 호스트 매핑 구축.
  * Blender Warm Worker (`worker_server.py`) HTTP 서버 및 Job Object 생명주기 관리 모듈.
  * GLB 자동 정규화/바닥 안착/자동 카메라 프레이밍 알고리즘 구현.
  * CPU 10초 컷 벤치마크 튜닝 (샘플 수, Embree, OIDN, Hard Time Limit 검증).
  * 기본 HTML + Three.js 뷰포트 및 기본 프리셋 3종 연동.

### Phase 2: 스튜디오/조명 고급 제어 및 UI 고도화 (7주차 ~ 12주차)
* **목표:** 상업용 툴 수준의 고급 스튜디오/조명 커스터마이징 기능 및 전체 프리셋 완성.
* **주요 산출물:**
  * 스튜디오 8종 프리셋 및 절차적 호리존(곡률, 거리, 그라데이션, 재질 6종) 생성기 구현.
  * 다중 조명(최대 6개) 구면 좌표계 제어, 2D 미니 라이트 맵, 색온도(Kelvin), 고보(Gobo) 10종 구현.
  * Three.js $\leftrightarrow$ Cycles 간 카메라 FOV/조명 밝기/AgX 톤매핑 정밀 캘리브레이션(Look-Dev Parity).
  * Before/After 비교 슬라이더, 세션 히스토리 스냅샷 복원, 커스텀 프리셋 저장/불러오기.

### Phase 3: 최적화, 예외 처리, 패키징 및 베타 출시 (13주차 ~ 16주차)
* **목표:** 다양한 사양의 PC와 엣지 케이스 GLB 파일에 대한 안정성 확보 및 배포판 제작.
* **주요 산출물:**
  * 유리/투명/초고폴리곤 GLB 100종 스트레스 테스트 및 메모리 누수 점검.
  * CPU 코어 수(4코어/8코어/16코어)별 자동 품질 프로파일러 적용.
  * Blender 포터블 경량화 및 MSIX / Inno Setup 원클릭 인스톨러 패키징.
  * 내부 클로즈드 베타(CBT) 피드백 반영 및 v1.0 정식 릴리즈.

### 8.4 리스크 관리 매트릭스 (Risk Management)
| 리스크 항목 | 발생 가능성 | 영향도 | 구체적 대응 방안 |
| :--- | :---: | :---: | :--- |
| **저사양 CPU에서 10초 초과** | 높음 | 높음 | Cycles `time_limit` 하드 컷오프 적용 + 앱 최초 실행 시 1초 벤치마크로 CPU 등급 판별 후 기본 샘플 수(16/24/32) 자동 조정 |
| **Three.js 프리뷰와 Cycles 결과물 괴리** | 중간 | 높음 | Three.js `AgXToneMapping` 및 `PMREMGenerator` 환경맵 일치화, 물리 기반 광도 변환 테이블 지속 캘리브레이션 |
| **Blender 워커 메모리 누수/프리징** | 중간 | 중간 | C# 헬스체크 타임아웃(15초 무응답 시 강제 재시작) + 50회 렌더 또는 4GB 도달 시 유휴 시간 자동 워커 리사이클 |
| **투명/유리 재질의 과도한 노이즈** | 높음 | 중간 | 임포트 단계에서 `Transmission` 머티리얼 자동 감지 후 `filter_glossy` 상향 및 전용 바운스 프로파일 적용 |
| **설치 파일 용량 부담** | 낮음 | 낮음 | Blender 불필요 모듈 제거(약 160MB 인스톨러) 또는 최초 실행 시 엔진만 백그라운드 다운로드하는 부트스트래퍼 옵션 제공 |