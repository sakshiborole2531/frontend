import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Location } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';
import { errMsg } from '../../core/auth.interceptor';
import { fmtDT } from '../../core/format';
import {
  AutomaticImportHistoryEntry,
  AutomaticImportStatus,
  SapImportSchedule,
  SapImportScheduler
} from '../../core/models';
import { UI } from '../../shared/ui';

/** SAP Integration screen â€” connection, mapping and the flexible daily inventory import scheduler. */
@Component({
  selector: 'app-sap-integration',
  standalone: true,
  imports: [FormsModule, RouterLink, ...UI],
  templateUrl: './sap-integration.component.html'
})
export class SapIntegrationComponent {
  api = inject(ApiService);
  private toast = inject(ToastService);
  private location = inject(Location);
  private router = inject(Router);

  scheduler = signal<SapImportScheduler | null>(null);
  status = signal<AutomaticImportStatus | null>(null);
  history = signal<AutomaticImportHistoryEntry[]>([]);
  draft = signal<SapImportSchedule | null>(null);
  draftOpen = signal(false);
  draftSaving = signal(false);
  draftError = signal('');
  loading = signal(false);
  saving = signal(false);
  running = signal(false);
  error = signal('');
  lastRunResult = signal<any | null>(null);
  private loaded = false;

  fmtDT = fmtDT;

  enabled = computed(() => Boolean(this.scheduler()?.enabled));
  schedules = computed(() => this.scheduler()?.schedules ?? []);
  folder = computed(() => this.scheduler()?.folderPath || this.status()?.configuredFolderPath || 'â€”');
  latest = computed(() => this.history()[0] ?? null);
  latestFile = computed(() =>
    this.status()?.latestFileName || this.latest()?.fileName || this.status()?.configuredFileName || 'â€”');
  latestFileSize = computed(() => {
    const s = this.status();
    const size = s?.latestFileSize ?? this.latest()?.fileSize;
    return size != null ? this.formatBytes(size) : 'â€”';
  });
  latestFileModified = computed(() => {
    const value = this.status()?.latestFileModifiedAt || this.latest()?.fileModifiedAt;
    return value ? fmtDT(value) : 'â€”';
  });
  nextImport = computed(() => {
    const st = this.status()?.nextScheduledImport || this.scheduler()?.nextRun;
    return st ? fmtDT(st) : 'â€”';
  });
  lastImport = computed(() => {
    const s = this.status()?.lastSuccessfulImport;
    if (s) return fmtDT(s);
    const latest = this.latest();
    return latest?.importedAt ? fmtDT(latest.importedAt) : 'Never';
  });
  lastRecords = computed(() => {
    const s = this.status();
    const latest = this.latest();
    return s?.recordsRead ?? latest?.recordsRead ?? latest?.totalRecords ?? null;
  });
  lastFileReplaced = computed(() => this.latest()?.fileReplaced === true);
  lastPreviousHash = computed(() => this.latest()?.previousFileHash || this.latest()?.fileHash || null);
  lastNewHash = computed(() => this.latest()?.newFileHash || this.latest()?.fileHash || null);
  importStatus = computed(() => {
    if (this.running()) return 'RUNNING';
    const r = this.lastRunResult();
    const latest = this.latest();
    const st = this.status();
    const code = String(r?.status || latest?.status || st?.lastImportStatus || st?.statusCode || '').toUpperCase();
    if (code.includes('RUNNING')) return 'RUNNING';
    if (code.includes('SKIP')) return 'SKIPPED';
    if (code.includes('FAIL') || code.includes('ERROR')) return 'FAILED';
    if (code.includes('SUCCESS') || code === 'OK') return 'SUCCESS';
    if (code.includes('WAIT')) return 'WAITING FOR NEXT IMPORT';
    if (code.includes('DISABLED')) return 'DISABLED';
    return code || 'â€”';
  });
  isFailed = computed(() => this.importStatus() === 'FAILED');
  detectionStatus = computed(() => this.running() ? 'NEW FILE DETECTED' : '');
  replacementIndicator = computed(() => {
    if (this.running()) return 'YES';
    const r = this.lastRunResult();
    if (r) return r.fileReplaced ? 'YES' : 'NO';
    return this.latest()?.fileReplaced ? 'YES' : 'NO';
  });
  replacementFlow = computed(() => {
    if (this.running()) return 'New file detected â†’ Replacing previous file â†’ Importing';
    const r = this.lastRunResult();
    if (!r) return '';
    const status = String(r.status || '').toUpperCase();
    const file = r.fileName || this.latestFile();
    if (status.includes('FAIL')) return `Import failed. ${r.errorMessage || r.errorDetails || ''}`.trim();
    if (status.includes('SKIP')) return 'No new file detected. The existing file has already been imported.';
    if (status.includes('SUCCESS') || status === 'OK') {
      return r.fileReplaced
        ? `${file} was replaced with the latest file and imported successfully.`
        : `${file} was imported successfully.`;
    }
    return r.errorMessage || '';
  });
  importMessage = computed(() => {
    const flow = this.replacementFlow();
    if (flow) return flow;
    const st = this.status();
    const latest = this.latest();
    const backendMessage = st?.lastImportMessage || st?.lastError || latest?.errorDetails || latest?.errorMessage;
    switch (this.importStatus()) {
      case 'FAILED': return backendMessage || 'Import failed.';
      case 'SKIPPED': return 'No new file detected. The existing file has already been imported.';
      case 'RUNNING': return 'New file detected â†’ Replacing previous file â†’ Importing';
      case 'SUCCESS': return latest?.fileReplaced ? 'File replaced and imported successfully' : 'Latest inventory file imported successfully.';
      default: return backendMessage || 'â€”';
    }
  });

