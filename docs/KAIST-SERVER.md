# 맥 미니에서 KAIST 인증하기

항상 켜진 맥 미니가 기존 Kaikey 등록 키로 인증 요청을 처리합니다.
다른 컴퓨터나 휴대폰에서 KAIST 로그인을 시작한 뒤, **Telegram 봇에 로그인 화면의
두 자리 숫자만 보내면** 승인됩니다. 선택적으로 개인 웹 승인 페이지도 사용할 수 있습니다.
맥북이나 Safari를 켜둘 필요가 없습니다. KAIST 요청은 숫자를 보낼 때만 조회합니다.

현재 버전은 KAIST의 legacy push 등록 한 개를 지원합니다. 고려대 이메일 OTP,
FIDO UAF 등록, 푸시 알림, 로그인 기기의 숫자 자동 전달은 지원하지 않습니다.
브라우저 확장의 기존 기능은 그대로 사용할 수 있습니다.

## Telegram으로 전환하기 (이미 서버를 설정한 경우)

기존 KAIST 등록을 그대로 사용합니다. 로그인하는 기기에는 Kaikey나 Tailscale이
필요 없으며, Telegram 앱 또는 Telegram Web에서 본인 계정으로 봇에게 숫자를 보냅니다.
맥 미니는 인터넷에 연결되어 있어야 합니다. Telegram 연결은 서버에서 보내는
HTTPS long polling을 사용하므로 공개 웹 주소나 Funnel도 필요 없습니다.

새 서버 묶음을 맥 미니에 옮겨 압축을 푼 다음 해당 폴더에서 실행합니다:

```sh
node server/cli.mjs telegram-setup
```

1. 본인 전용 봇의 BotFather 토큰을 터미널에 붙여넣고 Enter를 누릅니다.
   입력 내용은 표시되지 않습니다. 채팅이나 명령줄 인수에 토큰을 적지 않습니다.
2. 터미널에 출력된 1회용 Telegram 링크를 본인의 Telegram으로 열고 **Start/시작**을 누릅니다.
3. 터미널에 표시된 Telegram 계정이 본인인지 확인하고 `y`를 입력합니다.
4. 같은 폴더에서 `node server/cli.mjs install-agent`를 실행해 업데이트하고 재시작합니다.

연결 링크는 5분 뒤 만료됩니다. 봇은 Kaikey 전용으로 사용합니다. 다른 프로그램이 같은
봇으로 `getUpdates`를 실행 중이면 충돌하므로 그 프로그램을 중지해야 합니다.
기존 webhook이 있는 봇은 설정을 바꾸지 않고 연결을 거절합니다.
이미 연결한 봇을 교체할 때는 기존 Kaikey 서비스를 잠시 중지합니다.
그 과정에서 취소했다면 `install-agent`로 서비스를 다시 시작합니다.

이후 KAIST 로그인 화면에 `37`이 뜨면 봇과의 개인 채팅에 `37`만 보내세요.
성공 시 "승인했습니다"라고 답장합니다. 숫자가 다르거나 요청이 없으면 승인하지 않고
이유를 답장합니다. `07`처럼 앞에 0이 있는 숫자는 `7`로 보내도 됩니다.

연결한 Telegram 사용자 ID와 개인 채팅 ID를 모두 검증합니다. 단체방, 전달·수정·자동
발송 메시지, 다른 사람의 메시지, 60초 넘은 메시지는 무시합니다. 서버가 꺼져 있는
동안 쌓인 메시지는 재시작 시 버리므로 **시작 후 숫자를 새로 보내야 합니다.**
숫자 전송과 답장은 Telegram 서버를 거치며 봇 채팅은 종단간 암호화된 비밀대화가
아닙니다. KAIST 비밀번호나 기기 개인 키는 Telegram으로 보내지 않습니다.

Telegram 연결 시 웹 승인 서버는 재시작 후 꺼집니다. 이 서비스용으로 열었던
8443 Funnel도 더 이상 필요 없다면 해당 포트만 닫을 수 있습니다:

```sh
/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --bg --https=8443 off
```

다른 서비스가 사용하는 443 설정은 그대로 유지합니다.
Telegram 설정과 토큰도 기존 개인 설정 파일(권한 `600`)에 저장되며 로그에는 남기지 않습니다.
실제 Telegram/KAIST 승인은 연결 후 직접 확인해야 합니다.

