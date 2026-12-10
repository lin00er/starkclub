"""简历按报名部门分组；AI建议与人工放行分开，材料变化立即使旧确认失效。"""
import hashlib
import json
import re

from .resume_extraction import extract_resume

statusLabels={'qualified':'合格','pending':'待判','unqualified':'不合格'}
screeningPolicy='required-preferred-v3'
matchingGuide=('匹配分类按必备项与优先项分别核对：要求前缀“必备：/必须：/【必备】/[必备]”为必备，'
               '“优先：/加分：/【优先】/[优先]”为优先，未标注的旧要求默认必备。必备项全部完全匹配且引用可回溯原文才建议合格；'
               '必备项存在明确不符合且有可回溯原句才建议不合格；部分匹配、证据缺失、无必备项或材料节选均待判。'
               '优先项单独展示，缺失或不符合不否决必备项合格。展示要求匹配数量与证据覆盖数量，不生成个人分数或人选排名。')


def requirement_items(text):
    """未标注的旧要求按必备项兼容；仅明确前缀可将要求标成优先项。"""
    items=[];seen=set()
    marker=re.compile(r'^(?:[【\[]\s*(必备|必须|优先|加分)(?:项|条件)?\s*[】\]]\s*[:：]?|'
                      r'(必备|必须|优先|加分)(?:项|条件)?\s*[:：])\s*')
    for line in re.split(r'[\n；;]+',text):
        raw=line.strip()
        if not raw or raw in seen:continue
        seen.add(raw);match=marker.match(raw)
        kind='preferred' if match and (match.group(1) or match.group(2)) in ('优先','加分') else 'required'
        content=raw[match.end():].strip() if match else raw
        if content:items.append({'requirement':raw,'text':content,'kind':kind})
    return items


def selected_departments(db,applicationId):
    return [dict(row) for row in db.execute('''SELECT d.id,d.name,d.recruitment_requirements AS requirements FROM departments d
        WHERE d.id IN (SELECT department_id FROM application_departments WHERE application_id=?
        UNION SELECT department_id FROM applications WHERE id=? AND NOT EXISTS
        (SELECT 1 FROM application_departments WHERE application_id=?)) ORDER BY d.id''',(applicationId,applicationId,applicationId))]


def material(db,applicationId,departmentId,extract=False):
    item=db.execute('''SELECT a.id,a.display_name,a.introduction,a.status,COALESCE(q.answers_json,'{}') AS answers,
        f.name,f.content FROM applications a LEFT JOIN application_answers q ON q.id=a.id
        LEFT JOIN attachments f ON f.application_id=a.id WHERE a.id=?''',(applicationId,)).fetchone()
    department=next((row for row in selected_departments(db,applicationId) if row['id']==departmentId),None)
    if item is None or department is None:raise ValueError('报名不存在或未选择该部门')
    fingerprint=hashlib.sha256(json.dumps([screeningPolicy,item['introduction'],item['answers'],item['name'],department],ensure_ascii=False,sort_keys=True).encode()+bytes(item['content'] or b'')).hexdigest()
    result={'applicationId':applicationId,'name':item['display_name'],'status':item['status'],'departmentId':departmentId,
            'departmentName':department['name'],'requirements':department['requirements'],'materialHash':fingerprint}
    if extract:
        extraction=extract_resume(item['name'],bytes(item['content'])) if item['name'] else {'segments':[],'warning':'未上传简历'}
        result['segments']=[{'source':'自我介绍','text':item['introduction'],'method':'profile'},*extraction['segments'],
                            *[{'source':'报名问题：'+key,'text':str(value),'method':'profile'} for key,value in json.loads(item['answers']).items()]]
        result['warning']=extraction['warning']
        result['quality']=extraction.get('quality',{})
    return result


def qualified_departments(db,applicationId):
    """只有当前材料对应的人工合格结果可放行，AI分类永不直接授予资格。"""
    result=[]
    for row in db.execute("SELECT s.department_id,s.material_hash FROM resume_screenings s JOIN departments d ON d.id=s.department_id WHERE application_id=? AND human_status='qualified' AND d.archived=0",(applicationId,)):
        try:current=material(db,applicationId,row['department_id'])
        except ValueError:continue
        if current['materialHash']==row['material_hash']:result.append(row['department_id'])
    return result


