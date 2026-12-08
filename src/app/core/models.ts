export const MAT_TYPES = ['Raw Material', 'Intermediate', 'Semi-Finished Goods', 'Finished Goods', 'Recovered Solvent', 'Packing Material', 'Consumable'] as const;
export const DEPTS = ['Production', 'Engineering', 'QC', 'EHS', 'Other'] as const;
export const STATUSES = ['Unrestricted', 'Quality', 'Blocked'] as const;
export const STAGES = ['Prioritized', 'Owned', 'In Action', 'Closed'] as const;
export const BUCKETS = ['0–30', '31–90', '91–180', '181–365', '>365'];
export const BUCKET_COLORS = ['#34b45a', '#2f7de1', '#f5b81c', '#f5843a', '#ef4f4f'];
export const SHORT: Record<string, string> = { 'Raw Material': 'RM', 'Intermediate': 'INT', 'Semi-Finished Goods': 'SFG', 'Finished Goods': 'FG', 'Recovered Solvent': 'RS', 'Packing Material': 'PM', 'Consumable': 'CON' };
export const CAT_COLORS: Record<string, string> = { 'Raw Material': '#3b5bdb', 'Intermediate': '#7c3aed', 'Semi-Finished Goods': '#d946ef', 'Finished Goods': '#f59e0b', 'Recovered Solvent': '#ef4444', 'Packing Material': '#16a34a', 'Consumable': '#0ea5a4' };

export interface Me {
  id: number; username: string; name: string; email?: string; phone?: string; empId?: string; designation?: string; department?: string;
  location?: string; functionName?: string; role: string; roleLabel: string; scopeAll: boolean; scopeBus: string[]; scopeUnits: string[];
  permissions: string[]; mustChange: boolean; theme?: string; lastLogin?: string; validUntil?: string;
}

export interface CalcItem {
  id: number; bu: string; plant: string; matType: string; dept?: string; subCat?: string; code: string; name: string; batch: string; uom?: string; storageLoc?: string;
  unrestrictedQty: number; qualityQty: number; blockedQty: number; unitCost: number;
  receiptDate?: string; lyingSince?: string; mfgDate?: string; expiryDate?: string; dateType: string; lastIssueDate?: string; blockReason?: string; remarks?: string;
  qty: number; value: number; uVal: number; qVal: number; bVal: number; lying?: string; age: number | null; rsl: number | null; dsi: number | null; idle: number | null;
  slTotal: number | null; slUsed: number | null; movement: string; bucket: string | null; band: string | null; statuses: string[]; restricted: boolean;
  consStatus: string | null; flags: string[]; score: number; prio: 'P1' | 'P2' | 'P3' | null; itemKey: string;
}

export interface Action {
  id: string; itemKey?: string; bu?: string; plant?: string; code?: string; name?: string; batch?: string; matType?: string; valueAtRaise?: number;
  exception?: string; actionType: string; plan: string; priority: string; functionName: string; person?: string; createdDate?: string; targetDate?: string;
  stage: string; remarks?: string; closedDate?: string; closure?: string; closedBy?: string; daysLeft: number | null; overdue: boolean; escalation: string;
  canUpdate: boolean; canClose: boolean;
}

export interface Thresholds { expiryDays: number; agingDays: number; longLyingDays: number; nonMovingDays: number; slowMovingDays: number; consAgingDays: number; qualityHoldDays: number; highValue: number; fyStart: number; }

/** Backend-owned consumable KPI model: value is in ₹ Crore, count is the aggregated record count. */
export interface ConsumableKpiValue { value: number; count: number; unit: string; valueRupees?: number; rawValue?: number; }
export interface ConsumableAgingKpi extends ConsumableKpiValue {}
export interface ConsumablesLyingKpi extends ConsumableKpiValue {}

export const EMPTY_CONSUMABLE_KPI: ConsumableKpiValue = { value: 0, count: 0, unit: 'items' };

/**
 * Shared dashboard KPI totals. Every pre-existing key is preserved; the two consumable
 * metrics are additive fields owned by the backend dashboard payload.
 */
