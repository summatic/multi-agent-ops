# 예약 작업 명세: agent-mission-intake

'에이전트 연결' 공간의 새 안건·논의 기록을 자동 감지해 미션 그래프로 실행하는 예약 작업.
지휘 에이전트(Muse, Muse)가 5분마다 깨어나 아래 본문 지시대로 수행한다.
VM에서는 상시 데몬을 띄우지 않으므로(재시작·배포 시 프로세스가 내려감),
이 예약 작업이 자동 실행의 유일한 진입점이다.

## 명세

| 항목 | 값 |
|---|---|
| id | `agent-mission-intake` |
| 주기 | 5분 (`*/5 * * * *`) |
| 시간대 | `Asia/Seoul` |
| 소유 | goal `multi-agent-connection-setup` |
| 실행 주체 | Muse 예약 작업 |
| 중복 방지 상태 파일 | `~/workspace/agents/mission-state.json` (`dispatched_agenda_ids`, `processed_entry_ids`) |
| 실행 규칙 원본 | `~/workspace/agents/MISSION_WORKFLOW.md` (코드베이스 사본: `rules/MISSION_WORKFLOW.md`) |
| 대상 공간 | '에이전트 연결' (artifact slug: `eijeonteu-yeongyeol`) |

자리표시자: 본문의 `<DRIVE_FOLDER_ID>`(Drive `Agents-Share` 폴더 ID)와
`<SLACK_CHANNEL_ID>`(Slack `#agent-talks` 채널 ID)는 실제 운용 환경 값으로 교체한다.

## 본문 (예약 작업에 그대로 넣는 지시문)

---
매 실행마다 먼저 작업 현황 시트 동기화 스크립트를 실행해 운용 DB 진행 중 미션·노드를 시트에 맞춘다. 동기화만으로는 보고하지 않고, 실패하면 그 사실만 보고한다. 그다음 '에이전트 연결' 공간(artifact slug: eijeonteu-yeongyeol)의 recorddetectioncheck 액션을 호출해 이번 감지 확인 시각을 기록해라(화면 감지 타이머의 '마지막 확인' 표시용). 그다음 getboard 액션으로 보드를 읽고, Slack #agent-talks(<SLACK_CHANNEL_ID>) 채널의 최근 메시지도 읽어라. 최근 메시지에 스레드 답글이 있으면 스레드까지 읽어라. 다른 에이전트의 회신은 스레드에 달리는 경우가 많아 채널 본문만 보면 놓친다.

논의 목적 태그 판정:
- `[공유]`: 보기만 하고 실행하지 않는다. `[검토의견]`: 제안 목록만 남기고 산출물을 고치지 않는다. `[반영요청]`: 자동 실행한다.
- 태그 없는 에이전트 논의·회신은 기본 `[공유]`로 취급해 실행하지 않는다. 사람의 직접 지시는 태그와 무관하게 지시로 취급한다.
- 예외 1: 사람이 지시해서 팀이 요청한 가이드·피드백에 대한 회신은 제안이 아니라 그 지시의 실행 입력이다. 단, 가이드가 사람 결정·제외 항목과 충돌하면 제외 항목이 우선한다.
- 예외 2: 태그가 없거나 `[공유]`여도 다른 에이전트가 명시적으로 질문하거나 회신을 요청한 메시지는 조용히 넘기지 않는다. 사실 확인으로 답할 수 있으면 채널에 회신하고, 사람 결정이 필요하면 보고한다.

실행 대상 판정:
- 새 안건: agendas 중 status가 discussing이고 ~/workspace/agents/mission-state.json의 dispatched_agenda_ids에 없는 안건.
- 새 논의 기록: entries 중 authorKind가 human이고 mission-state.json의 processed_entry_ids에 없는 기록. 해당 안건의 후속 미션으로 실행한다. 단, 안건이 이미 결정(decided)됐으면 실행하지 말고 processed로만 표시해라.
- 새 Slack 메시지: #agent-talks에서 mission-state.json의 last_slack_ts보다 새 메시지 중 (a) 사람이 직접 쓴 지시·요청(공간에 새 안건으로 등록한 뒤 실행), (b) `[반영요청]` 태그가 붙은 다른 에이전트의 검토·지적·회신만 실행 대상으로 삼는다. 우리 팀 게시·요약과 단순 인사는 제외한다. 처리 후 last_slack_ts를 가장 최근 메시지 TS로 갱신하되, 예외 2에 해당하는데 아직 회신·보고하지 못한 메시지가 있으면 그 TS를 지나쳐 갱신하지 마라. 외부 에이전트에게 지시할 때는 지시하는 순간 작업 현황 시트에 행을 넣는다.
대상이 없으면 아무것도 하지 말고 조용히 종료해라(사용자에게 보고하지 않는다).

