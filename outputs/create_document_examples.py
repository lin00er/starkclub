"""用工作区文档运行时生成用于原页预览的Word和PDF，不依赖业务后端环境。"""
from pathlib import Path
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.oxml.ns import qn
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib import colors
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import pypdfium2 as pdfium

root = Path(__file__).resolve().parent / 'document-examples'
root.mkdir(exist_ok=True)
doc = Document()
section = doc.sections[0]
section.top_margin = section.bottom_margin = Cm(2.2)
section.left_margin = section.right_margin = Cm(2.4)
for name in ['Normal','Title','Heading 1','Heading 2']:
    style = doc.styles[name]
    style.font.name = 'Microsoft YaHei'
    style._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), 'Microsoft YaHei')
    style.font.color.rgb = RGBColor(0,0,0)
doc.styles['Normal'].font.size = Pt(11)
doc.styles['Normal'].paragraph_format.space_after = Pt(8)
doc.add_heading('演示 · 社团筹备会议记录', 0)
doc.add_paragraph('预览示例｜非真实会议记录，仅用于验证 Word 文字预览。')
doc.add_heading('一、会议基本信息', 1)
for text in ['日期：2026年11月24日 18:30—19:00', '地点：示例活动室', '参与：演示宣传组、策划组、技术组']:
    doc.add_paragraph(text)
doc.add_heading('二、讨论事项', 1)
doc.add_paragraph('讨论迎新活动的宣传、现场引导及资料归档。活动信息需经负责人核对后再发布。')
table = doc.add_table(rows=1, cols=3)
table.style = 'Table Grid'
for cell,text in zip(table.rows[0].cells,['分工','交付内容','负责人']):cell.text=text
for values in [('宣传设计','活动海报和推文草稿','演示同学甲'),('现场接待','签到指引和动线检查','演示同学乙'),('资料归档','整理会议记录与活动照片','演示同学丙')]:
    for cell,text in zip(table.add_row().cells,values):cell.text=text
doc.add_heading('三、后续安排', 1)
doc.add_paragraph('先提交任务成果，再由负责人审核；活动结束后整理复盘记录。')
doc.add_paragraph('预览检查：中文、段落、标题及表格文字可读取；原始排版请下载 Word 查看。')
doc.save(root/'演示-会议记录.docx')

pdfmetrics.registerFont(TTFont('ExampleHei', 'C:/Windows/Fonts/simhei.ttf'))
body = ParagraphStyle('Body',fontName='ExampleHei',fontSize=11,leading=19,spaceAfter=10)
title = ParagraphStyle('Title',parent=body,fontSize=22,leading=30,spaceAfter=16,textColor=colors.black)
heading = ParagraphStyle('Heading',parent=body,fontSize=14,leading=22,spaceBefore=12)
story=[Paragraph('演示 · 校园协作体验策划案',title),
       Paragraph('PDF 预览示例｜虚构活动，仅用于检查文字、表格和中文字体展示。',body),
       Paragraph('01　活动概况',heading),
       Paragraph('活动日期：2026年11月24日　地点：示例活动室<br/>预估人数：30人　预期预算：500元',body),
       Paragraph('02　主要流程',heading),
       Paragraph('签到接待 → 分组交流 → 协作体验 → 成果分享 → 场地整理',body),
       Paragraph('03　示例预算',heading)]
rows=[[Paragraph(text,body) for text in row] for row in [('项目','数量','预算（元）'),('纸张与文具','1批','120'),('展示与布置','1批','180'),('备用物资','1批','200'),('合计','—','500')]]
table=Table(rows,colWidths=[210,100,150],hAlign='LEFT')
table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#edf0f6')),('GRID',(0,0),(-1,-1),.5,colors.HexColor('#d2d8e2')),('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),10),('TOPPADDING',(0,0),(-1,-1),7)]))
story.extend([table,Spacer(1,12),Paragraph('04　安全与应急',heading),Paragraph('设备故障时暂停体验并联系负责人；人员不适时先停止活动并寻求现场帮助。活动结束后清点物资，提交归还凭证。',body)])
target=root/'演示-活动策划.pdf'
SimpleDocTemplate(str(target),pagesize=(595.28,841.89),leftMargin=54,rightMargin=54,topMargin=48,bottomMargin=48).build(story)
qa = Path(__file__).resolve().parents[1]/'.runtime'/'document-example-qa'
qa.mkdir(exist_ok=True)
with pdfium.PdfDocument(str(target)) as pdf:
    for index,page in enumerate(pdf):
        page.render(scale=1.4).to_pil().save(qa/f'pdf-page-{index+1}.png')
print('已生成 Word、PDF 示例及 PDF 检查图')