  constructor() {
    this.loadOnce();
  }

  private loadOnce() {
    if (this.loaded) return;
    this.loaded = true;
    this.loading.set(true);
    this.api.getSapImportScheduler().subscribe({
      next: s => {
        this.scheduler.set(s);
        this.loadStatusAndHistory();
        this.loading.set(false);
      },
      error: e => {
        this.loading.set(false);
        this.error.set(errMsg(e));
        this.loadStatusAndHistory();
      }
    });
  }

  private loadStatusAndHistory() {
    this.api.getAutomaticImportStatus().subscribe({
      next: st => this.status.set(st),
      error: e => this.error.set(errMsg(e))
    });
    this.api.getAutomaticImportHistory().subscribe({
      next: list => this.history.set(list ?? []),
      error: e => this.error.set(errMsg(e))
    });
  }

  private refreshScheduler() {
    this.api.getSapImportScheduler().subscribe({ next: s => this.scheduler.set(s), error: () => {} });
  }

  toggleScheduler() {
    if (this.saving() || this.running() || this.draftSaving()) return;
    this.saving.set(true);
    this.error.set('');
    const req = this.enabled() ? this.api.disableAutomaticImport() : this.api.enableAutomaticImport();
    req.subscribe({
      next: st => {
        this.status.set(st);
        this.saving.set(false);
        this.refreshScheduler();
        this.toast.show(st.enabled ? 'Automatic import enabled' : 'Automatic import disabled');
      },
      error: e => {
        this.saving.set(false);
        this.error.set(errMsg(e));
        this.toast.show(errMsg(e));
      }
    });
  }

  openAdd() {
    if (this.saving() || this.running()) return;
    this.draftError.set('');
    this.draft.set({ time: '', enabled: true });
    this.draftOpen.set(true);
  }

  openEdit(row: SapImportSchedule) {
    if (this.saving() || this.running()) return;
    this.draftError.set('');
    this.draft.set({ ...row });
    this.draftOpen.set(true);
  }

  cancelDraft() {
    this.draftOpen.set(false);
    this.draft.set(null);
    this.draftError.set('');
  }

  saveDraft() {
    const d = this.draft();
    if (!d || this.draftSaving()) return;
    const time = (d.time || '').trim();
    if (!this.validTime(time)) {
      this.draftError.set('Enter a valid time between 00:00 and 23:59.');
      return;
    }
    if (d.enabled && this.schedules().some(s => s.time === time && s.id !== d.id)) {
      this.draftError.set(`A schedule already exists for ${time}.`);
      return;
    }

    this.draftSaving.set(true);
    this.draftError.set('');
    const payload: SapImportSchedule = { ...d, time };
    const req = d.id != null
      ? this.api.updateSapImportSchedule(d.id, payload)
      : this.api.addSapImportSchedule(payload);
    req.subscribe({
      next: s => {
        this.scheduler.set(s);
        this.draftSaving.set(false);
        this.draftOpen.set(false);
        this.draft.set(null);
        this.toast.show(d.id != null ? 'Schedule updated successfully.' : 'Schedule added successfully.');
        this.loadStatusAndHistory();
      },
      error: e => {
        this.draftSaving.set(false);
        this.draftError.set(errMsg(e));
        this.error.set(errMsg(e));
        this.toast.show(errMsg(e));
      }
    });
  }

  deleteSchedule(row: SapImportSchedule) {
    if (row.id == null || this.saving() || this.running()) return;
    if (!confirm('Are you sure you want to delete this schedule?')) return;
    this.saving.set(true);
    this.error.set('');
    this.api.deleteSapImportSchedule(row.id).subscribe({
      next: s => {
        this.scheduler.set(s);
        this.saving.set(false);
        this.toast.show('Schedule deleted successfully.');
        this.loadStatusAndHistory();
      },
      error: e => {
        this.saving.set(false);
        this.error.set(errMsg(e));
        this.toast.show(errMsg(e));
      }
    });
  }

