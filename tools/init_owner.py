"""Create the sole site owner locally. Never pass the password through argv."""
import getpass
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi import HTTPException
from pydantic import ValidationError
from config import CFG
from studio import Studio, Credentials


def main():
    CFG.ensure_dirs()
    name = input("总管理员账号 (3-48 个英文、数字、点、下划线或连字符): ").strip()
    password = getpass.getpass("密码 (10-128 位): ")
    if getpass.getpass("重复密码: ") != password:
        sys.exit("两次输入的密码不一致")
    try:
        Credentials(name=name, password=password)
        Studio(CFG).create_user(name, password, owner=True)
    except HTTPException as exc:
        sys.exit(exc.detail)
    except ValidationError:
        sys.exit("无效的账号或密码长度")
    print("总管理员已创建，请在工作台登录。")


if __name__ == "__main__":
    main()
