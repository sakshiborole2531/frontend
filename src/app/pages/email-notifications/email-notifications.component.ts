import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormControl, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ToastService } from '../../core/toast.service';
import { errMsg } from '../../core/auth.interceptor';
import { fmtDT } from '../../core/format';
import { UI } from '../../shared/ui';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

interface EmailActionOption {
  key: string;
  label: string;
  module?: string;
  placeholders?: string[];
}

interface EmailReportOption {
  key: string;
  label: string;
  formats?: string[];
}

interface EmailConfigurationRow {
  id: number;
  actionKey: string;
  actionLabel?: string;
  emailType: string;
  recipientsTo?: string;
  recipientsCc?: string;
  recipientsBcc?: string;
  subject: string;
  body?: string;
  reportName?: string;
  reportFormat?: string;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

interface EmailHistoryRow {
  id: number;
  at?: string;
  actionKey?: string;
  actionLabel?: string;
  event?: string;
  toAddress?: string;
  cc?: string;
  bcc?: string;
  notificationType?: string;
  attachmentName?: string;
  attachmentFormat?: string;
  subject?: string;
  status?: string;
  errorMessage?: string;
  byUser?: string;
  mailto?: string;
}

/** Configuration → Email Notifications: action-driven rules, test email and delivery history. */
@Component({
  selector: 'app-email-notifications',
  standalone: true,
  imports: [FormsModule, ReactiveFormsModule, ...UI],
  templateUrl: './email-notifications.component.html',
  styles: [`
    .emn-page{min-width:0;}
    .emn-delivery{display:flex;align-items:center;gap:16px;flex-wrap:wrap;}
    .emn-delivery .grow{flex:1 1 320px;min-width:240px;}
    .emn-readonly{background:var(--surface2);border:1px solid var(--border);border-radius:9px;padding:8px 11px;font-weight:700;color:var(--navy);font-size:12.5px;}
    .emn-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0;}
    .emn-toolbar .spacer{flex:1;}
    .emn-tools{display:flex;gap:6px;flex-wrap:wrap;}
    .emn-table{min-width:900px;}
    .emn-history-table{min-width:980px;}
    .emn-wrap{max-width:290px;white-space:normal;overflow-wrap:anywhere;}
    .emn-chip-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;}
    .emn-recipient{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--border);background:var(--surface2);border-radius:999px;padding:4px 9px;font-size:11.5px;font-weight:600;}
    .emn-recipient button{border:0;background:transparent;color:var(--mute);cursor:pointer;font-size:14px;line-height:1;padding:0;}
    .emn-recipient button:hover{color:var(--red);}
    .emn-add{display:flex;gap:6px;align-items:stretch;margin-top:6px;}
    .emn-add input{flex:1;min-width:0;}
    .emn-error{color:var(--red);font-size:11.5px;margin-top:5px;font-weight:600;}
    .emn-ph{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;}
    .emn-ph button{border:1px dashed var(--border);background:var(--surface2);color:var(--navy);border-radius:7px;padding:3px 8px;font-size:11px;font-weight:700;cursor:pointer;}
    .emn-ph button:hover{border-color:var(--orange);color:var(--orange);}
    .emn-editor{max-height:calc(100vh - 90px);overflow:auto;}
    .emn-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;}
    .emn-formgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;}
    .emn-type{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;}
    .emn-type label{border:1px solid var(--border);border-radius:10px;padding:10px 12px;cursor:pointer;display:flex;align-items:flex-start;gap:9px;}
    .emn-type label:has(input:checked){border-color:var(--orange);background:var(--orange-bg);}
    .emn-type b{display:block;color:var(--navy);font-size:12.5px;}
    .emn-type span{display:block;color:var(--mute);font-size:11.5px;line-height:1.35;}
    .emn-submit{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px;}
    .emn-submit .spacer{flex:1;}
    .emn-testbox{border:1px dashed var(--border);background:var(--surface2);border-radius:10px;padding:10px 12px;margin-top:12px;}
    .emn-testbox .row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;}
    .emn-testbox .fgroup{flex:1 1 260px;}
    .emn-rule-summary{display:flex;flex-wrap:wrap;gap:6px;margin-top:5px;}
    .emn-table .btn{margin:1px 2px 1px 0;}
    .emn-empty{padding:22px;text-align:center;color:var(--mute);font-size:12.5px;}
    @media(max-width:700px){
      .emn-toolbar .spacer{display:none;}
      .emn-testbox .row{flex-direction:column;align-items:stretch;}
      .emn-testbox .btn{width:100%;justify-content:center;}
    }
  `]
})
export class EmailNotificationsComponent {
  api = inject(ApiService);
  auth = inject(AuthService);
  private toast = inject(ToastService);
  private fb = inject(FormBuilder);

