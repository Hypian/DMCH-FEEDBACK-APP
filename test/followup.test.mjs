import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';
import { generateAssigneeBrief, analyzeCommitteeResponse } from '../backend/followup-ai.mjs';
import { maskPhoneNumber, sendPatientFollowUpSms } from '../backend/services/intouch.js';
import { createNeonApiHandler } from '../backend/neon-backend.mjs';

function makeRequest(method, path, body = undefined, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload)] : []);
  stream.method = method;
  stream.url = path;
  stream.headers = {
    host: 'feedback.dreammedicalcenter.rw',
    'x-forwarded-proto': 'https',
    origin: 'https://feedback.dreammedicalcenter.rw',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...headers
  };
  return stream;
}

function makeResponse() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[name.toLowerCase()];
    },
    writeHead(statusCode, extra = {}) {
      this.statusCode = statusCode;
      for (const [k, v] of Object.entries(extra)) {
        headers[k.toLowerCase()] = v;
      }
    },
    end(chunk = '') {
      body += chunk;
    },
    json() {
      return JSON.parse(body || '{}');
    },
    get rawBody() {
      return body;
    }
  };
}

class FollowUpMockPool {
  constructor() {
    this.departments = new Map([
      ['o0', { id: 'o0', labels: ['General medicine', 'Médecine générale', 'Ubuvuzi Rusange'], is_active: true, sort_order: 0 }]
    ]);
    this.devices = new Map();
    this.responses = new Map();
    this.auditEvents = [];
    this.alertContacts = [];
    this.alerts = [];
    this.users = [
      { id: 'user-1', name: 'Dr. Jane Uwimana', username: 'dr_jane', status: 'approved', isAdmin: false },
      { id: 'admin-1', name: 'Kagingo Brian', username: 'brian_admin', status: 'approved', isAdmin: true }
    ];
    this.sessionActivity = new Map();
  }

  async connect() {
    const self = this;
    return {
      async query(sql, values = []) {
        const norm = sql.trim().toLowerCase();
        if (norm === 'begin' || norm === 'commit' || norm === 'rollback') {
          return { rowCount: 0, rows: [] };
        }
        return self.query(sql, values);
      },
      release() {}
    };
  }

