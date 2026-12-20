# PC Remote

폰으로 Windows PC 화면을 보고 마우스·키보드를 조작하는 원격 제어 앱.
같은 Wi-Fi나 PC 모바일 핫스팟에서 바로 동작하고, 밖에서는 Tailscale로 연결한다. 별도 서버·계정이 필요 없다.

<p>
  <img src="docs/pc-app.png" alt="PC 앱 연결 탭" width="420">
  <img src="docs/phone.png" alt="폰에서 본 PC 화면(가로)" width="420">
</p>

- **PC 앱(Windows)**: 트레이 상주, 시작 시 자동 실행, 설치 파일 하나로 설치
- **폰 앱(Android)**: APK 설치. 앱 없이 폰 브라우저로도 접속 가능
- **빠른 화면**: WebRTC(H.264 기본) 직결, 60fps, 화질 프리셋(속도·균형·화질)
- **조작**: 트랙패드·터치 두 가지 모드, 핀치 줌과 커서 따라가기, 한글 입력, 단축키 30개
- **실제 키보드·마우스**: 태블릿에 연결한 블루투스·USB 키보드와 마우스를 그대로 PC 입력으로 사용(화상 키패드 없음)
- **클립보드 동기화**: PC에서 복사하면 폰에도 복사, 폰 텍스트를 PC로 보내 바로 붙여넣기
- **파일 전송**: 폰 → PC 보내기, PC에서 복사한 파일이나 PC 창에 끌어다 놓은 파일을 폰으로 받기
- **멀티 모니터**: 폰에서 볼 모니터 선택·전환
- **외부 접속**: Tailscale 주소로 LTE·다른 Wi-Fi에서 연결, 외부 연결 알림·PIN·데이터 절약 화질
- **기기 페어링**: 처음 한 번 PC에서 허용, 이후 기기 키로 자동 인증

## 설치

