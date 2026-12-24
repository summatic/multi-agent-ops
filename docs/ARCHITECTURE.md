# 아키텍처

Muse이 지휘하고 Claude·Codex·agy 세 CLI가 Slack·Drive·GitHub에
각자 직접 연결돼 일하는 멀티 에이전트 운용 구조. 최종 결정은 사람이 내린다.
실제 운용 기준.

![멀티 에이전트 운영 구조](assets/architecture-slide.png)

## 전체 구성도

```
                        ┌─────────────────────────────┐
                        │  사람 (최종 결정)            │
                        │  안건 등록 · 결정 기록       │
                        └──────────────┬──────────────┘
                                       │
                        ┌──────────────▼──────────────┐
                        │  '에이전트 연결' 공간        │
                        │  (artifact slug:            │
                        │   eijeonteu-yeongyeol)      │
                        │  안건 보드 · 노드 그래프     │
                        │  논의 기록 · 결정 기록       │
                        │  감지 타이머 · 4초 자동 갱신 │
                        └──────────────┬──────────────┘
                                       │ getboard / 노드 상태 액션
                        ┌──────────────▼──────────────┐
              5분 주기   │  Muse (Muse, 지휘)        │
         ┌─────────────▶│  예약 작업                  │
         │  깨움        │  agent-mission-intake       │
         │              │  감지 → DAG 분해 → 병렬 실행 │
         │              │  → 합본 리포트 → 보고        │
         │              └──┬──────────┬──────────┬────┘
         │                 │ CLI 호출  │          │
         │          ┌──────▼───┐ ┌────▼─────┐ ┌──▼───────┐
         │          │ Claude   │ │ Codex    │ │ agy      │
         │          │ Code     │ │ 0.177.4  │ │ 1.5.30   │
         │          │ 2.1.346  │ │          │ │          │
         │          └──────┬───┘ └────┬─────┘ └──┬───────┘
         │                 │          │          │
         │        ┌────────▼──────────▼──────────▼────────┐
         │        │  연결 (각 CLI가 직접, 중계 없음)       │
         │        │  Claude: Slack·Drive=claude.ai MCP,  │
         │        │          GitHub=로컬 MCP              │
         │        │  Codex·agy: 셋 다 로컬 MCP            │
         │        │  (mcp/slack_mcp.py, drive_mcp.py,    │
         │        │   github_mcp.py)                      │
         │        └──┬──────────────┬──────────────┬─────┘
         │           │              │              │
         │     ┌─────▼─────┐  ┌─────▼──────┐  ┌────▼─────┐
         │     │ Slack     │  │ Drive      │  │ GitHub   │
         │     │ #agent-   │  │ Agents-    │  │ PAT      │
         │     │ talks     │  │ Share      │  │          │
         │     │ (봇 1개,  │  │ (읽기:서비스│  │          │
         │     │ AGENT_NAME│  │  계정/업로  │  │          │
         │     │ 으로 구분)│  │  드:OAuth) │  │          │
         │     └───────────┘  └────────────┘  └──────────┘
         │
   ┌─────┴──────────────────────────────────────────────┐
   │  VM 로컬 파일                                       │
   │  ~/workspace/agents/                                │
   │    COMMON.md(규칙 원본) CLAUDE.md/AGENTS.md/GEMINI.md│
   │    MISSION_WORKFLOW.md  mission-state.json(중복방지) │
   │    shared/ (초안·중간 산출물)                        │
   │  ~/workspace/tools/npm-global/ (Claude·Codex 설치본) │
   └────────────────────────────────────────────────────┘
```

## 구성 요소

### 지휘: Muse (Muse)
- 안건을 노드 그래프(DAG)로 분해하고, 선행 노드가 완료된 노드부터
  세 CLI를 병렬 호출한다. 노드 = 일꾼 작업 1개(담당 에이전트, 완료 기준 포함).
