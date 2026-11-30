import { Component, ViewChild, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatPaginator, MatPaginatorModule } from '@angular/material/paginator';
import { MatTableDataSource, MatTableModule } from '@angular/material/table';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { errMsg } from '../../core/auth.interceptor';
import { ScopeService } from '../../core/scope.service';
import { ToastService } from '../../core/toast.service';
import { Action, CalcItem, SHORT, STAGES } from '../../core/models';
import { stageClass } from '../../core/format';
import { CloseDialog, RecordDialog, openActionForm } from '../../shared/dialogs';
import { FilterBarComponent } from '../../shared/filter-bar.component';
import { UI } from '../../shared/ui';

type QueueEntry = { item: CalcItem; suggestedFunction: string; suggestedType: string; suggestedPlan: string };

/** Complete read-only detail modal for a closed/open action record. */
@Component({
  standalone: true, imports: [MatDialogModule, ...UI],
  template: `
  <div mat-dialog-content>
    <div class="mhead">
      <div>
        <div class="eyebrow">Action {{ a.id }} · <span class="tag {{ sc(a.stage) }}">{{ a.stage }}</span></div>
        <h3>{{ a.name || a.actionType || 'Action Record' }}</h3>
        <div class="hint">{{ a.code || '–' }}{{ a.batch ? ' · Batch ' + a.batch : '' }}{{ a.plant ? ' · ' + a.plant : '' }}{{ a.bu ? ' · ' + a.bu : '' }}</div>
      </div>
      <button class="x" mat-dialog-close>×</button>
    </div>
    <div class="kv">
      <div><span>Priority</span><b><prio-tag [p]="a.priority"/></b></div>
      <div><span>Value at raise</span><b>{{ a.valueAtRaise != null ? (a.valueAtRaise | inr) : '–' }}</b></div>
      <div><span>Original exception</span><b>{{ a.exception || '–' }}</b></div>
      <div><span>Action type</span><b>{{ a.actionType || '–' }}</b></div>
      <div><span>Responsible function</span><b>{{ a.functionName || '–' }}</b></div>
      <div><span>Responsible person</span><b>{{ a.person || '–' }}</b></div>
      <div><span>Created date</span><b>{{ a.createdDate | dt }}</b></div>
      <div><span>Target date</span><b>{{ a.targetDate | dt }}</b></div>
      <div><span>Completion / closed date</span><b>{{ a.closedDate ? (a.closedDate | dt) : '–' }}</b></div>
      <div><span>Closed by</span><b>{{ a.closedBy || '–' }}</b></div>
      <div><span>Escalation status</span><b>{{ a.escalation || 'On track' }}</b></div>
      <div><span>Stage</span><b><span class="tag {{ sc(a.stage) }}">{{ a.stage }}</span></b></div>
    </div>
    <h4>Action plan</h4>
    <div style="padding:8px 10px;background:var(--surface2);border-radius:8px;margin-bottom:10px">{{ a.plan || '–' }}</div>
    <h4>Closure remarks &amp; notes</h4>
    <div style="padding:8px 10px;background:var(--surface2);border-radius:8px;margin-bottom:10px">{{ a.closure || a.remarks || 'No closure remarks recorded.' }}</div>
    <div class="mfoot">
      <button class="btn secondary" mat-dialog-close>Close</button>
    </div>
  </div>`
})
export class ActionDetailDialog {
  a = inject<Action>(MAT_DIALOG_DATA);
  ref = inject(MatDialogRef<ActionDetailDialog>);
  sc = stageClass;
}

