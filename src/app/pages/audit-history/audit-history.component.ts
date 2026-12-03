import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { errMsg } from '../../core/auth.interceptor';
import { fmtDT } from '../../core/format';
import { UI } from '../../shared/ui';

/** Configuration → Audit History. Reads backend audit records; no local audit data. */
@Component({
  selector: 'app-audit-history',
  standalone: true,
  imports: [FormsModule, ...UI],
  templateUrl: './audit-history.component.html',
  styles: [`
    .audit-page { min-width: 0; }
    .audit-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .audit-toolbar .spacer { flex: 1 1 auto; }
    .audit-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 12px; }
    .audit-filters .fgroup { min-width: 0; }
    .audit-filters input, .audit-filters select { width: 100%; }
    .audit-table-wrap { overflow-x: auto; }
    .audit-table { min-width: 1100px; }
    .audit-table th { white-space: nowrap; }
    .audit-table th button { border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; padding: 0; }
    .audit-table td { vertical-align: top; }
    .audit-wrap { white-space: normal; overflow-wrap: anywhere; }
    .audit-page-title { margin: 0; }
    .audit-pagination { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
    .audit-details { margin-top: 14px; }
    .audit-details-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 14px; }
    .audit-json { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .audit-json pre { margin: 0; max-height: 300px; overflow: auto; background: var(--surface2); border: 1px solid var(--border); border-radius: 10px; padding: 10px; font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
    @media (max-width: 720px) {
      .audit-json { grid-template-columns: 1fr; }
      .audit-toolbar .spacer { display: none; }
      .audit-pagination { justify-content: space-between; }
    }
  `]
})
export class AuditHistoryComponent {
  api = inject(ApiService);

  audit = signal<any>({ content: [], totalElements: 0, number: 0, totalPages: 0, size: 50 });
  loading = signal(false);
  error = signal('');
  selected = signal<any | null>(null);

  search = signal('');
  from = signal('');
  to = signal('');
  user = signal('');
  module = signal('');
  action = signal('');
  status = signal('');
  source = signal('');

  sortBy = signal('at');
  sortDirection = signal<'asc' | 'desc'>('desc');
  page = signal(0);
  size = signal(50);

  fmtDT = fmtDT;

  filteredRows = computed(() => {
    const rows = this.audit().content ?? [];
    const fromDate = this.from() ? new Date(this.from() + 'T00:00:00') : null;
    const toDate = this.to() ? new Date(this.to() + 'T23:59:59.999') : null;
    const userNeedle = this.user().trim().toLowerCase();
    const moduleNeedle = this.module().trim().toLowerCase();
    const actionNeedle = this.action().trim().toLowerCase();
    const statusNeedle = this.status().trim().toLowerCase();
    const sourceNeedle = this.source().trim().toLowerCase();

    return rows.filter((r: any) => {
      const at = r.at ? new Date(r.at) : null;
      if (fromDate && at && at < fromDate) return false;
      if (toDate && at && at > toDate) return false;
      if (fromDate && !at) return false;
      if (toDate && !at) return false;
      if (userNeedle && !this.userOf(r).toLowerCase().includes(userNeedle)) return false;
      if (moduleNeedle && !this.moduleOf(r).toLowerCase().includes(moduleNeedle)) return false;
      if (actionNeedle && !this.actionOf(r).toLowerCase().includes(actionNeedle)) return false;
      if (statusNeedle && !this.statusOf(r).toLowerCase().includes(statusNeedle)) return false;
      if (sourceNeedle && !this.sourceOf(r).toLowerCase().includes(sourceNeedle)) return false;
      return true;
    });
  });