def screening_rows(db,departmentId=None):
    rows=[]
    for candidate in db.execute('SELECT id FROM applications ORDER BY id DESC'):
        for department in selected_departments(db,candidate['id']):
            if departmentId is not None and department['id']!=departmentId:continue
            current=material(db,candidate['id'],department['id'])
            record=db.execute('SELECT s.*,m.display_name AS reviewer_name FROM resume_screenings s LEFT JOIN members m ON m.id=s.reviewed_by WHERE application_id=? AND s.department_id=?',(candidate['id'],department['id'])).fetchone()
            saved=dict(record) if record else {}
            stale=bool(saved and saved['material_hash']!=current['materialHash'])
            evidence=json.loads(saved.get('evidence_json','[]'))
            rows.append({**current,'aiStatus':saved.get('ai_status'),'evidence':evidence,
                         'assessment':assessment(current['requirements'],evidence,stale),
                         'aiNote':saved.get('ai_note',''),'humanStatus':None if stale else saved.get('human_status'),
                         'finalStatus':None if stale else saved.get('human_status'),
                         'finalSource':'stale' if stale else 'human' if saved.get('human_status') else 'unreviewed',
                         'humanNote':saved.get('human_note',''),'reviewerName':saved.get('reviewer_name'),
                         'reviewReason':saved.get('review_reason',''),
                         'aiState':'stale' if stale else 'reviewed' if saved.get('ai_status') else 'unreviewed',
                         'reviewedAt':saved.get('reviewed_at'),'revision':saved.get('revision',0),'stale':stale})
    return rows


def model_material(item,budget):
    """只允许引用本次实际发送的段落；截断材料不能自动得出合格或不合格。"""
    from .conversation_context import clip_text
    segments=[];remaining=budget;truncated=bool(item.get('quality',{}).get('incomplete')) or any(word in item['warning'] for word in ('仅提取','节选','失败','超时','未提取','无法提取','未上传','未识别'))
    omitted=[]
    for part in item['segments']:
        text=clip_text(part['text'],remaining)
        if text!=part['text']:
            truncated=True;omitted.append({'source':part['source'],'keptCharacters':len(text),'originalCharacters':len(part['text'])})
        if text:segments.append({**part,'text':text})
        remaining=max(0,remaining-len(text.encode()))
    return {'applicationId':item['applicationId'],'name':item['name'],'requirements':item['requirements'],'criteria':requirement_items(item['requirements']),
            'segments':segments,'warning':item['warning'],'truncated':truncated,'omitted':omitted,'quality':item.get('quality',{})}


def assessment(requirements,evidence,stale=False):
    """展示要求匹配与证据覆盖数量，不生成个人分数或人选排名。"""
    result={'stale':stale,'required':{'total':0,'matched':0,'partial':0,'contradicted':0,'unknown':0,'traceable':0},
            'preferred':{'total':0,'matched':0,'partial':0,'contradicted':0,'unknown':0,'traceable':0}}
    byRequirement={row['requirement']:row for row in evidence}
    for criterion in requirement_items(requirements):
        counts=result[criterion['kind']];counts['total']+=1
        row=byRequirement.get(criterion['requirement'],{}) if not stale else {}
        traced=row.get('traceStatus')=='verified'
        outcome=row.get('outcome') if traced else 'uncertain'
        key={'supported':'matched','partial':'partial','contradicted':'contradicted'}.get(outcome,'unknown')
        counts[key]+=1
        if traced:counts['traceable']+=1
    return result


def conflict_supported(requirement,quote):
    """保守校验冲突：缺少描述不等于不会；定量经历只接受明确少于最低要求的原句。"""
    if re.search(r'未(?:说明|提及|提供|列出|描述)|没有(?:说明|提及|提供|列出|描述)|未见|不详|待补充',quote):return False
    if re.search(r'(?:不|尚不|并不|明确不)(?:会|能|懂|熟悉|掌握|具备|擅长|支持)|无法(?:独立|完成|使用)|没有(?:任何)?(?:独立|相关|编写|制作|负责|使用|参与)|从未(?:独立|编写|制作|负责|使用|参与)|未曾(?:独立|负责|使用)',quote):return True
    numbers={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10}
    required=re.search(r'(?:至少|不少于)([一二两三四五六七八九十]|\d+)\s*([场次份个年])',requirement)
    actual=re.search(r'(?:只有|仅有|只|仅)(?:独立)?(?:负责|完成|参与|制作|做)?(?:过)?([一二两三四五六七八九十]|\d+)\s*([场次份个年])',quote)
    def number(value):return int(value) if value.isdigit() else numbers.get(value,0)
    return bool(required and actual and required[2]==actual[2] and number(actual[1])<number(required[1]))


