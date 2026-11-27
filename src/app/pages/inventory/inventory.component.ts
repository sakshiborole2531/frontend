import { Component, ViewChild, computed, effect, inject, input, signal } from '@angular/core';
import { Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatPaginator, MatPaginatorModule } from '@angular/material/paginator';
import { MatSort, MatSortModule } from '@angular/material/sort';
import { MatTableDataSource, MatTableModule } from '@angular/material/table';
import { ChartConfiguration } from 'chart.js';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ScopeService } from '../../core/scope.service';
import { Action, BUCKETS, CalcItem, DEPTS, Filter, MAT_TYPES, SHORT } from '../../core/models';
import { consClass, pct, realFlags, sum } from '../../core/format';
import { ChartDirective } from '../../shared/chart';
import { FilterBarComponent } from '../../shared/filter-bar.component';
import { RecordDialog, openActionForm } from '../../shared/dialogs';
import { UI } from '../../shared/ui';

type View = 'goods' | 'status' | 'aging' | 'expiry' | 'cons';
const PAGES: Record<View, [string, string]> = {
  goods: ['Inventory by Category', 'What inventory do we have, how much, and where is it lying?'],
  status: ['Stock Status', 'What is available for use, and how much is under Quality or Blocked status?'],
  aging: ['Inventory Aging', 'How long has the inventory been lying?'],
  expiry: ['Expiry Monitoring', 'Which inventory is approaching expiry within the monitoring window?'],
  cons: ['Consumables', 'Which consumables are lying for a long period, and which department owns them?']
};

/** Inventory analysis pages (category drill-down, stock status, aging, expiry, consumables). */
@Component({
  standalone: true,
  imports: [FormsModule, MatTableModule, MatSortModule, MatPaginatorModule, ChartDirective, FilterBarComponent, ...UI],
  templateUrl: './inventory.component.html',
  styles: [`
    .cat-tablewrap {
      max-height: none;
      overflow-x: auto;
    }
    .cat-tablewrap table tr.totrow td {
      border-bottom: none;
      font-weight: 700;
    }
    .status-detail-head {
      margin: 0 0 8px;
    }
  `]
})
export class InventoryComponent {
  api = inject(ApiService); scope = inject(ScopeService); auth = inject(AuthService); private dlg = inject(MatDialog);
  private route = inject(ActivatedRoute); private router = inject(Router); private location = inject(Location);
  view = input<View>('goods');
  qp = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  all = signal<CalcItem[]>([]);
  unfilteredTotal = signal<number>(0);
  syncLogs = signal<any[]>([]);
  openKeys = signal<Map<string, Action>>(new Map());
  loading = signal(true);
  short = SHORT; cats = MAT_TYPES; depts = DEPTS; buckets = BUCKETS; consClass = consClass; realFlags = realFlags; pct = pct;

  ds = new MatTableDataSource<CalcItem>([]);
  @ViewChild(MatSort) set sort(s: MatSort) { if (s) this.ds.sort = s; }
  @ViewChild(MatPaginator) set pager(p: MatPaginator) { if (p) this.ds.paginator = p; }

  page = computed(() => PAGES[this.view()] ?? PAGES.goods);
  p = (k: string, d = 'All') => this.qp().get(k) || d;
  t = this.scope.thresholds;

  private isUnfiltered(f: Filter): boolean {
    return (!f.bu || f.bu === 'All')
      && (!f.plant || f.plant === 'All')
      && (!f.cat || f.cat === 'All')
      && (!f.status || f.status === 'All')
      && (!f.dept || f.dept === 'All')
      && (!f.loc || f.loc === 'All')
      && (!f.q || !f.q.trim())
      && (f.minValue == null || f.minValue <= 0)
      && !f.from
      && !f.to;
  }