  async query(sql, values = []) {
    const norm = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    if (norm.includes('from public.feedback_session_activity')) {
      const act = this.sessionActivity.get(values[0]);
      return { rowCount: act ? 1 : 0, rows: act ? [{ last_active_at: act.last_active_at }] : [] };
    }
    if (norm.startsWith('insert into public.feedback_session_activity')) {
      this.sessionActivity.set(values[0], { last_active_at: new Date().toISOString() });
      return { rowCount: 1, rows: [] };
    }
    if (norm.startsWith('select 1 from public.feedback_admins where user_id')) {
      const u = this.users.find((x) => x.id === values[0] && x.isAdmin);
      return { rowCount: u ? 1 : 0, rows: u ? [{ '?column?': 1 }] : [] };
    }
    if (norm.includes('from public.feedback_account_approvals where user_id')) {
      const u = this.users.find((x) => x.id === values[0]);
      return {
        rowCount: u ? 1 : 0,
        rows: u ? [{ user_id: u.id, status: u.status }] : []
      };
    }
    if (norm.includes('select auth_user.id, auth_user.name, auth_user.username from public."user"')) {
      const approved = this.users
        .filter((u) => u.status === 'approved' || u.isAdmin)
        .map((u) => ({ id: u.id, name: u.name, username: u.username }));
      return { rowCount: approved.length, rows: approved };
    }
    if (norm.startsWith('select labels from public.feedback_departments where id = $1')) {
      const dept = this.departments.get(values[0]);
      return { rowCount: dept ? 1 : 0, rows: dept ? [{ labels: dept.labels }] : [] };
    }
    if (norm.startsWith('select submitted_at from public.device_submissions') || norm.startsWith('select last_submitted_at from public.feedback_devices')) {
      const d = this.devices.get(values[0]);
      return { rowCount: d ? 1 : 0, rows: d ? [{ submitted_at: d, last_submitted_at: d }] : [] };
    }
    if (norm.startsWith('insert into public.device_submissions') || norm.startsWith('insert into public.feedback_devices')) {
      this.devices.set(values[0], new Date().toISOString());
      return { rowCount: 1, rows: [{ device_hash: values[0] }] };
    }
    if (norm.startsWith('insert into public.feedback_responses')) {
      const id = crypto.randomUUID();
      const row = {
        id,
        submitted_at: new Date().toISOString(),
        language: values[0],
        department_id: values[1],
        department_name: values[2],
        answers: JSON.parse(values[3]),
        is_demo: false,
        user_id: values[4] || null,
        sentiment: values[5],
        urgent: Boolean(values[6]),
        urgent_reason: values[7] || '',
        urgent_signals: JSON.parse(values[8] || '[]'),
        analysis_source: values[9] || 'fallback',
        detected_language: values[10] || values[0],
        patient_phone_e164: null,
        patient_followup_opt_in: false,
        followup_status: values[11] || 'none',
        assigned_to_user_id: null,
        assigned_to_name: null,
        ai_brief: null,
        committee_notes: null,
        discussed_at: null,
        discussed_by: null,
        ai_response_analysis: null,
        followup_sms_draft: null,
        followup_sms_text: null,
        followup_sent_at: null,
        followup_sent_by: null,
        followup_message_id: null
      };
      this.responses.set(id, row);
      return { rowCount: 1, rows: [{ id }] };
    }
    if (norm.startsWith('select') && norm.includes('from public.feedback_responses where id = $1')) {
      const row = this.responses.get(values[0]);
      return { rowCount: row ? 1 : 0, rows: row ? [{ ...row }] : [] };
    }
    if (norm.startsWith('update public.feedback_responses set patient_phone_e164 = $1')) {
      const row = this.responses.get(values[2]);
      if (!row) return { rowCount: 0, rows: [] };
      row.patient_phone_e164 = values[0];
      row.patient_phone_hash = values[1];
      row.patient_followup_opt_in = true;
      if (row.followup_status === 'none') row.followup_status = 'pending';
      return { rowCount: 1, rows: [{ id: row.id }] };
    }
    if (norm.startsWith('update public.feedback_responses set assigned_to_user_id = $1, assigned_to_name = $2, ai_brief = $3')) {
      const row = this.responses.get(values[4]);
      if (!row) return { rowCount: 0, rows: [] };
      row.assigned_to_user_id = values[0];
      row.assigned_to_name = values[1];
      row.ai_brief = values[2];
      if (values[3]) row.committee_notes = values[3];
      if (row.followup_status === 'none') row.followup_status = 'pending';
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (norm.startsWith('update public.feedback_responses set assigned_to_user_id = $1, assigned_to_name = $2, committee_notes = $3')) {
      const row = this.responses.get(values[8]);
      if (!row) return { rowCount: 0, rows: [] };
      row.assigned_to_user_id = values[0];
      row.assigned_to_name = values[1];
      row.committee_notes = values[2];
      row.ai_brief = values[3];
      if (values[4]) row.ai_response_analysis = JSON.parse(values[4]);
      if (values[5]) row.followup_sms_draft = values[5];
      if (values[6]) {
        if (row.followup_status !== 'sent') row.followup_status = 'discussed';
        row.discussed_at = row.discussed_at || new Date().toISOString();
        row.discussed_by = values[7];
      } else if (row.followup_status === 'none') {
        row.followup_status = 'pending';
      }
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (norm.includes("followup_status = 'sent'")) {
      const row = this.responses.get(values[6]);
      if (!row) return { rowCount: 0, rows: [] };
      row.assigned_to_user_id = values[0];
      row.assigned_to_name = values[1];
      if (values[2]) row.committee_notes = values[2];
      row.followup_status = 'sent';
      row.discussed_at = row.discussed_at || new Date().toISOString();
      row.discussed_by = row.discussed_by || values[3];
      row.followup_sms_draft = values[4];
      row.followup_sms_text = values[4];
      row.followup_sent_at = new Date().toISOString();
      row.followup_sent_by = values[3];
      row.followup_message_id = values[5];
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (norm.startsWith('insert into public.feedback_audit_events')) {
      this.auditEvents.push({
        actorId: values[0],
        action: values[1],
        summary: values[2],
        targetType: values[3],
        targetId: values[4],
        metadata: JSON.parse(values[5] || '{}')
      });
      return { rowCount: 1, rows: [] };
    }
    if (norm.includes('from public.staff_alert_contacts')) {
      return { rowCount: 0, rows: [] };
    }
    if (norm.startsWith('insert into public.feedback_alerts')) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  }
}

test('followup-ai: generateAssigneeBrief produces concise fallback brief and parses mocked Gemini JSON', async () => {
  const feedback = {
    department_name: 'General medicine',
    language: 'en',
    sentiment: 'negative',
    urgent: true,
    urgent_reason: 'Very dissatisfied rating and long waiting time',
    answers: {
      q1: 3, // Poor reception
      q3: 4, // More than 2 hours
      q4: [0, 3], // Reception, Consultation
      q5: 2, // Doctor did not listen
      q6: [0], // Reception desk
      q8: 4, // Very dissatisfied
      q10: 'I waited over two hours at reception and nobody explained why.'
    }
  };

  const fallback = await generateAssigneeBrief(feedback, {
    apiKey: '',
    assigneeName: 'Dr. Jane Uwimana',
    committeeMessage: 'We reviewed triage shift handovers and added a second receptionist.'
  });
  assert.equal(fallback.source, 'fallback');
  assert.match(fallback.brief, /Dr\. Jane Uwimana/);
  assert.match(fallback.brief, /General medicine/);
  assert.ok(fallback.keyIssues.length > 0);
  assert.ok(fallback.recommendedAction.length > 10);

  const mockFetch = async () => ({
    ok: true,
    async json() {
      return {
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                brief: 'Dr. Jane Uwimana: General medicine patient reported a 2+ hour reception delay; committee added a second receptionist.',
                key_issues: ['Reception delay', 'Low satisfaction (1/5)'],
                recommended_action: 'Apologize for the wait and explain the added reception staffing.'
              })
            }]
          }
        }]
      };
    }
  });

  const llmResult = await generateAssigneeBrief(feedback, {
    apiKey: 'fake-gemini-key',
    assigneeName: 'Dr. Jane Uwimana',
    committeeMessage: 'We added a second receptionist.',
    fetchImpl: mockFetch
  });
  assert.equal(llmResult.source, 'llm');
  assert.match(llmResult.brief, /second receptionist/);
  assert.deepEqual(llmResult.keyIssues, ['Reception delay', 'Low satisfaction (1/5)']);
});

