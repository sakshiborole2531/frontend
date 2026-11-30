import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatTableDataSource, MatTableModule } from '@angular/material/table';
import { timeout } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { errMsg } from '../../core/auth.interceptor';
import { ScopeService } from '../../core/scope.service';
import { ToastService } from '../../core/toast.service';
import { ApprovalLot, CalcItem, DataIssue, DataQualitySummary, ExceptionApproval, MAT_TYPES } from '../../core/models';
import { RecordDialog } from '../../shared/dialogs';
import { UI } from '../../shared/ui';

const datesOk = (g: AbstractControl): ValidationErrors | null => {
  const m = g.get('mfgDate')?.value, e = g.get('expiryDate')?.value;
  return m && e && e < m ? { expiryBeforeMfg: true } : null;
};
const someQty = (g: AbstractControl): ValidationErrors | null =>
  (+g.get('unrestrictedQty')?.value || 0) + (+g.get('qualityQty')?.value || 0) + (+g.get('blockedQty')?.value || 0) > 0 ? null : { noQty: true };

type SourceInfo = { fileName: string; importType: string; importedAt: string; status: string; totalRecords?: number };

/** Confirmation for destructive operations; privileged bulk deletes require typing a phrase. */
@Component({
  standalone: true, imports: [MatDialogModule],
  template: `
  <div mat-dialog-content>
    <div class="mhead"><div><div class="eyebrow">Confirm action</div><h3>{{ data.title }}</h3></div><button class="x" mat-dialog-close>×</button></div>
    <p class="hint" style="margin:10px 0">{{ data.message }}</p>
    @if (data.phrase) {<div class="fgroup"><label>Type <b>{{ data.phrase }}</b> to confirm</label><input type="text" [value]="typed()" (input)="typed.set($any($event.target).value)" autocomplete="off"></div>}
  </div>
  <div mat-dialog-actions align="end">
    <button class="btn secondary" mat-dialog-close>Cancel</button>
    <button class="btn danger" [disabled]="data.phrase && typed() !== data.phrase" [mat-dialog-close]="true">{{ data.confirmLabel || 'Confirm' }}</button>
  </div>`
})
export class ConfirmDialog {
  data = inject<{ title: string; message: string; confirmLabel?: string; phrase?: string }>(MAT_DIALOG_DATA);
  typed = signal('');
}

/** Data quality exceptions, lot approvals and manual add / edit of inventory records. */
@Component({
  standalone: true, imports: [ReactiveFormsModule, MatTableModule, MatPaginatorModule, ...UI],
  templateUrl: './data.component.html',
  styles: [`
    .cards { margin-bottom:16px; }
    .card .value.data-source { font-size:13.5px; line-height:1.4; white-space:normal; word-break:break-word; padding-right:2px; }
    .panelhead { display:flex; align-items:flex-start; gap:12px; margin-bottom:10px; }
    .panelhead h2 { flex:1; margin:0; }
    .panelhead .btn { flex:none; }
    .tools { display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-bottom:10px; }
    .tools label { font-size:11px; color:var(--mute); font-weight:800; text-transform:uppercase; letter-spacing:.05em; }
    .tools select { min-width:130px; max-width:100%; }
    .tools .reason { flex:1 1 220px; min-width:160px; }
    .tools .spacer { flex:1 }
    .chk { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--text); white-space:nowrap; }
    .chk input, td input[type=checkbox] { accent-color:var(--orange); width:15px; height:15px; cursor:pointer; }
    .count-note { font-size:11.5px; color:var(--mute); }
    .loading-spinner.sm { width:14px; height:14px; border-width:2px; display:inline-block; vertical-align:middle; margin-right:5px; }
    .help-footer { margin-top:10px; padding-top:8px; border-top:1px solid var(--border); font-size:11.5px; color:var(--mute); }
    .tag.revoked { background:var(--surface2); color:var(--mute); }
    .src-icon { color:var(--green); margin-left:5px; vertical-align:-2px; }
    .exc-row { cursor:pointer; }
    .exc-row:hover td { background:var(--surface2); }
    .revoke-btn { margin-left:5px; }
    .ops-cell { white-space:nowrap; }
    .ops-cell .btn { margin:1px 2px 1px 0; }
    @media (max-width:640px) { .tools .spacer { display:none; } .panelhead { flex-wrap:wrap; } }
  `]
})
export class DataComponent {
  api = inject(ApiService); auth = inject(AuthService); scope = inject(ScopeService);
  private toast = inject(ToastService); private fb = inject(FormBuilder); private dlg = inject(MatDialog);