[Releases](https://github.com/catdevdog/pc-remote/releases)에서 내려받는다.

| 파일 | 용도 |
| --- | --- |
| `PC-Remote-Setup-x.y.z.exe` | Windows 10/11 x64 설치 파일 |
| `pc-remote-x.y.z.apk` | Android 8.0 이상 |

1. PC에서 설치 파일 실행
    - 코드 서명이 없어서 SmartScreen이 막으면 `추가 정보 → 실행`
    - 첫 실행 때 Windows 방화벽 창이 뜨면 **개인·공용 네트워크 둘 다 허용**(핫스팟 어댑터가 공용으로 잡히는 경우가 많다)
2. 폰을 PC와 같은 Wi-Fi에 연결하거나 PC 모바일 핫스팟에 연결
3. 폰 앱 설치: PC 앱 `연결` 탭의 **폰 앱 설치** QR을 스캔하면 PC에서 바로 APK를 받는다(출처를 알 수 없는 앱 허용 필요)
    - 앱 없이 쓰려면 **브라우저로 접속** QR을 스캔하거나 `http://<PC IP>:8787` 접속
4. 폰 앱의 PC 목록에서 PC를 누르면 PC에 4자리 코드가 담긴 허용 창이 뜬다. 폰과 코드가 같은지 확인하고 `허용`
5. 다음부터는 목록에서 누르면 바로 연결된다

이전 버전에서 업그레이드할 때는 설치 파일을 그대로 실행하면 된다(설정·페어링 유지). 폰 앱도 PC 앱의 QR로 새 APK를 받아 덮어 설치한다.

방화벽 창을 놓쳤다면 관리자 PowerShell에서:

```powershell
New-NetFirewallRule -DisplayName "PC Remote" -Direction Inbound -Action Allow -Profile Any `
  -Program "$env:LOCALAPPDATA\Programs\pc-remote\PC Remote.exe"
```

WebRTC 영상은 임의의 UDP 포트로 들어오므로 포트 규칙이 아니라 프로그램 규칙으로 허용한다.

연결이 안 되면 방화벽, 공유기의 AP 격리·게스트 네트워크 여부, 폰이 모바일 데이터가 아니라 Wi-Fi로 붙어 있는지 확인한다.

## 외부에서 접속 (Tailscale)

[Tailscale](https://tailscale.com)은 기기끼리 암호화된 사설망(WireGuard)을 만들어 주는 서비스다(개인용 무료 플랜이 있다). 공유기 포트포워딩이나 서버가 필요 없다.

1. PC와 폰에 Tailscale을 설치하고 같은 계정으로 로그인
2. 집(같은 Wi-Fi)에서 폰 앱으로 PC에 한 번 연결. 앱이 PC의 Tailscale 주소(100.x)를 기억한다
3. 밖에서는 폰 Tailscale을 켠 채 PC 목록에서 누르면 된다. 같은 네트워크 주소가 응답하지 않으면 Tailscale 주소로 연결한다

- 외부 연결은 설정과 관계없이 PC에 항상 알림을 띄운다
- 외부 연결은 `절약` 화질(720p·30fps·2.5Mbps)로 시작한다. 설정에서 바꿀 수 있다
- 설정 `외부 접속 때 PIN 확인`을 켜면 외부 연결 때마다 PIN(숫자 4~8자리)을 한 번 더 묻는다
- 설정 `외부 접속 허용`을 끄면 Tailscale 주소로 들어오는 연결을 모두 거부한다
- 브라우저로도 `http://<PC의 100.x 주소>:8787`로 접속할 수 있다

## 파일 전송

- 폰 → PC: 툴바 `파일` → `파일 보내기`. PC의 `다운로드\PC Remote` 폴더에 저장된다(설정에서 변경). 같은 이름이 있으면 `이름 (1).확장자`로 저장
- PC → 폰
    - PC 탐색기에서 파일을 고르고 복사(Ctrl+C, 폰 단축키 `복사` 버튼도 가능) → 폰 `파일` → `PC에서 복사한 파일 받기`
    - 또는 PC 앱 창에 파일을 끌어다 놓거나 `폰으로 파일 보내기`
    - 앱은 폰의 `다운로드/PC Remote`에 저장하고 `열기`로 바로 연다. 브라우저 접속은 브라우저 다운로드로 받는다(512MB까지)
- 한 번에 한 파일씩 순서대로 보낸다. 폴더는 아직 보낼 수 없다
- 폰은 PC의 아무 파일이나 열람할 수 없다. 사용자가 PC에서 복사하거나 끌어다 놓은 파일만 보낸다

## 조작

| 제스처 | 트랙패드 모드(기본) | 터치 모드 |
| --- | --- | --- |
| 한 손가락 이동 | 커서 상대 이동 | 그 위치에서 드래그 |
| 탭 | 좌클릭 | 그 위치 좌클릭 |
| 길게 누름 | 누른 채 이동하면 드래그 | 그 위치 우클릭 |
| 두 손가락 탭 | 우클릭 | 우클릭 |
| 두 손가락 이동 | 스크롤 | 스크롤(확대 중이면 화면 이동) |
| 두 손가락 벌리기/모으기 | 확대/축소(최대 5배) | 확대/축소 |
| 세 손가락 탭 | 툴바 열기/닫기 | 툴바 열기/닫기 |

툴바:

- `키보드`: 폰 키보드로 입력. 한글은 조합이 끝난 글자 단위로 들어간다. 가로 화면에서 키보드를 열면 커서 주변을 자동 확대
- `단축키`: Esc, Tab, Enter, 방향키, 한/영, 복사·붙여넣기, Alt+Tab, Win, 작업 관리자, 화면 캡처 등
- `클립보드`: PC 클립보드 받기, 폰 텍스트 보내기(보내고 바로 붙여넣기 가능)
- `파일`: 파일 보내기·받기와 전송 목록
- `모니터`: 모니터가 2개 이상일 때 나타난다. 볼 모니터를 고른다
- `확대`: 커서 주변 2배 ↔ 원래 크기. 트랙패드 모드에서는 커서를 따라 화면이 움직인다
- `화질`: 절약(2.5Mbps·1280·30fps) / 속도(6Mbps·1280) / 균형(15Mbps·1920) / 화질(25Mbps·2560, 글자 선명)

### 실제 키보드·마우스

태블릿이나 폰에 블루투스·USB 키보드와 마우스를 연결하면 앱이 감지해 바로 PC 입력으로 쓴다. 툴바 `키보드` 키의 표시등이 켜진다.

- 키보드: 입력칸에 포커스를 두지 않고 키를 직접 받으므로 화상 키패드가 뜨지 않는다. 물리 키 위치(스캔 코드)로 보내서 수정키 조합, 기능키, 숫자패드가 그대로 동작한다. 한글은 PC에서 한/영으로 바꿔 입력한다(오른쪽 Alt = 한/영, 오른쪽 Ctrl = 한자. 영문 키보드라면 설정에서 끈다)
- 마우스: 포인터 위치가 PC 커서 위치다. 왼쪽·오른쪽·가운데 버튼과 휠을 그대로 보낸다. 기본으로 폰 포인터를 숨기고 PC 커서만 보여 준다
- Win 키, Alt+Tab 같은 일부 조합은 안드로이드가 먼저 가져갈 수 있다. 그럴 땐 `단축키` 줄을 쓴다
- 브라우저 접속에서는 장치 목록을 알 수 없어 첫 키 입력·마우스 움직임으로 감지한다

## PC 앱

- 창을 닫으면 트레이로 숨는다. 완전 종료는 트레이 메뉴 `종료`
- 탭: 연결(현재 세션, 파일 전송, Tailscale 상태, 접속 QR), 기기(페어링한 폰 이름 변경·삭제), 설정, 진단(로그·webrtc-internals·지연 측정 시계)
- 설정: Windows 시작 시 자동 실행, 숨긴 채 시작, 클립보드 동기화, 기본 화질, 코덱(H264·VP8·VP9·AV1), 연결 알림, 외부 접속(허용·화질·PIN), 파일(받기·저장 폴더)
- 데이터 위치: `%APPDATA%\PC Remote\`
  - `pc-remote.json` 설정(외부 접속 PIN은 확인값만 DPAPI로 암호화해 저장)
  - `devices.json` 페어링 기기 키(Windows DPAPI로 암호화)
  - `logs\agent.log` 로그

## 보안

- 사설 IP(10/8, 172.16/12, 192.168/16, 100.64/10)에서 온 요청만 받는다
- 첫 연결은 PC 화면에서 직접 허용해야 한다. 허용하면 폰마다 32바이트 키를 발급한다
- 이후 연결은 HMAC-SHA256 챌린지-응답으로 인증한다. 키 자체는 네트워크로 오가지 않는다
- WebRTC SDP의 DTLS 지문에 같은 키로 서명하고 검증해 중간자 공격을 막는다
- 외부(Tailscale) 연결은 기기 키에 더해 PIN을 요구할 수 있다. PIN도 원문 대신 HMAC으로 확인한다
- 인증·PIN 5회 실패 시 1분 잠금. 기기는 PC 앱 `기기` 탭에서 언제든 삭제할 수 있다
- 시그널링은 평문 WebSocket이므로 신뢰할 수 있는 네트워크에서 쓴다. 영상·입력은 WebRTC(DTLS-SRTP)로 암호화된다

## 알려진 한계

- UAC 동의 창·잠금 화면·Ctrl+Alt+Del 화면은 조작할 수 없다(Windows 보안 데스크톱)
- 관리자 권한으로 실행한 창에는 입력이 들어가지 않는다(UIPI)
- 외부 접속은 Tailscale(또는 100.64.0.0/10 대역을 쓰는 VPN)이 필요하다. 꺼진 PC 깨우기(Wake-on-LAN)는 아직 없다
- 파일은 한 번에 하나씩 보내고, 폴더는 보낼 수 없다
- PC 오디오는 전송하지 않는다
- 설치 파일·APK에 정식 코드 서명이 없다. 릴리스 APK는 디버그 키로 서명되어 있어 다른 경로로 빌드한 APK와는 덮어쓰기 설치가 안 된다

## 개발

요구 사항: Windows 10/11 x64, Node.js 24 이상

```powershell
git clone https://github.com/catdevdog/pc-remote.git
cd pc-remote
npm install
npm start           # 폰 클라이언트·PC 앱 빌드 후 실행
npm run smoke       # 폰 없이 PC 단독 점검(임시 설정 폴더 사용)
npm run typecheck
```

### 설치 파일 빌드

```powershell
node apps\agent\scripts\package-win.mjs
```

- 결과: `apps\agent\release\PC-Remote-Setup-<version>.exe`
- `apps\mobile\release\pc-remote.apk`가 있으면 설치 파일에 함께 넣는다. PC 앱이 이 APK를 폰에 배포한다
- Linux에서도 빌드된다(언인스톨러를 Wine 없이 설치 파일에서 직접 꺼냄, `scripts/run-builder.cjs`)

### Android APK 빌드

`build-apk.bat` 실행. 필요한 것: JDK 21 이상(Android Studio 내장 JDK를 먼저 찾음), Android SDK(`%LOCALAPPDATA%\Android\Sdk`).

- 결과: `apps\mobile\release\pc-remote.apk`
- 로그: `logs\apk-*.log`
- 첫 빌드는 Gradle과 SDK 구성 요소를 내려받아 몇 분 걸린다

### 구조

```
packages/protocol    공용 메시지 타입·상수·인증 페이로드
apps/client          폰 UI(React + Vite). APK와 브라우저 접속에 같이 쓴다
  src/connection.ts    시그널링·인증·WebRTC 수신·DataChannel
  src/gestures.ts      터치 제스처(트랙패드·터치·핀치), 실제 마우스
  src/keyboard.ts      화상 키패드(한글 조합)
  src/hardware.ts      실제 키보드(물리 키 코드)
  src/view.ts          확대·이동·커서 따라가기
  src/files.ts         파일 전송(보내기·받기)
  src/platform.ts      앱/브라우저 차이(PC 탐색, 화면 켜짐 유지, 클립보드)
  src/screens/         Home(PC 목록), Remote(원격 화면)
apps/mobile          Capacitor Android 프로젝트(UDP 탐색·화면 켜짐 유지·입력 장치 감지 네이티브 플러그인)
apps/agent           PC 앱(Electron)
  src/main.ts          트레이·창·세션·설정·로그
  src/server.ts        HTTP(클라이언트·APK·/api/info) + WebSocket 시그널링·페어링·인증
  src/devices.ts       페어링 기기 저장(DPAPI)
  src/discovery.ts     UDP 탐색 응답
  src/files.ts         파일 받기(저장)·보내기 대기열
  src/clipboard-files.ts  PC에서 복사한 파일 목록(CF_HDROP)
  src/tailscale.ts     Tailscale 설치·연결 상태
  src/capture.ts       숨김 창: 화면 캡처 → WebRTC 송신, 화질 프리셋, 모니터 전환
  src/capture-files.ts 숨김 창: 파일 채널
  src/input-win.ts     SendInput 입력 주입(koffi, 실제 키보드는 스캔 코드)
  static/              PC 앱 창(panel.css가 공통 스타일)
  scripts/             설치 파일 빌드
scripts/fonts.mjs    IBM Plex Sans KR 글꼴을 폰 화면·PC 앱에 넣는다(빌드 때 자동 실행)
```

포트: TCP 8787(HTTP·WebSocket), UDP 8788(PC 탐색), WebRTC 미디어는 임의 UDP.
DataChannel: `move`(커서 이동, 재전송 없음), `input`(클릭·키·제어), `file`(파일 전송).

환경 변수(개발용):

| 변수 | 설명 |
| --- | --- |
| `PCR_PORT` | 서버 포트(기본 8787) |
| `PCR_CLIENT_DIR` | 클라이언트 빌드 폴더 경로 |
| `PCR_ENABLE_FEATURES` | Chromium `--enable-features`에 넘길 값 |

## 라이선스

[MIT](LICENSE). 포함한 글꼴 IBM Plex Sans KR은 SIL Open Font License 1.1을 따른다.
