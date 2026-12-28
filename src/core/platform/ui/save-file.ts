/**
 * 统一文件/目录保存入口：
 * - saveReadingFile：单文件保存，覆盖确认由系统对话框处理；
 * - saveFilesToDirectory：多文件导出至目录，批内及磁盘重名时自动追加序号后缀避免覆盖。
 */
type ExportExtension = "md" | "jpg" | "png";

function openFilePicker(title: string, pickMode: "save" | "folder") {
  const { FilePicker } = ChromeUtils.importESModule(
    "chrome://zotero/content/modules/filePicker.mjs",
  );
  if (!FilePicker) {
    throw new Error(pickMode === "folder" ? "无法加载目录选择对话框" : "无法加载文件保存对话框");
  }
  const picker = new FilePicker();
  picker.init(
    Zotero.getMainWindow(),
    title,
    pickMode === "folder" ? picker.modeGetFolder : picker.modeSave,
  );
  return picker;
}

export async function saveReadingFile(
  name: string,
  extension: ExportExtension,
  content: string | Uint8Array,
): Promise<boolean> {
  const picker = openFilePicker("另存为", "save");
  picker.defaultString = name + "." + extension;
  picker.defaultExtension = extension;
  picker.appendFilter(extension.toUpperCase(), "*." + extension);
  if ((await picker.show()) === picker.returnCancel || !picker.file) return false;
  await writeFile(picker.file, content);
  return true;
}

async function writeFile(path: string, content: string | Uint8Array): Promise<void> {
  if (typeof content === "string") await IOUtils.writeUTF8(path, content);
  else await IOUtils.write(path, content);
}

export interface ExportFileEntry {
  /** 不含扩展名，须由调用方完成非法字符消毒。 */
  name: string;
  extension: ExportExtension;
  content: string | Uint8Array;
}

export async function saveFilesToDirectory(files: readonly ExportFileEntry[]): Promise<number> {
  if (!files.length) return 0;
  const picker = openFilePicker("选择导出目录", "folder");
  if ((await picker.show()) === picker.returnCancel || !picker.file) return 0;
  const written = new Set<string>();
  for (const { name, extension, content } of files) {
    let suffix = 1;
    let target = PathUtils.join(picker.file, name + "." + extension);
    while (written.has(target) || (await IOUtils.exists(target))) {
      target = PathUtils.join(picker.file, `${name}-${++suffix}.${extension}`);
    }
    await writeFile(target, content);
    written.add(target);
  }
  return written.size;
}
