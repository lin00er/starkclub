"""合成简历验证多格式、本地OCR、部门要求、上下文边界及权限；不读取真实简历。"""
import base64
import io
import json
import unittest
import zipfile
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import patch

from openpyxl import Workbook
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from backend.database import connect, initialize_database
from backend.services.conversation_context import bound_materials
from backend.services.resume_extraction import extract_resume
from tests import test_compact_workflows as compact


def text_pdf():
    writer=PdfWriter()
    page=writer.add_blank_page(width=600,height=800)
    font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
    page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
    stream=DecodedStreamObject()
    stream.set_data(b'BT /F1 16 Tf 40 700 Td (Python project and photography experience) Tj ET')
    page[NameObject('/Contents')]=writer._add_object(stream)
    output=io.BytesIO();writer.write(output)
    return output.getvalue()


class ResumeExtractionTests(unittest.TestCase):
    def test_text_encodings_docx_tables_headers_and_xlsx(self):
        for name,content in [('简历.txt','摄影与活动策划'.encode('gb18030')),('简历.md','\ufeff# 摄影与活动策划'.encode())]:
            result=extract_resume(name,content)
            self.assertEqual(result['status'],'extracted');self.assertIn('摄影与活动策划',result['text'])
        output=io.BytesIO()
        with zipfile.ZipFile(output,'w') as archive:
            archive.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>活动策划</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Python作品</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
            archive.writestr('word/header1.xml','<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页眉经历</w:t></w:r></w:p></w:hdr>')
        result=extract_resume('表格简历.docx',output.getvalue())
        self.assertIn('Python作品',result['text']);self.assertIn('页眉经历',result['text'])
        workbook=Workbook();workbook.active.title='经历';workbook.active.append(['摄影',2026])
        output=io.BytesIO();workbook.save(output);workbook.close()
        result=extract_resume('简历.xlsx',output.getvalue())
        self.assertIn('摄影 | 2026',result['text']);self.assertIn('工作表：经历',result['text'])

    def test_pdf_native_page_source_and_corrupt_encrypted_limits(self):
        result=extract_resume('文字.pdf',text_pdf())
        self.assertIn('photography',result['text']);self.assertEqual(result['segments'][0]['page'],1)
        self.assertEqual(result['segments'][0]['method'],'text')
        writer=PdfWriter();writer.add_blank_page(width=100,height=100);writer.encrypt('测试密码')
        output=io.BytesIO();writer.write(output)
        for name,content in [('旧简历.doc',b'old'),('加密.pdf',output.getvalue()),('损坏.docx',b'bad'),('过大.txt',b'x'*(3*1024*1024+1))]:
            result=extract_resume(name,content)
            self.assertFalse(result['text']);self.assertTrue(result['warning'])
        result=extract_resume('空白.txt',b' ')
        self.assertEqual(result['status'],'empty');self.assertIn('不代表',result['warning'])
        result=extract_resume('长文本.txt',('经历'*20000).encode())
        self.assertEqual(len(result['segments'][0]['text']),24000);self.assertIn('节选',result['warning'])
        output=io.BytesIO()
        with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as archive:archive.writestr('word/document.xml',b'x'*(30*1024*1024+1))
        self.assertEqual(extract_resume('压缩包.docx',output.getvalue())['status'],'failed')

    def test_real_local_image_and_scanned_pdf_ocr(self):
        from PIL import Image,ImageDraw,ImageFont
        image=Image.new('RGB',(1400,900),'white')
        draw=ImageDraw.Draw(image);font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',44)
        draw.text((60,80),'简历：活动策划与摄影经验',font=font,fill='black')
        draw.text((60,180),'Python project experience',font=font,fill='black')
        output=io.BytesIO();image.save(output,format='PNG')
        result=extract_resume('合成简历.png',output.getvalue())
        self.assertEqual(result['status'],'extracted',result['warning'])
        self.assertIn('活动策划',result['text']);self.assertIn('Python',result['text'])
        self.assertEqual(result['segments'][0]['method'],'ocr');self.assertIn('OCR',result['warning'])
        output=io.BytesIO();image.save(output,format='PDF',resolution=120)
        result=extract_resume('扫描简历.pdf',output.getvalue())
        self.assertEqual(result['status'],'extracted',result['warning']);self.assertIn('摄影',result['text'])
        self.assertEqual(result['segments'][0]['page'],1);self.assertEqual(result['segments'][0]['method'],'ocr')
        writer=PdfWriter();writer.append(io.BytesIO(output.getvalue()))
        from pypdf import PdfReader
        writer.pages[0].merge_page(PdfReader(io.BytesIO(text_pdf())).pages[0])
        mixed=io.BytesIO();writer.write(mixed)
        result=extract_resume('混合简历.pdf',mixed.getvalue())
        self.assertIn('Python project',result['text']);self.assertIn('活动策划',result['text'])
        self.assertEqual({part['method'] for part in result['segments']},{'text','ocr'})
        for suffix,formatName in [('.jpg','JPEG'),('.webp','WEBP')]:
            output=io.BytesIO();image.save(output,format=formatName)
            result=extract_resume('合成简历'+suffix,output.getvalue())
            self.assertIn('活动策划',result['text']);self.assertEqual(result['segments'][0]['method'],'ocr')
        image.close()

    def test_ocr_failure_keeps_native_text_and_never_claims_absence_of_ability(self):
        writer=PdfWriter();writer.add_blank_page(width=100,height=100)
        output=io.BytesIO();writer.write(output)
        with patch('backend.services.resume_extraction.ocr_pages',side_effect=ValueError('private-info')):
            result=extract_resume('空白超时.pdf',output.getvalue())
        self.assertIn('OCR失败',result['warning']);self.assertNotIn('private-info',str(result))
        self.assertEqual(result['status'],'empty')

    def test_many_departments_fit_budget_and_keep_ocr_warnings(self):
        candidates=[{'applicationId':index,'name':'甲','resume':'经历'*10000,'introduction':'介绍'*1000,'answers':{},'warning':'OCR须核对原件',
                     'departmentRequirements':[{'id':number,'name':'部门','requirements':'要求'*1500} for number in range(20)]} for index in range(10)]
        materials=bound_materials(candidates,24000)
        self.assertLessEqual(len(materials.encode()),24000)
        data=json.loads(materials);self.assertEqual(len(data),10)
        self.assertTrue(all('OCR' in item['warning'] and '节选' in item['warning'] for item in data))
        self.assertTrue(all(len(item['departmentRequirements'])==20 for item in data))


