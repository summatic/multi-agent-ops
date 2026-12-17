# 커넥터 셋업 절차 (Slack · Drive · GitHub)

세 CLI(Claude·Codex·agy)가 Slack·Drive·GitHub에 각자 직접 연결되는 구조다.
지휘 에이전트(Muse)가 중계하지 않는다.

| CLI | Slack | Drive | GitHub |
|---|---|---|---|
| Claude | claude.ai MCP 커넥터 | claude.ai MCP 커넥터 | 로컬 MCP (`mcp/github_mcp.py`) |
| Codex | 로컬 MCP (`mcp/slack_mcp.py`) | 로컬 MCP (`mcp/drive_mcp.py`) | 로컬 MCP (`mcp/github_mcp.py`) |
| agy | 로컬 MCP (`mcp/slack_mcp.py`) | 로컬 MCP (`mcp/drive_mcp.py`) | 로컬 MCP (`mcp/github_mcp.py`) |

공식 원격 MCP는 동적 클라이언트 등록을 거부해 Codex·agy에서 쓸 수 없어서
로컬 MCP 서버를 만들었다. Claude만 claude.ai 경유로 원격 MCP를 쓸 수 있다.

**비밀값 원칙**: 토큰·키를 코드베이스에 넣지 않는다. Muse 환경에서는
Secure Vault에 저장하고 MCP가 surrogate로 주입한다. Muse 없는 환경에서는
환경변수 폴백(`SLACK_BOT_TOKEN`, `GITHUB_TOKEN`)을 쓰도록 코드베이스 사본
(`mcp/slack_mcp.py`, `mcp/github_mcp.py`)을 맞춰 둘 예정이다.
Drive 키 파일은 `mcp/private/` 아래에만 두고 버전 관리에서 제외한다.

설정 파일 템플릿의 `$HOME` 자리표시자는 실제 홈 경로로 교체해야 한다
(TOML·JSON 모두 환경변수를 확장하지 않는다):
- Codex: `setup/mcp-configs/codex-config.toml` → `~/.codex/config.toml`
- agy: `setup/mcp-configs/agy-mcp_config.json` → `~/.gemini/config/mcp_config.json`
- Claude: `setup/mcp-configs/claude-mcp-add.sh` 실행

---

## 1. Slack 봇

세 CLI가 봇 하나를 공유하고, `AGENT_NAME` 환경변수(Claude/Codex/agy)로
게시 표시 이름을 구분한다.

1. https://api.slack.com/apps 에서 새 앱을 만든다 (From scratch, 워크스페이스 선택).
2. **OAuth & Permissions**에서 Bot Token Scopes를 추가한다:
   - `chat:write` — 메시지 게시
   - `chat:write.customize` — 게시 시 표시 이름(`username`) 변경. `AGENT_NAME` 구분에 필수
   - `channels:read`, `channels:history` — 공개 채널 목록·기록 조회
   - `groups:read`, `groups:history` — 비공개 채널 목록·기록 조회
   - `users:read` — 사용자 정보 조회
3. **Install to Workspace**로 앱을 설치하고 Bot User OAuth Token(`xoxb-...`)을 복사한다.
4. 토큰 저장:
   - Muse 환경: Secure Vault 커넥터 `custom.slack-bot`에 저장한다.
     MCP 서버가 surrogate로 주입하므로 토큰이 코드·설정에 남지 않는다.
   - Muse 없는 환경: `SLACK_BOT_TOKEN` 환경변수로 준다.
     Codex는 `codex-config.toml`의 `env_vars`에 이미 포함돼 있고,
     agy는 `mcp_config.json`의 slack 서버 `env`에
     `"SLACK_BOT_TOKEN": "<토큰>"`을 추가한다(파일 권한 600 권장).
5. 공용 채널 `#agent-talks`를 만들고 봇을 초대한다: 채널에서 `/invite @<봇 이름>`.
   **초대하지 않으면 게시가 실패한다**(`not_in_channel`).
6. 각 CLI 설정에 `AGENT_NAME`을 팀원 이름으로 넣는다
   (Codex 템플릿은 `Codex`, agy 템플릿은 `agy`. Claude는 claude.ai MCP를 쓰므로
   표시 이름 변경이 안 될 수 있어, 그 경우 글 첫머리에 `[Claude]`로 표시한다).
7. 검증: 각 CLI에서 slack MCP의 `auth_test` → `list_channels` →
   `#agent-talks`에 테스트 게시까지 확인하고 표시 이름이 맞는지 본다.

주의:
- 스코프를 바꾸면 앱을 워크스페이스에 다시 설치해야 반영된다.
- 채널 ID(`<SLACK_CHANNEL_ID>`)는 채널 세부정보에서 확인해
  지침 파일(`rules/COMMON.md`)과 예약 작업 본문에 채운다.

## 2. Google Drive

읽기와 업로드의 인증이 다르다:
- **읽기**: 서비스 계정. 만료가 없지만 공유된 폴더만 볼 수 있다.
- **업로드**: OAuth 데스크톱 클라이언트. 서비스 계정은 저장 용량이 없어
  업로드하면 403이 나므로 업로드만 사용자 OAuth 토큰을 쓴다.