test('followup-ai: analyzeCommitteeResponse scores weak vs strong messages and drafts GSM-safe SMS in EN/FR/RW', async () => {
  const baseFeedback = {
    department_name: 'Laboratory',
    language: 'en',
    sentiment: 'negative',
    urgent: true,
    answers: {
      q8: 3, // Dissatisfied
      q4: [5], // Laboratory delay
      q10: 'Lab results took too long.'
    }
  };

  const weak = await analyzeCommitteeResponse(baseFeedback, {
    apiKey: '',
    assigneeName: 'Brian',
    committeeMessage: 'Noted.'
  });
  assert.equal(weak.verdict, 'needs_improvement');
  assert.ok(weak.score < 70);
  assert.ok(weak.suggestions.length > 0);
  assert.ok(weak.draftSms.length > 20);
  assert.doesNotMatch(weak.draftSms, /[\[\]{}|\\^~]/);

  const strongEn = await analyzeCommitteeResponse(baseFeedback, {
    apiKey: '',
    assigneeName: 'Dr. Jane Uwimana',
    committeeMessage: 'We apologize for the long wait at the laboratory. Our committee discussed the bottleneck and added extra lab staff during peak hours so results are delivered faster.'
  });
  assert.equal(strongEn.verdict, 'ready');
  assert.ok(strongEn.score >= 70);
  assert.match(strongEn.briefForAssignee, /Dr\. Jane Uwimana/);
  assert.match(strongEn.draftSms, /DMC Hospital/);

  const strongFr = await analyzeCommitteeResponse({ ...baseFeedback, language: 'fr' }, {
    apiKey: '',
    assigneeName: 'Dr. Jane Uwimana',
    committeeMessage: 'Nous sommes desoles pour le retard au laboratoire. Notre comite a ajoute du personnel pour accelerer les resultats.'
  });
  assert.match(strongFr.draftSms, /DMC Hospital/);
  assert.match(strongFr.draftSms, /Merci|comite|suivi/i);
  assert.doesNotMatch(strongFr.draftSms, /[\[\]{}|\\^~]/);

  const strongRw = await analyzeCommitteeResponse({ ...baseFeedback, language: 'rw' }, {
    apiKey: '',
    assigneeName: 'Dr. Jane Uwimana',
    committeeMessage: 'Turisegura ku bukererwe bwabaye muri laboratwari. Komite yacu yongereye abakozi kugira ngo serivisi yihute.'
  });
  assert.match(strongRw.draftSms, /DMC Hospital/);
  assert.match(strongRw.draftSms, /Murakoze|Komite|ikibazo/i);
  assert.doesNotMatch(strongRw.draftSms, /[\[\]{}|\\^~]/);
});

