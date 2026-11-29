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

const DEPT_SCOPE: Record<string, string> = {
  Production: 'Consumables used for production operations',
  Engineering: 'Mechanical, electrical, instrumentation, utility & maintenance consumables',
  QC: 'Consumables used for QC / laboratory activities',
  EHS: 'Consumables used for Environment, Health & Safety activities',
  Other: 'Consumables not falling under the above four departments'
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

  /** Aging page defaults: Category = Goods (All goods excl. consumables), Bucket = >180 days. */
  agingCat = computed(() => this.qp().get('cat') || 'Goods');
  agingLens = computed(() => this.qp().get('lens') || 'All');
  agingBucket = computed(() => this.qp().get('bucket') || '>180');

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

  // ---------- Inventory Aging computed datasets (all sharing the same age & lens rules)
  private matchesLens(x: CalcItem, lens: string): boolean {
    const t = this.t();
    if (lens === 'HV') return x.age !== null && x.age > t.agingDays && x.value >= t.highValue;
    if (lens === 'BR') return x.age !== null && x.age > t.agingDays && x.restricted;
    return true;
  }

  agingBaseAll = computed<CalcItem[]>(() => this.filteredAll().filter(x => x.age !== null));
  agingCatScope = computed<CalcItem[]>(() => {
    const cat = this.agingCat();
    return this.agingBaseAll().filter(x => cat === 'All' || (cat === 'Goods' ? x.matType !== 'Consumable' : x.matType === cat));
  });
  agingHvCount = computed(() => this.agingCatScope().filter(x => this.matchesLens(x, 'HV')).length);
  agingBrCount = computed(() => this.agingCatScope().filter(x => this.matchesLens(x, 'BR')).length);
  agingLensScope = computed<CalcItem[]>(() => {
    const lens = this.agingLens();
    return this.agingCatScope().filter(x => this.matchesLens(x, lens));
  });
  agingTotalVal = computed(() => sum(this.agingLensScope(), x => x.value));

  bucketCards = computed(() => {
    const scope = this.agingLensScope();
    const totalVal = sum(scope, x => x.value);
    return BUCKETS.map((b, i) => {
      const r = scope.filter(x => x.bucket === b);
      const v = sum(r, x => x.value);
      return { b, i, v, n: r.length, share: Math.round(pct(v, totalVal)) };
    });
  });

  agingChart = computed<ChartConfiguration>(() => {
    const cards = this.bucketCards();
    return {
      type: 'bar',
      data: {
        labels: cards.map(c => c.b + 'd'),
        datasets: [{
          data: cards.map(c => +(c.v / 1e5).toFixed(1)),
          backgroundColor: 'rgba(148, 163, 184, 0.28)',
          borderColor: 'rgba(148, 163, 184, 0.45)',
          borderWidth: 1,
          borderRadius: 4,
          maxBarThickness: 96
        }]
      },
      options: {
        maintainAspectRatio: false,
        layout: { padding: { top: 18 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: c => `₹${Number(c.raw).toLocaleString('en-IN')} L`
            }
          }
        },
        scales: {
          y: { beginAtZero: true, title: { display: true, text: '₹ Lakh' } },
          x: { grid: { display: false } }
        },
        onClick: (_e, els) => {
          if (els.length) {
            const b = BUCKETS[els[0].index];
            this.set({ bucket: b });
          }
        }
      }
    };
  });

  agingCatTableRows = computed(() => {
    const t = this.t();
    const lens = this.agingLens();
    const base = this.agingBaseAll().filter(x => x.age !== null && x.age > t.agingDays && this.matchesLens(x, lens));
    return MAT_TYPES.map(c => {
      const r = base.filter(x => x.matType === c);
      return {
        c,
        n: r.length,
        v: sum(r, x => x.value),
        restrictedVal: sum(r.filter(x => x.restricted), x => x.qVal + x.bVal),
        hvCount: r.filter(x => x.value >= t.highValue).length
      };
    });
  });

  /** Suggested responsible function matching backend ActionService.defaultFn rules. */
  defaultFn(x: CalcItem): string {
    if (!x) return 'Stores';
    if (x.matType === 'Consumable') {
      return ({ Production: 'Production', Engineering: 'Engineering', QC: 'QC', EHS: 'EHS' } as Record<string, string>)[x.dept || ''] || 'Stores';
    }
    const fl = x.flags || [];
    if (fl.includes('EXP') || fl.includes('EXPD') || fl.includes('QH')) return 'QC';
    if (x.matType === 'Intermediate' || x.matType === 'Semi-Finished Goods' || x.matType === 'Recovered Solvent') return 'Production';
    if (x.matType === 'Finished Goods') return 'Planning';
    return 'Stores';
  }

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
        const b = this.agingBucket();
        return this.agingLensScope()
          .filter(x => b === 'All' || x.bucket === b || (b === '>180' && (x.age ?? 0) > t.agingDays))
          .sort((x, y) => ((y.age ?? 0) - (x.age ?? 0)) || ((y.value ?? 0) - (x.value ?? 0)));
      }
      case 'expiry': {
        const band = this.p('band'), st = this.p('st');
        return this.expiryScope()
          .filter(x => (band === 'All' || x.band === band) && (st === 'All' || (x.statuses || []).includes(st)))
          .sort((x, y) => (x.rsl ?? 0) - (y.rsl ?? 0));
      }
      case 'cons': {
        return this.consFilteredRows();
      }
    }
  });

  cols = computed(() => ({
    goods: ['plant', 'name', 'code', 'batch', 'matType', 'qty', 'value', 'statusTags', 'expiryDate', 'rsl', 'age', 'prio', 'action'],
    status: ['bu', 'plant', 'matType', 'code', 'name', 'batch', 'uom', 'unrestrictedQty', 'qualityQty', 'blockedQty', 'totalQty', 'uVal', 'qVal', 'bVal', 'value', 'age', 'blockReason'],
    aging: ['name', 'code', 'matType', 'plant', 'batch', 'qty', 'value', 'statusTags', 'lying', 'age', 'bucket', 'prio', 'respFn', 'reqAction'],
    expiry: ['name', 'code', 'matType', 'plant', 'batch', 'qty', 'value', 'mfgDate', 'expiryDate', 'rsl', 'statusTags', 'actionPlan', 'responsible', 'targetDate', 'exAct'],
    cons: ['name', 'code', 'dept', 'subCat', 'plant', 'uom', 'currentStock', 'unitCost', 'consValue', 'abcClass', 'receiptDate', 'lying', 'age', 'lastIssueDate', 'dsi', 'consStatus', 'consAction']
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
  expiryBaseAll = computed<CalcItem[]>(() => {
    const e = this.t().expiryDays;
    return this.filteredAll().filter(x => x.rsl !== null && x.rsl <= e);
  });
  expiryScope = computed<CalcItem[]>(() => {
    const cat = this.p('cat');
    return this.expiryBaseAll().filter(x => cat === 'All' || x.matType === cat);
  });
  expiryTotal = computed(() => ({ v: sum(this.expiryScope(), x => x.value), n: this.expiryScope().length }));
  expiryNoAction = computed(() => {
    const list = this.expiryScope().filter(x => !this.openKeys().has(x.itemKey));
    return { n: list.length, v: sum(list, x => x.value) };
  });
  bandCards = computed(() => {
    const t = this.t(), scope = this.expiryScope();
    return ['Expired', '≤30', '31–90', '91–' + t.expiryDays].map((b, i) => {
      const r = scope.filter(x => x.band === b);
      return { b, i, v: sum(r, x => x.value), n: r.length };
    });
  });
  deptScope = DEPT_SCOPE;
  consAll = computed<CalcItem[]>(() => this.filteredAll().filter(x => x.matType === 'Consumable'));
  consAllTotal = computed(() => ({ v: sum(this.consAll(), x => x.value), n: this.consAll().length }));
  deptList = computed<string[]>(() => {
    const m = this.scope.masters()?.departments;
    return m && m.length ? m : [...DEPTS];
  });
  deptSummary = computed(() => {
    const all = this.consAll(), t = this.t();
    return this.deptList().map(dp => {
      const r = all.filter(x => x.dept === dp);
      const a90 = r.filter(x => (x.age ?? 0) > 90);
      const a180 = r.filter(x => (x.age ?? 0) > 180);
      const ll = r.filter(x => (x.age ?? 0) > t.longLyingDays);
      const nm = r.filter(x => x.consStatus === 'Non-Moving');
      return {
        dp,
        scope: DEPT_SCOPE[dp] || '',
        n: r.length,
        q: sum(r, x => x.qty),
        v: sum(r, x => x.value),
        idle: ll.length + nm.length,
        a90N: a90.length, a90V: sum(a90, x => x.value),
        a180N: a180.length, a180V: sum(a180, x => x.value),
        llN: ll.length, llV: sum(ll, x => x.value),
        nmN: nm.length
      };
    });
  });

  consBase = computed<CalcItem[]>(() => {
    const all = this.consAll(), dept = this.p('dept'), cs = this.p('cs'), t = this.t();
    const csFn: Record<string, (x: CalcItem) => boolean> = {
      All: () => true,
      Normal: x => x.consStatus === 'Normal',
      Aging: x => x.consStatus === 'Aging',
      'Long Lying': x => x.consStatus === 'Long Lying',
      'Non-Moving': x => x.consStatus === 'Non-Moving',
      Idle: x => x.consStatus === 'Long Lying' || x.consStatus === 'Non-Moving',
      LL365: x => x.age !== null && x.age > t.longLyingDays,
      A90: x => (x.age ?? 0) > 90,
      A180: x => (x.age ?? 0) > 180
    };
    return all.filter(x => (dept === 'All' || x.dept === dept) && (csFn[cs] ? csFn[cs](x) : x.consStatus === cs));
  });

  consAbc = computed<Map<number, 'A' | 'B' | 'C'>>(() => {
    const base = this.consBase();
    const tot = sum(base, x => x.value);
    const map = new Map<number, 'A' | 'B' | 'C'>();
    let run = 0;
    [...base].sort((a, b) => b.value - a.value).forEach(x => {
      const before = run;
      run += x.value;
      map.set(x.id, !tot ? 'C' : before / tot < 0.70 ? 'A' : before / tot < 0.90 ? 'B' : 'C');
    });
    return map;
  });

  private matchesVb(x: CalcItem, vb: string): boolean {
    const hv = this.t().highValue;
    if (vb === 'HV') return x.value >= hv;
    if (vb === 'L1') return x.value >= 100_000;
    if (vb === 'K25') return x.value >= 25_000 && x.value < 100_000;
    if (vb === 'LOW') return x.value < 25_000;
    return true;
  }

  consVbCounts = computed(() => {
    const base = this.consBase();
    return {
      All: base.length,
      HV: base.filter(x => this.matchesVb(x, 'HV')).length,
      L1: base.filter(x => this.matchesVb(x, 'L1')).length,
      K25: base.filter(x => this.matchesVb(x, 'K25')).length,
      LOW: base.filter(x => this.matchesVb(x, 'LOW')).length
    };
  });

  consAbcCounts = computed(() => {
    const base = this.consBase(), abc = this.consAbc();
    return {
      A: base.filter(x => abc.get(x.id) === 'A').length,
      B: base.filter(x => abc.get(x.id) === 'B').length,
      C: base.filter(x => abc.get(x.id) === 'C').length
    };
  });

  consFilteredPreTop = computed<CalcItem[]>(() => {
    const base = this.consBase(), abc = this.consAbc();
    const vb = this.p('vb'), minv = Number(this.p('minv', '')) || 0, minVal = minv * 1000;
    const abcF = this.p('abc'), sortKey = this.p('sort', 'age');
    const list = base.filter(x =>
      this.matchesVb(x, vb)
      && (!minVal || x.value >= minVal)
      && (abcF === 'All' || abc.get(x.id) === abcF)
    );
    const sorters: Record<string, (a: CalcItem, b: CalcItem) => number> = {
      age: (a, b) => (b.age ?? -1) - (a.age ?? -1),
      value: (a, b) => b.value - a.value,
      unit: (a, b) => b.unitCost - a.unitCost,
      idle: (a, b) => (b.idle ?? -1) - (a.idle ?? -1)
    };
    return [...list].sort(sorters[sortKey] || sorters['age']);
  });

  consFilteredRows = computed<CalcItem[]>(() => {
    const pre = this.consFilteredPreTop();
    const top = this.p('top');
    return top !== 'All' && Number(top) > 0 ? pre.slice(0, Number(top)) : pre;
  });

  consKpis = computed(() => {
    const base = this.consBase(), rows = this.consFilteredRows(), preTop = this.consFilteredPreTop().length;
    const abc = this.consAbc(), hv = this.t().highValue;
    const baseV = sum(base, x => x.value), rowsV = sum(rows, x => x.value);
    const hvItems = base.filter(x => x.value >= hv);
    const hvV = sum(hvItems, x => x.value);
    const aItems = base.filter(x => abc.get(x.id) === 'A');
    const aV = sum(aItems, x => x.value);
    const idleA = base.filter(x => abc.get(x.id) === 'A' && (x.consStatus === 'Non-Moving' || x.consStatus === 'Long Lying'));
    const idleAV = sum(idleA, x => x.value);
    return {
      shown: rows.length, preTop, shownVal: rowsV, shownPct: baseV ? Math.round(rowsV / baseV * 100) : 0,
      hvN: hvItems.length, hvV, hvPct: baseV ? Math.round(hvV / baseV * 100) : 0,
      aN: aItems.length, baseN: base.length, aPct: baseV ? Math.round(aV / baseV * 100) : 0,
      idleAN: idleA.length, idleAV
    };
  });

  hasConsValueFilters = computed(() =>
    this.p('vb') !== 'All' || !!this.p('minv', '') || this.p('abc') !== 'All' || this.p('top') !== 'All'
  );

  clearConsValueFilters() {
    this.set({ vb: null, minv: null, abc: null, top: null });
  }

  deptCards = computed(() => DEPTS.map(dp => { const r = this.filteredAll().filter(x => x.dept === dp); return { dp, v: sum(r, x => x.value), n: r.length, idle: r.filter(x => x.consStatus === 'Long Lying' || x.consStatus === 'Non-Moving').length }; }));
  totals = computed(() => ({ v: sum(this.rows(), x => x.value), n: this.rows().length }));
  noAction = computed(() => this.rows().filter(x => !this.openKeys().has(x.itemKey)).length);

  goQueue() { this.router.navigate(['/actions/queue']); }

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
  editAction(a: Action, ev: Event) { ev.stopPropagation(); openActionForm(this.dlg, { action: a }); }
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
  exportAging() {
    const f = this.scope.filter();
    const agCat = this.agingCat();
    const cat = agCat !== 'All' ? agCat : f.cat;
    this.api.download('/inventory/export', { ...f, cat }, 'inventory_aging.xlsx').subscribe();
  }
  exportExpiry() {
    const f = this.scope.filter();
    const exCat = this.p('cat');
    const exSt = this.p('st');
    const cat = exCat !== 'All' ? exCat : f.cat;
    const status = exSt !== 'All' ? exSt : f.status;
    this.api.download('/inventory/export', { ...f, cat, status }, `expiry_le_${this.t().expiryDays}_days.xlsx`).subscribe();
  }
  exportCons() {
    const f = this.scope.filter();
    const cDept = this.p('dept');
    const dept = cDept !== 'All' ? cDept : f.dept;
    const minv = Number(this.p('minv', '')) || 0;
    const minValue = minv > 0 ? minv * 1000 : f.minValue;
    this.api.download('/inventory/export', { ...f, cat: 'Consumable', dept, minValue }, 'consumables.xlsx').subscribe();
  }
}