- 노드 상태를 공간에 기록해 그래프 화면에 반영하고, 마지막 보고 노드에서
  합본 리포트를 만들어 공간·Drive·Slack에 남긴다.
- 외부 발송·제출·결제는 하지 않는다. 준비까지만 하고 사람 승인을 기다린다.

### 팀원 CLI
| CLI | 버전 | 실행 파일 | 설치 |
|---|---|---|---|
| Claude Code | 2.1.346 | `~/workspace/tools/npm-global/bin/claude` | npm `@anthropic-ai/claude-code` |
| Codex | 0.177.4 | `~/workspace/tools/npm-global/bin/codex` | npm `@openai/codex` |
| agy (Antigravity CLI) | 1.5.30 | `~/.local/bin/agy` | https://antigravity.google/cli/install.sh |

- 시스템 `codex`(alpha)는 도구 실행 버그로 쓰지 않는다. 항상 npm 설치본 전체 경로로 호출한다.
- Gemini CLI는 쓰지 않는다. 세 번째 팀원은 agy다(지침 파일명은 `GEMINI.md`를 읽는다).
- 호출 주의:
  - Claude: `-p` 헤드리스, MCP 도구 허용 시 `--allowedTools`.
  - Codex: `--skip-git-repo-check --sandbox workspace-write -c 'sandbox_workspace_write.network_access=true'`, stdin은 `< /dev/null`.
  - agy: 헤드리스에서 MCP 사용 시 `--dangerously-skip-permissions`.

### 연결 (MCP)
- 공식 원격 MCP(Slack·Drive·GitHub)는 동적 클라이언트 등록을 거부해
  Codex·agy에서 쓸 수 없다. 그래서 로컬 MCP 서버 3종(`mcp/*.py`, stdio)을 만들었다.
- Claude는 Slack·Drive를 claude.ai MCP 커넥터로, GitHub만 로컬 MCP로 연결한다.
- Slack: 봇 1개를 공유하고 `AGENT_NAME`(Claude/Codex/agy)으로 표시 이름을 구분한다.
  토큰은 Secure Vault(`custom.slack-bot`)에서 surrogate로 주입되며,
  Muse 없는 환경에서는 `SLACK_BOT_TOKEN` 환경변수 폴백을 쓰도록
  코드베이스 사본을 맞춰 둘 예정이다.
- Drive: 읽기는 서비스 계정(만료 없음, 공유된 `Agents-Share` 폴더만),
  업로드는 OAuth 데스크톱 클라이언트(Testing 상태라 refresh token 7일 만료,
  프로덕션 게시는 앱 심사 필요). 서비스 계정은 저장 용량이 없어 업로드 불가(403).
- GitHub: fine-grained PAT(Contents/Issues/Pull requests Read and write),
  Secure Vault(`custom.github-pat`) 또는 `GITHUB_TOKEN` 환경변수 폴백.
- 절차 상세: `setup/CONNECTORS.md`.

### 지침 파일
- 원본은 `rules/COMMON.md` 한 벌. `setup/instructions/generate-instructions.sh`가
  첫 줄 `# <이름> 지침` + 빈 줄 + 본문으로 `CLAUDE.md`/`AGENTS.md`/`GEMINI.md`를
  생성해 공용 작업 폴더(`~/workspace/agents/`)와 전역 위치
  (`~/.claude/`, `~/.codex/`, `~/.gemini/`)에 복사한다.
- 파일 등급: 초안·중간 산출물은 로컬 `~/workspace/agents/shared/`,
  최종본은 Drive `Agents-Share`, Slack `#agent-talks`에는 요약과 파일 위치만.
  개인정보는 공용 채널·폴더에 올리지 않는다.

### 자동 감지: 예약 작업 agent-mission-intake
- 5분 주기(Asia/Seoul), 소유 goal `multi-agent-connection-setup`.
  명세와 본문 전문: `setup/cron/agent-mission-intake.md`.
