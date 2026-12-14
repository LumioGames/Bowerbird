// 这一次运行的输入和攒下的提醒：入口源的路径、源里点名的数据文件（底模、贴图），build 里攒下的提醒，
// 同一次运行里读过的底模（同一个底模导入两次只读一次），和跨步骤要记的表（life.ts 的「谁装着谁」，ADR-130）。
// importGlb 在 build 里就要用 files 和入口的路径，提醒要从 build 里带出来交给 runModel，所以由 runModel 用
// withRunContext 包住整次运行（仿照 life.ts 的 withSites、scope.ts 的 runInScope）：嵌套时里层优先，出来后（包括出错后）
// 一定恢复外层。这一层结束，它的提醒、读过的底模和各张表就丢掉，两次运行之间不留状态。
// 不在任何一次运行里时（内核自己的测试直接在 runInScope 里调操作）：没有数据文件，入口路径为空，提醒不记，也没有表。

// 一次运行给的输入。
export interface RunContextInput {
  readonly entry: string;
  readonly files: Readonly<Record<string, Uint8Array>>;
}

interface RunFrame extends RunContextInput {
  readonly warnings: string[];
  readonly cache: Map<string, unknown>;
  readonly tables: Map<string, Map<unknown, unknown>>;
}

const frames: RunFrame[] = [];

function top(): RunFrame | undefined {
  return frames[frames.length - 1];
}

// 在这次运行的范围里跑 fn。fn 抛错时先恢复外层再把错误原样往上抛。
export function withRunContext<T>(input: RunContextInput, fn: () => T): T {
  frames.push({ entry: input.entry, files: input.files, warnings: [], cache: new Map(), tables: new Map() });
  try {
    return fn();
  } finally {
    frames.pop();
  }
}

// 入口源在资产库里的路径；不在运行里为 ""。
export function runEntry(): string {
  return top()?.entry ?? "";
}

// 这次运行的 files 里某个路径的字节；没有、或不在运行里为 undefined。只认自己的键，不认原型链上的。
export function runFile(path: string): Uint8Array | undefined {
  const files = top()?.files;
  return files !== undefined && Object.hasOwn(files, path) ? files[path] : undefined;
}

// 记一句提醒；同一句只记一次，按第一次的先后。不在运行里时不记。
export function addRunWarning(text: string): void {
  const f = top();
  if (f !== undefined && !f.warnings.includes(text)) f.warnings.push(text);
}

// 这次运行到现在攒下的提醒（一份副本）。
export function runWarnings(): readonly string[] {
  return [...(top()?.warnings ?? [])];
}

// 同一次运行里按键记住一个结果：第一次调 make 算，之后直接给。不在运行里时每次都算。make 抛错时不记。
export function runCached<T>(key: string, make: () => T): T {
  const f = top();
  if (f === undefined) return make();
  if (f.cache.has(key)) return f.cache.get(key) as T;
  const value = make();
  f.cache.set(key, value);
  return value;
}

// 这次运行里按名字取一张表（第一次取时建一张空的），跨步骤记东西用；不在运行里为 undefined（调用方就不记）。
export function runTable<K, V>(name: string): Map<K, V> | undefined {
  const f = top();
  if (f === undefined) return undefined;
  let table = f.tables.get(name);
  if (table === undefined) {
    table = new Map();
    f.tables.set(name, table);
  }
  return table as Map<K, V>;
}