  // Each section is loaded independently so one failing endpoint cannot blank the whole page.
  readonly inventoryItems = signal<CalcItem[]>([]);
  readonly inventoryTotal = signal(0);
  readonly inventoryMaterials = signal(0);
  readonly inventoryBatches = signal(0);
  readonly inventoryPageIndex = signal(0);
  readonly inventoryPageSize = signal(25);
  readonly issues = signal<DataIssue[]>([]);
  readonly approvalLots = signal<ApprovalLot[]>([]);
  readonly sourceInfo = signal<SourceInfo | null>(null);

  readonly inventoryLoading = signal(true);
  readonly issuesLoading = signal(true);
  readonly approvalsLoading = signal(true);
  readonly sourceLoading = signal(true);
  readonly inventoryError = signal('');
  readonly issuesError = signal('');
  readonly approvalsError = signal('');
  readonly sourceError = signal('');

  readonly qualityLoading = computed(() =>
    this.inventoryLoading() || this.issuesLoading() || this.approvalsLoading() || this.sourceLoading());

  approving = signal(false); revoking = signal<number | null>(null);
  saving = signal(false); clearing = signal(false); deleting = signal<number | null>(null);
  selected = signal<Set<string>>(new Set());
  reason = signal('');
  exceptionTypeFilter = signal('All'); plantFilter = signal('All'); showApproved = signal(false);
  issuePageIndex = signal(0); issuePageSize = signal(25);
  editing = signal<number | null>(null);
  error = signal('');
  ds = new MatTableDataSource<CalcItem>([]);

  /** All card values are derived from the already-loaded backend data — never hardcoded. */
  readonly summary = computed<DataQualitySummary>(() => {
    const issues = this.issues();
    const lots = this.approvalLots();
    const source = this.sourceInfo();
    const fallbackSource = this.settingsSource();
    const syncSource = this.scope.settings()['sync.source'];
    const open = issues.filter(i => !this.issueApproved(i));
    const sourceText = source ? this.formatSource(source)
      : (syncSource ? fallbackSource?.fileName || syncSource : 'No import yet');
    return {
      records: this.inventoryTotal(),
      batches: this.inventoryBatches(),
      materials: this.inventoryMaterials(),
      exceptions: issues.length,
      exceptionTypes: new Set(open.map(i => i.issue).filter(Boolean)).size,
      cleared: lots.filter(l => (l.status || '').toLowerCase() === 'approved').length,
      dataSource: sourceText,
      sourceFileName: source?.fileName ?? fallbackSource?.fileName ?? null,
      importType: source?.importType ?? null,
      importedAt: source?.importedAt ?? null,
      importStatus: source?.status ?? null
    };
  });
  /** Categories come from the existing masters API; the local list is only a loading fallback. */
  cats = computed<string[]>(() => {
    const fromApi = this.scope.masters()?.categories ?? [];
    return fromApi.length ? [...fromApi] : [...MAT_TYPES];
  });
  approvals = computed<ExceptionApproval[]>(() => this.approvalLots().map(l => ({
    id: l.id, batch: l.lot, source: l.source, exception: (l.exceptions ?? []).join(', '),
    reason: l.reason, requester: l.requester, status: l.status, createdDate: l.createdDate, approvedAt: l.approvedDate
  })));
  exceptionTypeOptions = computed(() => ['All', ...[...new Set(this.issues().map(i => i.issue).filter(Boolean))].sort()]);
  plantOptions = computed(() => ['All', ...[...new Set(this.issues().map(i => i.plant).filter(Boolean))].sort()]);
  unresolvedCount = computed(() => this.issues().filter(i => !this.issueApproved(i)).length);
  visibleIssues = computed(() => this.issues().filter(i =>
    (this.showApproved() || !this.issueApproved(i)) &&
    (this.exceptionTypeFilter() === 'All' || i.issue === this.exceptionTypeFilter()) &&
    (this.plantFilter() === 'All' || i.plant === this.plantFilter())));
  /** Counts are always derived from the backend exception list — never hardcoded. */
  exceptionGroups = computed(() => {
    const counts = new Map<string, number>();
    this.issues().filter(i => !this.issueApproved(i)).forEach(i => counts.set(i.issue, (counts.get(i.issue) ?? 0) + 1));
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  });
  /** Client-side paging handles large exception lists without extra backend calls. */
  pagedIssues = computed(() => {
    const rows = this.visibleIssues();
    const start = this.issuePageIndex() * this.issuePageSize();
    return rows.slice(start, start + this.issuePageSize());
  });
  selectedCount = computed(() => this.selected().size);
  allVisibleSelected = computed(() => {
    const rows = this.pagedIssues().filter(i => !this.issueApproved(i));
    return rows.length > 0 && rows.every(i => this.selected().has(this.issueKey(i)));
  });
  canClear = computed(() => this.auth.can('data.clear') || this.auth.can('data.clear.bu'));
  importInfo = computed(() => {
    const s = this.sourceInfo();
    if (!s) return this.sourceError() || 'Import details load from the backend sync log';
    const rows = s.totalRecords != null ? `${s.totalRecords.toLocaleString('en-IN')} rows processed` : '';
    const available = `${this.inventoryTotal().toLocaleString('en-IN')} records available`;
    return [rows, available, s.status, s.importedAt].filter(Boolean).join(' · ');
  });