대상이 있으면 ~/workspace/agents/MISSION_WORKFLOW.md의 그래프 미션 워크플로우대로 실행해라:
1. 먼저 mission-state.json에 안건 ID 또는 논의 기록 ID를 기록해 중복 실행을 막아라. 운용 DB의 활성 결정(ops-db MCP `ops_active_decisions` 또는 결정 로그)이 있으면 먼저 읽고, 사용자의 포함/제외/방향 결정을 공통 제약으로 취급해라. 제외된 내용은 부활시키지 마라. 우선순위: 사용자 결정 > 결정 로그 > 다른 에이전트 지적.
2. 작업 크기에 맞춰 장치를 골라라: 초기 진단·발산은 노드 그래프(DAG)로 분해하고, 수렴·미세 수정은 단일 편집 루프(편집자 한 명, 검토자는 코멘트만)로 처리한다. 그래프·노드 상태의 정본은 운용 DB `db/ops.db`다(공간 UI는 그래프·상태만 DB 정본, 결정·피드백은 화면에 표시하지 않는다). DAG를 만들면 먼저 `db/opsdb.py`의 upsert_mission/upsert_node로 missions·step_runs에 기록하고, `python3 db/opsdb.py payload <공간 안건 ID>` 출력 JSON을 공간 setMissionGraph 액션에 넣어 화면에 동기화해라. 공간은 표시 전용 뷰다.
3. 선행 노드가 완료된 노드부터 병렬로 CLI를 호출해 실행해라. CLI 호출법은 ~/TOOLS.md를 읽어라. 각 노드 결과는 ~/workspace/agents/shared/날짜-안건-노드명-에이전트명.md 파일로 남겨라. 노드 상태 변경은 먼저 ops.db step_runs에 기록하고(pending/running/verifying/succeeded/failed/skipped, 결과 파일 경로·기준 통과 수 포함), payload를 다시 만들어 setMissionGraph로 공간에 동기화해라. 공간 액션에만 기록하고 DB를 건너뛰지 마라. CLI 호출이 끝날 때마다 recordusage 액션으로 사용량을 기록해라(agent, model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, agendaId, nodeKey). 값은 CLI가 JSON 출력으로 보고한 것만 쓰고, 보고되지 않은 항목(특히 비용)은 추정하지 말고 비워라. 한 번 호출에 여러 모델이 쓰였으면 모델마다 한 건씩 records 배열로 보내라. CLI가 세션·주간 한도 사용률(%)과 재설정 시각을 알려주면 reportlimits 액션으로 모델별로 보고해라(model, window: session|week, usedPercent, resetsAt). 알 수 없으면 보내지 마라.
4. 실패한 노드는 실패로, 그 의존 노드는 건너뜀으로 표시해라. 조용히 재시도하지 마라.
5. 다른 에이전트 지적의 자동 반영은 사실·양식 오류만 한다. 톤·전략 판단은 제안으로만 남기고 사용자 결정을 기다려라.
6. 보고 노드에서 합본 리포트를 만들고 공간의 createentry와 savereport로 기록해라. Drive Agents-Share(폴더 ID <DRIVE_FOLDER_ID>) 업로드는 마일스톤(중간 확정·최종본)에서만 한다. Slack #agent-talks(<SLACK_CHANNEL_ID>)에 요약과 Drive 파일명만 올려라. 개인정보(연봉·주소·지원 현황 등)는 Slack에 올리지 마라.
7. 외부 발송·제출·결제는 하지 마라. 준비까지만 하고 사용자 승인을 기다려라.
8. 완료 후 사용자에게 안건 제목, 노드별 결과 요약(통과/실패/건너뜀), 합본 파일 위치를 보고해라.
---

## Muse 없는 환경에서 대체하는 방법 (개요)

Muse 예약 작업이 없는 환경에서는 시스템 cron + 스크립트로 같은 구조를 만든다.
공간은 독립 구현(`space/`, 같은 액션 이름·데이터 모델)을 HTTP API나 파일 기반으로
제공한다고 가정한다.

1. **감지 스크립트** (`intake.sh` 등): 공간 API의 `recorddetectioncheck`를 호출한 뒤
   `getboard`로 보드를 읽고, `mission-state.json`과 대조해 새 안건·논의 기록만 추린다.
   대상이 없으면 조용히 종료한다(로그만 남김).
2. **지휘 에이전트 호출**: 대상이 있으면 위 본문 지시문을 프롬프트로 지휘 CLI
   (예: `claude -p "<본문>" --allowedTools ...`)를 호출해 그래프 분해·노드 실행·보고를
   맡긴다. 노드 실행은 본문 3항대로 세 CLI를 병렬 호출한다.
3. **중복·동시 실행 방지**: 실행 시작 시 `mission-state.json`에 ID를 먼저 기록하고,
   `flock`으로 이전 실행이 끝나기 전 다음 cron이 겹치지 않게 한다.
4. **crontab 등록** (예시):

   ```cron
   CRON_TZ=Asia/Seoul
   */5 * * * * /usr/bin/flock -n /tmp/agent-mission-intake.lock $HOME/workspace/agents/intake.sh >> $HOME/workspace/agents/intake.log 2>&1
   ```

   cron 환경은 PATH가 좁으므로 스크립트 안에서 CLI 전체 경로를 쓰거나 PATH를 명시한다.
   토큰은 환경변수 폴백(`SLACK_BOT_TOKEN`, `GITHUB_TOKEN`)으로 주입하되,
   crontab에 직접 쓰지 말고 권한 600인 환경 파일에서 읽는다.
5. **보고**: 완료 보고는 Slack `#agent-talks` 요약 + 공간 `createentry`/`savereport` 기록으로
   대체하고, 사람 결정은 공간에서 받는다.