export interface DashboardKpiTotals {
  n: number; batchCount: number; totalBatchCount: number; materials: number;
  v: number; u: number; uN: number; unrestrictedBatchCount: number;
  q: number; qN: number; qualityBatchCount: number;
  b: number; bN: number; blockedBatchCount: number;
  aged: number; agedN: number; agedBatchCount: number;
  exp: number; expN: number; expiryBatchCount: number;
  expd: number; expdN: number; expiredBatchCount: number;
  cons: number; consN: number; consumableBatchCount: number;
  idle: number; idleN: number; idleBatchCount: number;
  /** Explicit backend KPI objects: value (₹ Crore) and count from one aggregation. */
  consumableAging: ConsumableAgingKpi | null;
  consumablesLying: ConsumablesLyingKpi | null;
  /** Flat compatibility fields emitted by the same backend aggregation. */
  consumableAgingN: number;
  consumableAgingValue: number;
  consumablesLyingN: number;
  consumablesLyingValue: number;
  exc: number; exceptionBatchCount: number; excV: number;
  p1: number; p1Value: number; p2: number; p2Value: number; p3: number; p3Value: number;
  share?: number;
  [key: string]: any;
}

/** Neutral totals used only before the first dashboard response arrives. */
export const EMPTY_DASHBOARD_TOTALS: DashboardKpiTotals = {
  n: 0, batchCount: 0, totalBatchCount: 0, materials: 0,
  v: 0, u: 0, uN: 0, unrestrictedBatchCount: 0,
  q: 0, qN: 0, qualityBatchCount: 0,
  b: 0, bN: 0, blockedBatchCount: 0,
  aged: 0, agedN: 0, agedBatchCount: 0,
  exp: 0, expN: 0, expiryBatchCount: 0,
  expd: 0, expdN: 0, expiredBatchCount: 0,
  cons: 0, consN: 0, consumableBatchCount: 0,
  idle: 0, idleN: 0, idleBatchCount: 0,
  consumableAging: null, consumablesLying: null,
  consumableAgingN: 0, consumableAgingValue: 0,
  consumablesLyingN: 0, consumablesLyingValue: 0,
  exc: 0, exceptionBatchCount: 0, excV: 0,
  p1: 0, p1Value: 0, p2: 0, p2Value: 0, p3: 0, p3Value: 0
};

/** Shape of GET /api/reports/dashboard consumed by the dashboard page. */
export interface DashboardResponse {
  level: string; bu: string; plant: string;
  thresholds: Thresholds;
  totals: DashboardKpiTotals;
  children: any[];
  byCategory: any[];
  categoryPosition?: { rows: any[]; total: any };
  expiryBands: any[];
  consumablesByDept: any[];
  alerts: any[];
  topExceptions: any[];
  fefo: { pct: number; ok: number; fail: number; na: number };
  pipeline: {
    open: number; overdue: number; closureRate: number; awaiting: number;
    owned: number; inAction: number; closedMtd: number;
  };
  byFunction: any[];
  upcoming: any[];
  fefoStatus: Record<string, string>;
  aging: any[];
  [key: string]: any;
}

export interface Plant { id?: number; sapCode?: string | null; name: string; buCode: string; city?: string; active: boolean; sortOrder: number; }
export interface BusinessUnit { code: string; name: string; alias?: string; active?: boolean; sortOrder?: number; }
export interface StorageLocation { id?: number; plantName?: string | null; code: string; name: string; storageType: string; active?: boolean; }
export interface MaterialTypeMap { id?: number; sapCode: string; description?: string; numberSeries?: string; category: string; businessUnit?: string | null; department?: string | null; active?: boolean; }
export interface NumberSeriesBuMap { id?: number; seriesPattern: string; businessUnit: string; category: string; department?: string | null; description?: string | null; active: boolean; sortOrder?: number; }
export interface MaterialGroupMap { sapCode: string; description?: string; category?: string | null; department?: string | null; subCategory?: string; active?: boolean; }
export interface Person { id?: number; name: string; functionName?: string; email?: string; }
export interface Masters {
  businessUnits: BusinessUnit[]; plants: Plant[]; storageLocations: StorageLocation[]; materialTypes: MaterialTypeMap[]; numberSeriesBu?: NumberSeriesBuMap[]; materialGroups: MaterialGroupMap[];
  functions: string[]; actionTypes: string[]; persons: Person[]; categories: string[]; departments: string[]; stages: string[];
}