  /** Dynamic signature variables resolved from the logged-in user (preview only; backend resolves on send). */
  readonly signatureVariables = ['user.name', 'user.designation', 'user.email'];

  /** Default HTML signature inserted for NEW rules only. Uses ${...} variables; backend resolves final values on send. */
  readonly defaultSignatureHtml = [
    '<div style="margin-top:18px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#222;line-height:1.45">',
    '  <p style="margin:0 0 14px 0">Best Regards,</p>',
    '  <p style="margin:0 0 10px 0">',
    '    <strong>${user.name}</strong><br>',
    '    ${user.designation}<br>',
    '    Email: <a href="mailto:${user.email}" style="color:#0b57d0;text-decoration:none">${user.email}</a>',
    '  </p>',
    '  <p style="margin:0 0 10px 0;font-size:18px;font-weight:700;letter-spacing:1px;color:#0a2a66">UNICHEM</p>',
    '  <p style="margin:0;color:#444">',
    '    Unichem Laboratories Ltd.<br>',
    '    47, Kandivali Industrial Estate, Opp. Ganesh Hotel,<br>',
    '    Kandivali West, Mumbai – 400 067, Maharashtra, India<br>',
    '    <a href="https://www.unichemlabs.com" style="color:#0b57d0;text-decoration:none">www.unichemlabs.com</a>',
    '  </p>',
    '</div>'
  ].join('\n');

  defaultNewRuleBody(): string {
    return '<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#222;line-height:1.45;margin:0 0 8px 0"></p>\n' + this.defaultSignatureHtml;
  }

  loading = signal(false);
  saving = signal(false);
  settingsSaving = signal(false);
  testing = signal(false);
  historyLoading = signal(false);
  removingId = signal<number | null>(null);
  error = signal('');
  editorError = signal('');
  testError = signal('');
  historyError = signal('');

  tab = signal<'configurations' | 'history'>('configurations');
  settings = signal<any>({ enabled: false, fromEmail: 'ims.unichemlabs@unichemlabs.com', fromEmailReadOnly: true });
  actions = signal<EmailActionOption[]>([]);
  reports = signal<EmailReportOption[]>([]);
  configurations = signal<EmailConfigurationRow[]>([]);
  history = signal<EmailHistoryRow[]>([]);
  editorOpen = signal(false);
  editingId = signal<number | null>(null);
  selectedActionKey = signal('');
  selectedReport = signal('');

  historySearch = signal('');
  historyStatus = signal('');

  toInput = signal('');
  ccInput = signal('');
  bccInput = signal('');
  recipientErrors = signal<Record<string, string>>({});

  fmtDT = fmtDT;

  settingsForm = this.fb.group({
    enabled: [false]
  });

  ruleForm = this.fb.group({
    id: [null as number | null],
    actionKey: ['', Validators.required],
    active: [true],
    emailType: ['NOTIFICATION_ONLY', Validators.required],
    recipientsTo: this.fb.control<string[]>([]),
    recipientsCc: this.fb.control<string[]>([]),
    recipientsBcc: this.fb.control<string[]>([]),
    subject: ['', Validators.required],
    body: ['', Validators.required],
    reportName: [''],
    reportFormat: ['']
  });

  testForm = this.fb.group({
    to: ['', [Validators.required, Validators.email]]
  });

  activeRules = computed(() => this.configurations().filter(c => c.active).length);
  queuedCount = computed(() => this.history().filter(h => ['QUEUED', 'PROCESSING', 'RETRYING'].includes(String(h.status || '').toUpperCase())).length);
  sentCount = computed(() => this.history().filter(h => String(h.status || '').toUpperCase() === 'SENT').length);
  failedCount = computed(() => this.history().filter(h => String(h.status || '').toUpperCase() === 'FAILED').length);

