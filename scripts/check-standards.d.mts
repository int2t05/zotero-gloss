export function checkUiPrimitives(file: string, code: string, checkNativeMenu?: boolean): string[];
export function checkAnnotationMutations(file: string, code: string): string[];
export function checkExplicitAny(file: string, code: string): string[];
export function checkNoTestSkips(file: string, code: string): string[];
export function checkBoundaries(files: Map<string, string>): string[];
export function checkTestImports(file: string, code: string): string[];
export function checkBundleExclusions(opts: {
  buildCode: string;
  gitignore: string;
  skipRelPaths: Iterable<string>;
  excludedExactPaths: Iterable<string>;
}): string[];