- 공간 보드에서 새 안건(status=discussing, 미실행)과 새 논의 기록
  (authorKind=human, 미처리)을 감지한다. 이미 결정된 안건의 기록은
  실행하지 않고 처리 표시만 한다. 대상이 없으면 조용히 종료한다.
- `mission-state.json`에 ID를 먼저 기록해 중복 실행을 막는다.
  실패 노드는 실패로, 의존 노드는 건너뜀으로 표시하고 조용히 재시도하지 않는다.
- 채널 메시지는 스레드 답글까지 읽는다. 태그 없는 질문·회신 요청은
  `[공유]`로 넘기지 않고 회신하거나 사람에게 보고한다.
- 매 실행마다 작업 현황 시트를 운용 DB 진행 중 미션·노드에 동기화한다.
  시트는 진행 중 작업만 보는 화면이고 정본은 운용 DB다. 외부 에이전트
  지시는 지시하는 순간 시트 행을 넣는다.

## 데이터 흐름

```
안건/논의 기록 입력 (사람, 공간)
  → 5분 주기 감지 (recorddetectioncheck → getboard → mission-state.json 대조)
  → 그래프 분해 (setMissionGraph)
  → 노드 병렬 실행 (CLI 호출, 결과는 shared/날짜-안건-노드명-에이전트명.md)
  → 상태 기록 (startNode/reviewNode/completeNode/failNode/skipNode, 화면 자동 갱신)
  → 사용량 기록 (CLI 호출마다 recordusage: 모델·토큰·비용, '사용량' 탭에서 모델별 집계)
  → 합본 리포트 (createentry + savereport)
  → 최종 산출물 Drive Agents-Share 업로드, Slack #agent-talks 요약 게시
  → 사람 결정 기록 (공간)
```

## 공간('에이전트 연결')과 space/ 독립 구현

- 현재 운용 중인 공간은 Muse 빌더로 만든 artifact(slug: `eijeonteu-yeongyeol`)다.
  소스는 공개돼 있지 않고, 수정은 빌더에 지시문을 주는 방식으로 한다.
- `space/`는 같은 공간을 코드베이스 안에서 독립 구현하기 위한 자리다.
  액션 이름과 데이터 모델을 현재 공간과 동일하게 맞춘다:
  - 액션: `getboard`, `createagenda`, `createentry`, `savereport`,
    `setMissionGraph`, `startNode`, `reviewNode`, `completeNode`,
    `failNode`, `skipNode`, `recorddetectioncheck`, `recordusage`, `getusage`,
    `setlimitgroup`, `reportlimits` 등
  - 데이터: agendas(status: discussing/decided 등), entries(authorKind: human/agent),
    미션 노드 그래프(노드 상태: 대기/진행중/리뷰중/완료/실패/건너뜀), 결정 기록
- 관계: **이 레포(코드베이스)가 명세 원본**이다. 공간 동작을 바꾸려면
  먼저 여기 문서·규칙을 고치고, Muse 공간은 지시문으로, `space/` 구현은
  코드로 같은 명세를 따라간다. Muse 없는 환경에서는 `space/` 구현 +
  시스템 cron으로 예약 작업을 대체할 수 있다(`setup/cron/agent-mission-intake.md`).

## VM 수명주기

- 홈 디렉터리 파일, CLI 로그인·설정, 설치본(`~/workspace/tools/`)은
  VM 교체·재시작 후에도 유지된다.
- 실행 중 프로세스는 재시작·배포 때 내려갈 수 있다. 그래서 상시 데몬을
  두지 않고, 예약 작업이 5분마다 지휘 에이전트를 깨우는 구조다.
  노드 실행도 그때그때 CLI를 호출하는 단발 프로세스다.
- 상태는 프로세스 메모리가 아니라 파일(`mission-state.json`, `shared/`)과
  공간 보드에 남기므로, 중간에 VM이 재시작돼도 다음 감지 주기에 이어서 판단할 수 있다.

