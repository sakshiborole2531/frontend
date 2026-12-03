import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { errMsg } from '../../core/auth.interceptor';
import { ScopeService } from '../../core/scope.service';
import { ToastService } from '../../core/toast.service';
import {
  AutomaticImportConfig,
  AutomaticImportHistoryEntry,
  AutomaticImportStatus,
  ImportResult,
  ImportRow,
  SHORT
} from '../../core/models';
import { fmtDT } from '../../core/format';
import { PasswordDialog } from '../../shared/dialogs';
import { UI } from '../../shared/ui';
import {
  AutomaticImportCardComponent,
  AutomaticImportConfirmationDialog,
  AutomaticImportHistoryComponent
} from './automatic-import.components';

const DEFAULT_AUTO_CONFIG: AutomaticImportConfig = {
  folderPath: 'C:\\Inventory_Sap',
  fileName: '',
  fileFormat: 'SAPSTOCK',
  fileLastModified: null,
  fileSize: null,
  frequencyHours: 24,
  enabled: false,
  importMode: 'upsert',
  startTime: '06:00'
};

const DEFAULT_AUTO_STATUS: AutomaticImportStatus = {
  status: 'Not Configured',
  enabled: false,
  configured: false,
  lastSuccessfulImport: null,
  lastAttemptAt: null,
  nextScheduledImport: null,
  frequencyLabel: 'Every 24 Hours',
  lastError: null
};

/** Template download → upload → preview & validate → confirm; Automatic Daily Import; plus Excel exports. */
@Component({
  standalone: true,
  imports: [
    FormsModule,
    MatProgressBarModule,
    MatProgressSpinnerModule,
    AutomaticImportCardComponent,
    AutomaticImportHistoryComponent,
    ...UI
  ],
  templateUrl: './import.component.html'
})
export class ImportComponent {
  api = inject(ApiService); auth = inject(AuthService); scope = inject(ScopeService); private toast = inject(ToastService); private dlg = inject(MatDialog);
  format = 'AUTO'; mode = 'upsert'; asOf = '';
  file = signal<File | null>(null);
  res = signal<ImportResult | null>(null);
  committedResult = signal<ImportResult | null>(null);
  importError = signal('');
  busy = signal(false); over = signal(false);
  busyPhase = signal<'uploading' | 'processing' | 'saving' | ''>('');
  uploadFileName = signal<string>('');
  rowFilter = signal<'all' | 'Warning' | 'Error'>('all');
  sync = signal<any[]>([]);
  sapColumns = signal<string[]>([]);
  downloading = signal<string | null>(null);
  short = SHORT; fmtDT = fmtDT;

  // Automatic Daily Import state
  autoConfig = signal<AutomaticImportConfig>({ ...DEFAULT_AUTO_CONFIG });
  autoDraft = signal<AutomaticImportConfig>({ ...DEFAULT_AUTO_CONFIG });
  autoStatus = signal<AutomaticImportStatus>({ ...DEFAULT_AUTO_STATUS });
  autoHistory = signal<AutomaticImportHistoryEntry[]>([]);
  autoSelectedDetail = signal<AutomaticImportHistoryEntry | null>(null);
  autoConfigOpen = signal(false);
  autoLoading = signal(false);
  autoSaving = signal(false);
  autoRunning = signal(false);
  autoHistoryLoading = signal(false);
  autoValidationError = signal('');
  autoErrorMessage = signal('');
  autoSelectedFile = signal<File | null>(null);
  private autoStateLoaded = false;

  /** Backend result only — the committed result wins once the import has been saved. */
  readonly activeResult = computed(() => this.committedResult() ?? this.res());
  readonly resultSummary = computed(() => {
    const r = this.activeResult();
    if (!r) return null;
    const reportRows = r.rows ?? [];
    const added = r.insertedRows ?? r.added ?? 0;
    const updated = r.updatedRows ?? r.updated ?? 0;
    return {
      file: r.file,
      totalRows: r.totalRows ?? r.rowsRead ?? reportRows.length,
      processed: r.processedRows ?? r.rowsRead ?? 0,
      added,
      imported: r.committed ? added + updated : (r.ready ?? 0),
      updated,
      skipped: r.skippedRows ?? r.skipped ?? 0,
      duplicates: r.duplicates ?? 0,
      failed: r.failedRows ?? r.failed ?? reportRows.filter(x => x.status === 'Error').length,
      warnings: r.warningRows ?? r.warnings ?? reportRows.filter(x => x.status === 'Warning').length,
      databaseRows: r.databaseRows ?? 0,
      success: r.success ?? true,
      value: r.value ?? 0,
      committed: Boolean(r.committed)
    };
  });
  readonly failedRows = computed<ImportRow[]>(() =>
    (this.activeResult()?.rows ?? []).filter(x => x.status === 'Error'));
  readonly excludedRows = computed<ImportRow[]>(() =>
    (this.activeResult()?.rows ?? []).filter(x => x.status === 'Excluded'));
  readonly reportRows = computed<ImportRow[]>(() => [...this.failedRows(), ...this.excludedRows()]);
  readonly warningRows = computed<ImportRow[]>(() =>
    (this.activeResult()?.rows ?? []).filter(x => x.status === 'Warning'));