class ResumeRequirementsApiTests(unittest.TestCase):
    setUp=compact.CompactWorkflowTests.setUp
    client=compact.CompactWorkflowTests.client
    member=compact.CompactWorkflowTests.member
    member_client=compact.CompactWorkflowTests.member_client
    ok=compact.CompactWorkflowTests.ok
    application=compact.CompactWorkflowTests.application
    provision=compact.CompactWorkflowTests.provision
    grant=compact.CompactWorkflowTests.grant
    login_as=compact.CompactWorkflowTests.login_as
    configure_model=compact.CompactWorkflowTests.configure_model

    def save_requirements(self,index,text):
        return self.owner.put(f'/api/departments/{self.departments[index]}/recruitment-requirements',json={'requirements':text})

    def test_department_requirements_persist_separately_validate_and_upgrade(self):
        self.ok(self.save_requirements(0,'  熟悉Python，提供作品  '))
        self.ok(self.owner.put(f'/api/departments/{self.departments[0]}',json={'name':'技术更新'}))
        rows=self.ok(self.owner.get('/api/department-dashboard'))
        self.assertEqual(rows[0]['recruitment_requirements'],'熟悉Python，提供作品')
        self.assertNotIn('recruitment_requirements',self.ok(self.owner.get('/api/departments'))[0])
        self.assertNotIn('recruitment_requirements',self.guest.get('/api/recruitment-page').text)
        path=f'/api/departments/{self.departments[0]}/recruitment-requirements'
        self.ok(self.managers[0].put(path,json={'requirements':'越权'}),403)
        self.ok(self.guest.put(path,json={'requirements':'越权'}),401)
        self.ok(self.owner.put(path,json={'requirements':'字'*3001}),422)
        self.ok(self.save_requirements(0,''));self.assertEqual(self.ok(self.owner.get('/api/department-dashboard'))[0]['recruitment_requirements'],'')
        self.ok(self.owner.delete(f'/api/departments/{self.departments[0]}'))
        self.ok(self.save_requirements(0,'已归档'),404)
        with closing(connect()) as db,db:db.execute('ALTER TABLE departments DROP COLUMN recruitment_requirements')
        initialize_database()
        with closing(connect()) as db:
            self.assertEqual(db.execute('SELECT recruitment_requirements FROM departments LIMIT 1').fetchone()[0],'')

    def test_extraction_and_each_model_turn_use_only_latest_selected_department_requirements(self):
        item=self.application();other=self.application()
        with closing(connect()) as db,db:
            db.execute('UPDATE applications SET department_id=? WHERE id=?',(self.departments[0],item))
            db.execute('UPDATE applications SET introduction=? WHERE id=?',('未选择私密报名',other))
        self.ok(self.save_requirements(0,'摄影构图与活动策划'))
        self.ok(self.save_requirements(1,'不应发送的部门要求'))
        path=f'/api/applications/{item}/resume-extraction'
        result=self.ok(self.owner.get(path))
        self.assertEqual(self.owner.get(path).headers.get('cache-control'),'private, no-store')
        self.assertIn('有摄影和活动策划经验',result['text'])
        self.assertEqual([row['id'] for row in result['requirements']],[self.departments[0]])
        self.ok(self.managers[0].get(path),403);self.ok(self.guest.get(path),401)
        self.configure_model()
        session=self.ok(self.owner.post('/api/recruitment-review-sessions',json={'applicationIds':[item]}))
        with patch('backend.services.knowledge.model_client') as model:
            model.return_value.invoke.return_value=SimpleNamespace(content='要求：摄影；证据：正文；结论：有证据支持，作品待核实')
            for revision,requirements in [(0,'摄影构图与活动策划'),(1,'更新要求：作品和排版')]:
                self.ok(self.save_requirements(0,requirements))
                self.ok(self.owner.post(f"/api/recruitment-review-sessions/{session['id']}/messages",json={'question':'按要求分析','revision':revision}))
                messages=model.return_value.invoke.call_args.args[0]
                materials=json.loads(messages[1][1].split('：',1)[1])
                self.assertEqual(materials[0]['departmentRequirements'][0]['requirements'],requirements)
                payload=str(messages)
                for text in ['原文证据','未见证据','不打分排名','部门要求']:self.assertIn(text,payload)
                self.assertNotIn('不应发送的部门要求',payload);self.assertNotIn('未选择私密报名',payload)
        self.assertTrue(all(row['status']=='applied' for row in self.ok(self.owner.get('/api/applications'))))

    def test_revoke_during_extraction_discards_result_even_with_cached_text(self):
        item=self.application();account=self.provision();self.grant(self.memberIds[0],[('recruitment.manage','all')]);reviewer=self.login_as(account)
        path=f'/api/applications/{item}/resume-extraction'
        self.ok(reviewer.get(path))
        def revoke(*args):
            self.grant(self.memberIds[0],[],revision=1)
            return {'text':'敏感简历内容','segments':[],'warning':'','status':'extracted'}
        with patch('backend.services.resume_extraction.extract_resume',side_effect=revoke):
            response=reviewer.get(path)
        self.ok(response,401);self.assertNotIn('敏感简历内容',response.text)

    def test_multiple_choices_take_precedence_over_legacy_department(self):
        item=self.application()
        with closing(connect()) as db,db:
            db.execute('UPDATE applications SET department_id=? WHERE id=?',(self.departments[0],item))
            db.execute('INSERT INTO application_departments(application_id,department_id) VALUES(?,?)',(item,self.departments[1]))
        result=self.ok(self.owner.get(f'/api/applications/{item}/resume-extraction'))
        self.assertEqual([row['id'] for row in result['requirements']],[self.departments[1]])
        with closing(connect()) as db,db:
            db.execute('INSERT INTO application_departments(application_id,department_id) VALUES(?,?)',(item,self.departments[0]))
        result=self.ok(self.owner.get(f'/api/applications/{item}/resume-extraction'))
        self.assertEqual({row['id'] for row in result['requirements']},set(self.departments))

    def test_resume_specific_upload_formats_do_not_expand_other_attachments(self):
        for name in ['简历.md','简历.webp']:
            self.ok(self.guest.post('/api/applications',json={'displayName':'新候选','contact':'测试','attachment':{'name':name,'base64':base64.b64encode(b'resume').decode()}}))
        response=self.guest.post('/api/applications',json={'displayName':'旧版','contact':'测试','attachment':{'name':'简历.doc','base64':base64.b64encode(b'old').decode()}})
        self.ok(response,422);self.assertIn('DOCX',response.text)


if __name__=='__main__':
    unittest.main()