  placeholders = computed(() => {
    const key = this.selectedActionKey();
    return this.actions().find(a => a.key === key)?.placeholders ?? [];
  });

  reportFormatOptions = computed(() => {
    const key = this.selectedReport();
    const report = this.reports().find(r => r.key === key);
    return (report?.formats ?? ['PDF', 'EXCEL']).map(f => String(f).toUpperCase());
  });

  filteredHistory = computed(() => {
    const q = this.historySearch().trim().toLowerCase();
    const st = this.historyStatus().trim().toUpperCase();
    if (!q && !st) return this.history();
    return this.history().filter(h => {
      if (st && String(h.status || '').toUpperCase() !== st) return false;
      if (!q) return true;
      return [h.actionLabel, h.actionKey, h.event, h.toAddress, h.cc, h.bcc, h.subject,
        h.notificationType, h.attachmentFormat, h.status, h.byUser, h.errorMessage]
        .some(v => String(v ?? '').toLowerCase().includes(q));
    });
  });

  constructor() { this.load(); }

  load() {
    this.loading.set(true);
    this.error.set('');
    forkJoin({
      settings: this.api.get<any>('/email/settings').pipe(catchError(() => of({}))),
      actions: this.api.get<EmailActionOption[]>('/email/actions').pipe(catchError(() => of([]))),
      reports: this.api.get<EmailReportOption[]>('/email/reports').pipe(catchError(() => of([]))),
      configurations: this.api.get<EmailConfigurationRow[]>('/email/configurations').pipe(catchError(() => of([]))),
      history: this.api.get<EmailHistoryRow[]>('/email/history').pipe(catchError(() => of([])))
    }).subscribe({
      next: res => {
        const settings = res.settings ?? {};
        this.settings.set({
          enabled: Boolean(settings.enabled),
          fromEmail: settings.fromEmail || 'ims.unichemlabs@unichemlabs.com',
          fromEmailReadOnly: true,
          delivery: settings.delivery || 'BACKEND_QUEUE',
          deliveryLabel: settings.deliveryLabel || 'Backend email service',
          queue: settings.queue || 'OUTBOX',
          queueLabel: settings.queueLabel || 'Backend outbox queue'
        });
        this.settingsForm.patchValue({ enabled: Boolean(settings.enabled) }, { emitEvent: false });
        this.actions.set(res.actions ?? []);
        this.reports.set(res.reports ?? []);
        this.configurations.set(res.configurations ?? []);
        this.history.set(res.history ?? []);
        this.loading.set(false);
      },
      error: e => { this.loading.set(false); this.error.set(errMsg(e)); }
    });
  }

  saveSettings() {
    if (this.settingsSaving()) return;
    this.settingsSaving.set(true);
    const enabled = Boolean(this.settingsForm.get('enabled')?.value);
    this.api.put<any>('/email/settings', { enabled }).subscribe({
      next: saved => {
        this.settingsSaving.set(false);
        this.settings.update(s => ({ ...s, enabled: Boolean(saved?.enabled), fromEmail: saved?.fromEmail || s.fromEmail }));
        this.toast.show(enabled ? 'Email notifications enabled' : 'Email notifications disabled');
      },
      error: e => {
        this.settingsSaving.set(false);
        this.settingsForm.patchValue({ enabled: !enabled }, { emitEvent: false });
        this.toast.show(errMsg(e));
      }
    });
  }

  openCreate() {
    this.editingId.set(null);
    this.editorError.set('');
    this.testError.set('');
    this.recipientErrors.set({});
    this.toInput.set('');
    this.ccInput.set('');
    this.bccInput.set('');
    this.testForm.reset({ to: '' });
    this.ruleForm.reset({
      id: null,
      actionKey: this.actions()[0]?.key ?? '',
      active: true,
      emailType: 'NOTIFICATION_ONLY',
      recipientsTo: [],
      recipientsCc: [],
      recipientsBcc: [],
      subject: '',
      body: this.defaultNewRuleBody(),
      reportName: '',
      reportFormat: ''
    });
    this.selectedActionKey.set(this.ruleForm.get('actionKey')?.value ?? '');
    this.selectedReport.set('');
    this.editorOpen.set(true);
  }