  scheduledBanner = computed(() => {
    const s = this.scope.settings();
    const st = this.autoStatus();
    const cfg = this.autoConfig();
    const syncSource = s['sync.source'];
    const syncLast = s['sync.lastRefresh'];

    let fileName = cfg.fileName || '';
    if (!fileName && syncSource) {
      const m = /\(([^)]+)\)/.exec(syncSource);
      if (m) fileName = m[1];
    }
    const label = syncSource || (fileName ? `Scheduled SAP import (${fileName})` : 'Scheduled SAP import');
    const lastSynced = syncLast || st.lastSuccessfulImport;
    const nextScheduled = st.nextScheduledImport;
    const status = st.status || 'Active';
    const isError = Boolean(st.lastError) || status.toLowerCase().includes('fail');
    const isRunning = status.toLowerCase().includes('running');
    const isWaiting = status.toLowerCase().includes('waiting');

    return {
      fileName,
      label,
      lastSynced,
      nextScheduled,
      status,
      isError,
      isRunning,
      isWaiting,
      folderPath: cfg.folderPath
    };
  });

  constructor() {
    this.api.get<any[]>('/masters/sync-log').subscribe(s => this.sync.set(s));
    this.api.get<{ sap: string[]; app: string[] }>('/inventory/template/columns').subscribe({
      next: res => { if (res?.sap?.length) this.sapColumns.set(res.sap); },
      error: () => {}
    });
    this.loadAutomaticImportStateOnce();
  }

  /** Exactly one initial status/config/history load per component instance. */
  private loadAutomaticImportStateOnce() {
    if (this.autoStateLoaded) return;
    this.autoStateLoaded = true;
    this.autoLoading.set(true);
    this.api.getAutomaticImportConfig().subscribe({
      next: cfg => {
        const merged = { ...DEFAULT_AUTO_CONFIG, ...cfg, folderPath: cfg.folderPath || 'C:\\Inventory_Sap' };
        this.autoConfig.set(merged);
        if (!this.autoConfigOpen()) this.autoDraft.set({ ...merged });
        // One status call for this page load.
        this.refreshAutomaticImportStatus();
        // Latest file metadata and last-run counts come from the backend history.
        this.loadAutomaticImportHistory();
      },
      error: e => {
        this.autoLoading.set(false);
        this.autoErrorMessage.set(errMsg(e));
        this.loadAutomaticImportHistory();
      }
    });
  }

  /** Called only after a backend mutation that can change status (save/enable/disable/run). */
  refreshAutomaticImportStatus() {
    this.api.getAutomaticImportStatus().subscribe({
      next: st => {
        const latest = this.autoHistory()[0];
        this.autoStatus.set(latest ? this.mergeLatestImport(st, latest) : st);
        this.autoLoading.set(false);
        if (st.lastError && (st.status === 'Import Failed' || st.status === 'Import Running')) {
          this.autoErrorMessage.set(st.lastError);
        }
      },
      error: e => {
        this.autoLoading.set(false);
        this.autoErrorMessage.set(errMsg(e));
      }
    });
  }

  loadAutomaticImportHistory() {
    this.autoHistoryLoading.set(true);
    this.api.getAutomaticImportHistory().subscribe({
      next: list => {
        const rows = list ?? [];
        this.autoHistory.set(rows);
        this.autoHistoryLoading.set(false);
        const latest = rows[0];
        if (latest) this.applyLatestImportRecord(latest);
      },
      error: e => {
        this.autoHistoryLoading.set(false);
        this.toast.show(errMsg(e));
      }
    });
  }

  /** Uses backend history/run data only — never local file discovery. */
  private applyLatestImportRecord(record: any) {
    if (!record) return;
    const cfg = this.autoConfig();
    this.autoConfig.set({
      ...cfg,
      fileName: cfg.fileName || record.fileName || '',
      fileLastModified: record.fileModifiedAt || cfg.fileLastModified || null,
      fileSize: record.fileSize != null ? Number(record.fileSize) : cfg.fileSize
    });
    this.autoStatus.update(s => this.mergeLatestImport(s, record));
  }

  private mergeLatestImport(status: AutomaticImportStatus, record: any): AutomaticImportStatus {
    return {
      ...status,
      lastImportStatus: this.friendlyLastStatus(record?.status),
      recordsRead: record?.totalRecords ?? status.recordsRead ?? null,
      recordsInserted: record?.addedRecords ?? status.recordsInserted ?? null,
      recordsUpdated: record?.updatedRecords ?? status.recordsUpdated ?? null,
      recordsSkipped: record?.failedRecords ?? status.recordsSkipped ?? null,
      lastError: record?.errorMessage || record?.errorDetails || status.lastError || null
    };
  }

  private friendlyLastStatus(raw?: string | null): string {
    const v = String(raw || '').toUpperCase();
    if (!v) return '—';
    if (v.includes('SUCCESS') || v === 'OK') return 'SUCCESS';
    if (v.includes('FAIL') || v.includes('ERROR')) return 'FAILED';
    if (v.includes('RUNNING')) return 'RUNNING';
    if (v.includes('WAITING')) return 'WAITING FOR NEXT IMPORT';
    if (v.includes('DISABLED')) return 'DISABLED';
    return v;
  }

  openAutoConfig(autoFileInput: HTMLInputElement) {
    this.autoValidationError.set('');
    this.autoDraft.set({ ...this.autoConfig() });
    this.autoConfigOpen.set(true);
    // Open the file selection dialog for .xlsx / .xls as requested
    setTimeout(() => autoFileInput.click(), 0);
  }

  triggerAutoFileBrowse(autoFileInput: HTMLInputElement) {
    this.autoValidationError.set('');
    autoFileInput.click();
  }

  onAutoFileSelected(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;

    if (!/\.(xlsx|xls)$/i.test(f.name)) {
      this.autoValidationError.set('Invalid file format. Please select an Excel (.xlsx or .xls) file.');
      this.toast.show('Please select an Excel (.xlsx or .xls) file');
      return;
    }

    this.autoSelectedFile.set(f);
    this.autoValidationError.set('');
    const currentDraft = this.autoDraft();
    this.autoDraft.set({
      ...currentDraft,
      folderPath: currentDraft.folderPath?.trim() || 'C:\\Inventory_Sap',
      fileName: f.name,
      fileLastModified: f.lastModified ? new Date(f.lastModified).toISOString() : new Date().toISOString(),
      fileSize: f.size
    });
    this.autoConfigOpen.set(true);
  }

  cancelAutoConfig() {
    this.autoValidationError.set('');
    this.autoDraft.set({ ...this.autoConfig() });
    this.autoConfigOpen.set(false);
  }

  saveAutoConfig() {
    if (this.autoSaving()) return;
    const d = this.autoDraft();
    const folder = (d.folderPath || '').trim() || 'C:\\Inventory_Sap';
    const fileName = (d.fileName || '').trim();

    if (!fileName) {
      this.autoValidationError.set('Please select an Excel (.xlsx or .xls) file before saving.');
      return;
    }
    if (!/\.(xlsx|xls)$/i.test(fileName)) {
      this.autoValidationError.set('Selected file must have a .xlsx or .xls extension.');
      return;
    }

    const proceedSave = () => {
      this.autoSaving.set(true);
      this.autoValidationError.set('');
      this.autoErrorMessage.set('');
      const payload: AutomaticImportConfig = {
        ...d,
        folderPath: folder,
        fileName,
        frequencyHours: Number(d.frequencyHours) || 24,
        startTime: d.startTime || '06:00'
      };
      this.api.saveAutomaticImportConfig(payload).subscribe({
        next: saved => {
          this.autoSaving.set(false);
          const savedMerged = { ...saved, startTime: d.startTime || saved.startTime };
          this.autoConfig.set(savedMerged);
          this.autoDraft.set({ ...savedMerged });
          this.autoConfigOpen.set(false);
          // Config save can change enablement, so refresh status exactly once.
          this.refreshAutomaticImportStatus();
          this.scope.load();
          this.toast.show('Automatic Daily Import configuration saved');
        },
        error: e => {
          this.autoSaving.set(false);
          const msg = errMsg(e);
          this.autoErrorMessage.set(msg);
          this.toast.show(msg);
        }
      });
    };

    if (d.enabled && !this.autoConfig().enabled && d.importMode === 'replace') {
      this.dlg.open(AutomaticImportConfirmationDialog, {
        width: '520px',
        data: {
          title: 'Enable Automatic Daily Inventory Replacement?',
          warningText: 'Enabling this automation will replace all current inventory records within your authorized scope every 24 hours using the configured SAP Excel file.',
          folderPath: folder,
          fileName,
          frequencyHours: d.frequencyHours || 24,
          startTime: d.startTime || '06:00',
          confirmLabel: 'Confirm & Save'
        }
      }).afterClosed().subscribe(confirmed => {
        if (confirmed) proceedSave();
      });
    } else {
      proceedSave();
    }
  }

  enableAutoImport() {
    if (this.autoSaving() || this.autoRunning()) return;
    const cfg = this.autoConfig();
    if (!cfg.fileName) {
      this.toast.show('Configure Automatic Import and select an Excel file first');
      return;
    }

    this.dlg.open(AutomaticImportConfirmationDialog, {
      width: '520px',
      data: {
        title: 'Enable Automatic Daily Import?',
        warningText: 'This automatic process replaces inventory within your configured scope every 24 hours with the latest SAP stock Excel file. Existing actions automatically re-link by plant + material code + batch.',
        folderPath: cfg.folderPath || 'C:\\Inventory_Sap',
        fileName: cfg.fileName,
        frequencyHours: cfg.frequencyHours || 24,
        startTime: cfg.startTime || '06:00',
        confirmLabel: 'Confirm & Enable'
      }
    }).afterClosed().subscribe(confirmed => {
      if (!confirmed) return;
      this.autoSaving.set(true);
      this.autoErrorMessage.set('');
      this.api.enableAutomaticImport({ ...cfg, enabled: true }).subscribe({
        next: st => {
          this.autoSaving.set(false);
          const enabledCfg = { ...cfg, enabled: true };
          this.autoConfig.set(enabledCfg);
          this.autoDraft.set(enabledCfg);
          // The enable response is the backend truth; no second status request.
          this.autoStatus.set(this.mergeLatestImport(st, this.autoHistory()[0]));
          this.scope.load();
          this.toast.show('Automatic Daily Import enabled');
        },
        error: e => {
          this.autoSaving.set(false);
          const msg = errMsg(e);
          this.autoErrorMessage.set(msg);
          this.toast.show(msg);
        }
      });
    });
  }

  disableAutoImport() {
    if (this.autoSaving() || this.autoRunning()) return;
    if (!confirm('Disable Automatic Daily Import? Scheduled 24-hour executions will stop until re-enabled.')) return;

    this.autoSaving.set(true);
    this.autoErrorMessage.set('');
    this.api.disableAutomaticImport().subscribe({
      next: st => {
        this.autoSaving.set(false);
        const cfg = { ...this.autoConfig(), enabled: false };
        this.autoConfig.set(cfg);
        this.autoDraft.set({ ...cfg });
        // The disable response is the backend truth; no second status request.
        this.autoStatus.set(this.mergeLatestImport(st, this.autoHistory()[0]));
        this.scope.load();
        this.toast.show('Automatic Daily Import disabled');
      },
      error: e => {
        this.autoSaving.set(false);
        const msg = errMsg(e);
        this.autoErrorMessage.set(msg);
        this.toast.show(msg);
      }
    });
  }

  runAutoImportNow(autoFileInput: HTMLInputElement) {
    if (this.autoRunning() || this.autoSaving()) return;
    const cfg = this.autoConfig();
    if (!cfg.fileName) {
      this.toast.show('Please configure Automatic Import first');
      return;
    }

    // Lock immediately so a double-click (or a second dialog) cannot start two imports.
    this.autoRunning.set(true);
    this.autoErrorMessage.set('');
    this.autoStatus.update(s => ({ ...s, status: 'Import Running' }));

    const executeRun = () => {
      this.api.runAutomaticImportNow(this.autoSelectedFile(), cfg).subscribe({
        next: r => {
          this.autoRunning.set(false);
          this.applyLatestImportRecord(r);
          if (r?.rowsRead != null && Array.isArray(r?.rows)) {
            this.committedResult.set(r as ImportResult);
            this.importError.set('');
          }
          // One status refresh, one history refresh after completion.
          this.refreshAutomaticImportStatus();
          this.loadAutomaticImportHistory();
          this.api.get<any[]>('/masters/sync-log').subscribe(s => this.sync.set(s));
          this.scope.load();
          this.scope.refresh();
          const read = r?.totalRecords ?? r?.rowsRead ?? 0;
          const added = r?.addedRecords ?? r?.added ?? 0;
          const updated = r?.updatedRecords ?? r?.updated ?? 0;
          const skipped = r?.failedRecords ?? r?.skipped ?? 0;
          this.toast.show(`Automatic import complete — ${read} records read · ${added} added, ${updated} updated, ${skipped} skipped`);
        },
        error: e => {
          this.autoRunning.set(false);
          const msg = errMsg(e);
          this.autoErrorMessage.set(msg);
          this.autoStatus.update(s => ({ ...s, status: 'Import Failed', lastError: msg }));
          if ((e?.status === 404 || e?.status === 405 || e?.status === 501) && !this.autoSelectedFile()) {
            this.autoErrorMessage.set(
              `Please select "${cfg.fileName}" via Configure Automatic Import so the browser can upload it to the server.`
            );
            autoFileInput.click();
          } else {
            this.toast.show(msg);
          }
          // One status refresh, one history refresh, even on failure.
          this.refreshAutomaticImportStatus();
          this.loadAutomaticImportHistory();
        }
      });
    };

    const cancelRun = () => this.autoRunning.set(false);

    if (cfg.importMode === 'replace') {
      this.dlg.open(AutomaticImportConfirmationDialog, {
        width: '520px',
        data: {
          eyebrow: 'Run Automatic Import Now',
          title: 'Run Immediate SAP Inventory Replacement?',
          warningText: 'Running this import now will replace all current inventory records within your authorized scope with the contents of the configured SAP Excel file.',
          folderPath: cfg.folderPath || 'C:\\Inventory_Sap',
          fileName: cfg.fileName,
          frequencyHours: cfg.frequencyHours || 24,
          startTime: cfg.startTime || '06:00',
          confirmLabel: 'Run Import Now'
        }
      }).afterClosed().subscribe(confirmed => {
        if (confirmed) executeRun(); else cancelRun();
      });
    } else {
      executeRun();
    }
  }

  inspectAutoHistory(item: AutomaticImportHistoryEntry) {
    this.api.getAutomaticImportHistoryById(item.id).subscribe({
      next: detail => this.autoSelectedDetail.set(detail),
      error: () => this.autoSelectedDetail.set(item)
    });
  }

  pick(ev: Event) {
    if (this.busy()) return;
    const f = (ev.target as HTMLInputElement).files?.[0];
    (ev.target as HTMLInputElement).value = '';
    if (f) this.preview(f);
  }

  drop(ev: DragEvent) {
    ev.preventDefault();
    this.over.set(false);
    if (this.busy()) return;
    const f = ev.dataTransfer?.files[0];
    if (f) this.preview(f);
  }

  preview(f: File) {
    if (this.busy()) return;
    if (this.mode === 'history' && !this.asOf) { this.toast.show("Enter the 'As of' date for the historical snapshot"); return; }
    if (!/\.(xlsx|xls|xlsm|csv|txt)$/i.test(f.name)) { this.toast.show('Choose an Excel (.xlsx) or CSV file'); return; }

    this.file.set(f);
    this.uploadFileName.set(f.name);
    this.busy.set(true);
    this.busyPhase.set('processing');
    this.res.set(null);
    this.committedResult.set(null);
    this.importError.set('');

    // Yield back to the browser so the loading spinner/progress bar renders immediately
    setTimeout(() => {
      this.api.importFile(f, this.format, this.mode, this.asOf || null, true).subscribe({
        next: r => {
          this.res.set(r);
          this.busy.set(false);
          this.busyPhase.set('');
          this.toast.show(`File validated: ${r.rowsRead} rows read (${r.ready} ready to import)`);
        },
        error: e => {
          this.busy.set(false);
          this.busyPhase.set('');
          this.importError.set(this.importFailure(e));
          this.toast.show(this.importError());
        }
      });
    }, 50);
  }

  confirm() {
    if (this.busy()) return;
    const f = this.file();
    if (!f) return;
    if (this.mode === 'replace' && !confirm('Replace all current inventory in your data scope with this file?')) return;

    this.busy.set(true);
    this.busyPhase.set('saving');

    setTimeout(() => {
      this.api.importFile(f, this.format, this.mode, this.asOf || null, false).subscribe({
        next: r => {
          this.busy.set(false);
          this.busyPhase.set('');
          this.res.set(null);
          this.committedResult.set(r);
          this.importError.set('');
          this.file.set(null);
          this.uploadFileName.set('');
          const s = this.resultSummary();
          const issues = s && (s.failed || s.skipped || s.warnings) ? ` · ${s.failed} failed, ${s.skipped} skipped, ${s.warnings} warnings` : '';
          if (s && !s.success) {
            const lastLog = r.importLog?.filter(Boolean).slice(-1)[0] ?? '';
            this.importError.set(`Backend reported a partial import — ${s.failed} failed row(s), ${s.skipped} skipped${lastLog ? ' · ' + lastLog : ''}`);
            this.toast.show(this.importError());
          } else {
            this.toast.show(`Import complete — ${s?.totalRows ?? r.rowsRead} rows processed · ${s?.databaseRows ?? 0} records available${issues}`);
          }
          this.scope.load();
          this.scope.refresh();
          this.api.get<any[]>('/masters/sync-log').subscribe(s => this.sync.set(s));
          this.loadAutomaticImportHistory();
        },
        error: e => {
          this.busy.set(false);
          this.busyPhase.set('');
          this.importError.set(this.importFailure(e));
          this.toast.show(this.importError());
        }
      });
    }, 50);
  }
  rows() { const r = this.activeResult()?.rows ?? []; return this.rowFilter() === 'all' ? r : r.filter((x: any) => this.rowFilter() === 'Error' ? x.status === 'Error' || x.status === 'Excluded' : x.status === 'Warning'); }

  /** Backend error text plus any processed-row/failed-row metadata returned with it. */
  private importFailure(e: any): string {
    const b = e?.error ?? {};
    const parts = [errMsg(e)];
    if (b.row ?? b.rowNumber ?? b.processedRow) parts.push(`Processed row ${b.row ?? b.rowNumber ?? b.processedRow}`);
    if (b.failedRows ?? b.failed ?? b.failedCount) parts.push(`${b.failedRows ?? b.failed ?? b.failedCount} failed row(s)`);
    const lastLog = Array.isArray(b.importLog) ? b.importLog.filter(Boolean).slice(-1)[0] : '';
    if (lastLog) parts.push(lastLog);
    return parts.filter(Boolean).join(' · ');
  }

  /** Downloads the backend-reported error/excluded rows (or warnings) as a CSV report. */
  downloadReport(kind: 'failed' | 'warning') {
    const rows = kind === 'failed' ? this.reportRows() : this.warningRows();
    if (!rows.length) return;
    const hdr = ['Row', 'Status', 'Issues', 'Plant', 'Material Code', 'Batch', 'Description'];
    const line = (cells: (string | number)[]) => cells.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',');
    const csv = [line(hdr), ...rows.map(x => line([
      x.row, x.status, [...(x.errors ?? []), ...(x.warnings ?? [])].join('; '),
      x.record?.plant ?? '', x.record?.code ?? '', x.record?.batch ?? '', x.record?.name ?? ''
    ]))].join('\r\n');
    const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(this.activeResult()?.file || 'inventory-import').replace(/\.[^.]+$/, '')}_${kind}_rows.csv`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
  }

  dl(url: string, name: string, key?: string, extraParams?: Record<string, string>) {
    if (this.downloading()) return;
    this.downloading.set(key || url);
    const params = extraParams ? { ...this.scope.filter(), ...extraParams } : this.scope.filter();
    this.api.download(url, params, name).subscribe({
      next: () => this.downloading.set(null),
      error: e => { this.downloading.set(null); this.toast.show(errMsg(e)); }
    });
  }
  sample() {
    this.dlg.open(PasswordDialog, { data: { what: 'Load sample data — replaces all inventory, actions and history' }, width: '460px' }).afterClosed().subscribe(pw => {
      if (!pw) return;
      this.api.post<any>('/admin/sample-data', { password: pw }).subscribe({
        next: r => {
          this.toast.show(`Sample data loaded — ${r.records} records, ${r.actions} actions`);
          this.scope.load(); this.scope.refresh();
          this.loadAutomaticImportHistory();
        },
        error: e => this.toast.show(errMsg(e))
      });
    });
  }
}
