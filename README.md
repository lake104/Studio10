# Studio10

**Studio10**은 로컬 Windows 환경에서 3D 모델을 드래그 앤 드롭만으로 프로덕션급 스튜디오 이미지·애니메이션·룩북으로 렌더링할 수 있는 데스크톱 3D 스튜디오 애플리케이션입니다.

> **3계층 로컬 아키텍처:** `HTML / Three.js (Web UI)` ↔ `C# .NET 8 WPF + WebView2 (Host)` ↔ `Headless Blender 4.2 LTS Cycles (HTTP Worker)`

---

## 주요 기능

### 1. 스튜디오 프리셋 & 실시간 3D 프리뷰 싱크
- **11종 내장 스튜디오 프리셋** (`host/Studio10.Host/Presets/studio_presets.json`):
  `Pure Commerce`, `Soft Pastel Minimal`, `Dark Tech Rim`, `Sunlight & Gobo`, `Luxury Metal & Glass`, `Gallery Pedestal`, `Cyber Neon Studio`, `Transparent Shadow`, `Glass Floor`, `Mirror Floor`, `Brick Studio`
- Three.js 실시간 프리뷰에 동적 스튜디오 환경광(`PMREMGenerator`), `Reflector` 평면 거울 반사, 소프트 섀도우, Shadow Catcher 바닥, AgX/Filmic 톤매핑 및 EV 노출 동기화 적용
- **빠른 Cycles 드래프트 (`⚡ 드래프트`)**: 현재 구도를 50% 해상도 · 저샘플 Cycles로 3~5초 내 빠르게 사전 확인
- **최적화된 Full HD Cycles CPU 렌더링**: Persistent Data, Embree BVH, OIDN 디노이징, 실시간 진행률(%) 및 실제/예상 소요 시간 표시

### 2. 다양한 3D 포맷 임포트 & 다중 모델 배치
- **지원 포맷:** `.glb`, `.gltf`, `.fbx`, `.obj`, `.stl`, `.ply`, `.dae`, `.abc`, `.usd/.usda/.usdc/.usdz`, `.blend`, `.s10`
- 비-GLB 포맷은 백그라운드에서 누락 텍스처를 자동 탐색·패킹하여 프리뷰용 GLB로 무음 변환
- **다중 모델 배치 및 표준 3D 기즈모 (`TransformControls`)**:
  - 모델 **좌클릭**: 이동 기즈모 (`Translate`, `G`/`W`)
  - 모델 **우클릭**: 회전 기즈모 (`Rotate`, `R`/`E`)
  - 고급 설정 패널에서 개별 모델 목록 관리 및 XYZ 위치·회전 정밀 제어

### 3. `.blend` 격리 임포트 & 애니메이션 파이프라인
- `.blend` 파일 로드 시 `bpy.data.libraries.load`로 `MESH`/`ARMATURE`만 전용 컬렉션에 격리 Append하여 기존 스튜디오 벽·조명·카메라 프리셋을 100% 유지
- F-Curve / NLA 트랙 자동 스캔으로 키프레임 구간과 FPS를 감지해 조건부 **미니 타임라인 바** 자동 활성화
- 프레임별 실시간 프리뷰 스트리밍 및 **MP4 (H.264)** / **투명 배경 PNG 시퀀스** 출력 지원

### 4. 배치 렌더링 & 룩북 자동 생성
- **⊞ 배치 / 룩북**: 선택한 카메라 앵글(`현재 뷰`, `3/4 뷰`, `정면 FRONT`, `탑 뷰`) × 다중 프리셋 조합을 일괄 렌더링
- 완료된 컷을 고해상도 **컨택트 시트 룩북 PNG**로 자동 합성하며, **룩북 시트 단일 저장** 및 **개별 컷 폴더 일괄 저장** 지원