  openEdit(row: EmailConfigurationRow) {
    this.editingId.set(row.id);
    this.editorError.set('');
    this.testError.set('');
    this.recipientErrors.set({});
    this.toInput.set('');
    this.ccInput.set('');
    this.bccInput.set('');
    this.testForm.reset({ to: '' });
    this.ruleForm.reset({
      id: row.id,
      actionKey: row.actionKey || '',
      active: row.active !== false,
      emailType: row.emailType === 'EMAIL_WITH_REPORT' ? 'EMAIL_WITH_REPORT' : 'NOTIFICATION_ONLY',
      recipientsTo: this.splitEmails(row.recipientsTo),
      recipientsCc: this.splitEmails(row.recipientsCc),
      recipientsBcc: this.splitEmails(row.recipientsBcc),
      subject: row.subject || '',
      body: row.body || '',
      reportName: row.reportName || '',
      reportFormat: row.reportFormat || ''
    });
    this.selectedActionKey.set(row.actionKey || '');
    this.selectedReport.set(row.reportName || '');
    this.editorOpen.set(true);
  }

  closeEditor() {
    if (this.saving() || this.testing()) return;
    this.editorOpen.set(false);
    this.editorError.set('');
    this.testError.set('');
  }

  onActionChange() {
    const key = this.ruleForm.get('actionKey')?.value ?? '';
    this.selectedActionKey.set(key);
  }

  onReportChange() {
    const key = this.ruleForm.get('reportName')?.value ?? '';
    this.selectedReport.set(key);
    const formats = this.reportFormatOptions();
    const current = this.ruleForm.get('reportFormat')?.value;
    if (!current || !formats.includes(String(current).toUpperCase())) {
      this.ruleForm.get('reportFormat')?.setValue(formats[0] || '');
    }
  }

  setEmailType(type: 'NOTIFICATION_ONLY' | 'EMAIL_WITH_REPORT') {
    this.ruleForm.get('emailType')?.setValue(type);
    this.ruleForm.get('emailType')?.markAsDirty();
    if (type === 'EMAIL_WITH_REPORT') {
      if (!this.ruleForm.get('reportName')?.value) {
        const first = this.reports()[0];
        this.ruleForm.get('reportName')?.setValue(first?.key ?? '');
        this.selectedReport.set(first?.key ?? '');
      }
      const formats = this.reportFormatOptions();
      if (!this.ruleForm.get('reportFormat')?.value) {
        this.ruleForm.get('reportFormat')?.setValue(formats[0] || 'PDF');
      }
    }
  }

  recipients(field: string): string[] {
    return (this.ruleForm.get(field) as FormControl<string[]>)?.value ?? [];
  }

  recipientInput(field: string) {
    return field === 'to' ? this.toInput() : field === 'cc' ? this.ccInput() : this.bccInput();
  }

  setRecipientInput(field: string, value: string) {
    if (field === 'to') this.toInput.set(value);
    else if (field === 'cc') this.ccInput.set(value);
    else this.bccInput.set(value);
  }

  addRecipient(field: string, event?: Event) {
    event?.preventDefault();
    const controlName = field === 'to' ? 'recipientsTo' : field === 'cc' ? 'recipientsCc' : 'recipientsBcc';
    const raw = this.recipientInput(field).trim();
    if (!raw) return;
    const parts = raw.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
    const invalid = parts.filter(x => !EMAIL_RE.test(x));
    if (invalid.length) {
      this.setRecipientError(field, 'Invalid email address: ' + invalid.join(', '));
      return;
    }
    const control = this.ruleForm.get(controlName) as FormControl<string[]>;
    const next = [...(control.value ?? [])];
    for (const email of parts) {
      if (!next.some(x => x.toLowerCase() === email.toLowerCase())) next.push(email);
    }
    control.setValue(next);
    control.markAsDirty();
    this.setRecipientInput(field, '');
    this.setRecipientError(field, '');
  }

  removeRecipient(field: string, email: string) {
    const controlName = field === 'to' ? 'recipientsTo' : field === 'cc' ? 'recipientsCc' : 'recipientsBcc';
    const control = this.ruleForm.get(controlName) as FormControl<string[]>;
    control.setValue((control.value ?? []).filter(x => x !== email));
    control.markAsDirty();
  }

  recipientError(field: string): string {
    return this.recipientErrors()[field] || '';
  }

