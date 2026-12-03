import { Component, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatPaginator, MatPaginatorModule } from '@angular/material/paginator';
import { MatSort, MatSortModule } from '@angular/material/sort';
import { MatTableDataSource, MatTableModule } from '@angular/material/table';
import { ChartConfiguration } from 'chart.js';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ScopeService } from '../../core/scope.service';
import { BUCKET_COLORS, CalcItem, ConsumableAgingKpi, ConsumablesLyingKpi, DashboardKpiTotals, DashboardResponse, EMPTY_CONSUMABLE_KPI, EMPTY_DASHBOARD_TOTALS, Filter, MAT_TYPES, SHORT } from '../../core/models';
import { fmtV, invStatus, pct, realFlags } from '../../core/format';
import { ChartDirective } from '../../shared/chart';
import { FilterBarComponent } from '../../shared/filter-bar.component';
import { RecordDialog, openActionForm } from '../../shared/dialogs';
import { UI } from '../../shared/ui';

/** Multilevel dashboard: Organization → Business Unit → Unit, organized by the operating philosophy. */
@Component({
  standalone: true, imports: [FormsModule, MatTableModule, MatSortModule, MatPaginatorModule, ChartDirective, FilterBarComponent, ...UI],
  templateUrl: './dashboard.component.html',
  styles: ['.dgrid3 > .panel, .grid2 > .panel { min-width: 0; } .cmptbl th, .cmptbl td { white-space: nowrap; } .regtbl tr.regf th { background: var(--surface); padding: 4px 3px; } .regtbl tr.regf select, .regtbl tr.regf input { width: 100%; min-width: 56px; height: 26px; font-size: 11px; border: 1px solid var(--border); border-radius: 6px; padding: 0 4px; background: var(--surface); color: var(--text); box-sizing: border-box; }']
})
export class DashboardComponent {
  api = inject(ApiService); scope = inject(ScopeService); auth = inject(AuthService); private dlg = inject(MatDialog); private router = inject(Router);
  d = signal<DashboardResponse | null>(null);
  items = signal<CalcItem[]>([]);
  loading = signal(true);
  private dashboardRequest = 0;
  private inventoryRequest = 0;
  private lastDashboardKey = '';
  regTab = signal('all');
  regQ = signal('');
  short = SHORT;
  fmtV = fmtV; pct = pct; invStatus = invStatus; realFlags = realFlags;

  cols = ['plant', 'code', 'name', 'matType', 'qty', 'uom', 'value', 'age', 'rsl', 'status', 'movement', 'fefo', 'prio'];
  filterCols = ['f_plant','f_code','f_name','f_matType','f_qty','f_uom','f_value','f_age','f_rsl','f_status','f_movement','f_fefo','f_prio'];

  // --- Register column-level filter signals ---
  regPlant = signal('All'); regCode = signal(''); regDesc = signal(''); regCat = signal('All');
  regMinQty = signal(''); regUom = signal('All'); regValueBand = signal('All'); regAgeBand = signal('All');
  regRslBand = signal('All'); regStatus2 = signal('All'); regMovement2 = signal('All'); regFefo2 = signal('All'); regPrio2 = signal('All');
  regPlants = computed(() => ['All', ...new Set(this.items().map((x: any) => x.plant).filter(Boolean))].sort() as string[]);
  regCats2 = computed(() => ['All', ...new Set(this.items().map((x: any) => x.matType).filter(Boolean))].sort() as string[]);
  regUoms2 = computed(() => ['All', ...new Set(this.items().map((x: any) => x.uom).filter(Boolean))].sort() as string[]);
  ds = new MatTableDataSource<CalcItem>([]);
  @ViewChild(MatSort) set sort(s: MatSort) { if (s) this.ds.sort = s; }
  @ViewChild(MatPaginator) set pager(p: MatPaginator) { if (p) this.ds.paginator = p; }

