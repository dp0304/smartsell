export interface WorkBuddyPackage { kind: 'connector' | 'skill' | 'expert'; name: string; version: string; files: Map<string, Buffer> }
export interface ValidationResult { errors: string[]; warnings: string[] }
export interface HubToolLike { name: string; description: string; inputSchema?: unknown }
export interface Truth {
  hubInstructions: string; captionRules: string; tools: readonly HubToolLike[];
  skills: { id: string; title: string; description: string; body: string }[];
}
export interface ZipEntry { name: string; data?: Buffer }

export const ROOT: string;
export const SOURCE_DIR: string;
export const OUT_DIR: string;
export const EXPERT_CATEGORIES: string[];
export function versionAtLeast(version: string, minimum: string): boolean;
export function parseFrontmatter(text: string): { data: Record<string, any>; body: string; errors: string[] };
export function imageInfo(buffer: Buffer): { format: 'png' | 'jpeg'; width: number; height: number } | null;
export function createZip(entries: ZipEntry[]): Buffer;
export function readZip(buffer: Buffer): { name: string; data: Buffer }[];
export function loadTruth(root?: string): Promise<Truth>;
export function toolReference(tools: readonly HubToolLike[]): string;
export function renderTemplate(text: string, truth: Truth, vars: Record<string, string | undefined>, options?: { json?: boolean }): string;
export function renderPackages(truth: Truth, options?: { root?: string; authorName?: string; authorEmail?: string }): WorkBuddyPackage[];
export function validatePackage(pkg: WorkBuddyPackage, context?: { connectors?: string[] }): ValidationResult;
export function validatePackages(packages: WorkBuddyPackage[]): (ValidationResult & { pkg: WorkBuddyPackage })[];
export function zipPackage(pkg: WorkBuddyPackage): Buffer;
export function zipName(pkg: WorkBuddyPackage): string;
export function writePackages(packages: WorkBuddyPackage[], outDir: string): string[];