  private setRecipientError(field: string, message: string) {
    this.recipientErrors.update(e => ({ ...e, [field]: message }));
  }

  insertPlaceholder(placeholder: string, target: 'subject' | 'body' = 'body') {
    const control = this.ruleForm.get(target);
    const current = String(control?.value ?? '');
    const token = '${' + placeholder + '}';
    control?.setValue(current ? (current + (current.endsWith(' ') || current.endsWith('\n') ? '' : ' ') + token) : token);
    control?.markAsDirty();
  }

  insertSignature() {
    const control = this.ruleForm.get('body');
    const current = String(control?.value ?? '');
    // Do not duplicate if signature markers are already present.
    if (current.includes('${user.email}') && current.includes('Unichem Laboratories Ltd.')) {
      this.toast.show('Signature is already present in the email body');
      return;
    }
    const sep = current.trim() ? '\n' : '';
    control?.setValue(current.replace(/\s*$/, '') + sep + this.defaultSignatureHtml);
    control?.markAsDirty();
  }

  private sigValue(key: string): string {
    const me: any = this.auth.me() || {};
    const map: Record<string, string> = {
      'user.name': String(me.name || '').trim(),
      'user.designation': String(me.designation || '').trim(),
      'user.email': String(me.email || '').trim(),
      'userName': String(me.name || '').trim(),
      'userEmail': String(me.email || '').trim(),
      'username': String(me.username || '').trim(),
      'userId': me.id != null ? String(me.id) : '',
      'user.id': me.id != null ? String(me.id) : '',
      'email': String(me.email || '').trim()
    };
    return map[key] ?? '';
  }