  saveConfiguration() {
    if (this.saving() || this.running() || this.draftSaving()) return;
    this.saving.set(true);
    this.error.set('');
    this.api.saveSapImportScheduler(this.enabled(), this.schedules()).subscribe({
      next: s => {
        this.scheduler.set(s);
        this.saving.set(false);
        this.toast.show('Configuration saved successfully.');
        this.loadStatusAndHistory();
      },
      error: e => {
        this.saving.set(false);
        this.error.set(errMsg(e));
        this.toast.show(errMsg(e));
      }
    });
  }

  runNow() {
    if (this.running() || this.saving() || this.draftSaving()) return;
    this.running.set(true);
    this.error.set('');
    this.lastRunResult.set(null);
    this.api.runAutomaticImportNow().subscribe({
      next: r => {
        this.lastRunResult.set(r);
        this.running.set(false);
        this.afterRun();
        this.toast.show(this.replacementFlow() || 'Import completed');
      },
      error: e => {
        const message = errMsg(e);
        this.lastRunResult.set({ status: 'FAILED', errorMessage: message, fileName: this.latestFile() });
        this.running.set(false);
        this.error.set(message);
        this.afterRun();
        this.toast.show(message);
      }
    });
  }

  private afterRun() {
    this.api.getAutomaticImportStatus().subscribe({ next: st => this.status.set(st), error: () => {} });
    this.api.getAutomaticImportHistory().subscribe({ next: list => this.history.set(list ?? []), error: () => {} });
    this.refreshScheduler();
  }

  /** Human-readable status derived only from backend history fields. */
  historyStatus(row: any): string {
    const code = String(row?.status || '').toUpperCase();
    if (code.includes('SKIP')) return 'SKIPPED';
    if (code.includes('FAIL') || code.includes('ERROR')) return 'FAILED';
    if (code.includes('RUNNING') || code.includes('PROCESS')) return 'PROCESSING';
    if (code.includes('SUCCESS') || code === 'OK' || code === 'IMPORT SUCCESSFUL') return 'IMPORTED';
    return row?.status || '—';
  }

  historyMessage(row: any): string {
    if (!row) return '—';
    const st = this.historyStatus(row);
    if (st === 'SKIPPED') return 'File content/version already imported';
    const backendMessage = row.errorDetails || row.errorMessage || '';
    if (st === 'FAILED') return backendMessage || 'Import failed';
    if (st === 'PROCESSING') return backendMessage || 'Import currently running';
    return backendMessage || '—';
  }

  /** Short, human-readable hash for the SAP sync log (full value remains in the title tooltip). */
  shortHash(hash?: string | null): string {
    const value = (hash || '').trim();
    if (!value) return '—';
    return value.length > 14 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value;
  }

  historyChecksum(row: any): string {
    return row?.newFileHash || row?.fileHash || '';
  }

  historyFileSize(row: any): string {
    return this.formatBytes(row?.fileSize);
  }

  historyFileModified(row: any): string {
    const value = row?.fileModifiedAt;
    return value ? fmtDT(value) : '—';
  }

  historyTotal(row: any): number {
    return Number(row?.recordsRead ?? row?.totalRecords ?? 0);
  }

  historyInserted(row: any): number {
    return Number(row?.recordsInserted ?? row?.addedRecords ?? 0);
  }

  historyUpdated(row: any): number {
    return Number(row?.recordsUpdated ?? row?.updatedRecords ?? 0);
  }

  historyDuplicate(row: any): number | string {
    return row?.duplicateRecords == null ? '—' : Number(row.duplicateRecords);
  }

  historyFailed(row: any): number {
    return Number(row?.failedRecords ?? 0);
  }

  formatBytes(bytes?: number | null): string {
    if (bytes == null || !isFinite(Number(bytes)) || Number(bytes) <= 0) return 'â€”';
    const value = Number(bytes);
    if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(2) + ' MB';
    if (value >= 1024) return (value / 1024).toFixed(1) + ' KB';
    return value + ' B';
  }

  displayTime(time?: string | null): string {
    const value = (time || '').trim();
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (!match) return value || 'â€”';
    const hour = Number(match[1]);
    const minute = match[2];
    const suffix = hour >= 12 ? 'PM' : 'AM';
    const displayHour = hour % 12 || 12;
    return `${String(displayHour).padStart(2, '0')}:${minute} ${suffix}`;
  }

  private validTime(v: string): boolean {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  }

  goBack() {
    if (window.history.length > 1) this.location.back();
    else this.router.navigate(['/dashboard']);
  }
}


