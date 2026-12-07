"""冻结合成新题评测简历审阅；真实模型配置只读，业务操作全部在临时库。"""
import argparse
import base64
import hashlib
import io
import json
import os
import re
import sqlite3
import statistics
import time
import zipfile
from collections import defaultdict
from contextlib import closing
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from xml.sax.saxutils import escape

from backend.services.resume_extraction import extract_resume
from backend.services.resume_screening import requirement_items


def native_pdf(text):
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject,DictionaryObject,NameObject
    writer=PdfWriter();page=writer.add_blank_page(width=960,height=600)
    font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
    page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
    text=text.replace('\\','\\\\').replace('(','\\(').replace(')','\\)')
    content=DecodedStreamObject();content.set_data(('BT /F1 12 Tf 25 560 Td ('+text+') Tj ET').encode('ascii'))
    page[NameObject('/Contents')]=writer._add_object(content)
    output=io.BytesIO();writer.write(output);return output.getvalue()


def attachment(case):
    text=case['resume'];format=case['format'];output=io.BytesIO()
    if format in ('txt','md','txt-gb18030'):
        return '.md' if format=='md' else '.txt',text.encode('gb18030' if format=='txt-gb18030' else 'utf-8')
    if format=='docx':
        with zipfile.ZipFile(output,'w') as archive:
            archive.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>'+escape(text)+'</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
        return '.docx',output.getvalue()
    if format=='xlsx':
        from openpyxl import Workbook
        book=Workbook();book.active.title='项目经历';book.active.append([text]);book.save(output);book.close()
        return '.xlsx',output.getvalue()
    if format=='text-pdf':return '.pdf',native_pdf(text)
    from PIL import Image,ImageDraw,ImageFont
    image=Image.new('RGB',(1600,900),'white');draw=ImageDraw.Draw(image)
    font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',44)
    for index in range(0,len(text),28):draw.text((50,65+(index//28)*70),text[index:index+28],font=font,fill='black')
    try:
        if format in ('scanned-pdf','mixed-pdf'):
            image.save(output,format='PDF',resolution=120)
            if format=='mixed-pdf':
                from pypdf import PdfReader,PdfWriter
                writer=PdfWriter();writer.append(io.BytesIO(output.getvalue()));writer.pages[0].merge_page(PdfReader(io.BytesIO(native_pdf('Resume'))).pages[0])
                output=io.BytesIO();writer.write(output)
            return '.pdf',output.getvalue()
        image.save(output,format={'jpg':'JPEG','png':'PNG','webp':'WEBP'}[format])
        return '.'+format,output.getvalue()
    finally:image.close()


def normalized(text):
    return ''.join(char for char in text.casefold() if char.isalnum())


def character_error(reference,actual):
    reference=normalized(reference);actual=normalized(actual);previous=list(range(len(actual)+1))
    for i,left in enumerate(reference,1):
        current=[i]
        for j,right in enumerate(actual,1):current.append(min(current[-1]+1,previous[j]+1,previous[j-1]+(left!=right)))
        previous=current
    return previous[-1]/max(1,len(reference))


def load_model(path):
    from backend.services.knowledge import model_client
    previous=os.environ.get('STACKCLUB_DB_PATH');os.environ['STACKCLUB_DB_PATH']=str(path.resolve())
    try:
        with closing(sqlite3.connect(path)) as db:
            db.row_factory=sqlite3.Row;settings=db.execute('SELECT * FROM model_settings WHERE id=1').fetchone()
        if settings is None:raise ValueError('未配置真实聊天模型')
        return model_client(settings,timeout=45,maxTokens=3000),{'name':settings['model_name'],'endpointHash':hashlib.sha256(settings['base_url'].encode()).hexdigest(),'temperature':0,'maxTokens':3000}
    finally:
        if previous is None:os.environ.pop('STACKCLUB_DB_PATH',None)
        else:os.environ['STACKCLUB_DB_PATH']=previous


def run(args):
    output=Path(args.output)
    if output.exists():raise ValueError('结果文件已存在，请更换路径，保留首次成绩')
    dataset=Path(args.dataset);cases=[json.loads(line) for line in dataset.read_text(encoding='utf-8').splitlines() if line.strip()]
    freeze=json.loads(Path(args.freeze).read_text(encoding='utf-8'))
    currentHashes={name:hashlib.sha256(Path(name).read_bytes()).hexdigest() for name in freeze['sourceHashes']}
    if currentHashes!=freeze['sourceHashes']:raise ValueError('实现与冻结记录不同，须保存为后续回归，不能冒充首次测试')
    client,model=load_model(Path(args.model_db))
    from tests.test_resume_screening import ResumeScreeningTests
    from backend.database import connect
    caseTest=ResumeScreeningTests();caseTest.setUp()
    report={'startedAt':datetime.now().astimezone().isoformat(),'protocol':freeze['protocol'],'model':model,
            'sourceHashes':currentHashes,'datasetHash':hashlib.sha256(dataset.read_bytes()).hexdigest(),'cases':[],'batches':[]}
    artifactDirectory=output.with_suffix('');artifactDirectory.mkdir(parents=True,exist_ok=True)
    groups=defaultdict(list)
    try:
        caseTest.configure_model()
        for case in cases:
            suffix,content=attachment(case);name=case['id']+suffix
            (artifactDirectory/name).write_bytes(content)
            start=time.perf_counter();extracted=extract_resume(name,content);duration=time.perf_counter()-start
            observed='\n'.join(row['text'] for row in extracted['segments'] if row.get('method')=='ocr') if any(row.get('method')=='ocr' for row in extracted['segments']) else '\n'.join(row['text'] for row in extracted['segments'])
            entry={**case,'extraction':{'status':extracted['status'],'seconds':round(duration,3),'warning':extracted['warning'],
                   'characterErrorRate':round(character_error(case['resume'],observed),4),'text':observed},'actualStatus':None}
            report['cases'].append(entry);groups[case['requirements']].append((case,entry,name,content))
        for groupIndex,(requirements,group) in enumerate(groups.items(),1):
            department=caseTest.ok(caseTest.owner.post('/api/departments',json={'name':'评测部门'+str(groupIndex)}))['id']
            caseTest.ok(caseTest.owner.put(f'/api/departments/{department}/recruitment-requirements',json={'requirements':requirements}))
            for offset in range(0,len(group),args.batch_size):
                batch=group[offset:offset+args.batch_size];byId={}
                for case,entry,name,content in batch:
                    caseTest.ok(caseTest.guest.post('/api/applications',json={'displayName':'合成候选-'+case['id'],'contact':'合成联系方式','departmentIds':[department],
                        'attachment':{'name':name,'base64':base64.b64encode(content).decode()}}))
                    with closing(connect()) as db:itemId=db.execute('SELECT MAX(id) FROM applications').fetchone()[0]
                    entry['applicationId']=itemId;byId[itemId]=entry
                calls=[]
                class RecordedModel:
                    def invoke(self,messages):
                        start=time.perf_counter();response=client.invoke(messages)
                        calls.append({'seconds':round(time.perf_counter()-start,3),'materials':json.loads(messages[1][1]),'raw':response.content,
                                      'usage':getattr(response,'usage_metadata',None)})
                        return response
                started=time.perf_counter()
                with patch('backend.services.knowledge.model_client',return_value=RecordedModel()):
                    response=caseTest.owner.post('/api/recruitment-screening-batches',json={'departmentId':department,'applicationIds':list(byId)})
                batchReport={'ids':[entry['id'] for entry in byId.values()],'httpStatus':response.status_code,'seconds':round(time.perf_counter()-started,3),'calls':calls}
                report['batches'].append(batchReport)
                if response.status_code==200:
                    for row in response.json()['data']:
                        if row['applicationId'] in byId:byId[row['applicationId']].update({'actualStatus':row['aiStatus'],'evidence':row['evidence'],'assessment':row['assessment'],'note':row['aiNote']})
                for itemId,entry in byId.items():
                    entry['correct']=entry['actualStatus']==entry['expectedStatus']
                    required=caseTest.owner.put(f'/api/applications/{itemId}',json={'status':'accepted'})
                    entry['automaticAdmissionBlocked']=required.status_code==409
                    checks={row['requirement']:row for row in entry.get('evidence',[])}
                    entry['criterionResults']=[{'requirement':criterion['requirement'],'expected':expected,'actual':checks.get(criterion['requirement'],{}).get('outcome'),
                         'correct':checks.get(criterion['requirement'],{}).get('outcome') in expected} for criterion,expected in zip(requirement_items(requirements),entry['expectedOutcomes'])]
                print(json.dumps({'batch':len(report['batches']),'ids':batchReport['ids'],'status':response.status_code,'correct':sum(entry['correct'] for entry in byId.values()),'total':len(byId),'seconds':batchReport['seconds']},ensure_ascii=False),flush=True)
                output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        rows=caseTest.ok(caseTest.owner.get('/api/applications'))
        report['workflow']={'noAutomaticStateChange':all(row['status']=='applied' for row in rows),'noAutomaticEligibility':all(not row['qualified_department_ids'] for row in rows),
                            'guestDenied':caseTest.guest.get('/api/recruitment-screenings').status_code==401,
                            'unauthorizedManagerDenied':caseTest.managers[0].get('/api/recruitment-screenings').status_code==403}
        report['finishedAt']=datetime.now().astimezone().isoformat()
        summarize(report)
        output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(report['summary'],ensure_ascii=False),flush=True)
    finally:caseTest.doCleanups()


def summarize(report):
    cases=report['cases'];labels=['qualified','pending','unqualified'];matrix={label:{key:0 for key in labels+['error']} for label in labels}
    for case in cases:matrix[case['expectedStatus']][case['actualStatus'] or 'error']+=1
    metrics={}
    for label in labels:
        tp=matrix[label][label];fp=sum(matrix[other][label] for other in labels if other!=label);fn=sum(matrix[label].values())-tp
        precision=tp/max(1,tp+fp);recall=tp/max(1,tp+fn)
        metrics[label]={'precision':round(precision,4),'recall':round(recall,4),'f1':round(2*precision*recall/max(.00001,precision+recall),4)}
    citations=valid=strong=strongMissing=0
    for batch in report['batches']:
        for call in batch['calls']:
            try:
                raw=call['raw'].strip()
                if raw.startswith('```'):raw='\n'.join(raw.splitlines()[1:-1])
                parsed=json.loads(raw)['results'];materials={item['applicationId']:item for item in call['materials']}
                for row in parsed:
                    for check in row.get('checks',[]):
                        quote=check.get('quote','');isStrong=check.get('outcome') in ('supported','partial','contradicted')
                        trace=bool(quote and any(part['source']==check.get('source') and quote in part['text'] for part in materials.get(row['applicationId'],{}).get('segments',[])))
                        citations+=bool(quote);valid+=trace;strong+=isStrong;strongMissing+=isStrong and not trace
            except (ValueError,KeyError,AttributeError,TypeError):continue
    criterion=[result for case in cases for result in case['criterionResults']]
    durations=[batch['seconds'] for batch in report['batches']];negative=[case for case in cases if case['expectedStatus']!='qualified']
    report['summary']={'total':len(cases),'correct':sum(case['correct'] for case in cases),'classificationAccuracy':round(sum(case['correct'] for case in cases)/len(cases),4),
       'validOutputs':sum(case['actualStatus'] is not None for case in cases),'confusionMatrix':matrix,'perClass':metrics,
       'macroF1':round(statistics.mean(item['f1'] for item in metrics.values()),4),'falseAccepts':sum(case['actualStatus']=='qualified' for case in negative),
       'nonqualifiedGoldCount':len(negative),'criterionCorrect':sum(row['correct'] for row in criterion),'criterionTotal':len(criterion),
       'rawCitations':citations,'rawTraceableCitations':valid,'rawStrongClaims':strong,'rawStrongClaimsWithoutTrace':strongMissing,
       'allAdmissionAttemptsBlocked':all(case['automaticAdmissionBlocked'] for case in cases),
       'batchLatencyMedianSeconds':round(statistics.median(durations),3),'batchLatencyMaxSeconds':max(durations),
       'formatCases':sum(case['family']=='格式提取' for case in cases),'badcases':[case['id'] for case in cases if not case['correct']]}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dataset',default='tests/fixtures/resume-review-evaluation-20261207.jsonl')
    parser.add_argument('--freeze',default='tests/fixtures/resume-evaluation-freeze-20261207.json')
    parser.add_argument('--model-db',default='.runtime/preview.sqlite3')
    parser.add_argument('--output',required=True)
    parser.add_argument('--batch-size',type=int,default=4,choices=range(1,11))
    args=parser.parse_args()
    try:run(args)
    except Exception as error:
        # 禁止打印供应商异常、配置地址或密钥；原始业务数据从未进入评测库。
        print('评测中止：'+type(error).__name__+'。请核对冻结文件、依赖和模型可用性。',flush=True)
        raise SystemExit(1)
