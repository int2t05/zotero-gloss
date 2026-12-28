/* Globals provided by Zotero's plugin bootstrap scope / chrome windows. */

interface ZoteroTag {
  tag: string;
  type?: number;
}

interface ZoteroCreator {
  firstName?: string;
  lastName?: string;
  name?: string;
  creatorTypeID?: number;
  fieldMode?: number;
}

interface ZoteroLibrary {
  libraryID: number;
  name?: string;
}

interface ZoteroAnnotationPosition {
  pageIndex?: number;
  rects?: number[][];
  rotation?: number;
}

interface ZoteroItem {
  id: number;
  key: string;
  libraryID: number;
  itemTypeID: number;
  deleted?: boolean;
  parentID?: number;
  parentKey?: string;
  parentItem?: ZoteroItem | null | undefined;
  annotationType?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationColor?: string;
  annotationPageLabel?: string;
  annotationPosition?: string;
  annotationSortIndex?: string;
  annotationIsExternal?: boolean;
  annotationAuthorName?: string;
  dateModified?: string;
  isRegularItem?(): boolean;
  isAttachment(): boolean;
  isAnnotation(): boolean;
  isNote(): boolean;
  isPDFAttachment(): boolean;
  isFileAttachment(): boolean;
  isEditable?(): boolean;
  getAttachments(): number[];
  getAnnotations(): ZoteroItem[];
  getBestAttachment(): Promise<ZoteroItem | null>;
  getCreators(): ZoteroCreator[];
  getDisplayTitle(): string;
  getField(field: string): string;
  getFilePath(): string | false | null;
  getFilePathAsync(): Promise<string | false | null>;
  getNote?(): string;
  getTags(): ZoteroTag[];
  setTags(tags: ZoteroTag[]): void;
  saveTx(): Promise<unknown>;
}

interface ZoteroAnnotationJSON {
  key: string;
  type: "highlight" | "underline" | "image" | "note";
  text?: string;
  comment?: string;
  color?: string;
  pageLabel?: string;
  sortIndex?: string;
  position: ZoteroAnnotationPosition | unknown;
  tags?: Array<{ name: string }>;
}

interface ZoteroPdfPageDataRaw {
  chars?: unknown[];
  viewBox?: number[] | null;
}

interface ZoteroPdfPage {
  view: number[];
  getViewport?(params: { scale: number; rotation?: number }): {
    width: number;
    height: number;
    transform?: number[];
    convertToViewportRectangle?(rect: number[]): number[];
  };
  render?(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number; transform?: number[] };
  }): { promise: Promise<void> };
}

interface ZoteroPdfDocument {
  numPages: number;
  getPageData(arg: unknown): Promise<ZoteroPdfPageDataRaw>;
  getPage(pageNumber: number): Promise<ZoteroPdfPage>;
  getPageLabels(): Promise<Array<string | null> | null>;
  getOutline?(): Promise<unknown[] | null>;
}

interface ZoteroPdfApp {
  pdfDocument?: ZoteroPdfDocument;
  page?: number;
  pagesCount?: number;
  pdfViewer?: {
    currentPageNumber?: number;
    pagesCount?: number;
    container?: HTMLElement | null;
    getPageView?(pageIndex: number): ZoteroPdfPageView | undefined;
    _pages?: ZoteroPdfPageView[];
    scrollPageIntoView?(params: {
      pageNumber: number;
      destArray?: unknown[];
      ignoreDestinationZoom?: boolean;
    }): void;
  };
}

interface ZoteroPdfPageView {
  id?: number;
  div?: HTMLElement | null;
  canvas?: HTMLCanvasElement | null;
  textLayer?: { textLayerDiv?: HTMLElement | null; div?: HTMLElement | null } | null;
  viewport?: {
    width: number;
    height: number;
    scale: number;
    rotation?: number;
    convertToViewportRectangle?(rect: number[]): number[];
    convertToViewportPoint?(x: number, y: number): [number, number];
    convertToPdfPoint?(x: number, y: number): [number, number];
  };
  renderingState?: number;
}