  form = this.fb.group({
    plant: ['', Validators.required], matType: ['Raw Material', Validators.required], storageLoc: [''], dept: ['Other'],
    code: ['', [Validators.required, Validators.maxLength(40)]], name: ['', [Validators.required, Validators.maxLength(200)]], batch: ['', Validators.maxLength(40)],
    uom: [''], subCat: [''], unitCost: [null as number | null, [Validators.required, Validators.min(0)]],
    unrestrictedQty: [0, Validators.min(0)], qualityQty: [0, Validators.min(0)], blockedQty: [0, Validators.min(0)], blockReason: [''],
    receiptDate: [''], lyingSince: [''], lastIssueDate: [''], mfgDate: [''], expiryDate: [''], dateType: ['Expiry'], remarks: ['']
  }, { validators: [datesOk, someQty] });

  constructor() {
    effect(() => {
      this.scope.version();
      this.scope.filter();
      untracked(() => this.loadAll());
    });
  }

  loadAll() {
    this.loadInventory();
    this.loadIssues();
    this.loadApprovals();
    this.loadSource();
  }

  loadInventory() {
    this.inventoryLoading.set(true); this.inventoryError.set('');
    const f = this.scope.filter();
    this.api.inventoryPage(f, this.inventoryPageIndex(), this.inventoryPageSize()).pipe(timeout(60_000)).subscribe({
      next: page => {
        const rows = page.records ?? [];
        this.inventoryItems.set(rows); this.ds.data = rows;
        this.inventoryTotal.set(page.totalElements ?? 0);
        this.inventoryMaterials.set(page.totalMaterials ?? 0);
        this.inventoryBatches.set(page.totalBatches ?? 0);
        this.inventoryLoading.set(false);
      },
      error: e => {
        this.inventoryError.set(errMsg(e));
        this.inventoryItems.set([]); this.ds.data = [];
        this.inventoryLoading.set(false);
        // Keep the KPI backend-owned even if the paged endpoint is unavailable.
        this.api.inventoryCounts(f).pipe(timeout(30_000)).subscribe({
          next: c => this.inventoryTotal.set(c.totalRecords ?? 0),
          error: () => {}
        });
      }
    });
  }

  onInventoryPage(e: PageEvent) {
    this.inventoryPageIndex.set(e.pageIndex); this.inventoryPageSize.set(e.pageSize);
    this.loadInventory();
  }

  loadIssues() {
    this.issuesLoading.set(true); this.issuesError.set('');
    this.api.dataIssues().pipe(timeout(30_000)).subscribe({
      next: rows => {
        this.issues.set(rows ?? []); this.issuePageIndex.set(0); this.issuesLoading.set(false);
      },
      error: e => {
        this.issuesError.set(errMsg(e)); this.issuesLoading.set(false);
      }
    });
  }

  loadApprovals() {
    this.approvalsLoading.set(true); this.approvalsError.set('');
    this.api.approvalLots().pipe(timeout(30_000)).subscribe({
      next: rows => {
        this.approvalLots.set(rows ?? []); this.approvalsLoading.set(false);
      },
      error: e => {
        this.approvalsError.set(errMsg(e)); this.approvalsLoading.set(false);
      }
    });
  }