test('intouch: maskPhoneNumber and sendPatientFollowUpSms validate, sanitize GSM text, and send via dryRun & live fetch', async () => {
  assert.equal(maskPhoneNumber('+250788123456'), '+250***456');

  const dryRes = await sendPatientFollowUpSms('0788 123 456', 'Dream Medical Center: [Update] We fixed the queue {now}.', {
    dryRun: true
  });
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.recipient, '0788123456');
  assert.doesNotMatch(dryRes.text, /[\[\]{}]/);

  await assert.rejects(
    () => sendPatientFollowUpSms('123', 'Hello', { dryRun: true }),
    /Invalid patient phone number/
  );

  const originalFetch = global.fetch;
  let capturedUrl = '';
  let capturedBody = '';
  let capturedAuth = '';
  global.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedBody = String(init.body);
    capturedAuth = init.headers.Authorization;
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ success: true, details: [{ messageid: 'intouch-msg-42' }] });
      }
    };
  };
  try {
    const liveRes = await sendPatientFollowUpSms('0788123456', 'Dream Medical Center: Thank you for your patience.', {
      dryRun: false,
      username: 'dmc_user',
      password: 'dmc_password',
      sender: 'DMCH'
    });
    assert.equal(liveRes.dryRun, false);
    assert.equal(liveRes.messageId, 'intouch-msg-42');
    assert.match(capturedUrl, /intouchsms\.co\.rw\/api\/sendsms/);
    assert.match(capturedBody, /recipients=0788123456/);
    assert.match(capturedAuth, /^Basic /);
  } finally {
    global.fetch = originalFetch;
  }
});

