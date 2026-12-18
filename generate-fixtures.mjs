import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("fixtures");
fs.rmSync(ROOT, { recursive: true, force: true });

function write(relPath, content) {
  const full = path.join(ROOT, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

// ---------------------------------------------------------------------------
// 1. Monolith (~600 files, realistic business app with heavy type inference)
// ---------------------------------------------------------------------------
const DOMAINS = [
  "customers",
  "orders",
  "invoices",
  "inventory",
  "shipments",
  "approvals",
  "contracts",
  "tickets",
  "audit",
  "billing",
];

write(
  "monolith/tsconfig.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "es2022",
        module: "esnext",
        moduleResolution: "bundler",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        declaration: true,
        outDir: "./dist",
        rootDir: "./src",
      },
      include: ["src/**/*.ts"],
    },
    null,
    2
  )
);

write(
  "monolith/src/shared/core.ts",
  `export type Brand<T, Name extends string> = T & { readonly __brand: Name };
export type TenantId = Brand<string, "TenantId">;
export type UserId = Brand<string, "UserId">;
export type IsoDateString = Brand<string, "IsoDateString">;

export type Result<T, E extends { code: string; message: string }> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export type DeepReadonly<T> = {
  readonly [K in keyof T]: T[K] extends Array<infer U>
    ? ReadonlyArray<DeepReadonly<U>>
    : T[K] extends Record<string, unknown>
      ? DeepReadonly<T[K]>
      : T[K];
};

export type ApiError =
  | { code: "NOT_FOUND"; message: string; entityId: string }
  | { code: "FORBIDDEN"; message: string; requiredRole: string }
  | { code: "VALIDATION_ERROR"; message: string; fields: ReadonlyArray<string> }
  | { code: "CONFLICT"; message: string; currentVersion: number };

export interface AuditMeta {
  readonly createdAt: IsoDateString;
  readonly updatedAt: IsoDateString;
  readonly createdBy: UserId;
  readonly version: number;
}

export interface PageRequest<TSort extends string> {
  readonly page: number;
  readonly pageSize: number;
  readonly sortBy: TSort;
  readonly sortOrder: "asc" | "desc";
}

export interface PageResponse<TItem> {
  readonly items: ReadonlyArray<TItem>;
  readonly total: number;
  readonly hasNext: boolean;
}

export interface Repository<TEntity extends { id: string; tenantId: TenantId }, TFilter> {
  findById(tenantId: TenantId, id: string): Promise<Result<TEntity, ApiError>>;
  list(tenantId: TenantId, filter: TFilter, page: PageRequest<keyof TEntity & string>): Promise<PageResponse<TEntity>>;
  save(entity: TEntity): Promise<Result<TEntity, ApiError>>;
}

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E extends { code: string; message: string }>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function buildLookup<T extends { id: string }>(items: ReadonlyArray<T>): ReadonlyMap<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return map;
}
`
);

write(
  "monolith/src/shared/validation.ts",
  `import { ApiError, Result, err, ok } from "./core";

export interface FieldRule<T> {
  readonly name: string;
  readonly check: (value: T) => string | null;
}

export type InferValidated<TRules extends Record<string, FieldRule<any>>> = {
  [K in keyof TRules]: TRules[K] extends FieldRule<infer V> ? V : never;
};

export function nonEmptyString(name: string, maxLen = 120): FieldRule<string> {
  return {
    name,
    check(value) {
      if (typeof value !== "string" || value.trim().length === 0) {
        return \`\${name} is required\`;
      }
      if (value.length > maxLen) {
        return \`\${name} exceeds \${maxLen}\`;
      }
      return null;
    },
  };
}

export function positiveInt(name: string, max = 1_000_000): FieldRule<number> {
  return {
    name,
    check(value) {
      if (!Number.isInteger(value) || value < 0 || value > max) {
        return \`\${name} out of range\`;
      }
      return null;
    },
  };
}

export function validatePayload<TRules extends Record<string, FieldRule<any>>>(
  rules: TRules,
  input: Record<string, unknown>
): Result<InferValidated<TRules>, ApiError> {
  const invalid: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(rules)) {
    const raw = input[key];
    const message = rule.check(raw);
    if (message !== null) {
      invalid.push(message);
    } else {
      out[key] = raw;
    }
  }
  if (invalid.length > 0) {
    return err({ code: "VALIDATION_ERROR", message: "Invalid payload", fields: invalid });
  }
  return ok(out as InferValidated<TRules>);
}
`
);

const indexExports = [];
let monolithFiles = 2;

