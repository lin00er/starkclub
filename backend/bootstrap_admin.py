import getpass
from contextlib import closing

from .database import connect, initialize_database
from .services.admin_auth import bootstrap_president


if __name__ == "__main__":
    username = input("社长登录账号：")
    password = getpass.getpass("密码：")
    if password != getpass.getpass("确认密码："):
        raise SystemExit("两次密码输入不一致")
    initialize_database()
    try:
        with closing(connect()) as connection:
            bootstrap_president(connection, username, password)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print("社长账号已初始化")