interface ZoteroReaderPrimaryView {
  _iframeWindow?: (Window & { PDFViewerApplication?: ZoteroPdfApp }) | null;
  _iframe?: HTMLIFrameElement | null;
  _lastSelection?: unknown;
  _selectionRanges?: unknown[];
  _lastSelectedAnnotations?: unknown[];
  _state?: { pageIndex?: number; primaryViewState?: { pageIndex?: number } };
  _selectionPopup?: unknown;
  _getPageIndex?(): number;
  navigate?(position: unknown, options?: unknown): void;
  setHighlight?(position: unknown, options?: unknown): void;
  getSelectedText?(): string;
  getPageView?(pageIndex: number): ZoteroPdfPageView | undefined;
  wrappedJSObject?: ZoteroReaderPrimaryView;
  [key: string]: unknown;
}

interface ZoteroReaderSdtView {
  _destroyed?: boolean;
  _iframe?: HTMLIFrameElement | null;
  _iframeWindow?: Window | null;
  _state?: { pageIndex?: number; [key: string]: unknown };
  wrappedJSObject?: ZoteroReaderSdtView;
  [key: string]: unknown;
}

interface ZoteroInternalReader {
  _primaryView?: ZoteroReaderPrimaryView | null;
  _primarySDTView?: ZoteroReaderSdtView | null;
  _state?: { pageIndex?: number; [key: string]: unknown };
  _iframeWindow?: Window | null;
  _sidebar?: {
    _tab?: string;
    _tabs?: Array<{ id?: string; [key: string]: unknown }>;
    [key: string]: unknown;
  } | null;
  _lastView?: ZoteroReaderPrimaryView | null;
  _mode?: string;
  navigate?(position: unknown): void;
  wrappedJSObject?: ZoteroInternalReader;
  [key: string]: unknown;
}

interface ZoteroReader {
  itemID: number;
  tabID?: string;
  _initPromise?: Promise<void>;
  _internalReader?: ZoteroInternalReader | null;
  _iframeWindow?: Window | null;
  _iframe?: HTMLIFrameElement | null;
  state?: { pageIndex?: number; primaryViewState?: { pageIndex?: number }; [key: string]: unknown };
  type?: string;
  navigate?(position: unknown): void;
  addListener?(event: string, fn: (...args: unknown[]) => void): void;
  wrappedJSObject?: ZoteroReader;
  [key: string]: unknown;
}

interface ZoteroReaderEventParams {
  reader: ZoteroReader;
  doc: Document;
  params?: {
    annotation?: ZoteroAnnotationPosition & {
      text?: string;
      comment?: string;
      color?: string;
      pageLabel?: string;
      sortIndex?: string;
      position?: unknown;
      rects?: number[][];
      [key: string]: unknown;
    };
    ids?: string[];
    [key: string]: unknown;
  };
  append?: (item: Node | { label: string; onCommand: () => void; [key: string]: unknown }) => void;
  add?: (node: Node) => void;
  items?: ZoteroItem[];
  [key: string]: unknown;
}

interface ZoteroProgressWindowInstance {
  changeHeadline(headline: string): void;
  addDescription(description: string): void;
  show(): void;
  startCloseTimer(ms: number): void;
}

interface ZoteroSearchInstance {
  libraryID?: number;
  addCondition(condition: string, operator: string, value?: string | number | boolean): void;
  search(): Promise<number[]>;
}

interface ZoteroServerRequest {
  method?: string;
  pathname?: string;
  pathParams?: Record<string, string | undefined>;
  data?: unknown;
  headers?: Record<string, string | undefined>;
  query?: Record<string, string | undefined>;
  [key: string]: unknown;
}

interface ZoteroServerEndpointInstance {
  supportedMethods?: string[];
  supportedDataTypes?: string | string[];
  permitBookmarklet?: boolean;
  init(
    request: ZoteroServerRequest,
  ): Promise<
    [number, string, string] | [number, string] | [number, Record<string, string>, string]
  >;
}