  constructor() {
    this.ds.sortingDataAccessor = (x: any, k) => x[k] ?? -1;
    effect(() => {
      const f = this.scope.filter(); this.scope.version(); this.view();
      this.loading.set(true);
      const noFilter = this.isUnfiltered(f);
      this.api.inventory(f).subscribe(r => {
        this.all.set(r);
        if (noFilter) {
          this.unfilteredTotal.set(r.length);
        }
        this.loading.set(false);
      });
      if (!noFilter) {
        this.api.inventory({}).subscribe(r => this.unfilteredTotal.set(r.length));
      }
      this.api.get<any[]>('/masters/sync-log').subscribe({
        next: logs => this.syncLogs.set(logs ?? []),
        error: () => {}
      });
      if (this.auth.can('view.actions')) {
        this.api.actions().subscribe(a => this.openKeys.set(new Map(a.filter(x => x.stage !== 'Closed' && x.itemKey).map(x => [x.itemKey!, x]))));
      }
    }, { allowSignalWrites: true });
    effect(() => { this.ds.data = this.rows(); });
  }

  /** Filtered items respecting all active filter bar selections. */
  filteredAll = computed<CalcItem[]>(() => {
    const f = this.scope.filter();
    const q = (f.q || '').trim().toLowerCase();
    return this.all().filter(x => {
      if (f.bu && f.bu !== 'All' && x.bu !== f.bu) return false;
      if (f.plant && f.plant !== 'All' && x.plant !== f.plant) return false;
      if (f.cat && f.cat !== 'All' && x.matType !== f.cat) return false;
      if (f.status && f.status !== 'All' && !(x.statuses || []).includes(f.status)) return false;
      if (f.dept && f.dept !== 'All' && x.dept !== f.dept) return false;
      if (f.loc && f.loc !== 'All' && x.storageLoc !== f.loc) return false;
      if (f.minValue != null && f.minValue > 0 && x.value < f.minValue) return false;
      if (f.from && (!x.receiptDate || x.receiptDate < f.from)) return false;
      if (f.to && (!x.receiptDate || x.receiptDate > f.to)) return false;
      if (q && ![x.code, x.name, x.batch, x.storageLoc, x.subCat, x.dept].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  });

  /** Dynamic record count and hidden inactive plant count from backend data. */
  recordCountText = computed<string>(() => {
    const shown = this.filteredAll().length;
    const total = this.unfilteredTotal() || shown;
    const plants = this.scope.masters()?.plants ?? [];
    const inactivePlants = plants.filter(p => p.active === false);
    let hiddenCount = 0;

    if (inactivePlants.length > 0 && total > 0) {
      const latestOk = this.syncLogs().find(l => {
        const st = String(l.status || '').toUpperCase();
        const src = String(l.source || '').toLowerCase();
        return (st === 'OK' || st === 'SUCCESS' || st === 'IMPORT SUCCESSFUL') && !src.includes('historical');
      });
      const syncTotal = Number(latestOk?.records) || 0;
      if (syncTotal > total) {
        hiddenCount = syncTotal - total;
      }
    }

    const suffix = hiddenCount > 0
      ? ` · ${hiddenCount} hidden (inactive plant${inactivePlants.length > 1 ? 's' : ''})`
      : '';
    return `${shown} of ${total} records${suffix}`;
  });

  /** Scope rows for the Stock Status view (respecting the detail category dropdown). */
  statusScopeRows = computed<CalcItem[]>(() => {
    const cat = this.p('cat');
    return this.filteredAll().filter(x => cat === 'All' || (cat === 'Goods' ? x.matType !== 'Consumable' : x.matType === cat));
  });

  /** Category breakdown for Stock Status chart & table (all 7 categories). */
  statusCatRows = computed(() => MAT_TYPES.map(c => {
    const r = this.filteredAll().filter(x => x.matType === c);
    const u = sum(r, x => x.uVal);
    const q = sum(r, x => x.qVal);
    const b = sum(r, x => x.bVal);
    return { c, u, q, b, v: u + q + b };
  }));

  /** Stacked bar chart for Status-wise Value by Category (₹ Cr). */
  statusChart = computed<ChartConfiguration>(() => {
    const rows = this.statusCatRows();
    return {
      type: 'bar',
      data: {
        labels: rows.map(r => SHORT[r.c] || r.c),
        datasets: [
          { label: 'Unrestricted', data: rows.map(r => +(r.u / 1e7).toFixed(2)), backgroundColor: '#1e7d4f' },
          { label: 'Quality', data: rows.map(r => +(r.q / 1e7).toFixed(2)), backgroundColor: '#e08a12' },
          { label: 'Blocked', data: rows.map(r => +(r.b / 1e7).toFixed(2)), backgroundColor: '#a83232' }
        ]
      },
      options: {
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              label: c => `${c.dataset.label}: ₹${Number(c.raw).toFixed(2)} Cr`
            }
          }
        },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: { stacked: true, title: { display: true, text: '₹ Cr' } }
        },
        onClick: (_e, els) => {
          if (els.length) {
            const cat = MAT_TYPES[els[0].index];
            const st = ['Unrestricted', 'Quality', 'Blocked'][els[0].datasetIndex];
            this.set({ cat, st });
          }
        }
      }
    };
  });

  /** Rows for the current view and its card / dropdown selection. */
  rows = computed<CalcItem[]>(() => {
    const v = this.view(), a = this.filteredAll(), t = this.t();
    switch (v) {
      case 'goods': {
        const cat = this.p('cat'), code = this.p('code', '');
        return a.filter(x => x.matType !== 'Consumable' && (cat === 'All' || x.matType === cat) && (!code || x.code === code)).sort((x, y) => (x.rsl ?? 99999) - (y.rsl ?? 99999));
      }
      case 'status': {
        const st = this.p('st');
        return this.statusScopeRows()
          .filter(x => st === 'All' || (st === 'Unrestricted' ? x.unrestrictedQty > 0 : st === 'Quality' ? x.qualityQty > 0 : x.blockedQty > 0))
          .sort((x, y) => st === 'Blocked' ? y.bVal - x.bVal : st === 'Quality' ? y.qVal - x.qVal : y.value - x.value);
      }
      case 'aging': {
        const b = this.p('bucket'), lens = this.p('lens');
        return a.filter(x => x.age !== null && (b === 'All' || x.bucket === b || (b === '>180' && x.age > 180))
          && (lens === 'All' || (lens === 'HV' ? x.age > t.agingDays && x.value >= t.highValue : x.age > t.agingDays && x.restricted))).sort((x, y) => (y.age ?? 0) - (x.age ?? 0));
      }
      case 'expiry': {
        const band = this.p('band');
        return a.filter(x => x.rsl !== null && x.rsl <= t.expiryDays && (band === 'All' || x.band === band)).sort((x, y) => (x.rsl ?? 0) - (y.rsl ?? 0));
      }
      case 'cons': {
        const dept = this.p('dept'), cs = this.p('cs');
        const fn: Record<string, (x: CalcItem) => boolean> = { All: () => true, Idle: x => x.consStatus === 'Long Lying' || x.consStatus === 'Non-Moving',
          LL365: x => x.age !== null && x.age > t.longLyingDays, A90: x => (x.age ?? 0) > 90, A180: x => (x.age ?? 0) > 180 };
        return a.filter(x => x.matType === 'Consumable' && (dept === 'All' || x.dept === dept) && (fn[cs] ? fn[cs](x) : x.consStatus === cs)).sort((x, y) => (y.age ?? -1) - (x.age ?? -1));
      }
    }
  });

  cols = computed(() => ({
    goods: ['plant', 'name', 'code', 'batch', 'matType', 'qty', 'value', 'statusTags', 'expiryDate', 'rsl', 'age', 'prio', 'action'],
    status: ['bu', 'plant', 'matType', 'code', 'name', 'batch', 'uom', 'unrestrictedQty', 'qualityQty', 'blockedQty', 'totalQty', 'uVal', 'qVal', 'bVal', 'value', 'age', 'blockReason'],
    aging: ['name', 'code', 'matType', 'plant', 'batch', 'qty', 'value', 'statusTags', 'lying', 'age', 'bucket', 'prio', 'action'],
    expiry: ['name', 'code', 'matType', 'plant', 'batch', 'qty', 'value', 'mfgDate', 'expiryDate', 'rsl', 'statusTags', 'action'],
    cons: ['name', 'code', 'dept', 'subCat', 'plant', 'qty', 'unitCost', 'value', 'lying', 'age', 'lastIssueDate', 'dsi', 'consStatus', 'action']
  } as Record<View, string[]>)[this.view()]);

  // ---------- cards
  scopeRows = computed(() => this.view() === 'cons' ? this.filteredAll().filter(x => x.matType === 'Consumable') : this.view() === 'goods' ? this.filteredAll().filter(x => x.matType !== 'Consumable') : this.filteredAll());
  catRows = computed(() => MAT_TYPES.filter(c => c !== 'Consumable').map(c => {
    const r = this.filteredAll().filter(x => x.matType === c); const t = this.t();
    return { c, mats: new Set(r.map(x => x.code)).size, n: r.length, u: sum(r, x => x.uVal), q: sum(r, x => x.qVal), b: sum(r, x => x.bVal), v: sum(r, x => x.value),
      aged: sum(r.filter(x => (x.age ?? 0) > t.agingDays), x => x.value), exp: sum(r.filter(x => x.rsl !== null && x.rsl <= t.expiryDays), x => x.value) };
  }));
  catTotals = computed(() => {
    const rows = this.catRows();
    return {
      mats: sum(rows, r => r.mats),
      n: sum(rows, r => r.n),
      u: sum(rows, r => r.u),
      q: sum(rows, r => r.q),
      b: sum(rows, r => r.b),
      v: sum(rows, r => r.v),
      aged: sum(rows, r => r.aged),
      exp: sum(rows, r => r.exp)
    };
  });
  statusCards = computed(() => {
    const r = this.statusScopeRows(), tot = sum(r, x => x.value);
    return [['All', tot, r.length, 't-navy', ''], ['Unrestricted', sum(r, x => x.uVal), r.filter(x => x.unrestrictedQty > 0).length, 't-green', 'green'],
      ['Quality', sum(r, x => x.qVal), r.filter(x => x.qualityQty > 0).length, 't-amber', 'amber'], ['Blocked', sum(r, x => x.bVal), r.filter(x => x.blockedQty > 0).length, 't-red', 'red']] as [string, number, number, string, string][];
  });
  bucketCards = computed(() => BUCKETS.map((b, i) => { const r = this.filteredAll().filter(x => x.bucket === b); return { b, i, v: sum(r, x => x.value), n: r.length }; }));
  bandCards = computed(() => { const t = this.t(); return ['Expired', '≤30', '31–90', '91–' + t.expiryDays].map((b, i) => { const r = this.filteredAll().filter(x => x.band === b); return { b, i, v: sum(r, x => x.value), n: r.length }; }); });
  deptCards = computed(() => DEPTS.map(dp => { const r = this.filteredAll().filter(x => x.dept === dp); return { dp, v: sum(r, x => x.value), n: r.length, idle: r.filter(x => x.consStatus === 'Long Lying' || x.consStatus === 'Non-Moving').length }; }));
  totals = computed(() => ({ v: sum(this.rows(), x => x.value), n: this.rows().length }));
  noAction = computed(() => this.rows().filter(x => !this.openKeys().has(x.itemKey)).length);

  goBack() {
    if (this.view() === 'goods') {
      if (this.p('code', '')) {
        this.set({ code: null });
        return;
      }
      if (this.p('cat') !== 'All') {
        this.set({ cat: null, code: null });
        return;
      }
    }
    if (window.history.length > 1) {
      this.location.back();
    } else {
      this.router.navigate(['/dashboard']);
    }
  }

  set(q: Record<string, string | null>) { this.router.navigate([], { queryParams: q, queryParamsHandling: 'merge' }); }
  open(x: CalcItem) { this.dlg.open(RecordDialog, { data: { id: x.id }, width: '900px', maxWidth: '96vw' }); }
  assign(x: CalcItem, ev: Event) { ev.stopPropagation(); openActionForm(this.dlg, { item: x }); }
  actionOf(x: CalcItem) { return this.openKeys().get(x.itemKey); }
  export() { this.api.download('/inventory/export', this.scope.filter(), 'inventory.xlsx').subscribe(); }
  exportGoods() {
    const f = this.scope.filter();
    const drillCat = this.p('cat');
    const drillCode = this.p('code', '');
    const cat = drillCat !== 'All' ? drillCat : (f.cat && f.cat !== 'All' ? f.cat : 'Goods');
    const q = drillCode || f.q;
    this.api.download('/inventory/export', { ...f, cat, q }, 'goods_inventory.xlsx').subscribe();
  }
  exportStatus() {
    const f = this.scope.filter();
    const detailCat = this.p('cat');
    const st = this.p('st');
    const cat = detailCat !== 'All' ? detailCat : f.cat;
    const status = st !== 'All' ? st : f.status;
    this.api.download('/inventory/export', { ...f, cat, status }, 'stock_status.xlsx').subscribe();
  }
}
