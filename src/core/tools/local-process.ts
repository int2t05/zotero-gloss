// 只给固定的隔离脚本传 JSON。逐段打开并持有父目录，后续操作不再按绝对路径解析。
export const readBytes = 64 * 1024;
export const truncation = "\n[已截断]";
export const localScript = `
import json, os, stat, sys

req = json.load(sys.stdin)
path = req["path"]
parts = path.split("/")[1:]
if not path.startswith("/") or any(p in ("", ".", "..") for p in parts):
    sys.exit(1)

kind = req["kind"]
name = None if kind == "directory" else parts.pop()
flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
parent = os.open("/", flags)
for part in parts:
    child = os.open(part, flags, dir_fd=parent)
    os.close(parent)
    parent = child

if kind == "directory":
    os.fchdir(parent)
    args = req["args"]
    os.execve("/usr/bin/" + args[0], args, {"LC_ALL":"C.UTF-8"})

if kind == "read":
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        sys.exit(1)
    with os.fdopen(fd, "rb") as file:
        limit = ${readBytes}
        data = file.read(limit+1)
    if len(data) > limit:
        import codecs
        text = codecs.getincrementaldecoder("utf-8")().decode(data[:limit]) + ${JSON.stringify(truncation)}
    else:
        text = data.decode("utf-8")
    sys.stdout.buffer.write(text.encode("utf-8"))
elif kind == "edit":
    replace = req["exists"]
    if replace:
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            sys.exit(1)
    temp = ".gloss-" + os.urandom(16).hex()
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(req["content"].encode("utf-8"))
            file.flush()
            os.fsync(fd)
        if replace:
            os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
            temp = None
        else:
            os.link(temp, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
    finally:
        if temp:
            os.unlink(temp, dir_fd=parent)
else:
    sys.exit(1)
`;
