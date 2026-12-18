import crypto from 'node:crypto';
import { authNodeHandler, pool, getAuthSession } from './neon-auth.mjs';
import { getAccountApproval, handleApprovalApi, requireApprovedAccount, validateSessionActivity } from './approval-api.mjs';
import { recordAuditEvent } from './audit-log.mjs';
import { analyzeFeedback } from './sentiment-analyzer.mjs';
import { needsAttention, isReviewEligible } from './alertRules.js';
import { queueFeedbackAlerts, processPendingAlerts, processAlertEscalations, startAlertWorker, stopAlertWorker, sendAlert } from './alert-dispatcher.mjs';
import { isValidEmail } from './services/mailer.js';
import { formatIntouchRecipient, isValidIntouchPhone, isValidE164, sanitizeE164, sendPatientFollowUpSms, maskPhoneNumber } from './services/intouch.js';
import { syncOutboxRecipientPhone, normalizePhoneE164 } from './services/contact-sync.mjs';
import { generateAssigneeBrief, analyzeCommitteeResponse } from './followup-ai.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const responseFields = 'id, submitted_at, language, department_id, department_name, answers, is_demo, user_id, sentiment, urgent, urgent_reason, urgent_signals, analysis_source, detected_language';
const responseFieldsWithFollowUp = `${responseFields}, patient_phone_e164, patient_followup_opt_in, followup_status, assigned_to_user_id, assigned_to_name, ai_brief, committee_notes, discussed_at, discussed_by, ai_response_analysis, followup_sms_draft, followup_sms_text, followup_sent_at, followup_sent_by, followup_message_id`;
function timingSafeSecretEqual(provided, expected) {
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Factory creating a request-isolated Neon API handler.
 * The default `handleNeonApi` export wraps this with the shared server pool.
 */
export function createNeonApiHandler({ pool, getAuthSession, env = process.env }) {
  const hashSecret = env.DMC_DEVICE_HASH_SECRET;
  if (!hashSecret || Buffer.byteLength(hashSecret, 'utf8') < 32) {
    throw new Error('DMC_DEVICE_HASH_SECRET must be configured with at least 32 bytes.');
  }


async function readRawBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) {
      const error = new Error('Payload too large.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8'
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) {
      const error = new Error('Request body is too large.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Request body must be valid JSON.');
    error.status = 400;
    throw error;
  }
}

function requireJson(request, response) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    sendJson(response, 415, { error: 'content_type_must_be_json' });
    return false;
  }
  return true;
}

function requireSameOrigin(request, response) {
  const origin = request.headers.origin;
  const trustedOrigins = [
    env.FRONTEND_ORIGIN,
    env.BETTER_AUTH_URL,
    ...(typeof env.TRUSTED_ORIGINS === 'string' ? env.TRUSTED_ORIGINS.split(',') : [])
  ]
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean)
    .flatMap((trustedOrigin) => {
      try {
        return [new URL(trustedOrigin).origin];
      } catch {
        return [];
      }
    });
  if (!origin || !trustedOrigins.includes(new URL(origin).origin)) {
    sendJson(response, 403, { error: 'invalid_origin' });
    return false;
  }
  return true;
}

function getDeviceHash(value) {
  if (typeof value !== 'string' || !DEVICE_ID_PATTERN.test(value)) return null;
  return crypto.createHmac('sha256', hashSecret).update(value.toLowerCase()).digest('hex');
}

function signFollowUpToken(feedbackId, deviceHash) {
  return crypto.createHmac('sha256', hashSecret).update(`followup:${feedbackId}:${deviceHash}`).digest('hex');
}

function hashPatientPhone(phone) {
  return crypto.createHmac('sha256', hashSecret).update(`patient-phone:${normalizePhoneE164(phone) || phone}`).digest('hex');
}

function sanitizeFollowUpRow(row) {
  if (!row || typeof row !== 'object') return row;
  const phone = typeof row.patient_phone_e164 === 'string' ? row.patient_phone_e164 : '';
  const sanitized = { ...row };
  delete sanitized.patient_phone_e164;
  delete sanitized.patient_phone_hash;
  sanitized.patient_phone_masked = phone ? maskPhoneNumber(phone) : '';
  return sanitized;
}

async function getAdminSession(request, response) {
  const session = await getAuthSession(request.headers);
  if (!session?.user) {
    sendJson(response, 401, { error: 'authentication_required' });
    return null;
  }
  const activity = await validateSessionActivity(session, request, pool);
  if (!activity.valid) {
    sendJson(response, 401, { error: activity.error, message: activity.message });
    return null;
  }
  const result = await pool.query(
    'select 1 from public.feedback_admins where user_id = $1',
    [session.user.id]
  );
  if (result.rowCount === 0) {
    sendJson(response, 403, { error: 'admin_access_required' });
    return null;
  }
  return session;
}

async function checkDevice(deviceId) {
  const deviceHash = getDeviceHash(deviceId);
  if (!deviceHash) return { status: 400, body: { error: 'invalid_device_id' } };
  const result = await pool.query(
    'select submitted_at from public.device_submissions where device_hash = $1',
    [deviceHash]
  );
  if (result.rowCount === 0) return { status: 200, body: { available: true } };
  const submittedAt = new Date(result.rows[0].submitted_at).getTime();
  const retryAfterMs = DAY_MS - (Date.now() - submittedAt);
  if (retryAfterMs <= 0) return { status: 200, body: { available: true } };
  return {
    status: 409,
    body: {
      error: 'duplicate_submission',
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000)
    }
  };
}

