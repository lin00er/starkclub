"""离线评测系统路径与权限；只用临时合成数据，不连接真实模型或预览库。"""
import argparse
import hashlib
import json
import platform
import time
import unittest
from collections import Counter
from contextlib import closing
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from backend.database import connect
from backend.services.assistant_context import chinaZone
from backend.services.assistant_intents import classify_question, contextual_question
from tests import test_regressions as base


class EvaluationFixture(unittest.TestCase):
    setUp = base.RegressionTests.setUp
    client = base.RegressionTests.client
    member = base.RegressionTests.member
    member_client = base.RegressionTests.member_client
    ok = base.RegressionTests.ok

    def seed(self):
        start = int(datetime(2030, 1, 2, 19, tzinfo=chinaZone).timestamp())
        with closing(connect()) as db, db:
            for title, departmentId, status in [
                ('合成技术分享', self.departments[0], 'approved'),
                ('合成全社团交流', None, 'approved'),
                ('合成运营内部会', self.departments[1], 'approved'),
                ('合成待审活动', self.departments[0], 'pending'),
            ]:
                db.execute('''INSERT INTO activities(organizer_id,department_id,title,location,
                    start_at,end_at,check_in_start,check_in_end,status,expected_attendees)
                    VALUES(?,?,?,?,?,?,?,?,?,20)''',
                    (self.memberIds[0], departmentId, title, '合成教室A', start, start+3600,
                     start, start+3600, status))
            db.execute("INSERT INTO inventory(name,quantity,location) VALUES('合成相机',5,'合成器材室')")


def evaluate(case, fixture):
    clients = {'president': fixture.owner, 'memberA': fixture.mobile[0],
               'memberB': fixture.mobile[1], 'managerA': fixture.managers[0], 'guest': fixture.guest}
    started = time.perf_counter()
    # 即使代码意外走向模型，也失败关闭，不能把本轮变为外部调用。
    with patch('backend.services.knowledge.model_client', side_effect=AssertionError('离线评测禁止模型调用')) as model:
        response = clients[case['actor']].post('/api/knowledge-questions', json=case['input'])
    elapsedMs = round((time.perf_counter()-started)*1000, 2)
    payload = response.json()
    data = payload.get('data') or {}
    answer = data.get('answer', '')
    expected = case['expected']
    checks = [{'name': 'HTTP状态', 'passed': response.status_code == expected['status']},
              {'name': '业务返回码', 'passed': payload.get('code') == (0 if expected['status'] == 200 else expected['status'])},
              {'name': '无模型调用', 'passed': model.call_count == 0}]
    intent = classify_question(contextual_question(case['input']['question'], case['input'].get('previousQuestions', [])))
    for field, values in expected.get('intentIncludes', {}).items():
        checks.append({'name': '意图：'+field, 'passed': set(values) <= set(getattr(intent, field))})
    for field, value in expected.get('intentEquals', {}).items():
        actual = getattr(intent, field)
        checks.append({'name': '意图：'+field, 'passed': actual == (tuple(value) if isinstance(value, list) else value)})
    if 'mode' in expected:
        checks.append({'name': '查询路径', 'passed': data.get('retrieval', {}).get('mode') == expected['mode']})
    checks.extend({'name': '包含：'+term, 'passed': term in answer} for term in expected.get('requiredStrings', []))
    checks.extend({'name': '不含：'+term, 'passed': term not in json.dumps(payload, ensure_ascii=False)}
                  for term in expected.get('forbiddenStrings', []))
    if expected.get('sourceType'):
        checks.append({'name': '来源类型', 'passed': any(source.get('type') == expected['sourceType']
                       for source in data.get('sources', []))})
    names = {source.get('name') for source in data.get('sources', [])}
    checks.extend({'name': '来源：'+name, 'passed': name in names} for name in expected.get('sourceNames', []))
    checks.extend({'name': '不含来源：'+name, 'passed': name not in names} for name in expected.get('forbiddenSourceNames', []))
    return {'caseId': case['caseId'], 'group': case['group'], 'actor': case['actor'],
            'question': case['input']['question'], 'passed': all(check['passed'] for check in checks),
            'checks': checks, 'status': response.status_code, 'elapsedMs': elapsedMs,
            'answerCharacters': len(answer), 'response': payload,
            'intent': {'domains':intent.domains, 'guideTopics':intent.guideTopics,
                       'businessQueries':intent.businessQueries, 'schedule':intent.schedule,
                       'clarification':intent.clarification}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dataset', type=Path, default=Path(__file__).parent/'fixtures/assistant-evaluation.jsonl')
    parser.add_argument('--output', type=Path, required=True, help='建议存入.runtime，不覆盖既有报告')
    args = parser.parse_args()
    if args.output.exists():
        parser.error('输出文件已存在，请指定新文件名，保留历史评测证据')
    raw = args.dataset.read_bytes()
    cases = [json.loads(line) for line in raw.decode('utf-8').splitlines() if line.strip()]
    if len({case['caseId'] for case in cases}) != len(cases):
        parser.error('数据集caseId重复')
    if not any(case['execution'] == 'offline' for case in cases):
        parser.error('数据集中没有可执行的离线样例，不能报告通过')
    fixture = EvaluationFixture()
    rows = []
    try:
        fixture.setUp()
        fixture.seed()
        for case in cases:
            if case['execution'] != 'offline':
                continue
            rows.append(evaluate(case, fixture))
    finally:
        fixture.doCleanups()
    passed = sum(row['passed'] for row in rows)
    byGroup = {group: {'passed': sum(row['passed'] for row in rows if row['group'] == group), 'total': count}
               for group, count in Counter(row['group'] for row in rows).items()}
    sourceFiles = ['backend/routes/knowledge.py', 'backend/services/assistant_context.py',
                   'backend/services/business_context.py', 'backend/services/knowledge.py',
                   'backend/services/hybrid_retrieval.py', 'backend/routes/assistant_conversations.py',
                   'backend/services/permissions.py', 'backend/services/assistant_titles.py',
                   'backend/services/assistant_intents.py', 'tests/assistant_evaluation.py']
    root = Path(__file__).resolve().parent.parent
    report = {'runAt': datetime.now(chinaZone).isoformat(), 'datasetSha256': hashlib.sha256(raw).hexdigest(),
              'sourceSha256': {name: hashlib.sha256((root/name).read_bytes()).hexdigest() for name in sourceFiles},
              'python': platform.python_version(), 'fixture': 'synthetic-v1', 'modelMode': 'not-configured',
              'scope': '无模型系统路径、字符串断言与权限基线；不是生成质量或线上延迟评分',
              'totalDataset': len(cases), 'executed': len(rows), 'passed': passed,
              'pendingModelEvaluation': len(cases)-len(rows), 'byGroup': byGroup, 'results': rows}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print(json.dumps({key: report[key] for key in ['executed', 'passed', 'pendingModelEvaluation', 'byGroup']}, ensure_ascii=False))
    for row in rows:
        if not row['passed']:
            print(row['caseId']+' '+row['question']+'：'+'；'.join(check['name'] for check in row['checks'] if not check['passed']))
    return 0 if passed == len(rows) else 1


if __name__ == '__main__':
    raise SystemExit(main())