아직 KAIST 등록을 가져오지 않았다면 아래 1~2단계를 먼저 진행한 뒤
`telegram-setup`과 `install-agent`를 실행하면 됩니다. 웹 승인용 3~4단계는 선택 사항입니다.

## 1. 서버 파일을 맥 미니에 옮기기

소스가 있는 컴퓨터에서:

```sh
pnpm server:package
```

`build/kaikey-server.tar.gz`를 AirDrop 등으로 맥 미니에 옮겨 압축을 풉니다.
맥 미니에는 **Node.js 22 이상**만 있으면 됩니다. 의존성 설치나 Safari는 필요 없습니다.
터미널에서 압축을 푼 `kaikey-server` 폴더로 이동하고 확인합니다:

```sh
node --version
node server/cli.mjs --help
```

소스 저장소에서 직접 실행하려면 `pnpm install`과 `pnpm server:build` 후
아래의 동일한 `node server/cli.mjs …` 명령을 사용합니다.

## 2. 기존 Kaikey 등록 가져오기

1. 현재 Safari의 Kaikey에서 **Export to another device**를 선택합니다.
2. 내보내기 암호를 설정하고 **Generate → Copy text**를 누릅니다.
3. 복사한 문자열을 일반 텍스트 파일 `kaikey-export.txt`로 저장해 맥 미니로 옮깁니다.
   TextEdit에서는 **포맷 → 일반 텍스트 만들기**를 사용합니다.
4. 맥 미니에서 실행합니다. 호스트 이름은 Tailscale의 맥 미니 기기 이름으로 바꿉니다:

```sh
node server/cli.mjs setup \
  --import ~/Downloads/kaikey-export.txt \
  --origin https://YOUR-MINI.YOUR-TAILNET.ts.net
```

내보내기 암호를 터미널에 입력합니다. 입력 내용은 표시되지 않습니다.
암호를 명령줄 인수에 적거나 채팅으로 보낼 필요가 없습니다.

서버는 등록 키를 `~/Library/Application Support/Kaikey Server/config.json`에
저장합니다. 상주 실행을 위해 **복호화한 개인 키가 이 파일에 보관**되며,
폴더 권한은 `700`, 파일 권한은 `600`으로 제한합니다. 저장소에는 들어가지 않습니다.
가져오기 후 옮긴 내보내기 파일은 삭제할 수 있습니다.
등록을 복사한 것이므로 서버와 확장은 KAIST 측에서 같은 인증 기기로 취급됩니다.
동시에 여러 로그인을 진행하지 말고, 현재 로그인 화면의 숫자를 확인하세요.

## 3. Tailscale HTTPS 연결과 자동 실행

맥 미니 터미널에서, 실행 중인 다른 서비스의 Serve 설정을 먼저 확인합니다:

```sh
tailscale serve status
```

이미 HTTPS 443의 `/`를 다른 서비스가 사용 중이면 아래 명령으로 덮어쓰지 않습니다.
예를 들어 `tailscale serve --bg --https=8443 http://127.0.0.1:3210`으로 별도 포트를
사용하고, setup의 `--origin`에도 `https://YOUR-MINI.YOUR-TAILNET.ts.net:8443`을 지정합니다.

기존 설정이 없다면:

```sh
tailscale serve --bg http://127.0.0.1:3210
node server/cli.mjs install-agent
node server/cli.mjs show-token
```

macOS 앱 설치 방식에 따라 `tailscale` 대신 다음 경로를 사용합니다:

```sh
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg http://127.0.0.1:3210
```

Serve가 HTTPS 활성화를 위한 링크를 표시하면 해당 Tailscale 설정을 완료합니다.
출력된 HTTPS 주소가 setup에 입력한 origin과 같은지 확인하세요. 접속 키는
비밀번호 관리자에 저장합니다. URL 쿼리나 로그에는 넣지 않습니다.

서버는 `127.0.0.1:3210`에만 열립니다. Tailscale Serve가 HTTPS를 제공하며
Tailscale에 연결되고 해당 기기에 접근 권한이 있는 기기에서 접속할 수 있습니다.
공유기 포트 포워딩이나 공개 인터넷용 `tailscale funnel`은 필요 없습니다.