for (const domain of DOMAINS) {
  const Cap = domain[0].toUpperCase() + domain.slice(1);
  // 15 submodules * 4 layers = 60 files per domain => 600 files total across 10 domains
  for (let m = 1; m <= 15; m++) {
    const tag = `m${String(m).padStart(2, "0")}`;
    const Prefix = `${Cap}${tag.toUpperCase()}`;

    write(
      `monolith/src/${domain}/${tag}/types.ts`,
      `import { AuditMeta, Brand, DeepReadonly, TenantId } from "../../shared/core";

export type ${Prefix}Id = Brand<string, "${Prefix}Id">;

export type ${Prefix}Status = "draft" | "pending_review" | "approved" | "archived";

export interface ${Prefix}LineItem {
  readonly sku: string;
  readonly quantity: number;
  readonly unitAmountYen: number;
  readonly memo?: string;
}

export interface ${Prefix}Record extends AuditMeta {
  readonly id: ${Prefix}Id;
  readonly tenantId: TenantId;
  readonly title: string;
  readonly status: ${Prefix}Status;
  readonly amountYen: number;
  readonly priority: 1 | 2 | 3 | 4 | 5;
  readonly lines: ReadonlyArray<${Prefix}LineItem>;
}

export type ${Prefix}View = DeepReadonly<
  Pick<${Prefix}Record, "id" | "title" | "status" | "amountYen" | "priority" | "updatedAt">
> & {
  readonly lineCount: number;
  readonly statusLabel: string;
};

export interface ${Prefix}Filter {
  readonly status?: ${Prefix}Status;
  readonly minAmountYen?: number;
  readonly query?: string;
}

export type ${Prefix}Transition =
  | { kind: "submit"; actorName: string }
  | { kind: "approve"; reviewerComment: string }
  | { kind: "reject"; reason: string }
  | { kind: "archive"; retentionDays: number };
`
    );

    write(
      `monolith/src/${domain}/${tag}/validator.ts`,
      `import { nonEmptyString, positiveInt, validatePayload } from "../../shared/validation";
import { ${Prefix}LineItem, ${Prefix}Status, ${Prefix}Transition } from "./types";

export const ${Prefix}CreateSchema = {
  title: nonEmptyString("title", 100),
  amountYen: positiveInt("amountYen", 50_000_000),
  priority: positiveInt("priority", 5),
};

export function parse${Prefix}Input(raw: Record<string, unknown>) {
  return validatePayload(${Prefix}CreateSchema, raw);
}

export function compute${Prefix}Total(lines: ReadonlyArray<${Prefix}LineItem>): number {
  let total = 0;
  for (const line of lines) {
    total += line.quantity * line.unitAmountYen;
  }
  return total;
}

export function next${Prefix}Status(
  current: ${Prefix}Status,
  transition: ${Prefix}Transition
): ${Prefix}Status | null {
  switch (transition.kind) {
    case "submit":
      return current === "draft" ? "pending_review" : null;
    case "approve":
      return current === "pending_review" ? "approved" : null;
    case "reject":
      return current === "pending_review" ? "draft" : null;
    case "archive":
      return current === "approved" || current === "draft" ? "archived" : null;
  }
}
`
    );

    write(
      `monolith/src/${domain}/${tag}/service.ts`,
      `import {
  ApiError,
  PageRequest,
  PageResponse,
  Repository,
  Result,
  TenantId,
  buildLookup,
  err,
  ok,
} from "../../shared/core";
import {
  ${Prefix}Filter,
  ${Prefix}Id,
  ${Prefix}Record,
  ${Prefix}Status,
  ${Prefix}Transition,
  ${Prefix}View,
} from "./types";
import { compute${Prefix}Total, next${Prefix}Status, parse${Prefix}Input } from "./validator";

const STATUS_LABELS: Record<${Prefix}Status, string> = {
  draft: "下書き",
  pending_review: "確認待ち",
  approved: "承認済み",
  archived: "保管済み",
};

export class ${Prefix}Service {
  constructor(private readonly repo: Repository<${Prefix}Record, ${Prefix}Filter>) {}

  async getView(tenantId: TenantId, id: ${Prefix}Id): Promise<Result<${Prefix}View, ApiError>> {
    const found = await this.repo.findById(tenantId, id);
    if (!found.ok) return found;
    return ok(this.toView(found.value));
  }

  async listViews(
    tenantId: TenantId,
    filter: ${Prefix}Filter,
    page: PageRequest<keyof ${Prefix}Record & string>
  ): Promise<PageResponse<${Prefix}View>> {
    const res = await this.repo.list(tenantId, filter, page);
    return {
      items: res.items.map((item) => this.toView(item)),
      total: res.total,
      hasNext: res.hasNext,
    };
  }

  async indexById(
    tenantId: TenantId,
    filter: ${Prefix}Filter
  ): Promise<ReadonlyMap<string, ${Prefix}Record>> {
    const res = await this.repo.list(tenantId, filter, {
      page: 1,
      pageSize: 50,
      sortBy: "updatedAt",
      sortOrder: "desc",
    });
    return buildLookup(res.items);
  }

  async applyTransition(
    tenantId: TenantId,
    id: ${Prefix}Id,
    transition: ${Prefix}Transition
  ): Promise<Result<${Prefix}View, ApiError>> {
    const found = await this.repo.findById(tenantId, id);
    if (!found.ok) return found;
    const next = next${Prefix}Status(found.value.status, transition);
    if (!next) {
      return err({
        code: "CONFLICT",
        message: "Invalid status transition",
        currentVersion: found.value.version,
      });
    }
    const recomputed = compute${Prefix}Total(found.value.lines);
    const saved = await this.repo.save({
      ...found.value,
      status: next,
      amountYen: recomputed > 0 ? recomputed : found.value.amountYen,
      version: found.value.version + 1,
    });
    if (!saved.ok) return saved;
    return ok(this.toView(saved.value));
  }

  validateDraft(raw: Record<string, unknown>) {
    return parse${Prefix}Input(raw);
  }

  private toView(record: ${Prefix}Record): ${Prefix}View {
    return {
      id: record.id,
      title: record.title,
      status: record.status,
      amountYen: record.amountYen,
      priority: record.priority,
      updatedAt: record.updatedAt,
      lineCount: record.lines.length,
      statusLabel: STATUS_LABELS[record.status],
    };
  }
}
`
    );

    write(
      `monolith/src/${domain}/${tag}/handler.ts`,
      `import { ApiError, Result, TenantId, err, ok } from "../../shared/core";
import { ${Prefix}Service } from "./service";
import { ${Prefix}Id, ${Prefix}Status, ${Prefix}Transition, ${Prefix}View } from "./types";

export interface ${Prefix}HttpRequest {
  readonly tenantId: TenantId;
  readonly recordId?: ${Prefix}Id;
  readonly status?: ${Prefix}Status;
  readonly body?: Record<string, unknown>;
}

export interface ${Prefix}HttpResponse<T> {
  readonly statusCode: 200 | 400 | 403 | 404 | 409;
  readonly data?: T;
  readonly error?: ApiError;
}

export class ${Prefix}Handler {
  constructor(private readonly service: ${Prefix}Service) {}

  async handleGet(req: ${Prefix}HttpRequest): Promise<${Prefix}HttpResponse<${Prefix}View>> {
    if (!req.recordId) {
      return {
        statusCode: 400,
        error: { code: "VALIDATION_ERROR", message: "Missing id", fields: ["recordId"] },
      };
    }
    const res = await this.service.getView(req.tenantId, req.recordId);
    return this.toResponse(res);
  }

  async handleTransition(
    req: ${Prefix}HttpRequest,
    transition: ${Prefix}Transition
  ): Promise<${Prefix}HttpResponse<${Prefix}View>> {
    if (!req.recordId) {
      return {
        statusCode: 400,
        error: { code: "VALIDATION_ERROR", message: "Missing id", fields: ["recordId"] },
      };
    }
    const draftCheck = req.body ? this.service.validateDraft(req.body) : ok(null);
    if (!draftCheck.ok) {
      return this.toResponse(err(draftCheck.error));
    }
    const res = await this.service.applyTransition(req.tenantId, req.recordId, transition);
    return this.toResponse(res);
  }

  private toResponse<T>(res: Result<T, ApiError>): ${Prefix}HttpResponse<T> {
    if (res.ok) return { statusCode: 200, data: res.value };
    switch (res.error.code) {
      case "NOT_FOUND":
        return { statusCode: 404, error: res.error };
      case "FORBIDDEN":
        return { statusCode: 403, error: res.error };
      case "CONFLICT":
        return { statusCode: 409, error: res.error };
      case "VALIDATION_ERROR":
        return { statusCode: 400, error: res.error };
    }
  }
}
`
    );

    monolithFiles += 4;
    indexExports.push(
      `export { ${Prefix}Handler } from "./${domain}/${tag}/handler";`,
      `export { ${Prefix}Service } from "./${domain}/${tag}/service";`
    );
  }
}

