"""公开招新展示预设部门介绍和社长发布的照片，不复用内部文档权限。"""
import json
from typing import Literal
from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from .admin import Database, failure, success
from .membership import admin
from ..services.attachments import AttachmentInput, decode_loan_attachment
from ..services.member_invitations import write_transaction

router = APIRouter(prefix='/api')
defaults = {'headline': '把热爱，变成我们的故事', 'subtitle': '在这里遇见同频的伙伴，一起尝试、创造，也一起留下值得纪念的大学时光。',
            'theme': 'violet', 'departmentStyle': 'cards', 'teamStyle': 'carousel', 'activityStyle': 'timeline'}


class SiteSettings(BaseModel):
    headline: str = Field(min_length=1, max_length=100)
    subtitle: str = Field(default='', max_length=1000)
    theme: Literal['violet','forest','sunset'] = 'violet'
    departmentStyle: Literal['cards','editorial','spotlight'] = 'cards'
    teamStyle: Literal['carousel','masonry','filmstrip'] = 'carousel'
    activityStyle: Literal['cards','timeline','feature'] = 'timeline'


class DepartmentIntro(BaseModel):
    introduction: str = Field(min_length=1, max_length=3000)
    highlights: str = Field(default='', max_length=500)
    style: Literal['cards','editorial','spotlight','inherit'] = 'inherit'
    published: bool = False


class AlbumInput(BaseModel):
    kind: Literal['team','activity']
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default='', max_length=3000)
    activityId: int | None = None
    style: Literal['inherit','carousel','masonry','filmstrip'] = 'inherit'
    published: bool = False


class PhotoInput(BaseModel):
    attachment: AttachmentInput
    caption: str = Field(default='', max_length=300)


class PhotoVisibility(BaseModel):
    hidden: bool


def settings(db):
    row = db.execute('SELECT settings_json FROM recruitment_site WHERE id=1').fetchone()
    return defaults | (json.loads(row[0]) if row else {})


def preset_introduction(name):
    templates = [('技术', '用代码和创意解决问题，在项目实践中一起成长。', '项目实践、技术分享、协作创造'),
                 ('宣传', '用镜头、文字和设计，记录并传播社团的精彩。', '摄影记录、视觉设计、内容创作'),
                 ('运营', '把有趣的想法变成活动，让每次相聚都有新的收获。', '活动策划、组织协作、沟通表达'),
                 ('外联', '连接校园内外的伙伴，为社团活动拓展更多可能。', '交流合作、资源协调、活动支持')]
    for keyword, introduction, highlights in templates:
        if keyword in name:
            return introduction, highlights
    return f'欢迎了解{name}，一起发现兴趣、参与实践，找到适合自己的成长方向。', '兴趣探索、团队协作、共同成长'


def albums(db, public=False):
    rows = db.execute("""SELECT x.*,a.title AS activity_title,a.start_at,a.end_at,a.location
        FROM recruitment_albums x LEFT JOIN activities a ON a.id=x.activity_id
        WHERE (?=0 OR (x.published=1 AND (x.kind='team' OR (a.status='approved' AND a.deleted_at IS NULL)))) ORDER BY x.id DESC""", (int(public),)).fetchall()
    result=[]
    for row in rows:
        item=dict(row)
        item['photos']=[dict(photo) for photo in db.execute(
            'SELECT id,name,caption,hidden FROM recruitment_photos WHERE album_id=? AND (?=0 OR hidden=0) ORDER BY id',
            (row['id'], int(public)))]
        result.append(item)
    return result


def department_examples(name):
    """演示方向与授权照片仅作参考，不声称是本部门真实经历。"""
    presets=[('技术','collaboration.jpg',['一起完成小项目，从讨论到交付','分享工具与方法，练习协作开发'],['项目实践与问题拆解','清晰表达与团队协作']),
             ('宣传','workshop.jpg',['用摄影、设计或文字表达想法','参与海报制作与活动记录'],['内容表达与视觉观察','作品整理与沟通协作']),
             ('外联','campus-gathering.jpg',['练习沟通，把校园内外的想法连接起来','与伙伴一起协调活动支持'],['沟通表达与资料准备','团队配合与进度管理'])]
    chosen=next((item for item in presets if item[0] in name),('通用','team-friends.jpg',['参与活动策划与现场协作','和伙伴一起尝试新的兴趣方向'],['组织协作与实践体验','从想法到行动的经验']))
    return {'cover':'/api/recruitment-page/examples/'+chosen[1],'photoCaption':'公开授权演示素材 · Unsplash，非本部门真实照片',
            'responsibilities':chosen[2],'growth':chosen[3],'welcome':'欢迎愿意尝试、认真沟通的同学。无需把自己准备得完美，先从一次参与开始。','example':True}


