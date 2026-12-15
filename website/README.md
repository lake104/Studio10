# Studio10 공식 배포 웹사이트 (`website/`)

`https://github.com/lake104/Studio10` 저장소와 실제 `Studio10-Setup-1.0.0.exe` 인스톨러에 연동된 정적 한국어 다운로드 포털입니다.

## 배포 및 실제 설치 파일 연결 방법

`Studio10-Setup-1.0.0.exe`(약 495.7 MB)는 GitHub 일반 저장소 파일 크기 제한(100 MB)을 초과하므로, **GitHub Releases(파일당 최대 2 GB 무료)**에 배포하는 것이 표준 방식입니다.

1. 코드 푸시 및 `v1.0.0` 릴리스 태그 생성:
   ```powershell
   git init
   git add .
   git commit -m "Release Studio10 v1.0.0"
   git branch -M main
   git remote add origin https://github.com/lake104/Studio10.git
   git push -u origin main

   # 자동 릴리스 워크플로우(Studio10-Setup-1.0.0.exe + Studio10.exe 업로드) 트리거
   git tag v1.0.0
   git push origin v1.0.0
   ```
   *(또는 GitHub 저장소의 **Releases → Draft a new release (`v1.0.0`)**에서 로컬의 `dist\Studio10-Setup-1.0.0.exe`와 `dist\Studio10.exe`를 직접 드래그해 업로드해도 됩니다.)*

2. GitHub Pages 활성화:
   - `https://github.com/lake104/Studio10/settings/pages` 이동
   - **Build and deployment → Source**를 **GitHub Actions**로 선택
   - 완료 시 `https://lake104.github.io/Studio10/` 주소로 공식 다운로드 사이트가 자동 게시되며, 페이지의 모든 다운로드 버튼이 `lake104/Studio10` 최신 릴리스의 `Studio10-Setup-*.exe`를 자동으로 내려받습니다.

3. Notion 한국어 매뉴얼 주소 연결 (선택):
   - `website/script.js`의 `notionDocsUrl`에 만드신 Notion 공개 링크를 넣으시면 됩니다.