write("monolith/src/index.ts", indexExports.join("\n") + "\n");
monolithFiles += 1;

// ---------------------------------------------------------------------------
// 2. Monorepo (8 composite packages with Project References, ~640 files)
// ---------------------------------------------------------------------------
const PACKAGES = [
  { name: "core", deps: [] },
  { name: "auth", deps: ["core"] },
  { name: "billing", deps: ["core", "auth"] },
  { name: "inventory", deps: ["core"] },
  { name: "orders", deps: ["core", "auth", "inventory", "billing"] },
  { name: "crm", deps: ["core", "auth"] },
  { name: "reporting", deps: ["core", "orders", "billing", "crm"] },
  { name: "api", deps: ["core", "auth", "billing", "inventory", "orders", "crm", "reporting"] },
];

write(
  "monorepo/tsconfig.base.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "es2022",
        module: "esnext",
        moduleResolution: "bundler",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        composite: true,
        declaration: true,
        declarationMap: true,
      },
    },
    null,
    2
  )
);

write(
  "monorepo/tsconfig.json",
  JSON.stringify(
    {
      files: [],
      references: PACKAGES.map((p) => ({ path: `./packages/${p.name}` })),
    },
    null,
    2
  )
);

let monorepoFiles = 0;
for (const pkg of PACKAGES) {
  const Cap = pkg.name[0].toUpperCase() + pkg.name.slice(1);
  write(
    `monorepo/packages/${pkg.name}/tsconfig.json`,
    JSON.stringify(
      {
        extends: "../../tsconfig.base.json",
        compilerOptions: {
          rootDir: "./src",
          outDir: "./dist",
        },
        include: ["src/**/*.ts"],
        references: pkg.deps.map((d) => ({ path: `../${d}` })),
      },
      null,
      2
    )
  );

  const pkgExports = [];
  for (let i = 1; i <= 80; i++) {
    const mod = `mod${String(i).padStart(2, "0")}`;
    const Sym = `${Cap}Mod${String(i).padStart(2, "0")}`;
    const depImport =
      pkg.deps.length > 0
        ? `import { ${pkg.deps[0][0].toUpperCase() + pkg.deps[0].slice(1)}Mod01Payload } from "../../${pkg.deps[0]}/src/mod01";\n`
        : "";
    const depField =
      pkg.deps.length > 0
        ? `  readonly upstream?: ${pkg.deps[0][0].toUpperCase() + pkg.deps[0].slice(1)}Mod01Payload;\n`
        : "";
    write(
      `monorepo/packages/${pkg.name}/src/${mod}.ts`,
      `${depImport}export type ${Sym}Status = "active" | "paused" | "closed";

export interface ${Sym}Payload {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly status: ${Sym}Status;
${depField}}

export function create${Sym}(id: string, label: string, count: number): ${Sym}Payload {
  return { id, label, count, status: "active" };
}

export function summarize${Sym}(items: ReadonlyArray<${Sym}Payload>): {
  readonly totalCount: number;
  readonly activeIds: ReadonlyArray<string>;
} {
  let totalCount = 0;
  const activeIds: string[] = [];
  for (const item of items) {
    totalCount += item.count;
    if (item.status === "active") {
      activeIds.push(item.id);
    }
  }
  return { totalCount, activeIds };
}
`
    );
    pkgExports.push(`export * from "./${mod}";`);
    monorepoFiles += 1;
  }
  write(`monorepo/packages/${pkg.name}/src/index.ts`, pkgExports.join("\n") + "\n");
  monorepoFiles += 1;
}