async function saveFeedback(body) {
  const deviceHash = getDeviceHash(body.deviceId);
  if (!deviceHash) return { status: 400, body: { error: 'invalid_device_id' } };
  if (!['en', 'fr', 'rw'].includes(body.language)
    || typeof body.departmentId !== 'string'
    || !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
    return { status: 400, body: { error: 'invalid_feedback' } };
  }

  const feedbackText = [body.answers?.q10, body.answers?.q9, body.text, body.comment]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join('\n');

  // Run session check (only if cookies exist) and sentiment analysis in parallel BEFORE opening DB transaction
  const hasCookie = Boolean(body.headers?.cookie);
  const [session, analysis] = await Promise.all([
    hasCookie ? getAuthSession(body.headers) : Promise.resolve(null),
    analyzeFeedback(feedbackText, { language: body.language })
  ]);

  if (session?.user && await getAccountApproval(pool, session.user.id) !== 'approved') {
    return { status: 403, body: { error: 'account_approval_pending' } };
  }

  const client = await pool.connect();
  try {
    await client.query('begin');
    const accepted = await client.query(
      `insert into public.device_submissions (device_hash, submitted_at)
       values ($1, now())
       on conflict (device_hash) do update
         set submitted_at = excluded.submitted_at
         where public.device_submissions.submitted_at <= now() - interval '24 hours'
       returning device_hash`,
      [deviceHash]
    );
    if (accepted.rowCount === 0) {
      await client.query('rollback');
      return await checkDevice(body.deviceId);
    }

    const department = await client.query(
      `select labels from public.feedback_departments
       where id = $1 and is_active = true`,
      [body.departmentId]
    );
    if (department.rowCount === 0) {
      await client.query('rollback');
      return { status: 400, body: { error: 'invalid_department' } };
    }
    const labels = department.rows[0].labels;

    const alertDecision = needsAttention(
      { answers: body.answers, text: feedbackText, language: body.language, departmentName: labels[0] },
      analysis
    );

    const reviewEligible = isReviewEligible(body.answers, analysis, alertDecision);
    const hasPoorAreaRating =
      ['q1', 'q2', 'q7'].some((k) => Number(body.answers?.[k]) >= 3) ||
      (Array.isArray(body.answers?.q6) && body.answers.q6.some((v) => Number(v) !== 11));
    const needsFollowUp = Boolean(alertDecision.flag || (!reviewEligible && hasPoorAreaRating));
    const initialFollowUpStatus = needsFollowUp ? 'pending' : 'none';

    const inserted = await client.query(
      `insert into public.feedback_responses
        (language, department_id, department_name, answers, user_id, sentiment, urgent, urgent_reason, urgent_signals, analysis_source, detected_language, followup_status)
       values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)
       returning id`,
      [
        body.language,
        body.departmentId,
        labels[0],
        JSON.stringify(body.answers),
        session?.user?.id || null,
        analysis.sentiment,
        analysis.urgent,
        analysis.reason,
        JSON.stringify(analysis.signals),
        analysis.analysis_source,
        analysis.language,
        initialFollowUpStatus
      ]
    ).catch(async () => {
      // Fallback if followup_status column is not yet migrated
      return client.query(
        `insert into public.feedback_responses
          (language, department_id, department_name, answers, user_id, sentiment, urgent, urgent_reason, urgent_signals, analysis_source, detected_language)
         values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10, $11)
         returning id`,
        [
          body.language,
          body.departmentId,
          labels[0],
          JSON.stringify(body.answers),
          session?.user?.id || null,
          analysis.sentiment,
          analysis.urgent,
          analysis.reason,
          JSON.stringify(analysis.signals),
          analysis.analysis_source,
          analysis.language
        ]
      );
    });

    const insertedId = inserted.rows[0]?.id || null;

    if (alertDecision.flag) {
      try {
        await queueFeedbackAlerts(client, {
          feedbackId: insertedId,
          departmentId: body.departmentId,
          departmentName: labels[0],
          language: analysis.language || body.language,
          decision: alertDecision,
          answers: body.answers
        });
      } catch (alertQueueErr) {
        console.warn('[ALERT QUEUE WARN]', alertQueueErr.message);
      }
    }

    await recordAuditEvent(client, {
      actorId: session?.user?.id || null,
      action: 'feedback.submitted',
      summary: `Feedback submitted for ${labels[0]}.`,
      targetType: 'feedback',
      targetId: insertedId,
      metadata: {
        departmentId: body.departmentId,
        language: body.language,
        sentiment: analysis.sentiment,
        urgent: analysis.urgent,
        alertFlag: alertDecision.flag,
        alertSeverity: alertDecision.severity,
        needsFollowUp
      }
    });
    await client.query('commit');

    if (alertDecision.flag) {
      // Fire immediate parallel dispatch without delaying the patient's HTTP response.
      void processPendingAlerts(pool, { limit: 10 }).catch((err) =>
        console.warn('[IMMEDIATE ALERT DISPATCH WARN]', err.message)
      );
    }

    return {
      status: 201,
      body: {
        ok: true,
        reviewEligible,
        needsFollowUp,
        ...(needsFollowUp && insertedId ? {
          feedbackId: insertedId,
          followUpToken: signFollowUpToken(insertedId, deviceHash)
        } : {})
      }
    };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

function validateAdminMethod(request, response) {
  if (!['POST', 'PATCH', 'DELETE'].includes(request.method)) {
    response.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return false;
  }
  return requireSameOrigin(request, response);
}

return async function handleNeonApi(request, response, url) {
  const pathname = url.pathname;
  if (await handleApprovalApi(request, response, url, { pool, getAuthSession, env })) return true;

  // ─── InTouch SMS Webhook (Delivery Receipts & Inbound) ─────────────────────
  if (pathname === '/webhooks/intouch') {
    if (request.method === 'POST' || request.method === 'GET') {
      let params = {};
      if (request.method === 'POST') {
        const rawBody = await readRawBody(request);
        try {
          params = JSON.parse(rawBody.toString('utf8'));
        } catch {
          params = Object.fromEntries(new URLSearchParams(rawBody.toString('utf8')));
        }
      } else {
        params = Object.fromEntries(url.searchParams.entries());
      }

      const messageId = params.messageid || params.messageId || params.id || params.message_id;
      const status = (params.status || params.status_description || '').toLowerCase();
      const rawRecipient = params.recipient || params.phone || params.from || '';
      const localPhone = formatIntouchRecipient(rawRecipient);
      const bodyText = (params.message || params.text || '').trim().toLowerCase();

      if (messageId) {
        if (status.includes('deliver') || status === 'success' || status === 'sent') {
          await pool.query(
            `update public.alert_outbox
             set status = 'delivered', delivered_at = now()
             where provider_message_id = $1 and status in ('sent', 'pending')`,
            [String(messageId)]
          ).catch(() => {});
        } else if (status.includes('fail') || status.includes('reject')) {
          await pool.query(
            `update public.alert_outbox
             set status = 'failed', last_error = $1
             where provider_message_id = $2`,
            [`InTouch error: ${status}`, String(messageId)]
          ).catch(() => {});
        }
      }

      // Handle staff reply "OK", "ACK", "DONE" via SMS
      if (isValidIntouchPhone(localPhone) && ['ok', 'ack', 'acknowledged', 'seen', 'done'].includes(bodyText)) {
        const e164Phone = localPhone.startsWith('0') ? '+250' + localPhone.slice(1) : localPhone;
        const latestAlert = await pool.query(
          `select feedback_id from public.alert_outbox
           where (recipient_phone = $1 or recipient_phone = $2)
             and acknowledged_at is null
           order by created_at desc limit 1`,
          [localPhone, e164Phone]
        ).catch(() => ({ rows: [] }));

        const ackFeedbackId = latestAlert.rows[0]?.feedback_id;
        if (ackFeedbackId) {
          await pool.query(
            `update public.alert_outbox
             set status = 'acknowledged',
                 acknowledged_at = now(),
                 acknowledged_by = $1
             where feedback_id = $2 and acknowledged_at is null`,
            [`InTouch SMS (${localPhone})`, ackFeedbackId]
          ).catch(() => {});
        }
      }

      sendJson(response, 200, { ok: true, received: true });
      return true;
    }

    response.setHeader('Allow', 'GET, POST');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  // ─── Serverless / Cron Dispatcher ───────────────────────────────────────────
  if (pathname === '/api/cron/process-alerts') {
    const cronSecret = String(request.headers['x-cron-secret'] || url.searchParams.get('secret') || '');
    const expectedSecret = env.CRON_SECRET || '';
    if (expectedSecret && !timingSafeSecretEqual(cronSecret, expectedSecret)) {
      sendJson(response, 401, { error: 'unauthorized_cron' });
      return true;
    }
    const results = await processPendingAlerts(pool, { limit: 25 });
    const escalated = await processAlertEscalations(pool);
    sendJson(response, 200, { ok: true, ...results, escalated });
    return true;
  }

  // ─── Alert Outbox & Acknowledgement API ──────────────────────────────────────
  if (pathname === '/api/admin/alerts' && request.method === 'GET') {
    if (!await requireApprovedAccount(request, response, pool, getAuthSession)) return true;
    const result = await pool.query(
      `select id, feedback_id, recipient_id, recipient_phone, coalesce(recipient_email, '') as recipient_email, recipient_name,
              department_name, severity,
              coalesce(channel, case when severity in ('critical', 'high') then 'sms' else 'email' end) as channel,
              reason, detected_language, status,
              attempts, last_error, provider_message_id, created_at,
              sent_at, delivered_at, read_at, acknowledged_at, acknowledged_by, escalated_at
       from public.alert_outbox
       order by created_at desc
       limit 200`
    ).catch(async () => {
      return pool.query(
        `select id, feedback_id, recipient_id, recipient_phone, '' as recipient_email, recipient_name,
                department_name, severity, 'sms' as channel,
                reason, detected_language, status,
                attempts, last_error, provider_message_id, created_at,
                sent_at, delivered_at, read_at, acknowledged_at, acknowledged_by, escalated_at
         from public.alert_outbox
         order by created_at desc
         limit 200`
      ).catch(() => ({ rows: [] }));
    });
    sendJson(response, 200, result.rows.map(sanitizeFollowUpRow));
    return true;
  }

  const ackMatch = pathname.match(/^\/api\/admin\/alerts\/([0-9a-f-]+)\/acknowledge$/i);
  if (ackMatch && request.method === 'POST') {
    if (!validateAdminMethod(request, response)) return true;
    const account = await requireApprovedAccount(request, response, pool, getAuthSession);
    if (!account) return true;
    const alertId = ackMatch[1];
    const actorName = account.session.user.name || account.session.user.username || 'Admin Staff';
    const result = await pool.query(
      `update public.alert_outbox
       set status = 'acknowledged',
           acknowledged_at = now(),
           acknowledged_by = $1
       where id = $2 or feedback_id = $2
       returning id, feedback_id`,
      [`Dashboard (${actorName})`, alertId]
    );
    if (result.rowCount === 0) {
      sendJson(response, 404, { error: 'alert_not_found' });
      return true;
    }
    await recordAuditEvent(pool, {
      actorId: account.session.user.id,
      action: 'alert.acknowledged',
      summary: `Manually acknowledged feedback alert ${alertId}.`,
      targetType: 'alert',
      targetId: alertId
    });
    sendJson(response, 200, { ok: true, acknowledged: true });
    return true;
  }

  // ─── Staff Alert Contacts Management ────────────────────────────────────────
  if (pathname === '/api/admin/alert-contacts') {
    if (request.method === 'GET') {
      if (!await requireApprovedAccount(request, response, pool, getAuthSession)) return true;
      // Ensure any active registered user accounts with a phone number appear in the contacts directory
      await pool.query(
        `insert into public.staff_alert_contacts
          (user_id, name, phone_e164, department_id, role, is_duty_manager, alert_enabled, min_severity, target_category, sms_enabled, email_enabled)
         select u.id,
                coalesce(nullif(trim(u.name), ''), '@' || u.username, 'Hospital Staff'),
                trim(u.phone),
                null,
                'Staff',
                false,
                true,
                'normal',
                'all',
                true,
                true
         from public."user" as u
         left join public.feedback_account_approvals as approval on approval.user_id = u.id
         where coalesce(trim(u.phone), '') <> ''
           and coalesce(approval.status, 'pending') not in ('deactivated', 'rejected')
         on conflict (user_id) do nothing`
      ).catch(() => {});

      const result = await pool.query(
        `select c.id,
                c.user_id,
                coalesce(nullif(trim(u.name), ''), c.name) as name,
                case
                  when c.user_id is not null then coalesce(nullif(trim(u.phone), ''), c.phone_e164)
                  else c.phone_e164
                end as phone_e164,
                coalesce(c.email, '') as email,
                c.department_id,
                c.department_name,
                c.role,
                c.is_duty_manager,
                c.alert_enabled,
                c.min_severity,
                coalesce(c.sms_enabled, true) as sms_enabled,
                coalesce(c.email_enabled, true) as email_enabled,
                c.whatsapp_opt_in_at,
                c.sms_opt_in_at,
                c.email_opt_in_at,
                c.created_at
         from public.staff_alert_contacts as c
         left join public."user" as u on u.id = c.user_id
         where c.user_id is null or u.id is not null
         order by c.is_duty_manager desc, c.department_name asc, name asc`
      ).catch(async () => {
        return pool.query(
          `select id, name, phone_e164, coalesce(email, '') as email, department_id, department_name, role,
                  is_duty_manager, alert_enabled, min_severity,
                  coalesce(sms_enabled, true) as sms_enabled, coalesce(email_enabled, true) as email_enabled,
                  whatsapp_opt_in_at, sms_opt_in_at, email_opt_in_at, created_at
           from public.staff_alert_contacts
           order by is_duty_manager desc, department_name asc, name asc`
        ).catch(async () => {
          return pool.query(
            `select id, name, phone_e164, '' as email, department_id, department_name, role,
                    is_duty_manager, alert_enabled, min_severity,
                    true as sms_enabled, true as email_enabled,
                    whatsapp_opt_in_at, null as sms_opt_in_at, null as email_opt_in_at, created_at
             from public.staff_alert_contacts
             order by is_duty_manager desc, department_name asc, name asc`
          ).catch(() => ({ rows: [] }));
        });
      });
      sendJson(response, 200, result.rows);
      return true;
    }

    if (request.method === 'POST') {
      if (!validateAdminMethod(request, response)) return true;
      const session = await getAdminSession(request, response);
      if (!session) return true;
      if (!requireJson(request, response)) return true;
      const body = await readJson(request);

      if (!body.name || typeof body.name !== 'string') {
        sendJson(response, 400, { error: 'invalid_contact_payload', message: 'Contact name is required.' });
        return true;
      }

      let phone = sanitizeE164(body.phone_e164 || '');
      if (phone.startsWith('07') && phone.length === 10) {
        phone = '+250' + phone.slice(1);
      } else if (phone.startsWith('2507') && phone.length === 12) {
        phone = '+' + phone;
      } else if (phone.startsWith('7') && phone.length === 9) {
        phone = '+250' + phone;
      }
      const email = (body.email || '').trim();

      if (!phone && !email) {
        sendJson(response, 400, { error: 'invalid_contact_payload', message: 'At least a phone number (for SMS) or email address (for Email alerts) is required.' });
        return true;
      }

      if (phone && !isValidE164(phone) && !isValidIntouchPhone(phone)) {
        sendJson(response, 400, { error: 'invalid_e164_phone', message: 'Phone must be a valid Rwanda number (078...) or international E.164 format (+250...).' });
        return true;
      }

      if (email && !isValidEmail(email)) {
        sendJson(response, 400, { error: 'invalid_email', message: 'Please enter a valid email address.' });
        return true;
      }

      const optIn = body.opt_in !== false ? new Date().toISOString() : null;
      const minSeverity = ['normal', 'high', 'critical'].includes(body.min_severity) ? body.min_severity : 'normal';
      const targetCategory = 'all';

      let deptName = null;
      if (body.department_id) {
        const dRes = await pool.query('select labels from public.feedback_departments where id = $1', [body.department_id]);
        deptName = dRes.rows[0]?.labels?.[0] || null;
      }

      const smsEnabled = body.sms_enabled !== false;
      const emailEnabled = body.email_enabled !== false;

      let contactId = body.id;
      if (contactId) {
        // Update existing contact and keep any linked user account phone in sync
        const updatedContact = await pool.query(
          `update public.staff_alert_contacts
           set name = $1, phone_e164 = $2, email = $3, department_id = $4, department_name = $5,
               role = $6, is_duty_manager = $7, alert_enabled = $8, min_severity = $9,
               sms_enabled = $10, email_enabled = $11, target_category = $12,
               sms_opt_in_at = coalesce(sms_opt_in_at, $13::timestamptz),
               email_opt_in_at = coalesce(email_opt_in_at, $13::timestamptz),
               updated_at = now()
           where id = $14
           returning id, user_id`,
          [
            body.name.trim(),
            phone,
            email || null,
            body.department_id || null,
            deptName,
            (body.role || 'staff').trim(),
            Boolean(body.is_duty_manager),
            body.alert_enabled !== false,
            minSeverity,
            smsEnabled,
            emailEnabled,
            targetCategory,
            optIn,
            contactId
          ]
        ).catch(async () => {
          // Fallback if target_category column not yet migrated
          return pool.query(
            `update public.staff_alert_contacts
             set name = $1, phone_e164 = $2, email = $3, department_id = $4, department_name = $5,
                 role = $6, is_duty_manager = $7, alert_enabled = $8, min_severity = $9,
                 sms_enabled = $10, email_enabled = $11,
                 sms_opt_in_at = coalesce(sms_opt_in_at, $12::timestamptz),
                 email_opt_in_at = coalesce(email_opt_in_at, $12::timestamptz),
                 updated_at = now()
             where id = $13
             returning id, user_id`,
            [
              body.name.trim(),
              phone,
              email || null,
              body.department_id || null,
              deptName,
              (body.role || 'staff').trim(),
              Boolean(body.is_duty_manager),
              body.alert_enabled !== false,
              minSeverity,
              smsEnabled,
              emailEnabled,
              optIn,
              contactId
            ]
          ).catch(async () => {
            // Fallback if email columns not yet migrated
            return pool.query(
              `update public.staff_alert_contacts
               set name = $1, phone_e164 = $2, department_id = $3, department_name = $4,
                   role = $5, is_duty_manager = $6, alert_enabled = $7, min_severity = $8,
                   updated_at = now()
               where id = $9
               returning id`,
              [body.name.trim(), phone, body.department_id || null, deptName, (body.role || 'staff').trim(), Boolean(body.is_duty_manager), body.alert_enabled !== false, minSeverity, contactId]
            );
          });
        });

        const linkedUserId = updatedContact?.rows?.[0]?.user_id;
        if (linkedUserId) {
          await pool.query(
            'update public."user" set phone = $1 where id = $2',
            [phone || '', linkedUserId]
          ).catch(() => {});
        }
        await syncOutboxRecipientPhone(pool, contactId, body.alert_enabled !== false ? phone : '', body.name.trim());
      } else {
        // Insert new contact
        const inserted = await pool.query(
          `insert into public.staff_alert_contacts
            (name, phone_e164, email, department_id, department_name, role, is_duty_manager, alert_enabled, min_severity, sms_enabled, email_enabled, target_category, sms_opt_in_at, email_opt_in_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz, $13::timestamptz)
           returning id`,
          [
            body.name.trim(),
            phone,
            email || null,
            body.department_id || null,
            deptName,
            (body.role || 'staff').trim(),
            Boolean(body.is_duty_manager),
            body.alert_enabled !== false,
            minSeverity,
            smsEnabled,
            emailEnabled,
            targetCategory,
            optIn
          ]
        ).catch(async () => {
          // Fallback if target_category not yet migrated
          return pool.query(
            `insert into public.staff_alert_contacts
              (name, phone_e164, email, department_id, department_name, role, is_duty_manager, alert_enabled, min_severity, sms_enabled, email_enabled, sms_opt_in_at, email_opt_in_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz, $12::timestamptz)
             returning id`,
            [
              body.name.trim(),
              phone,
              email || null,
              body.department_id || null,
              deptName,
              (body.role || 'staff').trim(),
              Boolean(body.is_duty_manager),
              body.alert_enabled !== false,
              minSeverity,
              smsEnabled,
              emailEnabled,
              optIn
            ]
          ).catch(async () => {
            return pool.query(
              `insert into public.staff_alert_contacts
                (name, phone_e164, department_id, department_name, role, is_duty_manager, alert_enabled, min_severity, whatsapp_opt_in_at)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)
               returning id`,
              [body.name.trim(), phone, body.department_id || null, deptName, (body.role || 'staff').trim(), Boolean(body.is_duty_manager), body.alert_enabled !== false, minSeverity, optIn]
            );
          });
        });
        contactId = inserted.rows[0]?.id;
      }

      await recordAuditEvent(pool, {
        actorId: session.user.id,
        action: body.id ? 'alert_contact.updated' : 'alert_contact.created',
        summary: `${body.id ? 'Updated' : 'Created'} alert contact for ${body.name} (${phone}).`,
        targetType: 'alert_contact',
        targetId: contactId
      });

      sendJson(response, body.id ? 200 : 201, { ok: true, id: contactId });
      return true;
    }
  }

  const contactTestMatch = pathname.match(/^\/api\/admin\/alert-contacts\/([0-9a-f-]+)\/test$/i);
  if (contactTestMatch && request.method === 'POST') {
    if (!validateAdminMethod(request, response)) return true;
    const session = await getAdminSession(request, response);
    if (!session) return true;
    const contactId = contactTestMatch[1];
    const cRes = await pool.query('select * from public.staff_alert_contacts where id = $1', [contactId]);
    if (cRes.rowCount === 0) {
      sendJson(response, 404, { error: 'contact_not_found' });
      return true;
    }
    const contact = cRes.rows[0];
    const targetChannel = (contact.phone_e164 && contact.sms_enabled !== false) ? 'sms' : 'email';
    try {
      const testResult = await sendAlert(contact, {
        severity: targetChannel === 'sms' ? 'high' : 'normal',
        channel: targetChannel,
        departmentName: contact.department_name || 'DMCH Testing',
        reason: 'Test verification alert dispatched from DMCH Admin Dashboard',
        language: 'en'
      });
      await recordAuditEvent(pool, {
        actorId: session.user.id,
        action: 'alert_contact.test_dispatched',
        summary: `Sent test ${targetChannel.toUpperCase()} alert to ${contact.name} (${targetChannel === 'sms' ? contact.phone_e164 : contact.email}).`,
        targetType: 'alert_contact',
        targetId: contactId,
        metadata: { messageId: testResult.messageId, dryRun: testResult.dryRun, channel: targetChannel }
      });
      sendJson(response, 200, { ok: true, test: true, result: testResult, channel: targetChannel });
    } catch (sendErr) {
      sendJson(response, 502, { error: 'test_alert_failed', message: sendErr.message });
    }
    return true;
  }

  const contactDeleteMatch = pathname.match(/^\/api\/admin\/alert-contacts\/([0-9a-f-]+)$/i);
  if (contactDeleteMatch && request.method === 'DELETE') {
    if (!validateAdminMethod(request, response)) return true;
    const session = await getAdminSession(request, response);
    if (!session) return true;
    const contactId = contactDeleteMatch[1];
    const deleted = await pool.query('delete from public.staff_alert_contacts where id = $1 returning name', [contactId]);
    if (deleted.rowCount === 0) {
      sendJson(response, 404, { error: 'contact_not_found' });
      return true;
    }
    await recordAuditEvent(pool, {
      actorId: session.user.id,
      action: 'alert_contact.deleted',
      summary: `Deleted alert contact ${deleted.rows[0].name}.`,
      targetType: 'alert_contact',
      targetId: contactId
    });
    sendJson(response, 200, { ok: true, deleted: true });
    return true;
  }


  if (pathname === '/api/check') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!requireJson(request, response)) return true;
    const body = await readJson(request);
    const result = await checkDevice(body.deviceId);
    sendJson(response, result.status, result.body);
    return true;
  }

  if (pathname === '/api/submit') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!requireJson(request, response) || !requireSameOrigin(request, response)) return true;
    const body = await readJson(request);
    const result = await saveFeedback({ ...body, headers: request.headers });
    sendJson(response, result.status, result.body);
    return true;
  }

  // ─── Patient Optional Follow-Up Phone Capture (Dissatisfied Submissions) ────
  if (pathname === '/api/feedback/follow-up-phone') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!requireJson(request, response) || !requireSameOrigin(request, response)) return true;
    const body = await readJson(request);
    const feedbackId = typeof body?.feedbackId === 'string' ? body.feedbackId.trim() : '';
    const deviceHash = getDeviceHash(body?.deviceId);
    const followUpToken = typeof body?.followUpToken === 'string' ? body.followUpToken.trim() : '';
    const rawPhone = typeof body?.phone === 'string' ? body.phone.trim() : '';

    if (!UUID_PATTERN.test(feedbackId) || !deviceHash || !followUpToken) {
      sendJson(response, 400, { error: 'invalid_followup_request' });
      return true;
    }

    const expectedToken = signFollowUpToken(feedbackId, deviceHash);
    if (!timingSafeSecretEqual(followUpToken, expectedToken)) {
      sendJson(response, 403, { error: 'invalid_followup_token' });
      return true;
    }

    const phone = normalizePhoneE164(rawPhone);
    if (!phone || (!isValidIntouchPhone(phone) && !isValidE164(phone))) {
      sendJson(response, 400, {
        error: 'invalid_phone',
        message: 'Please provide a valid Rwandan mobile number (078/079/072/073) or international (+250...) number.'
      });
      return true;
    }

    const updated = await pool.query(
      `update public.feedback_responses
       set patient_phone_e164 = $1,
           patient_phone_hash = $2,
           patient_followup_opt_in = true,
           followup_status = case when followup_status = 'none' then 'pending' else followup_status end
       where id = $3
       returning id`,
      [phone, hashPatientPhone(phone), feedbackId]
    );
    if (updated.rowCount === 0) {
      sendJson(response, 404, { error: 'response_not_found' });
      return true;
    }

    const maskedPhone = maskPhoneNumber(phone);
    await recordAuditEvent(pool, {
      actorId: null,
      action: 'feedback.patient_followup_opted_in',
      summary: `Patient opted into SMS follow-up updates (${maskedPhone}).`,
      targetType: 'feedback',
      targetId: feedbackId,
      metadata: { maskedPhone }
    });

    sendJson(response, 200, { ok: true, saved: true, maskedPhone });
    return true;
  }

  // ─── Approved Account Holders List (for Committee Case Assignment) ─────────
  if (pathname === '/api/dashboard/assignees') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!await requireApprovedAccount(request, response, pool, getAuthSession)) return true;
    const result = await pool.query(
      `select auth_user.id, auth_user.name, auth_user.username
       from public."user" as auth_user
       left join public.feedback_account_approvals as approval on approval.user_id = auth_user.id
       left join public.feedback_admins as admin on admin.user_id = auth_user.id
       where (approval.status = 'approved' or admin.user_id is not null)
         and coalesce(approval.status, 'pending') <> 'deactivated'
       order by auth_user.name asc, auth_user.username asc`
    );
    sendJson(response, 200, { assignees: result.rows });
    return true;
  }

  // ─── Committee Discussion, AI Brief/Analysis & Patient Follow-Up SMS ────────
  const followUpActionMatch = pathname.match(/^\/api\/responses\/([0-9a-f-]+)\/followup\/(brief|discuss|analyze|send)$/i);
  if (followUpActionMatch) {
    const responseId = followUpActionMatch[1];
    const action = followUpActionMatch[2].toLowerCase();
    const expectedMethod = action === 'discuss' ? 'PATCH' : 'POST';
    if (request.method !== expectedMethod) {
      response.setHeader('Allow', expectedMethod);
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!validateAdminMethod(request, response)) return true;
    const account = await requireApprovedAccount(request, response, pool, getAuthSession);
    if (!account) return true;
    if (!UUID_PATTERN.test(responseId)) {
      sendJson(response, 400, { error: 'invalid_response_id' });
      return true;
    }
    if (!requireJson(request, response)) return true;
    const body = await readJson(request);

    const existingRes = await pool.query(
      `select ${responseFieldsWithFollowUp}
       from public.feedback_responses
       where id = $1`,
      [responseId]
    );
    if (existingRes.rowCount === 0) {
      sendJson(response, 404, { error: 'response_not_found' });
      return true;
    }
    const feedbackRow = existingRes.rows[0];
    const actorName = account.session.user.name || account.session.user.username || 'Account Holder';
    const assignedToUserId = typeof body?.assignedToUserId === 'string' && body.assignedToUserId.trim()
      ? body.assignedToUserId.trim()
      : (feedbackRow.assigned_to_user_id || account.session.user.id);
    const assignedToName = typeof body?.assignedToName === 'string' && body.assignedToName.trim()
      ? body.assignedToName.trim()
      : (feedbackRow.assigned_to_name || actorName);
    const geminiOptions = {
      apiKey: env.GEMINI_API_KEY || process.env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || process.env.GEMINI_MODEL,
      redactBeforeLlm: env.REDACT_BEFORE_LLM ?? process.env.REDACT_BEFORE_LLM
    };

    if (action === 'brief') {
      const committeeNotes = typeof body?.committeeNotes === 'string'
        ? body.committeeNotes.trim()
        : (feedbackRow.committee_notes || '');
      const briefResult = await generateAssigneeBrief(feedbackRow, {
        ...geminiOptions,
        assigneeName: assignedToName,
        committeeMessage: committeeNotes
      });

      const updated = await pool.query(
        `update public.feedback_responses
         set assigned_to_user_id = $1,
             assigned_to_name = $2,
             ai_brief = $3,
             committee_notes = coalesce(nullif($4, ''), committee_notes),
             followup_status = case when followup_status = 'none' then 'pending' else followup_status end
         where id = $5
         returning ${responseFieldsWithFollowUp}`,
        [assignedToUserId, assignedToName, briefResult.brief, committeeNotes, responseId]
      );

      sendJson(response, 200, {
        ok: true,
        ...briefResult,
        feedback: sanitizeFollowUpRow(updated.rows[0])
      });
      return true;
    }

    if (action === 'discuss' || action === 'analyze') {
      const committeeNotes = typeof body?.committeeNotes === 'string'
        ? body.committeeNotes.trim()
        : (feedbackRow.committee_notes || '').trim();

      if (action === 'analyze' && !committeeNotes) {
        sendJson(response, 400, {
          error: 'committee_notes_required',
          message: 'Please enter the committee discussion summary or message before running AI analysis.'
        });
        return true;
      }

      const markDiscussed = action === 'discuss' || body?.markDiscussed === true;
      let analysis = null;
      let briefForAssignee = feedbackRow.ai_brief || '';
      let draftSms = feedbackRow.followup_sms_draft || '';

      if (committeeNotes) {
        analysis = await analyzeCommitteeResponse(feedbackRow, {
          ...geminiOptions,
          assigneeName: assignedToName,
          committeeMessage: committeeNotes
        });
        briefForAssignee = analysis.briefForAssignee;
        draftSms = analysis.draftSms;
      } else {
        const briefOnly = await generateAssigneeBrief(feedbackRow, {
          ...geminiOptions,
          assigneeName: assignedToName
        });
        briefForAssignee = briefOnly.brief;
      }

      const updated = await pool.query(
        `update public.feedback_responses
         set assigned_to_user_id = $1,
             assigned_to_name = $2,
             committee_notes = $3,
             ai_brief = $4,
             ai_response_analysis = coalesce($5::jsonb, ai_response_analysis),
             followup_sms_draft = coalesce(nullif($6, ''), followup_sms_draft),
             followup_status = case
               when followup_status = 'sent' then 'sent'
               when $7::boolean then 'discussed'
               when followup_status = 'none' then 'pending'
               else followup_status
             end,
             discussed_at = case when $7::boolean then coalesce(discussed_at, now()) else discussed_at end,
             discussed_by = case when $7::boolean then $8 else discussed_by end
         where id = $9
         returning ${responseFieldsWithFollowUp}`,
        [
          assignedToUserId,
          assignedToName,
          committeeNotes,
          briefForAssignee,
          analysis ? JSON.stringify(analysis) : null,
          draftSms,
          markDiscussed,
          actorName,
          responseId
        ]
      );

      if (markDiscussed) {
        await recordAuditEvent(pool, {
          actorId: account.session.user.id,
          action: 'feedback.marked_discussed',
          summary: `Marked ${feedbackRow.department_name || 'OPD'} feedback as discussed (assigned to ${assignedToName}).`,
          targetType: 'feedback',
          targetId: responseId,
          metadata: { assignedToUserId, assignedToName, hasAnalysis: Boolean(analysis) }
        });
      }

      const row = updated.rows[0];
      sendJson(response, 200, {
        ok: true,
        briefForAssignee,
        analysis,
        draftSms: row.followup_sms_draft || draftSms,
        canSendSms: Boolean(row.patient_phone_e164),
        maskedPhone: row.patient_phone_e164 ? maskPhoneNumber(row.patient_phone_e164) : '',
        feedback: sanitizeFollowUpRow(row)
      });
      return true;
    }

    if (action === 'send') {
      const patientPhone = (feedbackRow.patient_phone_e164 || '').trim();
      if (!patientPhone) {
        sendJson(response, 400, {
          error: 'no_patient_phone',
          message: 'This patient did not leave a phone number for follow-up SMS.'
        });
        return true;
      }

      const smsText = typeof body?.smsText === 'string' && body.smsText.trim()
        ? body.smsText.trim()
        : (feedbackRow.followup_sms_draft || '').trim();
      if (!smsText) {
        sendJson(response, 400, {
          error: 'empty_sms_text',
          message: 'Follow-up SMS message cannot be empty.'
        });
        return true;
      }

      const committeeNotes = typeof body?.committeeNotes === 'string' && body.committeeNotes.trim()
        ? body.committeeNotes.trim()
        : (feedbackRow.committee_notes || '');

      const rawDryRun = env.ALERTS_DRY_RUN ?? process.env.ALERTS_DRY_RUN;
      const isDryRun = rawDryRun !== 'false' && rawDryRun !== '0';

      let sendResult;
      try {
        sendResult = await sendPatientFollowUpSms(patientPhone, smsText, {
          dryRun: isDryRun,
          username: env.INTOUCH_SMS_USERNAME || process.env.INTOUCH_SMS_USERNAME,
          password: env.INTOUCH_SMS_PASSWORD || process.env.INTOUCH_SMS_PASSWORD,
          sender: env.INTOUCH_SMS_SENDER || process.env.INTOUCH_SMS_SENDER,
          baseUrl: env.BETTER_AUTH_URL || process.env.BETTER_AUTH_URL
        });
      } catch (smsErr) {
        sendJson(response, 502, {
          error: 'patient_sms_failed',
          message: smsErr.message || 'Could not dispatch patient follow-up SMS.'
        });
        return true;
      }

      const updated = await pool.query(
        `update public.feedback_responses
         set assigned_to_user_id = $1,
             assigned_to_name = $2,
             committee_notes = coalesce(nullif($3, ''), committee_notes),
             followup_status = 'sent',
             discussed_at = coalesce(discussed_at, now()),
             discussed_by = coalesce(discussed_by, $4),
             followup_sms_draft = $5,
             followup_sms_text = $5,
             followup_sent_at = now(),
             followup_sent_by = $4,
             followup_message_id = $6
         where id = $7
         returning ${responseFieldsWithFollowUp}`,
        [
          assignedToUserId,
          assignedToName,
          committeeNotes,
          actorName,
          sendResult.text,
          sendResult.messageId,
          responseId
        ]
      );

      const maskedPhone = maskPhoneNumber(patientPhone);
      await recordAuditEvent(pool, {
        actorId: account.session.user.id,
        action: 'feedback.patient_followup_sent',
        summary: `Sent follow-up SMS to patient (${maskedPhone}) for ${feedbackRow.department_name || 'OPD'} feedback.`,
        targetType: 'feedback',
        targetId: responseId,
        metadata: {
          maskedPhone,
          assignedToName,
          messageId: sendResult.messageId,
          dryRun: sendResult.dryRun
        }
      });

      sendJson(response, 200, {
        ok: true,
        sent: true,
        dryRun: sendResult.dryRun,
        messageId: sendResult.messageId,
        maskedPhone,
        smsText: sendResult.text,
        feedback: sanitizeFollowUpRow(updated.rows[0])
      });
      return true;
    }
  }

  if (pathname === '/api/admin/audit') {
    if (request.method === 'POST') {
      if (!validateAdminMethod(request, response)) return true;
      const account = await requireApprovedAccount(request, response, pool, getAuthSession);
      if (!account) return true;
      if (!requireJson(request, response)) return true;
      const body = await readJson(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || !['full', 'departments', 'patients', 'visuals', 'executive'].includes(body.type)
        || !['csv', 'xlsx', 'pptx'].includes(body.format)) {
        sendJson(response, 400, { error: 'invalid_report_export' });
        return true;
      }
      await recordAuditEvent(pool, {
        actorId: account.session.user.id,
        action: 'report.exported',
        summary: `Exported the ${body.type} report as ${body.format.toUpperCase()}.`,
        targetType: 'report',
        targetId: body.type,
        metadata: { format: body.format }
      });
      sendJson(response, 201, { ok: true });
      return true;
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET, POST');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!await requireApprovedAccount(request, response, pool, getAuthSession)) return true;
    const result = await pool.query(
      `select audit_entry.id, audit_entry.created_at, audit_entry.action, audit_entry.summary,
              audit_entry.target_type, audit_entry.target_id, audit_entry.metadata,
              case
                when audit_entry.actor_user_id is null then 'Anonymous patient'
                else coalesce(auth_user.name, auth_user.username, 'Former account')
              end as actor,
              target_user.name as target_name,
              target_user.username as target_username
       from public.feedback_audit_events as audit_entry
       left join public."user" as auth_user on auth_user.id = audit_entry.actor_user_id
       left join public."user" as target_user on target_user.id = audit_entry.target_id and audit_entry.target_type = 'account'
       order by audit_entry.created_at desc, audit_entry.id desc
       limit 500`
    );
    sendJson(response, 200, result.rows);
    return true;
  }

  if (pathname === '/api/departments' && request.method === 'GET') {
    const includeInactive = url.searchParams.get('all') === '1';
    if (includeInactive && !await requireApprovedAccount(request, response, pool, getAuthSession)) return true;
    const result = await pool.query(
      `select id, labels, is_active, sort_order
       from public.feedback_departments
       ${includeInactive ? '' : 'where is_active = true'}
       order by sort_order asc`
    );
    sendJson(response, 200, result.rows);
    return true;
  }

  const responseMatch = pathname.match(/^\/api\/responses\/([0-9a-f-]+)$/i);
  if (responseMatch && request.method === 'DELETE') {
    if (!validateAdminMethod(request, response)) return true;
    const session = await getAdminSession(request, response);
    if (!session) return true;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(responseMatch[1])) {
      sendJson(response, 400, { error: 'invalid_response_id' });
      return true;
    }
    const client = await pool.connect();
    try {
      await client.query('begin');
      const result = await client.query(
        'delete from public.feedback_responses where id = $1 returning id',
        [responseMatch[1]]
      );
      if (result.rowCount === 0) {
        await client.query('rollback');
        sendJson(response, 404, { error: 'response_not_found' });
        return true;
      }
      await recordAuditEvent(client, {
        actorId: session.user.id,
        action: 'feedback.deleted',
        summary: 'Deleted a feedback submission.',
        targetType: 'feedback',
        targetId: result.rows[0].id
      });
      await client.query('commit');
      sendJson(response, 200, { ok: true, id: result.rows[0].id });
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return true;
  }

  if (pathname === '/api/responses' && request.method === 'DELETE') {
    if (!validateAdminMethod(request, response)) return true;
    const session = await getAdminSession(request, response);
    if (!session) return true;
    const client = await pool.connect();
    try {
      await client.query('begin');
      const result = await client.query('delete from public.feedback_responses');
      await recordAuditEvent(client, {
        actorId: session.user.id,
        action: 'feedback.cleared',
        summary: `Cleared ${result.rowCount} feedback submissions.`,
        targetType: 'feedback',
        metadata: { count: result.rowCount }
      });
      await client.query('commit');
      sendJson(response, 200, { ok: true, deleted: result.rowCount });
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    return true;
  }

  if (pathname === '/api/responses' && request.method === 'GET') {
    if (!await requireApprovedAccount(request, response, pool, getAuthSession)) return true;
    const result = await pool.query(
      `select ${responseFieldsWithFollowUp} from public.feedback_responses
       order by submitted_at asc`
    ).catch(async () => {
      return pool.query(
        `select ${responseFields} from public.feedback_responses
         order by submitted_at asc`
      );
    });
    sendJson(response, 200, result.rows);
    return true;
  }

  if (pathname === '/api/my-responses' && request.method === 'GET') {
    const session = await getAuthSession(request.headers);
    if (!session?.user) {
      sendJson(response, 401, { error: 'authentication_required' });
      return true;
    }
    const approvalStatus = await getAccountApproval(pool, session.user.id);
    if (approvalStatus !== 'approved') {
      sendJson(response, 403, { error: 'account_approval_pending', status: approvalStatus });
      return true;
    }
    const result = await pool.query(
      `select ${responseFields} from public.feedback_responses
       where user_id = $1 order by submitted_at desc`,
      [session.user.id]
    );
    sendJson(response, 200, result.rows);
    return true;
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!validateAdminMethod(request, response)) return true;
    const adminSession = await getAdminSession(request, response);
    if (!adminSession) return true;
    if (request.method !== 'DELETE' && !requireJson(request, response)) return true;
    const body = request.method === 'DELETE' ? {} : await readJson(request);

    if (pathname === '/api/admin/departments' && request.method === 'POST') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 120) {
        sendJson(response, 400, { error: 'invalid_department_name' });
        return true;
      }
      const id = `x${crypto.randomUUID().replace(/-/g, '')}`;
      const client = await pool.connect();
      let result;
      try {
        await client.query('begin');
        result = await client.query(
          `insert into public.feedback_departments (id, labels, sort_order)
           values ($1, $2::jsonb, coalesce((select max(sort_order) + 1 from public.feedback_departments), 0))
           returning id, labels, is_active, sort_order`,
          [id, JSON.stringify([name, name, name])]
        );
        await recordAuditEvent(client, {
          actorId: adminSession.user.id,
          action: 'department.created',
          summary: `Added the ${name} service.`,
          targetType: 'department',
          targetId: id
        });
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      sendJson(response, 201, result.rows[0]);
      return true;
    }

    const departmentMatch = pathname.match(/^\/api\/admin\/departments\/([a-zA-Z0-9_-]+)$/);
    if (departmentMatch && request.method === 'PATCH') {
      if (typeof body.active !== 'boolean') {
        sendJson(response, 400, { error: 'invalid_department_status' });
        return true;
      }
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await client.query(
          `update public.feedback_departments set is_active = $2 where id = $1
           returning id, labels, is_active, sort_order`,
          [departmentMatch[1], body.active]
        );
        if (result.rowCount === 0) {
          await client.query('rollback');
          sendJson(response, 404, { error: 'department_not_found' });
          return true;
        }
        const label = result.rows[0].labels[0];
        await recordAuditEvent(client, {
          actorId: adminSession.user.id,
          action: body.active ? 'department.activated' : 'department.deactivated',
          summary: `${body.active ? 'Restored' : 'Deactivated'} the ${label} service.`,
          targetType: 'department',
          targetId: departmentMatch[1]
        });
        await client.query('commit');
        sendJson(response, 200, result.rows[0]);
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (departmentMatch && request.method === 'DELETE') {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await client.query(
          'delete from public.feedback_departments where id = $1 returning id, labels',
          [departmentMatch[1]]
        );
        if (result.rowCount === 0) {
          await client.query('rollback');
          sendJson(response, 404, { error: 'department_not_found' });
          return true;
        }
        const label = result.rows[0].labels[0];
        await recordAuditEvent(client, {
          actorId: adminSession.user.id,
          action: 'department.deleted',
          summary: `Deleted the ${label} service.`,
          targetType: 'department',
          targetId: departmentMatch[1]
        });
        await client.query('commit');
        sendJson(response, 200, { deleted: true, id: departmentMatch[1] });
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/admin/demo' && request.method === 'POST') {
      const result = await pool.query('select id, labels from public.feedback_departments where is_active = true');
      if (!result.rows.length) {
        sendJson(response, 409, { error: 'no_active_departments' });
        return true;
      }
      const choices = ['Great service', 'Waiting time was too long', 'Clean and calm environment', 'Please add more parking', 'Doctor was very patient and professional', ''];
      const client = await pool.connect();
      try {
        await client.query('begin');
        for (let index = 0; index < 60; index += 1) {
          const department = result.rows[Math.floor(Math.random() * result.rows.length)];
          const pick = (count) => Math.floor(Math.random() ** 1.8 * count);
          const answers = {
            cat: Math.random() > 0.45 ? 0 : 1,
            time: pick(3),
            q1: pick(5),
            q2: pick(5),
            q3: pick(5),
            q4: [pick(12)],
            q5: pick(3),
            q6: [pick(12)],
            q7: pick(5),
            q8: pick(5),
            q10: choices[pick(choices.length)]
          };
          const demoLang = ['rw', 'en', 'fr'][pick(3)];
          const demoAnalysis = await analyzeFeedback(answers.q10 || '', { language: demoLang });
          await client.query(
            `insert into public.feedback_responses
              (submitted_at, language, department_id, department_name, answers, is_demo, sentiment, urgent, urgent_reason, urgent_signals, analysis_source, detected_language)
             values (now() - ($1 * interval '1 millisecond'), $2, $3, $4, $5::jsonb, true, $6, $7, $8, $9::jsonb, $10, $11)`,
            [
              Math.random() * 2_592_000_000,
              demoLang,
              department.id,
              department.labels[0],
              JSON.stringify(answers),
              demoAnalysis.sentiment,
              demoAnalysis.urgent,
              demoAnalysis.reason,
              JSON.stringify(demoAnalysis.signals),
              demoAnalysis.analysis_source,
              demoAnalysis.language
            ]
          );
        }
        await recordAuditEvent(client, {
          actorId: adminSession.user.id,
          action: 'feedback.demo_added',
          summary: 'Added 60 demo feedback submissions.',
          targetType: 'feedback',
          metadata: { count: 60 }
        });
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      sendJson(response, 201, { ok: true });
      return true;
    }

    if (pathname === '/api/admin/demo' && request.method === 'DELETE') {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await client.query('delete from public.feedback_responses where is_demo = true');
        await recordAuditEvent(client, {
          actorId: adminSession.user.id,
          action: 'feedback.demo_removed',
          summary: `Removed ${result.rowCount} demo feedback submissions.`,
          targetType: 'feedback',
          metadata: { count: result.rowCount }
        });
        await client.query('commit');
        sendJson(response, 200, { ok: true, deleted: result.rowCount });
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

  }

  sendJson(response, 404, { error: 'not_found' });
  return pathname.startsWith('/api/');
};
}

const defaultApiHandler = (pool && process.env.DMC_DEVICE_HASH_SECRET)
  ? createNeonApiHandler({ pool, getAuthSession, env: process.env })
  : null;

export async function handleNeonApi(request, response, url) {
  if (!defaultApiHandler) {
    throw new Error('Default Neon API handler is not initialized.');
  }
  return defaultApiHandler(request, response, url);
}

export { authNodeHandler, pool, startAlertWorker, stopAlertWorker };