  resolveTemplatePreview(value: string | null | undefined): string {
    const raw = String(value ?? '');
    if (!raw) return '';
    return raw.replace(/\$\{([^}]+)\}|\{\{([^}]+)\}\}/g, (m, a, b) => {
      const key = String(a || b || '').trim();
      const v = this.sigValue(key);
      return v !== '' ? v : m;
    });
  }

  previewSubject(): string {
    return this.resolveTemplatePreview(this.ruleForm.get('subject')?.value);
  }

  previewBody(): string {
    return this.resolveTemplatePreview(this.ruleForm.get('body')?.value);
  }
  previewBodyIsHtml(): boolean {
    const v = String(this.ruleForm.get('body')?.value ?? '').trim().toLowerCase();
    return v.includes('<div') || v.includes('<p') || v.includes('<br') || v.includes('<table') || v.includes('<span') || v.includes('<a ') || v.includes('<strong');
  }

  previewBodyHtml(): string {
    // Preview only - resolved against current logged-in user; Angular [innerHTML] sanitizes.
    return this.previewBody();
  }


  canSave(): boolean {
    if (this.saving() || this.ruleForm.invalid) return false;
    const active = Boolean(this.ruleForm.get('active')?.value);
    if (active && this.recipients('recipientsTo').length === 0) return false;
    if (String(this.ruleForm.get('emailType')?.value) === 'EMAIL_WITH_REPORT') {
      if (!this.ruleForm.get('reportName')?.value || !this.ruleForm.get('reportFormat')?.value) return false;
    }
    return true;
  }

  save() {
    if (!this.canSave()) {
      this.ruleForm.markAllAsTouched();
      if (Boolean(this.ruleForm.get('active')?.value) && this.recipients('recipientsTo').length === 0) {
        this.setRecipientError('to', 'Add at least one To recipient for an active rule.');
      }
      return;
    }
    this.saving.set(true);
    this.editorError.set('');
    const raw = this.ruleForm.getRawValue();
    const payload: any = {
      ...raw,
      active: Boolean(raw.active),
      recipientsTo: (raw.recipientsTo ?? []).join(', '),
      recipientsCc: (raw.recipientsCc ?? []).join(', '),
      recipientsBcc: (raw.recipientsBcc ?? []).join(', ')
    };
    const id = raw.id;
    const request = id
      ? this.api.put<EmailConfigurationRow>(`/email/configurations/${id}`, payload)
      : this.api.post<EmailConfigurationRow>('/email/configurations', payload);
    request.subscribe({
      next: saved => {
        this.saving.set(false);
        this.configurations.update(list => {
          const others = list.filter(c => c.id !== saved.id);
          return [saved, ...others].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        });
        this.editorOpen.set(false);
        this.toast.show(id ? 'Email rule updated' : 'Email rule created');
      },
      error: e => {
        this.saving.set(false);
        this.editorError.set(errMsg(e));
      }
    });
  }

  toggleRule(row: EmailConfigurationRow) {
    const action = row.active ? 'disable' : 'enable';
    this.api.post<EmailConfigurationRow>(`/email/configurations/${row.id}/${action}`, {}).subscribe({
      next: saved => {
        this.configurations.update(list => list.map(c => c.id === saved.id ? saved : c));
        this.toast.show(saved.active ? 'Email rule enabled' : 'Email rule disabled');
      },
      error: e => this.toast.show(errMsg(e))
    });
  }

  deleteRule(row: EmailConfigurationRow) {
    if (this.removingId() != null) return;
    if (!confirm(`Delete the email rule for "${row.actionLabel || row.actionKey}"?`)) return;
    this.removingId.set(row.id);
    this.api.delete<void>('/email/configurations/' + row.id).subscribe({
      next: () => {
        this.removingId.set(null);
        this.configurations.update(list => list.filter(c => c.id !== row.id));
        this.toast.show('Email rule deleted');
      },
      error: e => { this.removingId.set(null); this.toast.show(errMsg(e)); }
    });
  }

  sendTest() {
    if (this.testing()) return;
    if (this.testForm.invalid) { this.testForm.markAllAsTouched(); return; }
    this.testing.set(true);
    this.testError.set('');
    const testTo = this.testForm.get('to')?.value || '';
    const raw = this.ruleForm.getRawValue();
    const config = {
      ...raw,
      recipientsTo: (raw.recipientsTo ?? []).join(', '),
      recipientsCc: (raw.recipientsCc ?? []).join(', '),
      recipientsBcc: (raw.recipientsBcc ?? []).join(', ')
    };
    this.api.post<any>('/email/test', { to: testTo, config }).subscribe({
      next: res => {
        this.testing.set(false);
        this.toast.show(`Test email queued (outbox #${res?.id ?? '—'})`);
        this.refreshHistory();
      },
      error: e => {
        this.testing.set(false);
        this.testError.set(errMsg(e));
      }
    });
  }

  refreshHistory() {
    if (this.historyLoading()) return;
    this.historyLoading.set(true);
    this.historyError.set('');
    this.api.get<EmailHistoryRow[]>('/email/history', {
      q: this.historySearch(),
      status: this.historyStatus()
    }).pipe(catchError(e => { this.historyError.set(errMsg(e)); return of([]); }))
      .subscribe(list => { this.history.set(list ?? []); this.historyLoading.set(false); });
  }

  clearHistoryFilters() {
    this.historySearch.set('');
    this.historyStatus.set('');
    this.refreshHistory();
  }

  exportHistory() {
    this.api.download('/email/history/export', {
      q: this.historySearch(),
      status: this.historyStatus()
    }, 'email-history.csv').subscribe();
  }

  openHistory() {
    this.tab.set('history');
  }

  actionName(row: EmailHistoryRow): string {
    return row.actionLabel || row.event || row.actionKey || '—';
  }

  typeLabel(row: EmailHistoryRow): string {
    const type = String(row.notificationType || '').toUpperCase();
    if (type === 'REPORT' || type === 'EMAIL_WITH_REPORT') return 'Report';
    if (type === 'TEST') return 'Test';
    return 'Notification';
  }

  attachmentLabel(row: EmailHistoryRow): string {
    if (!row.attachmentFormat && !row.attachmentName) return 'No';
    const format = String(row.attachmentFormat || '').toUpperCase();
    if (format === 'EXCEL') return 'Excel';
    return format || row.attachmentName || 'Yes';
  }

  statusClass(status?: string): string {
    const s = String(status || '').toUpperCase();
    if (s === 'SENT') return 'ok';
    if (s === 'FAILED') return 'bad';
    if (s === 'PROCESSING') return 'info';
    if (s === 'RETRYING') return 'warn';
    return 'warn';
  }

  reportLabel(key?: string): string {
    if (!key) return '—';
    return this.reports().find(r => r.key === key)?.label || key;
  }

  private splitEmails(value?: string): string[] {
    return String(value || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  }
}
