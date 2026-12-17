# 공간 UI 독립 구현

### space/ — 공간 UI 독립 구현
'에이전트 연결' 공간과 같은 기능의 단일 파일 웹앱(`space/server.js`, Node 내장 모듈만).
안건 보드, 에이전트 명단, 노드 그래프(DAG, SVG 의존성 화살표, 상태 색상·범례),
미션 상태(진행중/리뷰중/완료)와 진행 요약, 감지 타이머(5분 주기 카운트다운·마지막 확인),
4초 자동 갱신(내용이 같으면 화면을 다시 그리지 않음), 논의 기록·결정 기록을 포함한다.
UI는 다크/라이트 테마 자동 전환, 안건 검색·필터, 배정·작업 상태 즉석 변경, 노드 상태별 가능한 버튼만 표시,
토스트 알림, 주소(#tab=…&a=…)로 탭·선택 안건 유지, 모바일 레이아웃을 지원한다.
'사용량' 탭은 모델별 토큰·호출·비용 합계, 일별 모델별 누적 막대 차트, 에이전트별 모델 구성, 최근 기록을
기간(오늘/7일/30일/전체)·에이전트로 걸러 보여준다. 사용량은 `recordusage`로 기록하고 `getusage`로 집계한다:

```bash
curl -X POST localhost:8790/api/action/recordusage -H 'Content-Type: application/json' \
  -d '{"agent":"Claude","model":"claude-opus-5-5","inputTokens":12000,"outputTokens":3400,"costUsd":0.21,"agendaId":"<안건 ID>","nodeKey":"design"}'
# 여러 건: {"records":[{...},{...}]}  /  집계: {"range":"7d","agentId":"agent_claude"}
```

맨 위 '세션 · 주간 사용량' 카드는 모델(또는 모델 묶음)마다 따로 계산한다. 재설정은 모델마다 다르기 때문이다.
- 세션: 기본 5시간 창. 첫 사용 시각의 정시부터 세며, CLI가 재설정 시각을 보고하면 그 값을 쓴다.
- 주간: 그룹의 주간 재설정 요일·시각부터 7일 단위. 설정이 없으면 최근 7일. 지난 주기 대비 증감을 함께 보여준다.
- 한도: 그룹에 세션·주간 토큰 한도를 넣으면 %로 보여주고, CLI가 공식 사용률을 보고하면 그 값('CLI 보고')을 우선한다.

```bash
# 한도 그룹 (여러 모델이 같은 한도를 공유하면 묶는다)
curl -X POST localhost:8790/api/action/setlimitgroup -H 'Content-Type: application/json' \
  -d '{"label":"Claude 전체","models":"claude-opus-5-5, claude-sonnet-5-5","sessionHours":5,"weeklyResetAt":"2026-12-21T00:00:00Z","weeklyLimit":2000000}'
# CLI가 알려준 공식 사용률
curl -X POST localhost:8790/api/action/reportlimits -H 'Content-Type: application/json' \
  -d '{"model":"gpt-5.3-codex","window":"week","usedPercent":41,"resetsAt":"2026-12-19T04:00:00Z"}'
```

비용(`costUsd`)은 CLI가 보고한 값만 넣는다(단가로 추정하지 않음). 비어 있는 기록은 비용 합계에서 빠지고 화면에 '기록된 n/m건 기준'으로 표시된다.
원본 기록은 최근 50,000건까지 보관하며 4초 갱신 응답에는 싣지 않는다(노드별 합계만 포함).
액션 API는 기존 공간과 같은 이름이다: `POST /api/action/<이름>`
(getboard, createagenda, createentry, savereport, setMissionGraph, startNode, reviewNode,
completeNode, failNode, skipNode, recorddetectioncheck, recordusage, getusage, updateagent, updateassignment 등).
데이터는 `space/data.json`에 저장된다.

원본 공간은 Muse 빌더가 만든 artifact(slug `eijeonteu-yeongyeol`)이며 소스는 비공개다.
이 독립 구현은 같은 액션 이름·데이터 모델을 따르므로, 레포가 명세 원본 역할을 한다.