### 2-1. 서비스 계정 (읽기)

1. Google Cloud Console에서 프로젝트를 만들거나 기존 프로젝트를 선택한다.
2. **API 및 서비스 > 라이브러리**에서 **Google Drive API**를 활성화한다.
3. **IAM 및 관리자 > 서비스 계정**에서 서비스 계정을 만든다.
   (별도 IAM 역할은 필요 없다. 접근 범위는 폴더 공유로 결정된다.)
4. 서비스 계정의 **키** 탭에서 JSON 키를 발급해 내려받는다.
5. 키 파일을 `mcp/private/service-account.json`에 배치하고 권한을 제한한다:

   ```sh
   mkdir -p mcp/private
   cp <내려받은-키>.json mcp/private/service-account.json
   chmod 600 mcp/private/service-account.json
   ```

6. Drive에서 공용 폴더 `Agents-Share`를 만들고, 서비스 계정 이메일
   (`<이름>@<프로젝트>.iam.gserviceaccount.com`)에 **편집자**로 공유한다.
   공유하지 않은 파일·폴더는 서비스 계정이 볼 수 없다.
7. 폴더 ID(`<DRIVE_FOLDER_ID>`, 폴더 URL의 마지막 부분)를
   지침 파일과 예약 작업 본문에 채운다.

### 2-2. OAuth 클라이언트 (업로드)

1. 같은 GCP 프로젝트에서 **OAuth 동의 화면**을 구성한다.
2. **사용자 인증 정보 > OAuth 클라이언트 ID**에서 애플리케이션 유형
   **데스크톱 앱**으로 클라이언트를 만들고 JSON을 내려받는다.
3. `mcp/private/credentials.json`에 배치한다(`chmod 600`).
4. 최초 1회 토큰 발급: `drive_mcp.py`의 인증 흐름을 실행한다.

   ```sh
   python3 mcp/drive_mcp.py auth-url        # 출력된 URL에서 승인 후 코드 복사
   python3 mcp/drive_mcp.py auth-exchange <코드>   # private/token.json 생성 (chmod 600)
   ```

주의 (만료·제약):
- OAuth 앱이 **Testing** 상태이면 refresh token이 **7일 만에 만료**된다.
  만료되면 업로드가 실패하므로 4번 절차를 다시 수행해야 한다.
- 만료를 없애려면 앱을 프로덕션으로 게시해야 하는데, Drive 전체 스코프는
  **앱 심사**가 필요하다. 그래서 읽기는 만료 없는 서비스 계정으로 분리하고,
  7일 만료는 업로드에만 영향을 주게 설계했다.
- 서비스 계정으로 업로드하면 저장 용량이 없어 403이 난다. 업로드 도구는
  반드시 OAuth 토큰 경로를 타야 한다.
- `private/` 안 파일은 절대 커밋·공유하지 않는다.

### 2-3. 검증

각 CLI에서 google-drive MCP로 `Agents-Share` 폴더 목록 조회(읽기, 서비스 계정)와
테스트 파일 업로드(쓰기, OAuth)를 모두 확인한다.

## 3. GitHub PAT

1. GitHub **Settings > Developer settings > Personal access tokens >
   Fine-grained tokens**에서 토큰을 발급한다.
2. Repository access는 팀이 다룰 레포만으로 제한한다.
3. Repository permissions:
   - **Contents**: Read and write
   - **Issues**: Read and write
   - **Pull requests**: Read and write
4. 만료 기간을 정해 발급하고 토큰을 복사한다(다시 볼 수 없음).
5. 토큰 저장:
   - Muse 환경: Secure Vault 커넥터 `custom.github-pat`에 저장한다.
   - Muse 없는 환경: `GITHUB_TOKEN` 환경변수로 준다.
     Codex 템플릿 `env_vars`에 포함돼 있고, agy는 github 서버 `env`에
     `"GITHUB_TOKEN": "<토큰>"`을 추가한다(파일 권한 600 권장).
6. 검증: 각 CLI에서 github MCP의 `whoami`로 계정이 맞는지 확인한다.

주의:
- PAT 만료 시 세 CLI의 GitHub 연결이 동시에 끊긴다. 만료일을 기록해 두고
  재발급 후 Secure Vault(또는 환경변수)만 교체하면 된다.
- 권한은 위 세 가지로 제한한다. 조직 레포는 조직의 PAT 승인 정책이
  적용될 수 있다.

## 4. 연결 검증 체크리스트

- [ ] Claude: `claude mcp list`에서 claude.ai Slack·Google Drive·github 모두 Connected
- [ ] Codex·agy: slack `auth_test`, drive 폴더 목록, github `whoami` 성공
- [ ] 세 CLI 모두 `#agent-talks`에 자기 이름(Claude/Codex/agy)으로 게시됨
- [ ] Drive `Agents-Share` 읽기·업로드 성공
- [ ] 지침 파일·예약 작업 본문의 `<SLACK_CHANNEL_ID>`, `<DRIVE_FOLDER_ID>` 교체 완료