@router.get('/recruitment-page/examples/{name}')
def example_photo(name:str):
    from pathlib import Path
    from fastapi.responses import FileResponse
    if name not in {'collaboration.jpg','workshop.jpg','campus-gathering.jpg','team-friends.jpg'}:return failure(404,'示例照片不存在')
    path=Path(__file__).resolve().parents[1]/'preview_assets'/'recruitment'/name
    if not path.is_file():return failure(404,'示例照片暂不可用')
    return FileResponse(path,media_type='image/jpeg',headers={'Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'})


@router.get('/recruitment-page')
def public_page(db: Database):
    departments=[]
    for row in db.execute("""SELECT d.id,d.name,p.introduction,p.highlights,p.style,p.published
        FROM departments d LEFT JOIN recruitment_departments p ON p.id=d.id
        WHERE d.archived=0 AND (p.published IS NULL OR p.published=1) ORDER BY d.id"""):
        intro,highlights=preset_introduction(row['name'])
        departments.append({'id':row['id'],'name':row['name'],'introduction':row['introduction'] or intro,
                            'highlights':row['highlights'] or highlights,'style':row['style'] or 'inherit',**department_examples(row['name'])})
    from fastapi.responses import JSONResponse
    return JSONResponse(success({'settings':settings(db),'departments':departments,'albums':albums(db,True)}),
                        headers={'Cache-Control':'no-store'})