  sortedRows = computed(() => {
    const rows = [...this.filteredRows()];
    const key = this.sortBy();
    const dir = this.sortDirection() === 'asc' ? 1 : -1;
    return rows.sort((a, b) => {
      const av = this.sortValue(a, key);
      const bv = this.sortValue(b, key);
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
  });

  totalElements = computed(() => this.audit().totalElements ?? 0);
  totalPages = computed(() => this.audit().totalPages ?? 0);

  constructor() {
    this.load(0);
  }

  load(page: number) {
    const requestedPage = Math.max(0, page);
    this.loading.set(true);
    this.error.set('');
    this.api.get<any>('/admin/audit', {
      q: this.search(),
      page: requestedPage,
      size: this.size(),
      from: this.from(),
      to: this.to(),
      user: this.user(),
      module: this.module(),
      action: this.action(),
      status: this.status(),
      source: this.source()
    }).subscribe({
      next: res => {
        this.audit.set(res ?? { content: [], totalElements: 0, number: 0, totalPages: 0, size: this.size() });
        this.page.set(this.audit().number ?? requestedPage);
        this.loading.set(false);
      },
      error: e => {
        this.error.set(errMsg(e));
        this.loading.set(false);
      }
    });
  }

  applyFilters() { this.load(0); }
  clearFilters() {
    this.search.set('');
    this.from.set('');
    this.to.set('');
    this.user.set('');
    this.module.set('');
    this.action.set('');
    this.status.set('');
    this.source.set('');
    this.load(0);
  }

  setSort(field: string) {
    if (this.sortBy() === field) {
      this.sortDirection.update(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortBy.set(field);
      this.sortDirection.set('asc');
    }
  }

  sortIcon(field: string): string {
    if (this.sortBy() !== field) return '↕';
    return this.sortDirection() === 'asc' ? '↑' : '↓';
  }

  prevPage() { if (this.page() > 0) this.load(this.page() - 1); }
  nextPage() { if (this.page() + 1 < this.totalPages()) this.load(this.page() + 1); }
  changeSize(value: number) { this.size.set(Number(value) || 50); this.load(0); }

  viewDetails(row: any) { this.selected.set(row); }
  closeDetails() { this.selected.set(null); }

  timestampOf(row: any): string { return row?.at || row?.timestamp || row?.createdAt || row?.dateTime || row?.date || ''; }
  userOf(row: any): string { return row?.name || row?.username || row?.user || row?.performedBy || '—'; }
  usernameOf(row: any): string { return row?.username || row?.user || row?.performedBy || '—'; }
  moduleOf(row: any): string { return row?.module || row?.moduleName || row?.screen || row?.entityType || '—'; }
  actionOf(row: any): string { return row?.action || row?.actionType || row?.event || '—'; }
  entityOf(row: any): string { return row?.screen || row?.entity || row?.entityName || row?.entityType || '—'; }
  entityIdOf(row: any): string { return row?.entityId || row?.entity_id || '—'; }
  descriptionOf(row: any): string { return row?.detail || row?.description || row?.message || ''; }
  sourceOf(row: any): string { return row?.source || row?.channel || row?.origin || '—'; }
  statusOf(row: any): string { return row?.status || row?.result || row?.outcome || '—'; }
  ipAddressOf(row: any): string { return row?.ipAddress || row?.ip || row?.ip_address || '—'; }

  statusClass(row: any): string {
    const s = this.statusOf(row).toLowerCase();
    if (s.includes('fail') || s.includes('error')) return 'bad';
    if (s.includes('warn') || s.includes('skip')) return 'warn';
    if (s.includes('success') || s.includes('ok') || s.includes('done')) return 'ok';
    return '';
  }

  oldValueOf(row: any): any {
    return this.jsonValue(row, ['oldValue', 'old', 'oldJson', 'old_value', 'before', 'previousValue', 'previous', 'changes.old', 'changes.before']);
  }

  newValueOf(row: any): any {
    return this.jsonValue(row, ['newValue', 'new', 'newJson', 'new_value', 'after', 'currentValue', 'current', 'changes.new', 'changes.after']);
  }

  prettyJson(value: any): string {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return '—';
      try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch { return value; }
    }
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }

  private jsonValue(row: any, keys: string[]): any {
    for (const key of keys) {
      const value = this.nestedValue(row, key);
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return null;
  }

  private nestedValue(obj: any, path: string): any {
    return path.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
  }

  private sortValue(row: any, key: string): string | number {
    switch (key) {
      case 'at': return this.timestampOf(row) ? new Date(this.timestampOf(row)).getTime() : 0;
      case 'user': return this.userOf(row).toLowerCase();
      case 'module': return this.moduleOf(row).toLowerCase();
      case 'action': return this.actionOf(row).toLowerCase();
      case 'entity': return this.entityOf(row).toLowerCase();
      case 'description': return this.descriptionOf(row).toLowerCase();
      case 'source': return this.sourceOf(row).toLowerCase();
      case 'status': return this.statusOf(row).toLowerCase();
      default: return String(row?.[key] ?? '').toLowerCase();
    }
  }
}
