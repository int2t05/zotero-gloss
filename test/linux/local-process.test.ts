import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { it } from "node:test";
import { localScript } from "../../src/core/integrations/local/local-process.ts";

// 通过文件系统审计事件在打开父目录后、访问末级文件前替换目录。
it("真实目录句柄阻挡链接替换，读写和命令均留在已打开的目录", () => {
  assert.equal(process.platform, "linux", "test:linux 仅在 Linux 上运行");
  const script = `
import os, sys, tempfile, subprocess, json
from pathlib import Path
source = sys.stdin.read()
with tempfile.TemporaryDirectory() as root:
    safe = Path(root, "safe")
    old = Path(root, "old")
    other = Path(root, "other")
    safe.mkdir()
    other.mkdir()
    (safe / "a").write_text("ok")
    (other / "a").write_text("secret")
    def run(kind, race=False, denied=False, **options):
        setup = """
import sys, os
safe, old, other, kind = sys.argv[1:]
def hook(event, args):
    if event == 'os.chdir' or (event == 'open' and args[0] == 'a') or (event == 'os.rename' and args[0].startswith('.gloss-')):
        if not os.path.exists(old):
            os.rename(safe,old)
            os.symlink(other,safe)
sys.addaudithook(hook)
""" if race else ""
        path = safe if kind == "directory" else safe / "a"
        req = dict(kind=kind,path=str(path),**options)
        result = subprocess.run([sys.executable, "-I","-S","-B","-c",setup+source,str(safe),str(old),str(other),kind], input=json.dumps(req),capture_output=True,text=True,timeout=4)
        assert (result.returncode != 0) == denied, result.stderr
        assert (other / "a").read_text()=="secret"
        if race:
            assert safe.is_symlink()
            safe.unlink()
            old.rename(safe)
        return result.stdout
    assert run("read",race=True)=="ok"
    run("edit",race=True,exists=True,content="覆盖")
    assert run("read")=="覆盖"
    assert run("directory",race=True,args=["pwd"]).strip()==str(old)
    (safe / "a").unlink()
    run("edit",exists=False,content=chr(0xd800),denied=True)
    assert not list(safe.iterdir()), "新建失败后不应保留目标或临时文件"
    run("edit",exists=False,content="新建")
    run("edit",exists=False,content="冲突",denied=True)
    assert list(safe.iterdir())==[safe / "a"]
    assert run("read")=="新建"
    (safe / "a").unlink()
    os.link(other / "a",safe / "a")
    run("read",denied=True)
    run("edit",exists=True,content="x",denied=True)
    safe.rename(old)
    safe.symlink_to(other)
    run("read",denied=True)
    run("edit",exists=True,content="x",denied=True)
    run("directory",args=["ls"],denied=True)
`;
  const result = spawnSync("/usr/bin/python3", ["-I", "-S", "-B", "-c", script], {
    input: localScript,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