def verify_suggestion(raw,item):
    """必备匹配与原文回溯共同决定分类，优先项不否决；模型不能伪造定位。"""
    criteria=requirement_items(item['requirements']);byRequirement={row['requirement']:row for row in criteria}
    checks=raw.get('checks',[])
    if not isinstance(checks,list) or len(checks)>100:raise ValueError('模型证据格式错误')
    verified={}
    for check in checks:
        if not isinstance(check,dict):raise ValueError('模型证据格式错误')
        requirement=str(check.get('requirement',''))[:3000]
        outcome=check.get('outcome')
        fullQuote=str(check.get('quote',''));quote=fullQuote[:1000];source=str(check.get('source',''))[:200]
        reason=str(check.get('reason','')).strip()[:1000]
        if requirement not in byRequirement:
            matches=[row for row in criteria if row['text']==requirement]
            if len(matches)==1:requirement=matches[0]['requirement']
        if requirement not in byRequirement or requirement in verified or outcome not in ('supported','partial','uncertain','contradicted') or not reason:raise ValueError('模型证据格式错误')
        located=next(((index,part) for index,part in enumerate(item['segments']) if len(fullQuote)<=1000 and quote.strip() and part['source']==source and quote in part['text']),None)
        valid=located is not None
        location={}
        if valid:
            index,part=located;offset=part['text'].index(quote)
            location={'segmentIndex':index,'start':offset,'end':offset+len(quote),'source':part['source'],'method':part.get('method','text')}
            if 'page' in part:location['page']=part['page']
            if 'confidence' in part:location['confidence']=part['confidence']
        criterion=byRequirement[requirement]
        safeguards=[]
        if valid and outcome=='contradicted' and not conflict_supported(criterion['text'],quote):
            outcome='uncertain';safeguards.append('原句没有明确否定能力或量化冲突，按证据不足处理，不能判不合格')
        if valid and location.get('method')=='ocr' and location.get('confidence',1)<0.85:
            outcome='uncertain';safeguards.append('OCR识别置信度偏低，请先核对原件')
        if valid and outcome in ('supported','contradicted') and reason==quote.strip():
            outcome='uncertain';safeguards.append('判断理由仅重复引文，尚未解释与要求的关系')
        verified[requirement]={'requirement':requirement,'requirementText':criterion['text'],'kind':criterion['kind'],
                             'outcome':outcome if valid else 'uncertain','quote':quote if valid else '', 'source':source if valid else '',
                             'traceStatus':'verified' if valid else 'invalid' if quote.strip() else 'missing','location':location,
                             'reason':('；'.join(safeguards)+'；模型原说明：'+reason) if safeguards else reason if valid else '未提供可回溯的原文，不能据此确认匹配或不符合'}
    evidence=[verified.get(row['requirement'],{'requirement':row['requirement'],'requirementText':row['text'],'kind':row['kind'],
              'outcome':'uncertain','quote':'','source':'','traceStatus':'missing','location':{},'reason':'该项尚未完整对照，需人工核实'}) for row in criteria]
    required=[row for row in evidence if row['kind']=='required']
    for row in evidence:
        row['followUp']='请补充“'+row['requirementText']+'”对应的作品、具体职责或可核实经历。' if row['outcome'] in ('partial','uncertain') else ''
    status='pending'
    if required and not item['truncated']:
        if all(row['outcome']=='supported' and row['traceStatus']=='verified' for row in required):status='qualified'
        elif any(row['outcome']=='contradicted' and row['traceStatus']=='verified' for row in required):status='unqualified'
    note={'qualified':'必备项全部匹配且原文可回溯，优先项单列，等待人工确认',
          'unqualified':'必备项存在可回溯原文支持的明确不符合，等待人工确认',
          'pending':'必备项部分匹配、证据不足、未设必备项或材料节选，需人工复核'}[status]
    keyItems=[row['requirementText'] for row in required if row['outcome']!='supported']
    if keyItems:note+='；重点核实：'+'、'.join(keyItems[:3])
    if item['truncated']:note+='；材料未完整覆盖，本轮不能给出合格或不合格强结论'
    if item['warning']:note+='；'+item['warning']
    return status,evidence,note