  constructor() {
    this.ds.sortingDataAccessor = (x: any, k) => k === 'status' ? invStatus(x)[0] : k === 'fefo' ? this.fefo(x) : k === 'prio' ? x.score : x[k] ?? -1;
    effect(() => {
      const f = this.scope.filter();
      const dataVersion = this.scope.version();
      const userKey = this.auth.me()?.username || 'anon';
      const filterKey = userKey + '|' + dataVersion + '|' + JSON.stringify(f);

      // Guard: only fire when the effective key actually changes. This prevents accidental
      // loop/re-entry from unrelated signal writes causing duplicate identical requests.
      if (filterKey === this.lastDashboardKey) return;
      this.lastDashboardKey = filterKey;

      const dashboardRequest = ++this.dashboardRequest;

      // Paint the last snapshot for this exact user/filter immediately. The network refresh is
      // silent so the KPI cards never flip back to "Loading..." on a normal page reload.
      let hadSnapshot = false;
      try {
        const cached = JSON.parse(sessionStorage.getItem('unichem_dashboard_snapshot') || 'null');
        if (cached?.key === filterKey && cached.data) {
          this.d.set(cached.data);
          this.loading.set(false);
          hadSnapshot = true;
          this.applyReg();
        }
      } catch { /* ignore malformed cache */ }

      if (!hadSnapshot) this.loading.set(true);
      this.api.dashboard(f).subscribe({
        next: r => {
          if (dashboardRequest !== this.dashboardRequest) return;
          this.d.set(r);
          this.loading.set(false);
          try { sessionStorage.setItem('unichem_dashboard_snapshot', JSON.stringify({ key: filterKey, data: r })); } catch { /* quota */ }
          this.loadInventory(f);
          this.applyReg();
        },
        error: () => {
          if (dashboardRequest === this.dashboardRequest && !hadSnapshot) this.loading.set(false);
          this.loadInventory(f);
        }
      });
    }, { allowSignalWrites: true });
  }

  /** Register rows are secondary; load them only after the dashboard payload has rendered. */
  private loadInventory(f: Partial<Filter>) {
    const inventoryRequest = ++this.inventoryRequest;
    this.api.inventory(f).subscribe(r => {
      if (inventoryRequest !== this.inventoryRequest) return;
      this.items.set(r);
      this.applyReg();
    });
  }

  t() { return this.d()?.thresholds ?? this.scope.thresholds(); }
  tot(): DashboardKpiTotals { return this.d()?.totals ?? EMPTY_DASHBOARD_TOTALS; }

  /** Same record-count text as the inventory filter bar, derived from dashboard totals. */
  recordCountText = computed<string>(() => {
    const shown = Number(this.tot().batchCount ?? this.items().length ?? 0);
    const total = Number(this.tot().totalBatchCount ?? shown);
    const hidden = Number((this.d() as any)?.hiddenRecords ?? 0);
    const inactivePlants = (this.scope.masters()?.plants ?? []).filter(p => p.active === false);
    const suffix = hidden > 0 ? ` · ${hidden} hidden (inactive plant${inactivePlants.length > 1 ? 's' : ''})` : '';
    return `${shown} of ${total} records${suffix}`;
  });

