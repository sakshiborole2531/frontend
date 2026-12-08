import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of, switchMap, throwError, timeout } from 'rxjs';
import {
  Action,
  ApprovalLot,
  ApprovalResult,
  AutomaticImportConfig,
  AutomaticImportHistoryEntry,
  AutomaticImportStatus,
  AutomaticImportStatusCode,
  CalcItem,
  SapImportSchedule,
  SapImportScheduler,
  DashboardResponse,
  DataIssue,
  DataQualityResponse,
  Filter,
  ImportResult,
  InventoryCounts,
  InventoryPage,
  LegacyDataIssue,
  Masters,
  Me,
  RevokeResult,
  SidebarMasterData
} from './models';

/** Typed client for the Spring Boot REST API. */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);
  private base = '/api';

  private params(o: object = {}): HttpParams {
    let p = new HttpParams();
    Object.entries(o).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '' && v !== 'All') p = p.set(k, String(v)); });
    return p;
  }
  get<T>(url: string, q?: object): Observable<T> { return this.http.get<T>(this.base + url, { params: this.params(q) }); }
  post<T>(url: string, body?: unknown): Observable<T> { return this.http.post<T>(this.base + url, body ?? {}); }
  put<T>(url: string, body?: unknown): Observable<T> { return this.http.put<T>(this.base + url, body ?? {}); }
  delete<T>(url: string): Observable<T> { return this.http.delete<T>(this.base + url); }

  // auth
  status() { return this.get<{ needsSetup: boolean; company: string; short: string; passwordRules: string[]; idleMinutes: number }>('/auth/status'); }
  me() { return this.get<Me>('/auth/me'); }

  // inventory
  inventory(f: Partial<Filter>) { return this.get<CalcItem[]>('/inventory', f); }
  /** Server-side page: backend owns the record count; the UI only renders the returned rows. */
  inventoryPage(f: Partial<Filter>, page: number, size: number): Observable<InventoryPage<CalcItem>> {
    return this.get<InventoryPage<CalcItem>>('/inventory/page', { ...f, page, size }).pipe(
      map(r => ({ ...r, records: r.records ?? r.content ?? [] }))
    );
  }
  inventoryCounts(f: Partial<Filter>) { return this.get<InventoryCounts>('/inventory/counts', f); }
  item(id: number) { return this.get<CalcItem>('/inventory/' + id); }
  saveItem(id: number | null, body: unknown) { return id ? this.put<CalcItem>('/inventory/' + id, body) : this.post<CalcItem>('/inventory', body); }
  deleteItem(id: number) { return this.delete<void>('/inventory/' + id); }
  /** Lightweight legacy exception feed â€” no exception re-sync, so large databases load reliably. */
  dataIssues(): Observable<DataIssue[]> {
    return this.get<LegacyDataIssue[]>('/inventory/data-issues').pipe(map(rows => rows.map(r => ({
      ...r,
      inventoryId: r.inventoryId ?? r.id,
      exceptionId: r.exceptionId ?? r.id,
      approved: (r.status || '').toUpperCase() === 'APPROVED'
    }))));
  }
  dataQuality() { return this.get<DataQualityResponse>('/inventory/data-quality'); }
  /** Lot-level approval history grouped by the existing backend. */
  approvalLots(): Observable<ApprovalLot[]> {
    return this.get<{ records?: ApprovalLot[] }>('/data-quality/approved-lots', { page: 0, size: 200 })
      .pipe(map(r => r.records ?? []));
  }
  approveDataIssues(ids: number[], reason: string) {
    return this.post<ApprovalResult>('/data-quality/exceptions/approve', { exceptionIds: ids, reason });
  }
  revokeApprovalLot(lot: string, reason = 'Revoked from Data Entry & Quality') {
    return this.post<RevokeResult>('/data-quality/lots/revoke', { lot, reason });
  }
  clearInventory() { return this.http.delete<{ deleted: number }>(this.base + '/inventory', { params: this.params({ confirm: 'DELETE ALL' }) }); }
  /** Sends the complete browser File as multipart/form-data â€” no slicing or row limiting. */
  importFile(file: File, format: string, mode: string, asOf: string | null, preview: boolean): Observable<ImportResult> {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return this.http.post<ImportResult>(this.base + '/inventory/import', fd, {
      params: this.params({ format, mode, asOf, preview })
    }).pipe(timeout(600_000));
  }

  // actions
  actions() { return this.get<Action[]>('/actions'); }
  queue(prio = 'All') { return this.get<{ item: CalcItem; suggestedFunction: string; suggestedType: string; suggestedPlan: string }[]>('/actions/queue', { prio }); }
  actionCounts(f: Partial<Filter> = {}) { return this.get<any>('/actions/counts', f); }
  saveAction(id: string | null, body: unknown) { return id ? this.put<Action>('/actions/' + id, body) : this.post<Action>('/actions', body); }
  actionStep(id: string, step: 'start' | 'reopen') { return this.post<Action>(`/actions/${id}/${step}`); }
  closeAction(id: string, body: unknown) { return this.post<Action>(`/actions/${id}/close`, body); }

  // reports
  dashboard(f: Partial<Filter>) { return this.get<DashboardResponse>('/reports/dashboard', f); }
  matrix(measure: string, f: Partial<Filter>) { return this.get<any>('/reports/matrix', { measure, bu: f.bu, cat: f.cat, dept: f.dept, q: f.q }); }
  yearwise(basis: string, bu: string, plant: string) { return this.get<any>('/reports/yearwise', { basis, bu, plant }); }

  // masters
  masters() { return this.get<Masters>('/masters'); }
  sidebarMasters() { return this.get<SidebarMasterData>('/masters/sidebar'); }
  settings() { return this.get<Record<string, string>>('/masters/settings'); }

  // automatic daily SAP inventory import
  getAutomaticImportConfig(): Observable<AutomaticImportConfig> {
    return this.get<any>('/automatic-import/config').pipe(
      map(dto => this.mapAutomaticImportConfig(dto)),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          return this.settings().pipe(map(s => this.parseAutoConfigFromSettings(s)));
        }
        return throwError(() => e);
      })
    );
  }

  saveAutomaticImportConfig(cfg: AutomaticImportConfig): Observable<AutomaticImportConfig> {
    return this.put<any>('/automatic-import/config', this.toAutomaticImportConfigRequest(cfg)).pipe(
      map(dto => this.mapAutomaticImportConfig(dto)),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          const nextStatus: AutomaticImportStatusCode = !cfg.fileName
            ? 'Not Configured'
            : cfg.enabled
              ? 'Waiting for Next Import'
              : 'Disabled';
          const nextSched = cfg.enabled && cfg.fileName ? this.computeNextScheduleIso(cfg.startTime, cfg.frequencyHours) : '';
          const payload: Record<string, string> = {
            'autoImport.folderPath': cfg.folderPath || 'C:\\Inventory_Sap',
            'autoImport.fileName': cfg.fileName || '',
            'autoImport.fileFormat': cfg.fileFormat || 'SAPSTOCK',
            'autoImport.fileLastModified': cfg.fileLastModified || '',
            'autoImport.fileSize': cfg.fileSize != null ? String(cfg.fileSize) : '',
            'autoImport.frequencyHours': String(cfg.frequencyHours || 24),
            'autoImport.enabled': String(Boolean(cfg.enabled)),
            'autoImport.importMode': cfg.importMode || 'replace',
            'autoImport.startTime': cfg.startTime || '06:00',
            'autoImport.status': nextStatus,
            'autoImport.nextScheduledImport': nextSched
          };
          return this.put<Record<string, string>>('/masters/settings', payload).pipe(
            map(s => this.parseAutoConfigFromSettings(s))
          );
        }
        return throwError(() => e);
      })
    );
  }

  enableAutomaticImport(cfg?: AutomaticImportConfig): Observable<AutomaticImportStatus> {
    return this.post<any>('/automatic-import/enable', {}).pipe(
      map(dto => this.mapAutomaticImportStatus(dto)),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          const startTime = cfg?.startTime || '06:00';
          const freq = cfg?.frequencyHours || 24;
          const nextSched = this.computeNextScheduleIso(startTime, freq);
          return this.put<Record<string, string>>('/masters/settings', {
            'autoImport.enabled': 'true',
            'autoImport.status': 'Waiting for Next Import',
            'autoImport.nextScheduledImport': nextSched,
            'autoImport.lastError': ''
          }).pipe(map(s => this.parseAutoStatusFromSettings(s)));
        }
        return throwError(() => e);
      })
    );
  }

  disableAutomaticImport(): Observable<AutomaticImportStatus> {
    return this.post<any>('/automatic-import/disable', {}).pipe(
      map(dto => this.mapAutomaticImportStatus(dto)),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          return this.put<Record<string, string>>('/masters/settings', {
            'autoImport.enabled': 'false',
            'autoImport.status': 'Disabled',
            'autoImport.nextScheduledImport': ''
          }).pipe(map(s => this.parseAutoStatusFromSettings(s)));
        }
        return throwError(() => e);
      })
    );
  }

  runAutomaticImportNow(file?: File | null, cfg?: AutomaticImportConfig): Observable<any> {
    // The backend reads the saved configuration; no browser-side file discovery is performed.
    return this.post<any>('/automatic-import/run-now', {}).pipe(
      catchError((e: HttpErrorResponse) => {
        if ((e.status === 404 || e.status === 405 || e.status === 501) && file) {
          const fmt = cfg?.fileFormat || 'SAPSTOCK';
          const mode = cfg?.importMode || 'replace';
          return this.importFile(file, fmt, mode, null, false).pipe(
            switchMap(res => {
              const nowIso = new Date().toISOString();
              const nextSched = cfg?.enabled ? this.computeNextScheduleIso(cfg?.startTime || '06:00', cfg?.frequencyHours || 24) : '';
              return this.put<Record<string, string>>('/masters/settings', {
                'autoImport.status': 'Import Successful',
                'autoImport.lastSuccessfulImport': nowIso,
                'autoImport.lastAttemptAt': nowIso,
                'autoImport.nextScheduledImport': nextSched,
                'autoImport.lastError': ''
              }).pipe(map(() => res));
            }),
            catchError(impErr => {
              const nowIso = new Date().toISOString();
              const errMessage = impErr?.error?.error || impErr?.error?.message || impErr?.message || 'Import execution failed';
              return this.put<Record<string, string>>('/masters/settings', {
                'autoImport.status': 'Import Failed',
                'autoImport.lastAttemptAt': nowIso,
                'autoImport.lastError': String(errMessage)
              }).pipe(
                catchError(() => of(null)),
                switchMap(() => throwError(() => impErr))
              );
            })
          );
        }
        return throwError(() => e);
      })
    );
  }

  getAutomaticImportStatus(): Observable<AutomaticImportStatus> {
    return this.get<any>('/automatic-import/status').pipe(
      map(dto => this.mapAutomaticImportStatus(dto)),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          return this.settings().pipe(map(s => this.parseAutoStatusFromSettings(s)));
        }
        return throwError(() => e);
      })
    );
  }

  // flexible daily scheduler
  getSapImportScheduler(): Observable<SapImportScheduler> {
    return this.get<SapImportScheduler>('/automatic-import/scheduler');
  }

  saveSapImportScheduler(enabled: boolean, schedules: SapImportSchedule[]): Observable<SapImportScheduler> {
    return this.put<SapImportScheduler>('/automatic-import/scheduler', {
      enabled,
      schedules: schedules.map(s => ({ time: s.time, enabled: s.enabled }))
    });
  }

  addSapImportSchedule(schedule: SapImportSchedule): Observable<SapImportScheduler> {
    return this.post<SapImportScheduler>('/automatic-import/scheduler/schedules', {
      time: schedule.time, enabled: schedule.enabled
    });
  }

  updateSapImportSchedule(id: number, schedule: SapImportSchedule): Observable<SapImportScheduler> {
    return this.put<SapImportScheduler>(`/automatic-import/scheduler/schedules/${id}`, {
      time: schedule.time, enabled: schedule.enabled
    });
  }

  deleteSapImportSchedule(id: number): Observable<SapImportScheduler> {
    return this.delete<SapImportScheduler>(`/automatic-import/scheduler/schedules/${id}`);
  }

  getAutomaticImportHistory(): Observable<AutomaticImportHistoryEntry[]> {
    return this.get<any[]>('/automatic-import/history').pipe(
      map(list => (list ?? []).map(row => this.mapAutomaticImportHistory(row))),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          return this.get<any[]>('/masters/sync-log').pipe(
            map(logs => (logs ?? []).map(l => this.mapSyncLogToHistory(l)))
          );
        }
        return throwError(() => e);
      })
    );
  }

  getAutomaticImportHistoryById(id: number | string): Observable<AutomaticImportHistoryEntry> {
    return this.get<any>(`/automatic-import/history/${encodeURIComponent(String(id))}`).pipe(
      map(row => this.mapAutomaticImportHistory(row)),
      catchError((e: HttpErrorResponse) => {
        if (e.status === 404 || e.status === 405 || e.status === 501) {
          return this.getAutomaticImportHistory().pipe(
            map(list => {
              const found = list.find(x => String(x.id) === String(id));
              if (!found) throw new Error(`Import history record #${id} not found`);
              return found;
            })
          );
        }
        return throwError(() => e);
      })
    );
  }

  /** Maps AutomaticImportConfigDto (backend snake/camel names) to the UI config model. */
  private mapAutomaticImportConfig(dto: any): AutomaticImportConfig {
    const folderPath = dto?.configuredFolderPath || 'C:\\Inventory_Sap';
    const fileName = dto?.configuredFileName || this.autoFileNameFromPath(dto?.configuredFilePath) || '';
    const rawMode = String(dto?.importMode || '').toUpperCase();
    return {
      folderPath,
      fileName,
      fileFormat: this.autoFormatFromFile(fileName),
      fileLastModified: null,
      fileSize: null,
      frequencyHours: Number(dto?.importFrequencyHours) || 24,
      enabled: Boolean(dto?.enabled),
      importMode: rawMode.includes('REPLACE') ? 'replace' : 'upsert',
      startTime: this.autoTimeFromIso(dto?.firstExecutionAt) || '06:00',
      configuredFilePath: dto?.configuredFilePath || this.joinAutoPath(folderPath, fileName),
      lastImportStatus: dto?.lastImportStatus || null,
      lastImportMessage: dto?.lastImportMessage || null,
      firstExecutionAt: dto?.firstExecutionAt || null,
      lastExecutionAt: dto?.lastExecutionAt || null
    };
  }

  /** Maps AutomaticImportStatusDto to the UI status model. Latest-run counts are applied by the page. */
  private mapAutomaticImportStatus(dto: any): AutomaticImportStatus {
    const enabled = Boolean(dto?.enabled);
    const configured = Boolean(dto?.configuredFileName || dto?.configuredFilePath);
    const raw = String(dto?.status || '').toUpperCase();
    let status: AutomaticImportStatusCode;
    if (!configured && !enabled && (!raw || raw === 'DISABLED' || raw === 'NOT_CONFIGURED')) {
      status = 'Not Configured';
    } else if (raw.includes('RUNNING')) {
      status = 'Import Running';
    } else if (raw.includes('SUCCESS') || raw === 'OK') {
      status = 'Import Successful';
    } else if (raw.includes('FAIL') || raw.includes('ERROR')) {
      status = 'Import Failed';
    } else if (raw.includes('WAITING')) {
      status = 'Waiting for Next Import';
    } else {
      status = enabled ? 'Waiting for Next Import' : 'Disabled';
    }
    const freq = Number(dto?.importFrequencyHours) || 24;
    return {
      status,
      enabled,
      configured,
      enabledLabel: enabled ? 'ENABLED' : 'DISABLED',
      lastSuccessfulImport: dto?.lastSuccessfulImportAt || null,
      lastAttemptAt: dto?.lastExecutionAt || null,
      nextScheduledImport: dto?.nextExecutionAt || null,
      frequencyLabel: freq === 24 ? 'Every 24 Hours' : `Every ${freq} Hours`,
      lastError: dto?.lastError || (String(dto?.status || '').toUpperCase().includes('FAIL') ? dto?.lastImportMessage : null) || null,
      lastImportStatus: this.friendlyAutoLastStatus(dto?.status),
      statusCode: String(dto?.statusCode || dto?.lastImportStatus || dto?.status || '').toUpperCase(),
      lastImportMessage: dto?.lastImportMessage || null,
      latestFileName: dto?.latestFileName || dto?.configuredFileName || null,
      latestFileSize: dto?.latestFileSize != null ? Number(dto.latestFileSize) : null,
      latestFileModifiedAt: dto?.latestFileModifiedAt || null,
      recordsRead: dto?.recordsRead != null ? Number(dto.recordsRead) : null,
      recordsInserted: dto?.recordsInserted != null ? Number(dto.recordsInserted) : null,
      recordsUpdated: dto?.recordsUpdated != null ? Number(dto.recordsUpdated) : null,
      recordsSkipped: dto?.recordsSkipped != null ? Number(dto.recordsSkipped) : null
    };
  }

  /** Converts the UI config to the backend AutomaticImportConfigRequest shape. */
  private toAutomaticImportConfigRequest(cfg: AutomaticImportConfig): any {
    const folderPath = (cfg.folderPath || 'C:\\Inventory_Sap').trim();
    const fileName = (cfg.fileName || '').trim();
    return {
      organizationId: 1,
      configuredFolderPath: folderPath,
      configuredFileName: fileName,
      configuredFilePath: cfg.configuredFilePath || this.joinAutoPath(folderPath, fileName),
      importFrequencyHours: Number(cfg.frequencyHours) || 24,
      // The backend only supports replacement-in-scope for scheduled execution.
      importMode: 'REPLACE_IN_SCOPE',
      enabled: Boolean(cfg.enabled),
      skipUnchangedFile: true
    };
  }

  private autoFileNameFromPath(path?: string | null): string {
    if (!path) return '';
    const parts = String(path).split(/[\\/]/);
    return parts[parts.length - 1] || '';
  }

  private joinAutoPath(folder: string, fileName: string): string {
    if (!fileName) return folder;
    return folder.replace(/[\\/]+$/, '') + '\\' + fileName;
  }

  private autoFormatFromFile(fileName?: string | null): 'AUTO' | 'SAPSTOCK' | 'APP' {
    return /\.(xlsx|xls)$/i.test(fileName || '') ? 'SAPSTOCK' : 'AUTO';
  }

  private autoTimeFromIso(iso?: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  private friendlyAutoLastStatus(raw?: string | null): string {
    const v = String(raw || '').toUpperCase();
    if (!v) return 'â€”';
    if (v.includes('SUCCESS') || v === 'OK') return 'SUCCESS';
    if (v.includes('FAIL') || v.includes('ERROR')) return 'FAILED';
    if (v.includes('RUNNING')) return 'RUNNING';
    if (v.includes('SKIP')) return 'SKIPPED';
    if (v.includes('WAITING')) return 'WAITING FOR NEXT IMPORT';
    if (v.includes('DISABLED')) return 'DISABLED';
    return v;
  }

  private parseAutoConfigFromSettings(s: Record<string, string>): AutomaticImportConfig {
    const fileSizeRaw = s['autoImport.fileSize'];
    return {
      folderPath: s['autoImport.folderPath'] || 'C:\\Inventory_Sap',
      fileName: s['autoImport.fileName'] || '',
      fileFormat: (s['autoImport.fileFormat'] as 'AUTO' | 'SAPSTOCK' | 'APP') || 'SAPSTOCK',
      fileLastModified: s['autoImport.fileLastModified'] || null,
      fileSize: fileSizeRaw ? Number(fileSizeRaw) : null,
      frequencyHours: Number(s['autoImport.frequencyHours'] || 24) || 24,
      enabled: s['autoImport.enabled'] === 'true',
      importMode: (s['autoImport.importMode'] as 'replace' | 'upsert' | 'add') || 'replace',
      startTime: s['autoImport.startTime'] || '06:00'
    };
  }

  private parseAutoStatusFromSettings(s: Record<string, string>): AutomaticImportStatus {
    const configured = Boolean((s['autoImport.fileName'] || '').trim());
    const enabled = s['autoImport.enabled'] === 'true';
    const rawStatus = s['autoImport.status'] as AutomaticImportStatusCode | undefined;
    let status: AutomaticImportStatusCode = 'Not Configured';
    if (!configured) {
      status = 'Not Configured';
    } else if (rawStatus && ['Not Configured', 'Disabled', 'Waiting for Next Import', 'Import Running', 'Import Successful', 'Import Failed'].includes(rawStatus)) {
      status = !enabled && rawStatus === 'Waiting for Next Import' ? 'Disabled' : rawStatus;
    } else {
      status = enabled ? 'Waiting for Next Import' : 'Disabled';
    }
    const freqHrs = Number(s['autoImport.frequencyHours'] || 24) || 24;
    return {
      status,
      enabled,
      configured,
      lastSuccessfulImport: s['autoImport.lastSuccessfulImport'] || s['sync.lastRefresh'] || null,
      lastAttemptAt: s['autoImport.lastAttemptAt'] || null,
      nextScheduledImport: enabled && configured
        ? (s['autoImport.nextScheduledImport'] || this.computeNextScheduleIso(s['autoImport.startTime'] || '06:00', freqHrs))
        : null,
      frequencyLabel: freqHrs === 24 ? 'Every 24 Hours' : `Every ${freqHrs} Hours`,
      lastError: s['autoImport.lastError'] || null,
      enabledLabel: enabled ? 'ENABLED' : 'DISABLED',
      lastImportStatus: this.friendlyAutoLastStatus(rawStatus)
    };
  }

  private computeNextScheduleIso(startTime: string, frequencyHours = 24): string {
    const now = new Date();
    const [hh, mm] = (startTime || '06:00').split(':').map(x => Number(x) || 0);
    const next = new Date(now);
    next.setHours(hh, mm, 0, 0);
    while (next.getTime() <= now.getTime()) {
      next.setTime(next.getTime() + frequencyHours * 3600_000);
    }
    return next.toISOString();
  }

  /** Maps ImportHistoryDto to the history model used by the SAP Integration screen. */
  private mapAutomaticImportHistory(row: any): AutomaticImportHistoryEntry {
    const code = String(row?.status || '').toUpperCase();
    const uiStatus = code === 'SUCCESS' ? 'Import Successful'
      : code === 'FAILED' ? 'Import Failed'
      : code === 'RUNNING' ? 'Import Running'
      : code === 'SKIPPED' ? 'SKIPPED'
      : row?.status || '—';
    const read = row?.recordsRead ?? row?.totalRecords;
    const inserted = row?.recordsInserted ?? row?.addedRecords;
    const updated = row?.recordsUpdated ?? row?.updatedRecords;
    const skipped = row?.recordsSkipped ?? row?.failedRecords;
    const failed = row?.failedRecords;
    const total = row?.totalRecords ?? read;
    return {
      id: row?.id,
      importedAt: row?.importedAt || row?.importCompletedAt || row?.importStartedAt || '',
      fileName: row?.fileName || '—',
      importType: row?.importType || 'MANUAL',
      totalRecords: Number(total ?? 0),
      addedRecords: Number(row?.addedRecords ?? inserted ?? 0),
      updatedRecords: Number(row?.updatedRecords ?? updated ?? 0),
      failedRecords: Number(failed ?? 0),
      status: uiStatus,
      errorDetails: row?.errorDetails || row?.errorMessage || null,
      errorMessage: row?.errorMessage || null,
      fileSize: row?.fileSize != null ? Number(row.fileSize) : null,
      fileModifiedAt: row?.fileModifiedAt || row?.lastModifiedDate || null,
      recordsRead: read != null ? Number(read) : null,
      recordsInserted: inserted != null ? Number(inserted) : null,
      recordsUpdated: updated != null ? Number(updated) : null,
      recordsSkipped: skipped != null ? Number(skipped) : null,
      duplicateRecords: row?.duplicateRecords != null ? Number(row.duplicateRecords) : null,
      fileHash: row?.fileHash || row?.fileSha256 || row?.newFileHash || row?.newFileSha256 || null,
      previousFileHash: row?.previousFileHash || row?.previousFileSha256 || null,
      newFileHash: row?.newFileHash || row?.newFileSha256 || row?.fileHash || row?.fileSha256 || null,
      fileReplaced: row?.fileReplaced === true || String(row?.fileEvent || '').toUpperCase() === 'REPLACED'
    };
  }

  private mapSyncLogToHistory(l: any): AutomaticImportHistoryEntry {
    const src = String(l.source || '');
    const fileMatch = /\(([^)]+)\)/.exec(src);
    const fileName = fileMatch ? fileMatch[1] : (src || 'SAP_Inventory.xlsx');
    const msg = String(l.message || '');
    const addedMatch = /(\d+)\s+added/i.exec(msg);
    const updatedMatch = /(\d+)\s+updated/i.exec(msg);
    const skippedMatch = /(\d+)\s+(?:skipped|failed)/i.exec(msg);
    const added = addedMatch ? Number(addedMatch[1]) : (Number(l.records) || 0);
    const updated = updatedMatch ? Number(updatedMatch[1]) : 0;
    const failed = skippedMatch ? Number(skippedMatch[1]) : 0;
    const total = (Number(l.records) || (added + updated)) + failed;
    const isAuto = /auto|schedule|daily/i.test(src);
    const isHist = /history|snapshot/i.test(src);
    const rawSt = String(l.status || 'OK').toUpperCase();
    const isOk = rawSt === 'OK' || rawSt === 'SUCCESS' || rawSt === 'IMPORT SUCCESSFUL';
    return {
      id: l.id,
      importedAt: l.at,
      fileName,
      importType: isAuto ? 'Automatic Daily (Replace)' : isHist ? 'Historical Snapshot' : 'SAP Stock Import',
      totalRecords: total,
      addedRecords: added,
      updatedRecords: updated,
      failedRecords: failed,
      status: isOk ? 'Import Successful' : 'Import Failed',
      errorDetails: isOk ? (failed > 0 ? `${failed} row(s) skipped/excluded (${msg})` : null) : (msg || 'Import failed'),
      source: src
    };
  }

  /** Downloads an Excel/CSV file from the API with the auth header. */
  download(url: string, q: object = {}, fallbackName = 'export.xlsx'): Observable<void> {
    return this.http.get(this.base + url, { params: this.params(q), responseType: 'blob', observe: 'response' }).pipe(map(res => {
      const cd = res.headers.get('Content-Disposition') || '';
      const name = /filename="?([^"]+)"?/.exec(cd)?.[1] || fallbackName;
      const a = document.createElement('a'); a.href = URL.createObjectURL(res.body!); a.download = name;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    }));
  }
}