export interface Filter { bu: string; plant: string; cat: string; status: string; dept: string; loc?: string; q: string; minValue?: number; from?: string; to?: string; }

/** Backend-owned inventory totals — the KPI must use totalElements, never the returned page length. */
export interface InventoryPage<T> {
  records: T[]; content?: T[]; totalElements: number; page: number; size: number; totalPages: number;
  totalMaterials?: number; totalBatches?: number;
}
export interface InventoryCounts {
  totalRecords: number; visibleRecords: number; hiddenRecords: number; totalDatabaseRecords: number;
  inactivePlantCount: number; displayText: string;
}

/** Import result returned by POST /api/inventory/import. */
export interface ImportRowRecord {
  plant?: string; matType?: string; dept?: string; code?: string; name?: string; batch?: string;
  u?: number; q?: number; b?: number; unitCost?: number; receiptDate?: string; expiryDate?: string;
  [key: string]: any;
}
export interface ImportRow {
  row: number; status: string; record: ImportRowRecord; errors: string[]; warnings: string[];
}
export interface ImportResult {
  file: string; format: string; mode: string; rowsRead: number; ready: number; warnings: number; skipped: number;
  failed?: number; duplicates?: number; added: number; updated: number; value: number; missingColumns: string[]; rows: ImportRow[];
  committed: boolean;
  /** Explicit backend contract fields returned alongside the legacy short names. */
  fileName?: string; totalRows?: number; processedRows?: number; insertedRows?: number; updatedRows?: number;
  skippedRows?: number; failedRows?: number; warningRows?: number; databaseRows?: number;
  success?: boolean; durationMillis?: number; importLog?: string[];
}

/** Active master records for the sidebar — served by GET /api/masters/sidebar. */
export interface PlantSidebarItem { id: number; code: string | null; name: string; active: boolean; order: number; buCode: string; city?: string | null; }
export interface BusinessUnitSidebarItem { id: string; code: string; name: string; active: boolean; order: number; alias?: string | null; plantCount: number; }
export interface StorageLocationSidebarItem { id: number; code: string; name: string; active: boolean; order: number; plantName?: string | null; storageType?: string; }
export interface MaterialTypeSidebarItem { id: string; code: string; name: string | null; active: boolean; order: number; category?: string; }
export interface SidebarMasterCounts { plants: number; businessUnits: number; storageLocations: number; materialTypes: number; }
export interface SidebarMasterData {
  plants: PlantSidebarItem[]; businessUnits: BusinessUnitSidebarItem[]; storageLocations: StorageLocationSidebarItem[]; materialTypes: MaterialTypeSidebarItem[];
  counts: SidebarMasterCounts;
}

/** Automatic Daily SAP Inventory Import models. */
export type AutomaticImportStatusCode =
  | 'Not Configured'
  | 'Disabled'
  | 'Waiting for Next Import'
  | 'Import Running'
  | 'Import Successful'
  | 'Import Failed';

export interface AutomaticImportConfig {
  folderPath: string;
  fileName: string;
  fileFormat: 'AUTO' | 'SAPSTOCK' | 'APP';
  fileLastModified?: string | null;
  fileSize?: number | null;
  frequencyHours: number;
  enabled: boolean;
  importMode: 'replace' | 'upsert' | 'add';
  startTime: string;
  /** Backend-owned fields, mapped from AutomaticImportConfigDto. */
  configuredFilePath?: string;
  lastImportStatus?: string | null;
  lastImportMessage?: string | null;
  firstExecutionAt?: string | null;
  lastExecutionAt?: string | null;
}