interface ZoteroServerEndpointCtor {
  new (): Partial<ZoteroServerEndpointInstance>;
  prototype: Partial<ZoteroServerEndpointInstance>;
}

interface ZoteroNotifierObserver {
  notify(
    event: string,
    type: string,
    ids: Array<string | number>,
    extraData?: Record<string, unknown>,
  ): void | Promise<void>;
}

interface ZoteroDbRow {
  [column: string]: unknown;
}

interface ZoteroDbConnection {
  queryAsync(sql: string, params?: readonly unknown[]): Promise<ZoteroDbRow[]>;
  valueQueryAsync(sql: string, params?: readonly unknown[]): Promise<unknown>;
  executeTransaction<T>(fn: () => Promise<T>): Promise<T>;
  closeDatabase(skipBackup?: boolean): Promise<void>;
}

interface ZoteroMainWindow extends Window {
  document: Document;
  DOMRect: typeof DOMRect;
  ZoteroPane?: {
    selectItem?(itemID: number): Promise<boolean> | boolean;
    getSelectedItems?(): ZoteroItem[];
    itemsView?: unknown;
    [key: string]: unknown;
  };
  Zotero_Tabs?: ZoteroTabsGlobal;
  openDialog?(url: string, name?: string, features?: string, ...args: unknown[]): Window | null;
  [key: string]: unknown;
}

interface ZoteroGlobal {
  locked?: boolean;
  isMac?: boolean;
  isWin?: boolean;
  isLinux?: boolean;
  DataDirectory: { dir: string };
  DB: {
    columnQueryAsync(sql: string, params?: readonly unknown[]): Promise<number[]>;
    queryAsync?(sql: string, params?: readonly unknown[]): Promise<ZoteroDbRow[]>;
    valueQueryAsync?(sql: string, params?: readonly unknown[]): Promise<unknown>;
  };
  DBConnection: new (name: string) => ZoteroDbConnection;
  DataObjectUtilities: { generateKey(): string };
  Annotations: {
    saveFromJSON(attachment: ZoteroItem, json: ZoteroAnnotationJSON): Promise<unknown>;
  };
  Items: {
    get(id: number): ZoteroItem | false | undefined;
    get(ids: number[]): ZoteroItem[];
    getAsync(ids: number[]): Promise<ZoteroItem[]>;
    getByLibraryAndKey(libraryID: number, key: string): ZoteroItem | false | undefined;
  };
  ItemTypes: { getName(typeID: number): string };
  Libraries: {
    userLibraryID: number;
    getAll(): ZoteroLibrary[];
  };
  Notifier: {
    registerObserver(
      observer: ZoteroNotifierObserver,
      types: string[],
      id?: string,
      priority?: number,
    ): string;
    unregisterObserver(observerID: string): void;
  };
  PDFWorker: {
    getFullText(
      attachmentID: number,
      maxPages: number | null,
      cache?: boolean,
    ): Promise<{ text?: string; totalPages?: number }>;
  };
  PreferencePanes: {
    register(options: {
      pluginID: string;
      src: string;
      label: string;
      image?: string;
    }): Promise<unknown> | unknown;
  };
  Prefs: {
    get(pref: string, global?: boolean): unknown;
    set(pref: string, value: string | number | boolean, global?: boolean): void;
  };
  Reader: {
    _readers: ZoteroReader[];
    getByTabID(tabID: string): ZoteroReader | undefined;
    open(
      itemID: number,
      pageOrOptions?: number | { annotationID?: number | string; [key: string]: unknown } | null,
      options?: { openInBackground?: boolean; [key: string]: unknown },
    ): Promise<unknown>;
    registerEventListener(
      event: string,
      callback: (event: ZoteroReaderEventParams) => void,
      pluginID?: string,
    ): void;
    unregisterEventListener?(
      event: string,
      callback: (event: ZoteroReaderEventParams) => void,
    ): void;
  };
  Search: new () => ZoteroSearchInstance;
  Server: {
    Endpoints: Record<string, ZoteroServerEndpointCtor | undefined>;
  };
  Utilities: {
    Internal: { copyTextToClipboard(text: string): void };
  };
  File: {
    getContentsAsync(
      pathOrStream: string | GeckoFile | GeckoInputStream,
      charset?: string,
      maxBytes?: number,
    ): Promise<string>;
    pathToFile(path: string): GeckoFile;
    reveal(path: string): void;
  };
  ProgressWindow: new (options?: { closeOnClick?: boolean }) => ZoteroProgressWindowInstance;
  addShutdownListener(fn: () => void): void;
  debug(message: string): void;
  getMainWindow(): ZoteroMainWindow | null;
  hideZoteroPaneOverlays(): void;
  launchFile(path: string): void;
  launchURL(url: string): void;
  logError(error: unknown): void;
  Gloss?: import("../src/shared/protocol").GlossApi;
}