### 5. 협업 & 프로젝트 패키징
- **`S10://` 프리셋 링크 공유**: 현재 스튜디오·조명·카메라 설정을 `S10://preset/...` URI로 클립보드 복사/붙여넣기 (`Ctrl+V` 지원)
- **`.s10` 씬 패키지 저장/열기**: 다중 모델(GLB + `.blend` 원본 포함), 배치 좌표·회전, 스튜디오·조명·카메라·애니메이션 설정을 단일 `.s10` 아카이브로 패키징
- **`.s10preset` 커스텀 프리셋** 파일 가져오기/내보내기, **PNG / WebP** 저장 및 클립보드 이미지 복사(`Ctrl+C`)

---

## 빠른 시작 (일반 사용자)

1. GitHub **Releases** 페이지에서 최신 **`Studio10-Setup-1.0.0.exe`**(설치 마법사, 권장) 또는 **`Studio10.exe`**(포터블 단일 실행 파일)를 다운로드합니다.
2. **`Studio10-Setup-1.0.0.exe`**를 실행하면 설치 마법사를 통해 다음 구성 요소가 한 번에 설치됩니다:
   - **Studio10 앱 + .NET 8 Self-Contained 런타임** (별도의 .NET SDK/런타임 설치 불필요)
   - **Blender 4.2 LTS 렌더링 엔진** (`engine\blender\`, 별도의 Blender 설치 불필요)
   - 바탕화면·시작 메뉴 바로가기 및 Windows 설정 → 앱(프로그램 제거) 언인스톨러 등록
   - Microsoft Edge WebView2 Runtime 자동 확인 (Windows 11 기본 내장)

---

## 단축키 및 조작법

### 3D 프리뷰 & 모델 편집
| 입력 | 동작 |
| --- | --- |
| 모델 좌클릭 / `G`, `W` | 이동(Translate) 기즈모 활성화 |
| 모델 우클릭 / `R`, `E` | 회전(Rotate) 기즈모 활성화 |
| `Del` / `Backspace` | 선택된 모델 삭제 |
| `Ctrl + Z` | 실행 취소 (Undo · 최대 50단계) |
| `Ctrl + Y` / `Ctrl + Shift + Z` | 다시 실행 (Redo) |
| `Ctrl + D` | 선택된 모델 복제 |
| `Alt + G` / `Alt + R` | 선택된 모델 위치 / 회전 초기화 |
| `F` | 선택된 모델로 카메라 포커스 |
| `Tab` / `Shift + Tab` | 다중 모델 간 선택 전환 |
| `1` / `3` / `7` / `0` | 정면 / 3/4 / 탑 / 카메라 리셋 |
| 배경 드래그 / 스크롤 | 카메라 회전 / 줌 |

### 앱 & 렌더링 워크플로우
| 입력 | 동작 |
| --- | --- |
| `Ctrl + N` | 새 씬 초기화 |
| `Ctrl + O` | 3D 모델 파일 불러오기 |
| `Ctrl + Shift + O` | `.s10` 장면 패키지 열기 |
| `Ctrl + S` | `.s10` 장면 패키지 저장 (모델 없을 시 프리셋 저장) |
| `Ctrl + E` / `Ctrl + Shift + S` | 렌더 결과 이미지 내보내기 |
| `Space` / `Ctrl + Enter` | Cycles 최종 렌더링 시작 |
| `Shift + Space` | 빠른 Cycles 드래프트 렌더링 |
| `Ctrl + B` | 배치 렌더 / 룩북 창 열기 |
| `Ctrl + C` / `Ctrl + Shift + C` | 렌더 이미지 복사 / 현재 설정 `S10://` 링크 복사 |
| `Ctrl + V` | 클립보드의 `S10://` 프리셋 링크 적용 |
| `Ctrl + ,` | 고급 설정 패널 열기 / 닫기 |
| `F1` / `?` | 키보드 단축키 안내 모달 열기 / 닫기 |
| `Esc` | 진행 중인 렌더링 취소 / 열린 모달 닫기 |

---

## 개발 환경 설정 및 빌드

### 요구 사항
- Windows 10/11 (x64) + Microsoft Edge WebView2 Runtime
- [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0)
- [Node.js 20+](https://nodejs.org/) (Web UI 번들 빌드용)
- [Blender 4.2 LTS Portable (Windows x64)](https://download.blender.org/release/Blender4.2/) → 압축 해제 후 `engine\blender\blender.exe` 경로에 배치

> **참고:** `engine/blender/`와 `dist/`는 용량이 커서 `.gitignore`에 포함되어 있습니다. 로컬 개발 시 Blender 4.2 LTS 포터블 버전을 `engine\blender\`에 배치해 주세요.

### 로컬 빌드 및 실행
```powershell
npm ci --prefix ui
npm run build --prefix ui
dotnet build Studio10.sln
dotnet run --project host\Studio10.Host
```

---

## 설치 파일(`Studio10-Setup.exe`) 및 단일 실행 파일 패키징

### 로컬 수동 패키징
```powershell
# 1) Windows 설치 마법사 생성 (Studio10 + .NET 8 런타임 + Blender 4.2 LTS + 바로가기/언인스톨러)
.\tools\publish-installer.ps1 -Version 1.0.0 -Force

# 2) 포터블 단일 실행 파일 생성 (dist\Studio10.exe)
.\tools\publish-single-exe.ps1 -Version 1.0.0 -Force
```
- 생성된 `dist\Studio10-Setup-1.0.0.exe`와 `.sha256` 체크섬을 GitHub Releases에 업로드하면 다른 사용자가 별도 .NET/Blender 설치 없이 바로 설치·사용할 수 있습니다.

### GitHub Actions 자동 릴리스
저장소에 시맨틱 버전 태그를 푸시하면 [`.github/workflows/release.yml`](.github/workflows/release.yml)이 자동으로 Blender 4.2 LTS를 내려받아 UI·호스트를 빌드하고 `Studio10.exe`와 체크섬을 GitHub Release에 게시합니다.

```powershell
git init
git add .
git commit -m "Initial release of Studio10"
git branch -M main
git remote add origin https://github.com/<USERNAME>/<REPO>.git
git push -u origin main

# 자동 릴리스 트리거
git tag v1.0.0
git push origin v1.0.0
```

---

## 프로젝트 구조

```text
Studio10/
├── .github/workflows/
│   ├── ci.yml                     # Push/PR 시 Python·UI·.NET 자동 검증
│   └── release.yml                # v* 태그 푸시 시 Windows 단일 EXE 자동 릴리스
├── engine/
│   ├── worker_server.py           # Headless Blender 4.2 LTS 로컬 HTTP 렌더링 워커
│   └── blender/                   # (Git 제외) Blender 4.2 LTS 포터블 런타임
├── host/Studio10.Host/
│   ├── MainWindow.xaml.cs         # WPF + WebView2 브릿지, 씬 패키징, 파일 I/O
│   ├── Models/RenderRequest.cs    # 렌더/애니메이션/프리셋 데이터 모델
│   ├── Presets/studio_presets.json# 11종 내장 스튜디오 프리셋 카탈로그
│   ├── Services/                  # 워커 프로세스 관리, 프리셋 로드, 런타임 추출
│   └── wwwroot/                   # 번들된 Web UI (index.html, styles.css, app.js)
├── ui/
│   ├── src/app.js                 # Three.js 뷰포트, 기즈모, 배치/룩북, S10:// 로직
│   └── package.json               # esbuild & Three.js 의존성
└── tools/
    └── publish-single-exe.ps1     # Windows x64 Self-Contained 단일 EXE 패키징 스크립트
```

---

## 보안 및 프로세스 관리
- Blender 워커는 랜덤 인증 토큰이 필요한 로컬 루프백(`127.0.0.1`) HTTP 엔드포인트만 노출합니다.
- 워커 프로세스는 Windows Job Object에 귀속되어 호스트 앱이 종료되면 자동으로 함께 정리됩니다.
- HDRI 환경 에셋(`engine\assets\hdri`)이 없는 환경에서도 내장 프로시저럴 스튜디오 조명으로 완벽히 동작합니다.