  loadSource() {
    this.sourceLoading.set(true); this.sourceError.set('');
    // The sync log is written by every manual and automatic import, so it is the most recent source.
    this.api.get<any[]>('/masters/sync-log').pipe(timeout(30_000)).subscribe({
      next: logs => {
        const latest = logs?.[0];
        if (latest) {
          const source = String(latest.source || '');
          const file = /\(([^)]+)\)/.exec(source)?.[1] ?? '';
          const message = String(latest.message || '');
          const rowsRead = Number(/(\d+)\s+rows read/i.exec(message)?.[1] ?? 0);
          this.sourceInfo.set({
            fileName: file,
            importType: source.replace(/\s*\([^)]*\)\s*$/, '') || 'File import',
            importedAt: latest.at || '',
            status: latest.status || 'OK',
            totalRecords: rowsRead || (Number(latest.records) || 0)
          });
        } else {
          this.sourceInfo.set(this.settingsSource());
        }
        this.sourceLoading.set(false);
      },
      error: () => this.loadSourceFromHistory()
    });
  }

  private loadSourceFromHistory() {
    this.api.getAutomaticImportHistory().pipe(timeout(30_000)).subscribe({
      next: rows => {
        const latest = (rows ?? []).find(r => r.status !== 'Import Failed') ?? rows?.[0];
        this.sourceInfo.set(latest ? {
          fileName: latest.fileName || '', importType: latest.importType || 'File import',
          importedAt: latest.importedAt || '', status: latest.status || '',
          totalRecords: latest.totalRecords || 0
        } : this.settingsSource());
        this.sourceLoading.set(false);
      },
      error: e => {
        this.sourceError.set(errMsg(e)); this.sourceInfo.set(this.settingsSource()); this.sourceLoading.set(false);
      }
    });
  }

  private settingsSource(): SourceInfo | null {
    const s = this.scope.settings();
    const fileName = s['sync.fileName'] || s['autoImport.fileName'] || '';
    const importType = s['sync.source'] || (fileName ? 'File import' : '');
    if (!fileName && !importType) return null;
    return {
      fileName, importType,
      importedAt: s['sync.lastRefresh'] || s['autoImport.lastSuccessfulImport'] || '',
      status: s['autoImport.status'] || s['sync.status'] || ''
    };
  }

  private formatSource(src: SourceInfo): string {
    const type = src.importType?.trim() || 'File import';
    const file = src.fileName?.trim();
    if (!file) return type === 'File import' ? 'No import yet' : type;
    return file.startsWith(type) ? file : `${type} (${file})`;
  }

  plants() { return this.scope.activePlants().map(p => p.name); }
  slocs() {
    const plant = this.form.get('plant')?.value;
    return [...new Set((this.scope.masters()?.storageLocations ?? [])
      .filter(s => s.active !== false)
      .filter(s => !s.plantName || !plant || s.plantName === plant)
      .map(s => s.name))];
  }
  bad(k: string) { const c = this.form.get(k); return !!c && c.invalid && c.touched; }
  issueKey(i: DataIssue) { return `${i.exceptionId ?? i.id}`; }
  issueApproved(i: DataIssue) { return i.approved || (i.status || '').toUpperCase() === 'APPROVED'; }
  isSelected(i: DataIssue) { return this.selected().has(this.issueKey(i)); }
  isApproved(status: string) { return (status || '').toLowerCase() === 'approved'; }

  toggleOne(i: DataIssue, checked: boolean) {
    const next = new Set(this.selected());
    if (checked) next.add(this.issueKey(i)); else next.delete(this.issueKey(i));
    this.selected.set(next);
  }
  toggleAll(checked: boolean) {
    const next = new Set(this.selected());
    this.pagedIssues().filter(i => !this.issueApproved(i)).forEach(i => { if (checked) next.add(this.issueKey(i)); else next.delete(this.issueKey(i)); });
    this.selected.set(next);
  }
  clearSelection() { this.selected.set(new Set()); }

  onIssuePage(e: PageEvent) { this.issuePageIndex.set(e.pageIndex); this.issuePageSize.set(e.pageSize); }
  setExceptionType(value: string) { this.exceptionTypeFilter.set(value); this.issuePageIndex.set(0); }
  setPlant(value: string) { this.plantFilter.set(value); this.issuePageIndex.set(0); }
  setShowApproved(value: boolean) { this.showApproved.set(value); this.issuePageIndex.set(0); }
  filterByException(issue: string) {
    this.setExceptionType(issue);
    document.getElementById('recordsPanel')?.scrollIntoView({ behavior: 'smooth' });
  }

  approveSelected() {
    if (this.approving() || !this.auth.can('data.approve')) return;
    const ids = [...new Set(this.issues()
      .filter(i => !this.issueApproved(i) && this.selected().has(this.issueKey(i)))
      .map(i => i.exceptionId ?? i.id))];
    if (!ids.length) return;
    this.approving.set(true);
    this.api.approveDataIssues(ids, this.reason()).subscribe({
      next: res => {
        this.clearSelection(); this.reason.set(''); this.approving.set(false);
        this.toast.show(`${res.approvedCount} lot${res.approvedCount === 1 ? '' : 's'} approved`);
        this.loadInventory(); this.loadIssues(); this.loadApprovals();
      },
      error: e => { this.approving.set(false); this.toast.show(errMsg(e)); }
    });
  }

  revoke(a: ExceptionApproval) {
    const lot = a.batch || a.code;
    if (!lot || this.revoking() !== null || !this.auth.can('data.approve')) return;
    this.revoking.set(a.id);
    this.api.revokeApprovalLot(lot).subscribe({
      next: res => {
        this.revoking.set(null);
        this.toast.show(`${res.revokedCount} lot${res.revokedCount === 1 ? '' : 's'} revoked — exceptions are open again`);
        this.loadInventory(); this.loadIssues(); this.loadApprovals();
      },
      error: e => { this.revoking.set(null); this.toast.show(errMsg(e)); }
    });
  }

  view(x: CalcItem) { this.dlg.open(RecordDialog, { data: { id: x.id }, width: '900px', maxWidth: '96vw' }); }

  edit(id: number, i?: DataIssue) {
    const recordId = i?.inventoryId ?? id;
    this.api.item(recordId).subscribe({
      next: x => {
        this.editing.set(recordId);
        this.form.reset({ ...x, dept: x.dept || 'Other', receiptDate: x.receiptDate || '', lyingSince: x.lyingSince || '', lastIssueDate: x.lastIssueDate || '',
          mfgDate: x.mfgDate || '', expiryDate: x.expiryDate || '', storageLoc: x.storageLoc || '', uom: x.uom || '', subCat: x.subCat || '', blockReason: x.blockReason || '', remarks: x.remarks || '' } as any);
        document.getElementById('entryPanel')?.scrollIntoView({ behavior: 'smooth' });
      },
      error: e => this.toast.show(errMsg(e))
    });
  }
  cancel() { this.editing.set(null); this.form.reset({ matType: 'Raw Material', dept: 'Other', dateType: 'Expiry', unrestrictedQty: 0, qualityQty: 0, blockedQty: 0 }); }
  save() {
    this.form.markAllAsTouched(); this.error.set('');
    if (this.form.invalid || this.saving()) return;
    const v: any = { ...this.form.getRawValue() };
    ['receiptDate', 'lyingSince', 'lastIssueDate', 'mfgDate', 'expiryDate'].forEach(k => { if (!v[k]) v[k] = null; });
    const wasEditing = this.editing();
    this.saving.set(true);
    this.api.saveItem(wasEditing, v).subscribe({
      next: () => {
        this.toast.show(wasEditing ? 'Record updated' : 'Record added');
        this.saving.set(false); this.cancel();
        this.loadInventory(); this.loadIssues(); this.loadApprovals();
      },
      error: e => { this.saving.set(false); this.error.set(errMsg(e)); }
    });
  }
  remove(x: CalcItem) {
    this.dlg.open(ConfirmDialog, { data: {
      title: 'Delete inventory record',
      message: `Delete ${x.code} / ${x.batch || '–'} at ${x.plant}? This cannot be undone.`,
      confirmLabel: 'Delete'
    }, width: '440px', maxWidth: '94vw' }).afterClosed().subscribe(ok => {
      if (!ok) return;
      this.deleting.set(x.id);
      this.api.deleteItem(x.id).subscribe({
        next: () => {
          this.toast.show('Record deleted'); this.deleting.set(null);
          this.loadInventory(); this.loadIssues(); this.loadApprovals();
        },
        error: e => { this.deleting.set(null); this.toast.show(errMsg(e)); }
      });
    });
  }
  clearAll() {
    this.dlg.open(ConfirmDialog, { data: {
      title: 'Delete all inventory records',
      message: 'This permanently deletes every inventory record in your data scope, along with their exception history. This action cannot be undone.',
      confirmLabel: 'Delete all', phrase: 'DELETE ALL'
    }, width: '480px', maxWidth: '94vw' }).afterClosed().subscribe(ok => {
      if (!ok) return;
      this.clearing.set(true);
      this.api.clearInventory().subscribe({
        next: r => {
          this.toast.show(`${r.deleted} record${r.deleted === 1 ? '' : 's'} deleted`); this.clearing.set(false); this.clearSelection();
          this.loadInventory(); this.loadIssues(); this.loadApprovals();
        },
        error: e => { this.clearing.set(false); this.toast.show(errMsg(e)); }
      });
    });
  }
}