test('end-to-end follow-up API: dissatisfied submit -> patient phone opt-in -> brief -> discuss/analyze -> send SMS', async () => {
  const pool = new FollowUpMockPool();
  const approvedSession = {
    user: { id: 'user-1', name: 'Dr. Jane Uwimana', username: 'dr_jane' },
    session: { token: 'sess-token-1' }
  };
  const handler = createNeonApiHandler({
    pool,
    getAuthSession: async () => approvedSession,
    env: {
      FRONTEND_ORIGIN: 'https://feedback.dreammedicalcenter.rw',
      BETTER_AUTH_URL: 'https://feedback.dreammedicalcenter.rw',
      DMC_DEVICE_HASH_SECRET: 'test-hash-secret-32-chars-minimum-ok',
      ALERTS_DRY_RUN: 'true',
      GEMINI_API_KEY: ''
    }
  });

  const invoke = async (method, path, body = undefined) => {
    const req = makeRequest(method, path, body);
    const res = makeResponse();
    await handler(req, res, new URL(`https://feedback.dreammedicalcenter.rw${path}`));
    return res;
  };

  // 1. Satisfied submission does NOT flag follow-up
  const satDeviceId = crypto.randomUUID();
  const satRes = await invoke('POST', '/api/submit', {
    deviceId: satDeviceId,
    language: 'en',
    departmentId: 'o0',
    answers: { cat: 0, time: 0, q1: 0, q2: 0, q3: 0, q4: [11], q5: 0, q6: [11], q7: 0, q8: 0, q10: 'Great care!' }
  });
  assert.equal(satRes.statusCode, 201);
  assert.equal(satRes.json().reviewEligible, true);
  assert.equal(satRes.json().needsFollowUp, false);
  assert.equal(satRes.json().followUpToken, undefined);

  // 2. Dissatisfied submission flags follow-up and returns signed followUpToken
  const dissDeviceId = crypto.randomUUID();
  const dissRes = await invoke('POST', '/api/submit', {
    deviceId: dissDeviceId,
    language: 'en',
    departmentId: 'o0',
    answers: {
      cat: 1,
      time: 1,
      q1: 4,
      q2: 3,
      q3: 4,
      q4: [0, 3],
      q5: 2,
      q6: [0],
      q7: 2,
      q8: 4,
      q10: 'I waited two hours at reception and felt ignored.'
    }
  });
  assert.equal(dissRes.statusCode, 201);
  const dissBody = dissRes.json();
  assert.equal(dissBody.reviewEligible, false);
  assert.equal(dissBody.needsFollowUp, true);
  assert.ok(dissBody.feedbackId);
  assert.ok(dissBody.followUpToken);

  // 3. Forged token is rejected (403)
  const badTokenRes = await invoke('POST', '/api/feedback/follow-up-phone', {
    feedbackId: dissBody.feedbackId,
    deviceId: dissDeviceId,
    followUpToken: '0'.repeat(64),
    phone: '0788123456'
  });
  assert.equal(badTokenRes.statusCode, 403);
  assert.equal(badTokenRes.json().error, 'invalid_followup_token');

  // 4. Invalid phone is rejected (400)
  const badPhoneRes = await invoke('POST', '/api/feedback/follow-up-phone', {
    feedbackId: dissBody.feedbackId,
    deviceId: dissDeviceId,
    followUpToken: dissBody.followUpToken,
    phone: 'not-a-phone'
  });
  assert.equal(badPhoneRes.statusCode, 400);
  assert.equal(badPhoneRes.json().error, 'invalid_phone');

  // 5. Valid patient phone is saved & audit log stores ONLY masked phone
  const savePhoneRes = await invoke('POST', '/api/feedback/follow-up-phone', {
    feedbackId: dissBody.feedbackId,
    deviceId: dissDeviceId,
    followUpToken: dissBody.followUpToken,
    phone: '0788 123 456'
  });
  assert.equal(savePhoneRes.statusCode, 200);
  assert.equal(savePhoneRes.json().saved, true);
  assert.equal(savePhoneRes.json().maskedPhone, '+250***456');
  const optInAudit = pool.auditEvents.find((e) => e.action === 'feedback.patient_followup_opted_in');
  assert.ok(optInAudit);
  assert.doesNotMatch(optInAudit.summary, /0788123456|\+250788123456/);
  assert.match(optInAudit.summary, /\+250\*\*\*456/);

  // 6. Approved account holder lists available assignees
  const assigneesRes = await invoke('GET', '/api/dashboard/assignees');
  assert.equal(assigneesRes.statusCode, 200);
  assert.equal(assigneesRes.json().assignees.length, 2);

  // 7. Generate concise AI brief for assigned account holder
  const briefRes = await invoke('POST', `/api/responses/${dissBody.feedbackId}/followup/brief`, {
    assignedToUserId: 'user-1',
    assignedToName: 'Dr. Jane Uwimana'
  });
  assert.equal(briefRes.statusCode, 200);
  assert.match(briefRes.json().brief, /Dr\. Jane Uwimana/);
  assert.equal(briefRes.json().feedback.assigned_to_name, 'Dr. Jane Uwimana');
  assert.equal(Object.hasOwn(briefRes.json().feedback, 'patient_phone_e164'), false);
  assert.equal(Object.hasOwn(briefRes.json().feedback, 'patient_phone_hash'), false);

  // 8. Mark as discussed & analyze patient feedback + committee message
  const discussRes = await invoke('PATCH', `/api/responses/${dissBody.feedbackId}/followup/discuss`, {
    assignedToUserId: 'user-1',
    assignedToName: 'Dr. Jane Uwimana',
    committeeNotes: 'We are sorry for the two-hour reception wait. Our committee reviewed the afternoon roster and added an extra nurse at registration to speed up check-in.'
  });
  assert.equal(discussRes.statusCode, 200);
  const discussBody = discussRes.json();
  assert.equal(discussBody.canSendSms, true);
  assert.equal(discussBody.feedback.followup_status, 'discussed');
  assert.equal(discussBody.analysis.verdict, 'ready');
  assert.ok(discussBody.draftSms.length > 20);
  assert.ok(pool.auditEvents.some((e) => e.action === 'feedback.marked_discussed'));

  // 9. Analyze requires non-empty committee notes
  const emptyAnalyzeRes = await invoke('POST', `/api/responses/${dissBody.feedbackId}/followup/analyze`, {
    committeeNotes: '   '
  });
  assert.equal(emptyAnalyzeRes.statusCode, 400);
  assert.equal(emptyAnalyzeRes.json().error, 'committee_notes_required');

  // 10. Send follow-up SMS to patient
  const sendRes = await invoke('POST', `/api/responses/${dissBody.feedbackId}/followup/send`, {
    smsText: discussBody.draftSms,
    assignedToUserId: 'user-1',
    assignedToName: 'Dr. Jane Uwimana'
  });
  assert.equal(sendRes.statusCode, 200);
  const sendBody = sendRes.json();
  assert.equal(sendBody.sent, true);
  assert.equal(sendBody.dryRun, true);
  assert.equal(sendBody.feedback.followup_status, 'sent');
  assert.ok(sendBody.feedback.followup_sent_at);
  const sentAudit = pool.auditEvents.find((e) => e.action === 'feedback.patient_followup_sent');
  assert.ok(sentAudit);
  assert.doesNotMatch(sentAudit.summary, /\+250788123456/);

  // 11. Sending SMS on an anonymous submission returns 400 no_patient_phone
  const anonDeviceId = crypto.randomUUID();
  const anonSub = await invoke('POST', '/api/submit', {
    deviceId: anonDeviceId,
    language: 'en',
    departmentId: 'o0',
    answers: { q8: 4, q10: 'Bad delay.' }
  });
  const noPhoneSend = await invoke('POST', `/api/responses/${anonSub.json().feedbackId}/followup/send`, {
    smsText: 'Dream Medical Center: Thank you for your feedback.'
  });
  assert.equal(noPhoneSend.statusCode, 400);
  assert.equal(noPhoneSend.json().error, 'no_patient_phone');
});
