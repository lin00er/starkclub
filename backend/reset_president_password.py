"""仅服务器维护者在社长未绑定微信且无法登录时交互执行，不开放HTTP重置接口。"""
import getpass
from contextlib import closing
from .database import connect,initialize_database
from .routes.accounts import replace_password,audit
from .services.member_invitations import write_transaction


def reset_president_password(db,username,password):
    if not 8<=len(password)<=128 or not password.strip():raise ValueError('新密码需8～128位且不能全为空白')
    with write_transaction(db):
        row=db.execute("SELECT m.id FROM members m JOIN admin_credentials c ON c.id=m.id WHERE m.active=1 AND m.role='president' AND c.username=?",(username.strip(),)).fetchone()
        if row is None:raise ValueError('未找到与账号名匹配的现任社长')
        replace_password(db,row['id'],password)
        audit(db,row['id'],'server_president_recovery')


if __name__=='__main__':
    initialize_database()
    with closing(connect()) as db:
        print('目标数据库：'+db.execute('PRAGMA database_list').fetchone()['file'])
        username=input('需恢复的现任社长账号名：')
        if input('确认已核验社长身份，输入“重置社长账号”继续：')!='重置社长账号':raise SystemExit('已取消')
        password=getpass.getpass('新密码：')
        if password!=getpass.getpass('再次输入新密码：'):raise SystemExit('两次密码不一致，未修改')
        try:reset_president_password(db,username,password)
        except ValueError as error:raise SystemExit(str(error)) from None
    print('社长密码已重设，所有设备会话和旧重置码均失效，请重新登录。')