interface GeckoInputStream {
  available(): number;
  close(): void;
  [key: string]: unknown;
}

interface GeckoFile {
  path: string;
  leafName?: string;
  initWithPath(path: string): void;
  exists(): boolean;
  isSymlink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
  isSpecial(): boolean;
  isExecutable(): boolean;
  fileSize?: number;
  lastModifiedTime?: number;
  create?(type: number, permissions: number): void;
  createUnique(type: number, permissions: number): void;
  append(node: string): void;
  clone?(): GeckoFile;
  remove?(recursive: boolean): void;
  NORMAL_FILE_TYPE?: number;
}

interface GeckoZipEntry {
  isDirectory: boolean;
  realSize: number;
}

interface GeckoZipReader {
  open(file: GeckoFile): void;
  close(): void;
  hasEntry(path: string): boolean;
  findEntries(pattern: string): { hasMore(): boolean; getNext(): string };
  getEntry(path: string): GeckoZipEntry;
  getInputStream(path: string): GeckoInputStream;
  extract?(entry: string, target: GeckoFile): void;
}

interface GeckoWindowlessBrowser {
  document?: Document;
  close(): void;
}

interface GeckoEnumerator<T> {
  hasMoreElements(): boolean;
  getNext(): T;
  [Symbol.iterator](): IterableIterator<T>;
}

interface ServicesGlobal {
  appShell: {
    hiddenDOMWindow?: Window;
    createWindowlessBrowser(aChrome: boolean): GeckoWindowlessBrowser;
  };
  appinfo: { OS: string };
  dirsvc: { get<T = GeckoFile>(key: string, iid: unknown): T };
  prompt: {
    STD_YES_NO_BUTTONS?: number;
    BUTTON_POS_1_DEFAULT?: number;
    BUTTON_DELAY_ENABLE?: number;
    confirmEx(
      parent: Window | null,
      dialogTitle: string,
      text: string,
      buttonFlags: number,
      button0Title: string | null,
      button1Title: string | null,
      button2Title: string | null,
      checkMsg: string | null,
      checkState: { value?: boolean },
    ): number;
  };
  wm: {
    getEnumerator(windowType: string | null): GeckoEnumerator<ZoteroMainWindow>;
    getMostRecentWindow(windowType: string | null): ZoteroMainWindow | null;
  };
}

interface GeckoClassFactory<T> {
  createInstance(iid: unknown): T;
}

interface ComponentsGlobal {
  classes: {
    "@mozilla.org/file/local;1": GeckoClassFactory<GeckoFile>;
    "@mozilla.org/libjar/zip-reader;1": GeckoClassFactory<GeckoZipReader>;
    [contractID: string]: GeckoClassFactory<unknown>;
  };
  interfaces: {
    nsIFile: { NORMAL_FILE_TYPE: number };
    nsIZipReader: unknown;
    [name: string]: unknown;
  };
  results: {
    NS_ERROR_FILE_NOT_FOUND: number;
    [name: string]: number;
  };
  utils: {
    cloneInto<T>(obj: T, targetScope: object | null, options?: { cloneFunctions?: boolean }): T;
    unwaiveXrays<T>(obj: T): T;
  };
}

