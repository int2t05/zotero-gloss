/** 仅在用户选定路径后写入，覆盖确认由系统保存对话框处理。 */
export async function saveReadingFile(
  name: string,
  extension: "md" | "jpg" | "png",
  content: string | Uint8Array,
): Promise<void> {
  const { FilePicker } = ChromeUtils.importESModule(
    "chrome://zotero/content/modules/filePicker.mjs",
  );
  if (!FilePicker) throw new Error("无法加载文件保存对话框");
  const picker = new FilePicker();
  picker.init(Zotero.getMainWindow(), "另存为", picker.modeSave);
  picker.defaultString = name + "." + extension;
  picker.defaultExtension = extension;
  picker.appendFilter(extension.toUpperCase(), "*." + extension);
  if ((await picker.show()) === picker.returnCancel || !picker.file) return;
  if (typeof content === "string") await IOUtils.writeUTF8(picker.file, content);
  else await IOUtils.write(picker.file, content);
}