// ---------------------------------------------------------------------------
// 3. Compatibility cases (run against v5.9.3, v6.0.3, v7.1.2)
// ---------------------------------------------------------------------------
write(
  "compat/legacy-module-resolution/tsconfig.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "es2020",
        module: "commonjs",
        moduleResolution: "node",
        noEmit: true,
      },
      include: ["index.ts"],
    },
    null,
    2
  )
);
write("compat/legacy-module-resolution/index.ts", "export const ok: number = 1;\n");

write(
  "compat/legacy-target-es5/tsconfig.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "es5",
        module: "commonjs",
        noEmit: true,
      },
      include: ["index.ts"],
    },
    null,
    2
  )
);
write("compat/legacy-target-es5/index.ts", "export const greeting: string = 'hello';\n");

write(
  "compat/implicit-strict-default/tsconfig.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "es2022",
        module: "esnext",
        moduleResolution: "bundler",
        noEmit: true,
      },
      include: ["index.ts"],
    },
    null,
    2
  )
);
write(
  "compat/implicit-strict-default/index.ts",
  `export function formatLabel(input) {
  return String(input).trim();
}
`
);

write(
  "compat/base-url-only/tsconfig.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "es2022",
        module: "esnext",
        moduleResolution: "bundler",
        baseUrl: "./src",
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    },
    null,
    2
  )
);
write("compat/base-url-only/src/util.ts", "export const answer = 42;\n");
write("compat/base-url-only/src/index.ts", "import { answer } from 'util';\nexport const out = answer;\n");

console.log(JSON.stringify({ monolithFiles, monorepoFiles }));