LaunchAgent는 사용자 로그인 시 시작하고 프로세스가 종료되면 재시작합니다.
실행 파일은 Application Support 아래에 복사하므로 원본 압축 해제 폴더를 옮겨도 됩니다.
**재부팅 후 사용자 로그인 전에는 실행되지 않습니다.** 맥 미니는 전원을 켜두고
시스템 설정에서 디스플레이가 꺼져도 자동으로 잠자지 않도록 설정하세요.
화면 잠금과 디스플레이 끄기는 괜찮습니다. Tailscale도 재시작 후 연결되는지 확인합니다.
Node 설치 경로가 변경되는 업데이트 후에는 원본 또는 설치된 runtime 폴더에서
`install-agent`를 다시 실행합니다.

## 4. 실제 로그인

1. 휴대폰이나 다른 컴퓨터에서 Tailscale을 연결합니다.
2. KAIST 로그인을 시작하고 인증 화면의 두 자리 숫자를 확인합니다.
3. 맥 미니의 HTTPS 승인 페이지를 엽니다. 북마크해두면 편합니다.
4. 접속 키와 두 자리 숫자를 입력하고 **이 로그인 승인**을 누릅니다.
5. 원래 로그인 화면으로 돌아가 완료 여부를 확인합니다.

접속 키는 요청할 때마다 검증합니다. 선택한 경우에만 탭의 세션 저장소에 기억하며,
탭을 닫으면 지워집니다(브라우저의 탭/세션 복원 시 복원될 수 있습니다).
서버는 숫자가 일치할 때만 승인하고, 1분에 최대 3번 시도할 수 있습니다.
틀린 접속 키는 서버 전체에서 1분에 5번까지 허용하며 이후 잠시 차단합니다.
이미 승인했거나 승인 중 통신이 끊긴 요청은 10분 동안 재전송하지 않습니다.
이 중복 방지 정보는 메모리에만 있으므로 서버 재시작 시 초기화됩니다.

## 관리

설치된 런타임 위치에서 관리 명령을 실행할 수 있습니다:

```sh
cd "$HOME/Library/Application Support/Kaikey Server/runtime"
node server/cli.mjs rotate-token
launchctl kickstart -k "gui/$(id -u)/com.kaikey.server"
node server/cli.mjs show-token
```

설정을 바꾸거나 키를 교체한 뒤에는 반드시 재시작합니다. 새 서버 코드로 업데이트하려면
새 번들을 풀고 그 폴더에서 `install-agent`를 다시 실행합니다.

로그에는 시작 주소와 실행 오류만 남기고 인증 숫자·개인 키·접속 키는 기록하지 않습니다:

```sh
tail -n 30 "$HOME/Library/Application Support/Kaikey Server/logs/error.log"
launchctl print "gui/$(id -u)/com.kaikey.server"
```

자동 실행 제거:

```sh
node server/cli.mjs uninstall-agent
```

설정과 등록 키는 별도로 남습니다. 완전히 삭제하려면 자동 실행을 제거한 다음
Application Support의 `Kaikey Server` 폴더를 삭제합니다. Tailscale Serve도 이
서비스를 위해 추가한 포트만 끕니다(443의 경우 `tailscale serve --https=443 off`).
KAIST 측 등록 자체를 폐기하려면 KAIST 인증 기기 목록에서도 제거합니다.

## 검증 범위

로컬 자동 테스트는 암호화된 확장 내보내기 가져오기, 파일 권한, 숫자 일치,
인증 키·Origin·Host 검증, 요청 제한, 동시 승인·중복 승인 차단을 검증합니다.
Telegram은 계정·채팅 검증, 숫자 전달과 승인 결과, 페어링, 오래된 메시지·중복·전달 메시지
차단, 응답 전송 실패 시 승인 재시도 금지, Telegram 오류의 토큰 비노출을 검증합니다.
실제 KAIST 로그인과 맥 미니의 Tailscale/launchd 실행은 배포 후 별도 확인이 필요합니다.

참고: [Tailscale Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve),
[Serve 예제](https://tailscale.com/docs/reference/examples/serve),
[Telegram Bot API](https://core.telegram.org/bots/api).