export interface AutomaticImportStatus {
  status: AutomaticImportStatusCode;
  enabled: boolean;
  configured: boolean;
  lastSuccessfulImport?: string | null;
  lastAttemptAt?: string | null;
  nextScheduledImport?: string | null;
  frequencyLabel: string;
  lastError?: string | null;
  /** Backend-owned enablement and latest-run details, mapped from AutomaticImportStatusDto/history. */
  enabledLabel?: 'ENABLED' | 'DISABLED';
  lastImportStatus?: string;
  statusCode?: string;
  lastImportMessage?: string | null;
  configuredFolderPath?: string;
  configuredFileName?: string;
  /** Backend-detected latest file metadata from AutomaticImportStatusDto. */
  latestFileName?: string | null;
  latestFileSize?: number | null;
  latestFileModifiedAt?: string | null;
  recordsRead?: number | null;
  recordsInserted?: number | null;
  recordsUpdated?: number | null;
  recordsSkipped?: number | null;
}

/** Data Entry & Quality — exception and approval payloads served by the existing inventory/data-quality APIs. */
export interface LegacyDataIssue {
  id: number; inventoryId?: number; exceptionId?: number; code: string; batch: string; plant: string;
  issue: string; exceptionType?: string; status?: string; source?: string; createdDate?: string; approvedDate?: string;
}
export interface DataIssue extends LegacyDataIssue {
  inventoryId: number; exceptionId: number; approved: boolean;
}
export interface DataQualitySummary {
  records: number; batches: number; materials: number; exceptions: number; exceptionTypes: number;
  cleared: number; dataSource: string;
  sourceFileName?: string | null; importType?: string | null; importedAt?: string | null; importStatus?: string | null;
  recordsImported?: number; exceptionsGenerated?: number;
}
export interface ExceptionApproval {
  id: number; exceptionId?: number | null; code?: string; batch?: string; source: string; exception: string;
  reason: string; requester: string; approver?: string; status: string; createdDate?: string; approvedAt?: string | null;
}
/** Lot-level approval shape from GET /api/data-quality/approved-lots. */
export interface ApprovalLot {
  id: number; lot: string; source: string; exceptions: string[]; reason: string; requester: string;
  status: string; createdDate?: string; approvedDate?: string;
}
export interface ApprovalResult { approvedCount: number; approvedIds: number[] }
export interface RevokeResult { revokedCount: number; approvalIds: number[] }
export interface DataQualityResponse {
  summary: DataQualitySummary; issues: DataIssue[]; approvals: ExceptionApproval[];
}

/** Flexible daily scheduler records for automatic SAP inventory import. */
export interface SapImportSchedule {
  id?: number;
  time: string;
  enabled: boolean;
  nextRun?: string | null;
}

export interface SapImportScheduler {
  id?: number;
  enabled: boolean;
  /** Directory the scheduler reads the SAP stock file from (backend importDirectory/folderPath). */
  folderPath: string;
  importDirectory?: string;
  /** IANA timezone used by the dynamic scheduler (e.g. Asia/Kolkata). */
  timezone?: string;
  schedules: SapImportSchedule[];
  nextRun: string | null;
}

export interface AutomaticImportHistoryEntry {
  id: number | string;
  importedAt: string;
  fileName: string;
  importType: string;
  totalRecords: number;
  addedRecords: number;
  updatedRecords: number;
  failedRecords: number;
  status: string;
  errorDetails?: string | null;
  errorMessage?: string | null;
  fileSize?: number | null;
  fileModifiedAt?: string | null;
  recordsRead?: number | null;
  recordsInserted?: number | null;
  recordsUpdated?: number | null;
  recordsSkipped?: number | null;
  duplicateRecords?: number | null;
  /** File hashes and physical-replacement result for the SAP Integration sync log. */
  fileHash?: string | null;
  previousFileHash?: string | null;
  newFileHash?: string | null;
  fileReplaced?: boolean;
  source?: string;
}