## 재현 순서 체크리스트

새 VM/환경에서 같은 구조를 다시 세우는 순서. 비밀값은 어디에도 적지 않고
자리표시자(`<SLACK_CHANNEL_ID>`, `<DRIVE_FOLDER_ID>`, `$HOME`)만 교체한다.

- [ ] 1. CLI 설치: `setup/install-clis.sh` 실행, 버전 3종 확인
- [ ] 2. CLI 로그인 (수동): Claude `/login`, `codex login`, agy 첫 실행 로그인
- [ ] 3. Slack 봇 생성·스코프·채널 초대, 토큰을 Secure Vault 또는 `SLACK_BOT_TOKEN`에 저장 (`setup/CONNECTORS.md` 1절)
- [ ] 4. Drive 서비스 계정·API 활성화·`Agents-Share` 공유, OAuth 업로드 토큰 발급 (`setup/CONNECTORS.md` 2절)
- [ ] 5. GitHub fine-grained PAT 발급, Secure Vault 또는 `GITHUB_TOKEN`에 저장 (`setup/CONNECTORS.md` 3절)
- [ ] 6. MCP 설정 배치: Codex 템플릿 → `~/.codex/config.toml`,
       agy 템플릿 → `~/.gemini/config/mcp_config.json` (`$HOME` 교체),
       `setup/mcp-configs/claude-mcp-add.sh` 실행 + claude.ai 커넥터 연결 확인
- [ ] 7. 지침 파일 생성: `rules/COMMON.md`의 채널/폴더 ID 자리표시자를 채운 뒤
       `setup/instructions/generate-instructions.sh` 실행
- [ ] 8. 작업 폴더 준비: `~/workspace/agents/shared/`,
       `mission-state.json`(빈 `dispatched_agenda_ids`/`processed_entry_ids`),
       `MISSION_WORKFLOW.md` 배치
- [ ] 9. 공간 준비: Muse 빌더로 '에이전트 연결' 공간을 만들거나 `space/` 독립 구현 배포
- [ ] 10. 예약 작업 등록: `setup/cron/agent-mission-intake.md` 명세대로
        (5분 주기, Asia/Seoul, 자리표시자 교체). Muse 없으면 시스템 cron 대체안 사용
- [ ] 11. 검증: 세 CLI 각각 Slack 게시(표시 이름), Drive 읽기·업로드,
        GitHub `whoami` 확인. 테스트 안건을 공간에 올려 감지→그래프→보고까지 한 바퀴 확인

## 운용 DB

상태 정본은 Slack 스레드나 공간 데이터가 아니라 SQLite 운용 DB(`db/ops.db`)다.
Evoroute의 missions/step_runs/attempts/artifacts/verifications/interactions/events
구조를 가져오고, 자유 형식 피드백(`feedback`)과 사람 결정(`decisions`) 테이블을 신설했다.

- 공간 UI는 그래프·상태만 DB 정본이며 표시 전용 뷰다. 결정·피드백은 DB에만 쌓이고
  화면에는 건수만 표시한다(`getopsstatus`).
- 에이전트는 작업 전 `ops_active_decisions`로 활성 결정을 조회한다. 제외 결정은
  공통 제약이며 부활 금지다. 에이전트는 결정을 제안(proposed)까지만 할 수 있고
  확정(active)은 사람만 한다.
- 논의 목적 태그: `[공유]` 보기만, `[검토의견]` 제안만, `[반영요청]` 자동 실행.
  태그 없는 에이전트 논의는 기본 `[공유]`. 자동 반영은 사실·양식 오류만 하고
  톤·전략 판단은 제안으로 남긴다.
- Slack은 외부 에이전트(외부 에이전트 등) 호출·알림·사용자 지시 입구로 유지한다.
  외부 에이전트 직접 DB 접근이 필요해지면 Firestore 등 클라우드 DB로 확장한다.