/** Action Centre: exceptions awaiting ownership, open action register, closed actions. */
@Component({
  standalone: true,
  imports: [FormsModule, RouterLink, MatTableModule, MatPaginatorModule, FilterBarComponent, ...UI],
  templateUrl: './actions.component.html',
  styles: [`
    .wf-strip { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:10px; margin:4px 0 12px; }
    .wf-step { background:var(--surface); border:1px solid var(--border); border-radius:var(--radius, 12px); padding:10px 12px; min-width:0; cursor:pointer; transition:border-color .15s, box-shadow .15s; box-shadow:var(--shadow); }
    .wf-step:hover { border-color:var(--orange); }
    .wf-step.wf-active { background:linear-gradient(135deg, #e4670f, #f08a2c); color:#fff; border-color:transparent; }
    .wf-head { display:flex; align-items:center; gap:6px; font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.5px; opacity:.85; }
    .wf-n { width:18px; height:18px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; font-size:10.5px; font-weight:800; background:var(--orange); color:#fff; flex:none; }
    .wf-step.wf-active .wf-n { background:#fff; color:var(--orange); }
    .wf-val { font-size:16px; font-weight:800; margin-top:4px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .wf-sub { font-size:11px; opacity:.75; margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .wf-step.wf-active .wf-sub { opacity:.92; }
    @media (max-width: 1180px) { .wf-strip { grid-template-columns:repeat(3, minmax(0, 1fr)); } }
    @media (max-width: 640px) { .wf-strip { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
  `]
})
export class ActionsComponent {
  fnName(f: any): string { return (f && typeof f === 'object') ? (f.name || '') : String(f || ''); }
  api = inject(ApiService); auth = inject(AuthService); scope = inject(ScopeService); private dlg = inject(MatDialog);
  private toast = inject(ToastService); private router = inject(Router); private route = inject(ActivatedRoute);
  view = input<'queue' | 'open' | 'closed'>('queue');
  qp = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });

  dash = signal<any>(null);
  rawQueue = signal<QueueEntry[]>([]);
  rawActs = signal<Action[]>([]);
  prio = signal('All');
  short = SHORT; stages = STAGES; stageClass = stageClass;
  stage = computed(() => this.qp().get('stage') || (this.view() === 'closed' ? 'Closed' : 'Open'));
  fn = computed(() => this.qp().get('fn') || 'All');
  due = computed(() => this.qp().get('due') || 'All');
  qds = new MatTableDataSource<QueueEntry>([]);
  rds = new MatTableDataSource<Action>([]);
  @ViewChild('qpg') set qpager(p: MatPaginator) { if (p) this.qds.paginator = p; }
  @ViewChild('rpg') set rpager(p: MatPaginator) { if (p) this.rds.paginator = p; }

  qCols = ['prio', 'score', 'flags', 'name', 'code', 'cat', 'plant', 'batch', 'value', 'age', 'rsl', 'owner', 'act'];
  openCols = ['prio', 'mat', 'plant', 'value', 'owner', 'plan', 'target', 'left', 'stage', 'ops'];
  closedCols = ['id', 'prio', 'mat', 'exc', 'actionType', 'plan', 'fn', 'person', 'target', 'left', 'esc', 'stage'];

  /** Queue filtered by all global filters (BU, plant, category, status, dept, loc, minValue, dates, search). */
  filteredQueue = computed(() => {
    const f = this.scope.filter();
    const q = (f.q || '').trim().toLowerCase();
    return this.rawQueue().filter(z => {
      const x = z.item;
      if (f.bu !== 'All' && x.bu !== f.bu) return false;
      if (f.plant !== 'All' && x.plant !== f.plant) return false;
      if (f.cat !== 'All' && x.matType !== f.cat) return false;
      if (f.dept !== 'All' && x.dept !== f.dept) return false;
      if (f.status === 'Unrestricted' && !(x.unrestrictedQty > 0)) return false;
      if (f.status === 'Quality' && !(x.qualityQty > 0)) return false;
      if (f.status === 'Blocked' && !(x.blockedQty > 0)) return false;
      if (f.loc && f.loc !== 'All' && x.storageLoc !== f.loc) return false;
      if (f.minValue != null && x.value < f.minValue) return false;
      if (f.from && (!x.receiptDate || x.receiptDate < f.from)) return false;
      if (f.to && (!x.receiptDate || x.receiptDate > f.to)) return false;
      if (q && ![x.code, x.batch, x.name, x.plant, x.storageLoc, x.matType].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  });

  /** Queue additionally filtered by the selected priority tab. */
  queue = computed(() => {
    const p = this.prio();
    const list = this.filteredQueue();
    return p === 'All' ? list : list.filter(z => z.item.prio === p);
  });

  /** Actions filtered by global BU, plant, category and search filters. */
  acts = computed(() => {
    const f = this.scope.filter();
    const q = (f.q || '').trim().toLowerCase();
    return this.rawActs().filter(x => {
      if (f.bu !== 'All' && x.bu !== f.bu) return false;
      if (f.plant !== 'All' && x.plant !== f.plant) return false;
      if (f.cat !== 'All' && x.matType && x.matType !== f.cat) return false;
      if (q && ![x.code, x.batch, x.name, x.plant, x.person, x.functionName, x.plan, x.exception].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  });

  buLabel = computed(() => {
    const f = this.scope.filter();
    if (f.plant && f.plant !== 'All') return f.plant;
    if (f.bu && f.bu !== 'All') return f.bu;
    return this.scope.settings()?.['companyShort'] || 'All';
  });

  recCountText = computed(() => {
    if (this.view() === 'queue') return `${this.filteredQueue().length} exceptions`;
    return `${this.acts().length - this.count('Closed')} open · ${this.count('Closed')} closed`;
  });

  filteredQueueValue = computed(() => this.filteredQueue().reduce((s, q) => s + (q.item.value || 0), 0));
  queueValue = computed(() => this.queue().reduce((s, q) => s + (q.item.value || 0), 0));
  ownedCount = computed(() => this.acts().filter(a => a.stage === 'Owned').length);
  inActionCount = computed(() => this.acts().filter(a => a.stage === 'In Action').length);
  closedMtdCount = computed(() => {
    const month = new Date().toISOString().slice(0, 7);
    return this.acts().filter(a => a.stage === 'Closed' && (a.closedDate || '').startsWith(month)).length;
  });
  closureRate = computed(() => {
    const total = this.acts().length;
    return total ? Math.round((this.count('Closed') / total) * 100) : 0;
  });

  constructor() {
    effect(() => {
      this.scope.version(); this.view();
      const f = this.scope.filter();
      this.api.dashboard(f).subscribe(d => this.dash.set(d));
      this.api.actions().subscribe(a => this.rawActs.set(a));
      this.api.queue('All').subscribe(q => this.rawQueue.set(q));
    }, { allowSignalWrites: true });
    effect(() => {
      this.qds.data = this.queue();
      if (this.qds.paginator) this.qds.paginator.firstPage();
    });
    effect(() => {
      this.rds.data = this.register();
      if (this.rds.paginator) this.rds.paginator.firstPage();
    });
  }

  register = computed(() => {
    const st = this.stage(), fn = this.fn(), due = this.due(), month = new Date().toISOString().slice(0, 7);
    return this.acts().filter(a => (st === 'All' || (st === 'Open' ? a.stage !== 'Closed' : a.stage === st))
      && (fn === 'All' || a.functionName === fn)
      && (due === 'All' || (due === 'Overdue' ? a.overdue : due === 'Due7' ? (a.stage !== 'Closed' && a.daysLeft !== null && a.daysLeft >= 0 && a.daysLeft <= 7) : (a.stage === 'Closed' && (a.closedDate || '').startsWith(month)))))
      .sort((a, b) => st === 'Closed' ? (b.closedDate || '').localeCompare(a.closedDate || '') : (a.targetDate || '9999').localeCompare(b.targetDate || '9999'));
  });

  count = (s: string) => this.acts().filter(a => a.stage === s).length;
  due7 = computed(() => this.acts().filter(a => a.stage !== 'Closed' && a.daysLeft !== null && a.daysLeft >= 0 && a.daysLeft <= 7).length);
  overdue = computed(() => this.acts().filter(a => a.overdue).length);

  prioCnt(p: string): number {
    if (p === 'All') return 0;
    return this.filteredQueue().filter(q => q.item.prio === p).length;
  }

  byFn = computed(() => {
    const m = new Map<string, number[]>();
    this.acts().forEach(a => { const c = m.get(a.functionName) || [0, 0, 0]; if (a.stage === 'Closed') c[2]++; else { c[0]++; if (a.overdue) c[1]++; } m.set(a.functionName, c); });
    return [...m.entries()].map(([f, c]) => ({ f, open: c[0], od: c[1], cl: c[2] }));
  });

  setPrio(p: string) { this.prio.set(p); }
  filter(q: Record<string, string | null>) { this.router.navigate([], { queryParams: q, queryParamsHandling: 'merge' }); }
  assign(q: QueueEntry) { openActionForm(this.dlg, { item: q.item, suggestedType: q.suggestedType, suggestedPlan: q.suggestedPlan, suggestedFunction: q.suggestedFunction }); }
  newFree() { openActionForm(this.dlg, {}); }
  edit(a: Action) { openActionForm(this.dlg, { action: a }); }
  escalate(a: Action) {
    openActionForm(this.dlg, { action: { ...a, priority: 'P1', remarks: a.remarks ? `${a.remarks} [Escalated]` : 'Escalated for priority resolution' } });
  }
  close(a: Action) { this.dlg.open(CloseDialog, { data: a, width: '760px', maxWidth: '96vw' }); }
  viewAction(a: Action) { this.dlg.open(ActionDetailDialog, { data: a, width: '760px', maxWidth: '96vw' }); }
  record(id: number) { this.dlg.open(RecordDialog, { data: { id }, width: '900px', maxWidth: '96vw' }); }
  step(a: Action, s: 'start' | 'reopen') {
    this.api.actionStep(a.id, s).subscribe({ next: () => { this.toast.show(s === 'start' ? 'Action started' : 'Action reopened'); this.scope.refresh(); }, error: e => this.toast.show(errMsg(e)) });
  }
  remove(a: Action) {
    if (!confirm(`Delete action ${a.id}?`)) return;
    this.api.delete(`/actions/${a.id}`).subscribe({ next: () => { this.toast.show('Action deleted'); this.scope.refresh(); }, error: e => this.toast.show(errMsg(e)) });
  }
  export() { this.api.download('/actions/export', this.scope.filter(), 'actions.xlsx').subscribe(); }
}