@router.get('/recruitment-site-settings')
def get_settings(request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    departments=[]
    for row in db.execute("""SELECT d.id,d.name,p.introduction,p.highlights,p.style,p.published
        FROM departments d LEFT JOIN recruitment_departments p ON p.id=d.id WHERE d.archived=0 ORDER BY d.id"""):
        intro,highlights=preset_introduction(row['name'])
        departments.append(dict(row)|department_examples(row['name'])|{'introduction':row['introduction'] or intro,'highlights':row['highlights'] or highlights,
                                      'style':row['style'] or 'inherit','published':row['published'] is None or bool(row['published'])})
    return success({'settings':settings(db),'departments':departments,'albums':albums(db),
                    'activities':[dict(row) for row in db.execute("SELECT id,title FROM activities WHERE status='approved' AND deleted_at IS NULL ORDER BY start_at DESC")]})


@router.put('/recruitment-site-settings')
def save_settings(body: SiteSettings, request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    if not body.headline.strip():return failure(422,'请填写标题')
    with db:
        db.execute("""INSERT INTO recruitment_site(id,settings_json) VALUES(1,?)
            ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json,update_time=CURRENT_TIMESTAMP""",
                   (json.dumps(body.model_dump(),ensure_ascii=False),))
    return success()


@router.put('/recruitment-departments/{departmentId}')
def save_department(departmentId: int, body: DepartmentIntro, request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    if not body.introduction.strip():return failure(422,'请填写部门介绍')
    with write_transaction(db):
        if not db.execute('SELECT 1 FROM departments WHERE id=? AND archived=0',(departmentId,)).fetchone():
            return failure(404,'部门不存在或已归档')
        db.execute("""INSERT INTO recruitment_departments(id,introduction,highlights,style,published) VALUES(?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET introduction=excluded.introduction,highlights=excluded.highlights,
            style=excluded.style,published=excluded.published,update_time=CURRENT_TIMESTAMP""",
            (departmentId,body.introduction.strip(),body.highlights.strip(),body.style,body.published))
    return success()


def validate_album(db,body):
    return (body.title.strip() and (body.kind=='team' and body.activityId is None or body.kind=='activity' and body.activityId is not None
            and db.execute("SELECT 1 FROM activities WHERE id=? AND status='approved' AND deleted_at IS NULL",(body.activityId,)).fetchone()))


@router.post('/recruitment-albums')
def create_album(body: AlbumInput, request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    with write_transaction(db):
        if not validate_album(db,body):return failure(422,'请填写标题，活动相册须关联已批准活动；团建相册不关联活动')
        itemId=db.execute('INSERT INTO recruitment_albums(kind,title,description,activity_id,style,published) VALUES(?,?,?,?,?,?)',
                          (body.kind,body.title.strip(),body.description.strip(),body.activityId,body.style,body.published)).lastrowid
    return success({'id':itemId})


@router.put('/recruitment-albums/{albumId}')
def update_album(albumId: int, body: AlbumInput, request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    with write_transaction(db):
        if not validate_album(db,body):return failure(422,'请检查相册标题和关联活动')
        if not db.execute('SELECT 1 FROM recruitment_albums WHERE id=?',(albumId,)).fetchone():return failure(404,'相册不存在')
        db.execute('UPDATE recruitment_albums SET kind=?,title=?,description=?,activity_id=?,style=?,published=?,update_time=CURRENT_TIMESTAMP WHERE id=?',
                   (body.kind,body.title.strip(),body.description.strip(),body.activityId,body.style,body.published,albumId))
    return success()


@router.post('/recruitment-albums/{albumId}/photos')
def upload_photo(albumId: int, body: PhotoInput, request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    try:
        name,contentType,content=decode_loan_attachment(body.attachment)
        valid=(contentType=='image/jpeg' and content.startswith(b'\xff\xd8\xff')
               or contentType=='image/png' and content.startswith(b'\x89PNG\r\n\x1a\n')
               or contentType=='image/gif' and content.startswith((b'GIF87a',b'GIF89a'))
               or contentType=='image/webp' and content[:4]==b'RIFF' and content[8:12]==b'WEBP')
        if not valid:raise ValueError('请上传有效的PNG/JPG/GIF/WebP图片')
    except ValueError as error:return failure(422,str(error))
    with write_transaction(db):
        if not db.execute('SELECT 1 FROM recruitment_albums WHERE id=?',(albumId,)).fetchone():return failure(404,'相册不存在')
        if db.execute('SELECT COUNT(*) FROM recruitment_photos WHERE album_id=? AND hidden=0',(albumId,)).fetchone()[0]>=30:
            return failure(422,'单个相册最多30张展示照片')
        photoId=db.execute('INSERT INTO recruitment_photos(album_id,name,content_type,content,caption) VALUES(?,?,?,?,?)',
                           (albumId,name,contentType,content,body.caption.strip())).lastrowid
    return success({'id':photoId})


@router.put('/recruitment-photos/{photoId}')
def hide_photo(photoId: int, body: PhotoVisibility, request: Request, db: Database):
    _,error=admin(request,db,president=True)
    if error is not None:return error
    with write_transaction(db):
        row=db.execute('SELECT album_id,hidden FROM recruitment_photos WHERE id=?',(photoId,)).fetchone()
        if not row:return failure(404,'照片不存在')
        if not body.hidden and row['hidden'] and db.execute('SELECT COUNT(*) FROM recruitment_photos WHERE album_id=? AND hidden=0',(row['album_id'],)).fetchone()[0]>=30:
            return failure(422,'单个相册最多展示30张照片')
        cursor=db.execute('UPDATE recruitment_photos SET hidden=?,update_time=CURRENT_TIMESTAMP WHERE id=?',(body.hidden,photoId))
    return success() if cursor.rowcount else failure(404,'照片不存在')


@router.get('/recruitment-photos/{photoId}/content')
def photo_content(photoId: int, request: Request, db: Database):
    row=db.execute("""SELECT p.*,x.published,x.kind,a.status,a.deleted_at FROM recruitment_photos p
        JOIN recruitment_albums x ON x.id=p.album_id LEFT JOIN activities a ON a.id=x.activity_id WHERE p.id=?""",(photoId,)).fetchone()
    public=row is not None and row['published'] and not row['hidden'] and (row['kind']=='team' or row['status']=='approved' and not row['deleted_at'])
    if not public:
        _,error=admin(request,db,president=True)
        if error is not None:return failure(404,'照片不存在或未公开')
    if row is None:return failure(404,'照片不存在')
    return Response(row['content'],media_type=row['content_type'],headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
