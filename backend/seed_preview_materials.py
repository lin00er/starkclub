"""按用户要求添加标注演示的相册、Word/PDF；重复执行不覆盖现有资料。"""
import secrets
from contextlib import closing
from pathlib import Path
from .database import connect, initialize_database
from .routes.documents import storage_path, fileTypes
from .services.member_invitations import write_transaction

root = Path(__file__).resolve().parents[1]


def seed_materials(db):
    owner = db.execute("SELECT id FROM members WHERE role='president' AND active=1 ORDER BY id LIMIT 1").fetchone()
    if owner is None:
        raise ValueError('请先初始化社长')
    count = {'documents': 0, 'photos': 0, 'albums': 0}
    assets = [('team-friends.jpg','一起出发'),('campus-gathering.jpg','户外交流'),('workshop.jpg','交流分享'),('collaboration.jpg','协作体验')]
    for name,_ in assets:
        if not (root/'outputs/recruitment-samples'/name).is_file():
            raise ValueError('示例照片缺失：'+name)
    for name in ['演示-会议记录.docx','演示-活动策划.pdf']:
        if not (root/'outputs/document-examples'/name).is_file():
            raise ValueError('请先生成示例文档：'+name)
    with write_transaction(db):
        for category,name in [('会议记录','演示-会议记录.docx'),('活动策划案','演示-活动策划.pdf')]:
            if db.execute('SELECT 1 FROM documents WHERE name=?', (name,)).fetchone():
                continue
            folder = db.execute("SELECT id FROM document_folders WHERE name='演示预览示例' AND category=? AND parent_id IS NULL AND owner_id=?", (category,owner['id'])).fetchone()
            folderId=folder['id'] if folder else db.execute("INSERT INTO document_folders(owner_id,category,name) VALUES(?,?,'演示预览示例')", (owner['id'],category)).lastrowid
            content=(root/'outputs/document-examples'/name).read_bytes()
            key=secrets.token_hex(24);target=storage_path(key);target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(content)
            db.execute("""INSERT INTO documents(owner_id,name,category,access,storage_key,content_type,size,folder_id,approval_status,review_note,reviewed_by)
                VALUES(?,?,?,'members',?,?,?,?,'approved','按用户要求添加的预览演示文档，非真实业务记录',?)""",
                (owner['id'],name,category,key,fileTypes[Path(name).suffix],len(content),folderId,owner['id']))
            count['documents']+=1
        # 单独建立虚构活动，不把已有内部活动信息自动公开。
        activity=db.execute("SELECT id FROM activities WHERE title='演示·校园协作体验（素材展示）'").fetchone()
        activityId=activity['id'] if activity else db.execute("""INSERT INTO activities(organizer_id,title,location,start_at,end_at,check_in_start,check_in_end,status,expected_attendees)
            VALUES(?,'演示·校园协作体验（素材展示）','虚构示例活动室',1795504800,1795512000,1795504800,1795512000,'approved',30)""",(owner['id'],)).lastrowid
        for kind,title,indexes in [('team','演示素材·团建时光',[0,1]),('activity','演示素材·交流与协作',[2,3])]:
            album=db.execute('SELECT id FROM recruitment_albums WHERE title=?',(title,)).fetchone()
            if album:continue
            albumId=db.execute("""INSERT INTO recruitment_albums(kind,title,description,activity_id,style,published) VALUES(?,?,?,?,'inherit',1)""",
                (kind,title,'公开授权的 Unsplash 演示素材，不是本社团成员照片或真实活动记录。',activityId if kind=='activity' else None)).lastrowid
            count['albums']+=1
            for i in indexes:
                name,caption=assets[i]
                db.execute("INSERT INTO recruitment_photos(album_id,name,content_type,content,caption) VALUES(?,?,'image/jpeg',?,?)",(albumId,name,(root/'outputs/recruitment-samples'/name).read_bytes(),'演示素材｜'+caption+' · Unsplash License，非真实社团活动'))
                count['photos']+=1
    return count


if __name__=='__main__':
    initialize_database()
    with closing(connect()) as db:
        print(seed_materials(db))