interface GeckoFilePicker {
  modeSave: number;
  modeGetFolder: number;
  returnCancel: number;
  defaultString: string;
  defaultExtension: string;
  /** chrome://zotero/content/modules/filePicker.mjs 返回字符串路径，非 nsIFile。 */
  file: string | null;
  init(parent: Window | null, title: string, mode: number): void;
  appendFilter(title: string, filter: string): void;
  show(): Promise<number>;
}

interface GeckoSubprocessProcess {
  stdin?: {
    write(data: string | Uint8Array): Promise<void>;
    close(): Promise<void>;
  };
  stdout: {
    readString(count?: number): Promise<string>;
    read(count?: number): Promise<ArrayBuffer>;
  };
  stderr: {
    readString(count?: number): Promise<string>;
    read(count?: number): Promise<ArrayBuffer>;
  };
  wait(): Promise<{ exitCode: number }>;
  kill(timeout?: number): Promise<void>;
  pid?: number;
}

interface ChromeUtilsGlobal {
  importESModule(url: string): {
    Zotero?: ZoteroGlobal;
    FilePicker?: new () => GeckoFilePicker;
    Subprocess?: {
      call(options: Record<string, unknown>): Promise<GeckoSubprocessProcess>;
      pathSearch(command: string, environment?: Record<string, string>): Promise<string>;
      getEnvironment(): Record<string, string | undefined>;
      readonly ERROR_BAD_EXECUTABLE: number;
    };
    [key: string]: unknown;
  };
}

interface IOUtilsGlobal {
  exists(path: string): Promise<boolean>;
  getChildren(path: string): Promise<string[]>;
  makeDirectory(
    path: string,
    options?: { createAncestors?: boolean; ignoreExisting?: boolean },
  ): Promise<void>;
  read(
    path: string,
    options?: { offset?: number; maxBytes?: number },
  ): Promise<Uint8Array<ArrayBuffer>>;
  readUTF8(path: string): Promise<string>;
  remove(path: string, options?: { recursive?: boolean; ignoreAbsent?: boolean }): Promise<void>;
  stat(path: string): Promise<{
    size: number;
    lastModified: number;
    type: "regular" | "directory" | "other";
  }>;
  write(path: string, data: Uint8Array, options?: { tmpPath?: string }): Promise<number>;
  writeUTF8(path: string, data: string, options?: { tmpPath?: string }): Promise<number>;
}

interface PathUtilsGlobal {
  filename(path: string): string;
  join(...paths: string[]): string;
}

interface ZoteroTabInfo {
  id: string;
  type?: string;
  title?: string;
  tab?: { data?: { itemID?: number }; [key: string]: unknown };
  [key: string]: unknown;
}

interface ZoteroTabsGlobal {
  add?(options: {
    id?: string;
    type: string;
    data?: Record<string, unknown>;
    title?: string;
    index?: number;
    select?: boolean;
    onClose?: () => void;
    pinned?: boolean;
  }): { id: string; container: HTMLElement };
  close?(
    ids?: string | string[],
    options?: { skipHistory?: boolean; skipWindowClose?: boolean; skipFocus?: boolean },
  ): void;
  _tabs?: ZoteroTabInfo[];
  select(tabID: string): void;
  selectedID?: string;
  selectedType?: string;
  _getTab?(tabID: string): ZoteroTabInfo | undefined;
}

declare const Zotero: ZoteroGlobal;
declare const Services: ServicesGlobal;
declare const Components: ComponentsGlobal;
declare const ChromeUtils: ChromeUtilsGlobal;
declare const IOUtils: IOUtilsGlobal;
declare const PathUtils: PathUtilsGlobal;
declare const Zotero_Tabs: ZoteroTabsGlobal;

/** Injected by bootstrap.js into the core script's scope. */
declare const rootURI: string;
declare const __PLUGIN_ID__: string;
declare const __PLUGIN_VERSION__: string;
declare const __DEV__: boolean;
declare const __BUILD_ID__: string;