  /** Separate consumable-only card models — never reuse Exceptions or Open Actions values. */
  consumableAgingKpi = computed<ConsumableAgingKpi>(() => this.tot().consumableAging ?? EMPTY_CONSUMABLE_KPI);
  consumablesLyingKpi = computed<ConsumablesLyingKpi>(() => this.tot().consumablesLying ?? EMPTY_CONSUMABLE_KPI);
  hasConsumableData() { return Number(this.tot().consN ?? this.tot().consumableBatchCount ?? 0) > 0; }
  hasConsumableMetrics() { const t = this.tot(); return t.consumableAging != null && t.consumablesLying != null; }
  /** Backend sends value in ₹ Crore; keep two decimals and Indian grouping here. */
  cr(v: number | null | undefined) { return '₹' + Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Cr'; }

  unrestrictedBatchesCount = computed(() => this.tot().uN ?? this.items().filter(x => x.unrestrictedQty > 0).length);
  qualityBatchesCount = computed(() => this.tot().qN ?? this.items().filter(x => x.qualityQty > 0).length);
  blockedBatchesCount = computed(() => this.tot().bN ?? this.items().filter(x => x.blockedQty > 0).length);
  fefo(x: CalcItem): string { return this.d()?.fefoStatus?.[x.id] ?? 'NA'; }
  pctT(v: number) { const t = this.tot().v; return t ? (v / t * 100).toFixed(1) + '%' : '0%'; }
  w(v: number, base: number) { return base ? v / base * 100 : 0; }
  maxOf(list: any[], k = 'v') { return Math.max(1, ...list.map(r => (r[k] ?? (r.u + r.q + r.b)) || 0)); }

  /**
   * Unit-level "Category-wise position" rows.
   * The backend now returns fully aggregated `categoryPosition.rows` from the same filtered
   * inventory and action data as the location-wise position. A client-side fallback remains
   * only for older saved dashboard snapshots that predate that API field.
   */
  categoryRows = computed(() => {
    const d = this.d();
    const backendRows = d?.categoryPosition?.rows;
    if (Array.isArray(backendRows)) {
      return backendRows.map((r: any) => ({
        key: String(r.category ?? r.key ?? ''),
        label: String(r.label ?? r.category ?? r.key ?? ''),
        n: Number(r.batches ?? r.batchCount ?? r.n ?? 0),
        v: Number(r.totalValue ?? r.v ?? 0),
        share: Number(r.share ?? 0),
        u: Number(r.unrestricted ?? r.unrestrictedValue ?? r.u ?? 0),
        q: Number(r.quality ?? r.qualityValue ?? r.q ?? 0),
        b: Number(r.blocked ?? r.blockedValue ?? r.b ?? 0),
        aged: Number(r.agedOver180 ?? r.aged ?? 0),
        exp: Number(r.expiryWithin180 ?? r.exp ?? 0),
        expd: Number(r.expired ?? r.expd ?? 0),
        cons: Number(r.consumables ?? r.cons ?? 0),
        exc: Number(r.exceptions ?? r.exc ?? 0),
        open: Number(r.open ?? 0),
        overdue: Number(r.overdue ?? 0)
      })).filter((r: any) => r.n > 0 || r.v > 0);
    }

    const t = this.t();
    const summary = (d?.byCategory ?? []) as any[];
    const totalValue = Number(this.tot().v ?? 0);
    const items = this.items();
    const byCat = new Map<string, CalcItem[]>();
    for (const x of items) {
      const c = x.matType || 'Unassigned';
      const list = byCat.get(c) ?? [];
      list.push(x);
      byCat.set(c, list);
    }
    const sumValue = (rows: CalcItem[]) => rows.reduce((a, x) => a + (x.value || 0), 0);

    return summary
      .map(r => {
        const category = String(r.category ?? r.c ?? '');
        const rows = byCat.get(category) ?? [];
        const v = Number(r.totalValue ?? r.v ?? 0);
        const agedRows = rows.filter(x => x.age !== null && x.age > t.agingDays);
        const expRows = rows.filter(x => x.rsl !== null && x.rsl >= 0 && x.rsl <= t.expiryDays);
        const expdRows = rows.filter(x => x.rsl !== null && x.rsl < 0);
        const consRows = rows.filter(x => x.matType === 'Consumable');
        const exc = rows.filter(x => realFlags(x.flags ?? []).length > 0).length;
        return {
          key: category,
          label: category,
          n: Number(r.batchCount ?? r.n ?? 0),
          v,
          share: totalValue > 0 ? (v * 100) / totalValue : 0,
          u: Number(r.unrestrictedValue ?? r.u ?? 0),
          q: Number(r.qualityValue ?? r.q ?? 0),
          b: Number(r.blockedValue ?? r.b ?? 0),
          aged: Number(r.agedOver180 ?? sumValue(agedRows)),
          exp: Number(r.expiryWithin180 ?? sumValue(expRows)),
          expd: Number(r.expired ?? sumValue(expdRows)),
          cons: Number(r.consumables ?? sumValue(consRows)),
          exc: Number(r.exceptions ?? exc),
          open: Number(r.open ?? 0),
          overdue: Number(r.overdue ?? 0)
        };
      })
      .filter(r => r.n > 0 || r.v > 0);
  });

  selectedLocChild = computed(() => {
    const loc = this.scope.filter().loc;
    if (!loc || loc === 'All') return null;
    const children = this.d()?.children;
    if (!Array.isArray(children)) return null;
    return children.find((c: any) => c.kind === 'loc' && c.key === loc) || null;
  });

  clearLocFilter() {
    this.scope.set({ loc: 'All' });
  }

  locExpandedDetails(locKey: string) {
    const locItems = this.items().filter(x => (x.storageLoc || 'Unassigned') === locKey);
    const totalVal = locItems.reduce((acc, x) => acc + (x.value || 0), 0) || 1;
    const cats = MAT_TYPES.map(cat => {
      const match = locItems.filter(x => x.matType === cat);
      const v = match.reduce((acc, x) => acc + (x.value || 0), 0);
      return {
        cat,
        short: this.short[cat] || cat,
        v,
        n: match.length,
        pct: (v / totalVal * 100).toFixed(1)
      };
    }).filter(c => c.n > 0);

    const agedCount = locItems.filter(x => x.age !== null && x.age > this.t().agingDays).length;
    const expCount = locItems.filter(x => x.rsl !== null && x.rsl <= this.t().expiryDays).length;
    const blockedCount = locItems.filter(x => x.blockedQty > 0 || x.qualityQty > 0).length;
    const materialsCount = new Set(locItems.map(x => x.code)).size;

    return {
      cats,
      totalVal,
      batchesCount: locItems.length,
      materialsCount,
      agedCount,
      expCount,
      blockedCount
    };
  }

  // ---- drill-down
  kid(k: any) {
    if (k.kind === 'bu') {
      this.scope.goScope(k.key);
    } else if (k.kind === 'unit') {
      this.scope.goScope(this.scope.filter().bu, k.key);
    } else if (k.kind === 'loc') {
      const currentLoc = this.scope.filter().loc || 'All';
      // Toggle selection: if already selected, reset to 'All'; otherwise set to clicked storage location
      const newLoc = currentLoc === k.key ? 'All' : k.key;
      this.scope.set({ loc: newLoc });
    }
  }
  /** Unit-level category rows filter by category instead of storage location. */
  selectCategory(cat: string) {
    const current = this.scope.filter().cat;
    this.scope.set({ cat: current === cat ? 'All' : cat, loc: 'All' });
  }
  up(i: number) { if (i === 0) this.scope.goScope('All'); else this.scope.goScope(this.scope.filter().bu); }
  go(link: string, q: Record<string, string> = {}) { this.router.navigate([link], { queryParams: q }); }
  alert(a: any) {
    const map: Record<string, [string, any]> = {
      expiry: ['/inventory/expiry', {}], blocked: ['/inventory/status', { st: 'Blocked' }], hvaged: ['/inventory/aging', { lens: 'HV' }], braged: ['/inventory/aging', { lens: 'BR' }],
      aged: ['/inventory/aging', { bucket: '>180' }], idle: ['/inventory/cons', { cs: 'Idle' }]
    };
    if (a.key === 'fefo') { this.regTab.set('fefo'); this.applyReg(); document.getElementById('regPanel')?.scrollIntoView({ behavior: 'smooth' }); return; }
    const m = map[a.key]; if (m) this.go(m[0], m[1]);
  }
  open(x: CalcItem) { this.dlg.open(RecordDialog, { data: { id: x.id }, width: '900px', maxWidth: '96vw' }); }
  assign(x: CalcItem, ev: Event) { ev.stopPropagation(); openActionForm(this.dlg, { item: x }); }
  editAction(a: any) { if (a?.canUpdate) openActionForm(this.dlg, { action: a }); }
  fnMaxLoad = computed(() => Math.max(1, ...(this.d()?.byFunction ?? []).map((r: any) => (r.open || 0) + (r.closed || 0))));
  escClass(a: any): string {
    if (a?.overdue) return 'bad';
    const s = String(a?.escalation || '').toLowerCase();
    if (s.includes('overdue') || s.includes('escalat') || s.includes('plant head') || s.includes('function head')) return 'bad';
    if (s.includes('soon') || s.includes('due')) return 'warn';
    return 'ok';
  }

  // ---- register
  applyReg() {
    const t = this.t(), q = this.regQ().trim().toLowerCase(), tab = this.regTab();
    const f: Record<string, (x: CalcItem) => boolean> = {
      all: () => true, aged: x => (x.age !== null && x.age > t.agingDays) || x.movement !== 'Normal', blocked: x => x.blockedQty > 0 || x.qualityQty > 0,
      expiry: x => x.rsl !== null && x.rsl <= t.expiryDays, hv: x => x.value >= t.highValue, fefo: x => this.fefo(x) === 'FAIL'
    };
    const curF = this.scope.filter();
    const rp = this.regPlant(), rc = this.regCode().toLowerCase().trim(),
      rd = this.regDesc().toLowerCase().trim(), rcat = this.regCat(),
      rqty = Number(this.regMinQty()) || 0, ruom = this.regUom(),
      rvb = this.regValueBand(), rab = this.regAgeBand(), rrb = this.regRslBand(),
      rst = this.regStatus2(), rmv = this.regMovement2(), rff = this.regFefo2(), rpr = this.regPrio2();
    const hv = t.highValue ?? 500000;
    this.ds.data = this.items().filter(x => {
      if (!(f[tab] ?? f['all'])(x)) return false;
      if (curF.loc && curF.loc !== 'All' && x.storageLoc !== curF.loc) return false;
      if (curF.minValue != null && x.value < curF.minValue) return false;
      if (curF.from && (!x.receiptDate || x.receiptDate < curF.from)) return false;
      if (curF.to && (!x.receiptDate || x.receiptDate > curF.to)) return false;
      if (q && ![x.plant, x.code, x.batch, x.name, x.storageLoc, x.matType].join(' ').toLowerCase().includes(q)) return false;
      if (rp !== 'All' && x.plant !== rp) return false;
      if (rc && !((x.code ?? "") + " " + (x.batch ?? "")).toLowerCase().includes(rc)) return false;
      if (rd && !(x.name ?? '').toLowerCase().includes(rd)) return false;
      if (rcat !== 'All' && x.matType !== rcat) return false;
      if (rqty > 0 && (x.qty ?? 0) < rqty) return false;
      if (ruom !== 'All' && x.uom !== ruom) return false;
      if (rvb === 'HV' && x.value < hv) return false;
      if (rvb === 'L1' && x.value < 100000) return false;
      if (rab === '>90' && (x.age == null || x.age <= 90)) return false;
      if (rab === '>180' && (x.age == null || x.age <= 180)) return false;
      if (rab === '>365' && (x.age == null || x.age <= 365)) return false;
      if (rrb === 'Expired' && (x.rsl == null || x.rsl >= 0)) return false;
      if (rrb === '<=30' && (x.rsl == null || x.rsl > 30)) return false;
      if (rrb === '<=90' && (x.rsl == null || x.rsl > 90)) return false;
      const xst = invStatus(x)[0];
      if (rst !== 'All' && xst !== rst) return false;
      if (rmv !== 'All' && x.movement !== rmv) return false;
      const ff = this.fefo(x);
      if (rff === 'OK' && ff !== 'OK') return false;
      if (rff === 'FAIL' && ff !== 'FAIL') return false;
      if (rff === 'NA' && ff !== 'NA') return false;
      if (rpr !== 'All' && (x as any).prio !== rpr) return false;
      return true;
    }).sort((a, b) => b.value - a.value);
  }
  clearRegColFilters() {
    this.regPlant.set('All'); this.regCode.set(''); this.regDesc.set('');
    this.regCat.set('All'); this.regMinQty.set(''); this.regUom.set('All');
    this.regValueBand.set('All'); this.regAgeBand.set('All'); this.regRslBand.set('All');
    this.regStatus2.set('All'); this.regMovement2.set('All'); this.regFefo2.set('All');
    this.regPrio2.set('All'); this.applyReg();
  }
  setTab(t: string) { this.regTab.set(t); this.applyReg(); }
  goReg(t: string) { this.regTab.set(t); this.applyReg(); document.getElementById('regPanel')?.scrollIntoView({ behavior: 'smooth' }); }
  exportReg() { this.api.download('/inventory/export', this.scope.filter(), 'inventory_register.xlsx').subscribe(); }

  // ---- charts
  ageChart = computed<ChartConfiguration | null>(() => {
    const d = this.d(); if (!d) return null;
    const vals: number[] = d.aging.map((a: any) => a.v); const div = Math.max(...vals, 1) >= 1e7 ? 1e7 : 1e5;
    return { type: 'bar', data: { labels: d.aging.map((a: any) => [a.bucket, 'days']), datasets: [{ data: vals.map(v => +(v / div).toFixed(1)), backgroundColor: BUCKET_COLORS, borderRadius: 5, maxBarThickness: 54 }] },
      options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `₹${c.raw} ${div === 1e7 ? 'Cr' : 'L'}` } } },
        scales: { y: { beginAtZero: true, title: { display: true, text: div === 1e7 ? '₹ Crore' : '₹ Lakh' } }, x: { grid: { display: false } } },
        onClick: (_e, els) => { if (els.length) this.go('/inventory/aging', { bucket: d.aging[els[0].index].bucket }); } } };
  });
  fefoChart = computed<ChartConfiguration | null>(() => {
    const f = this.d()?.fefo; if (!f) return null;
    return { type: 'doughnut', data: { labels: ['Compliant', 'Exceptions', 'Not applicable'], datasets: [{ data: [f.ok, f.fail, f.na], backgroundColor: ['#22a35a', '#f59e0b', '#d5dae2'], borderWidth: 0 }] },
      options: { cutout: '74%', maintainAspectRatio: false, plugins: { legend: { display: false } } } } as ChartConfiguration;
  });

  sevClass(s: string) { return ({ Critical: 'bad', High: 'warn', Medium: 'amber2', Monitor: 'info' } as Record<string, string>)[s] || 'info'; }
  alertIcon(k: string) { return ({ expiry: 'warning', blocked: 'block', hvaged: 'sell', braged: 'shield', aged: 'schedule', idle: 'hourglass_empty', fefo: 'swap_vert' } as Record<string, string>)[k] || 'info'; }
  deptColor(d: string) { return ({ Production: '#3b5bdb', Engineering: '#0ea5a4', QC: '#7c3aed', EHS: '#16a34a', Other: '#94a3b8' } as Record<string, string>)[d]; }
  bandColor(i: number) { return ['#7f1d1d', '#dc2626', '#f97316', '#f59e0b'][i]; }
}
