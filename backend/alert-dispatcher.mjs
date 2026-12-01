/**
 * alert-dispatcher.mjs
 * Implements the transactional Outbox Pattern, InTouch SMS and Nodemailer Email routing,
 * retry backoff, deduplication, rate-limiting, and escalation for hospital patient feedback.
 *
 * ROUTING RULES:
 * - Immediate Attention (Severity 'critical' or 'high'): Dispatches direct SMS via InTouch SMS (Rwanda).
 * - Normal Attention (Negative sentiment, no immediate clinical harm): Dispatches Email via Nodemailer.
 * - Positive or Neutral: No immediate alert dispatched.
 */

import { sendIntouchSms, isValidIntouchPhone, isValidE164, sanitizeE164, formatIntouchRecipient, extractFeedbackSummary } from './services/intouch.js';
import { sendAlertEmail, isValidEmail } from './services/mailer.js';
import { normalizePhoneE164 } from './services/contact-sync.mjs';
import { recordAuditEvent } from './audit-log.mjs';

export const BACKOFF_SCHEDULE_MINUTES = [1, 5, 15, 30, 60];
export const RATE_LIMIT_WINDOW_MINUTES = 30;

export function calculateRetryBackoff(attempt) {
  const index = Math.max(0, Math.min(Math.max(1, attempt) - 1, BACKOFF_SCHEDULE_MINUTES.length - 1));
  return BACKOFF_SCHEDULE_MINUTES[index] * 60 * 1000;
}

/**
 * Unified dispatch interface.
 * Routes to InTouch SMS or Nodemailer Email based on payload severity and channel.
 *
 * @param {object} recipient Staff contact { id, name, phone_e164, email }
 * @param {object} payload Alert details { feedbackId, severity, departmentName, reason, language, dashboardUrl, channel, provider }
 * @returns {Promise<{ ok: boolean, messageId?: string, dryRun?: boolean, error?: string }>}
 */
export async function sendAlert(recipient, payload = {}, options = {}) {
  const severity = payload.severity || 'normal';
  const isImmediateAttention = severity === 'critical' || severity === 'high';
  const channel = payload.channel || (isImmediateAttention ? 'sms' : 'email');

  if (channel === 'email') {
    return sendAlertEmail(recipient, payload, options);
  }

  return sendIntouchSms(recipient, payload, options);
}

/**
 * Inserts pending alert outbox rows inside the feedback transaction.
 *
 * @param {object} client Database client with active transaction
 * @param {object} params
 * @param {string} params.feedbackId UUID of feedback row
 * @param {string} params.departmentId ID of department
 * @param {string} params.departmentName Name of department
 * @param {string} params.language Language of feedback
 * @param {object} params.decision Result from alertRules.needsAttention()
 * @returns {Promise<number>} Number of queued alert rows
 */
export async function queueFeedbackAlerts(client, {
  feedbackId,
  departmentId,
  departmentName,
  language = 'en',
  decision,
  answers = {},
  metadata = {}
}) {
  if (!decision || !decision.flag) return 0;
  if (!client || typeof client.query !== 'function') return 0;

  const severity = decision.severity || 'normal';
  const reason = decision.reasons?.[0] || 'Patient feedback requires review';

  const surveySummary = extractFeedbackSummary(answers);
  const alertMetadata = {
    ...(metadata || {}),
    ...surveySummary,
    ...(answers && typeof answers === 'object' ? { answers } : {})
  };

  // Immediate attention ('critical' | 'high') -> INTOUCH SMS (Rwanda)
  // Normal attention ('normal') -> NODEMAILER EMAIL (falls back to SMS when staff only have phone numbers configured)
  const isImmediateAttention = severity === 'critical' || severity === 'high';
  let channel = isImmediateAttention ? 'sms' : 'email';
  let provider = isImmediateAttention ? (process.env.SMS_PROVIDER || 'intouch') : 'nodemailer';

  // Ensure any registered active user accounts with a phone number have a synced contact row
  await client.query(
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
  ).catch(() => { });

  // 1. Fetch ALL eligible active staff contacts (no category filtering; always resolve live user account phone)
  const contactsResult = await client.query(
    `select c.id,
            c.user_id,
            coalesce(nullif(trim(u.name), ''), c.name) as name,
            case
              when c.user_id is not null then coalesce(nullif(trim(u.phone), ''), c.phone_e164)
              else c.phone_e164
            end as phone_e164,
            coalesce(c.email, '') as email,
            c.department_id,
            c.is_duty_manager,
            c.min_severity,
            coalesce(c.sms_enabled, true) as sms_enabled,
            coalesce(c.email_enabled, true) as email_enabled
     from public.staff_alert_contacts as c
     left join public."user" as u on u.id = c.user_id
     left join public.feedback_account_approvals as approval on approval.user_id = c.user_id
     where c.alert_enabled = true
       and (
         c.user_id is null
         or (u.id is not null and coalesce(approval.status, 'pending') not in ('deactivated', 'rejected'))
       )
       and (
         c.department_id = $1
         or c.department_id is null
         or (c.is_duty_manager = true and $2 = 'critical')
       )`,
    [departmentId, severity]
  ).catch(async () => {
    // Fallback if user_id / user join is unavailable on older schema or minimal mock
    return client.query(
      `select id, name, phone_e164, coalesce(email, '') as email, department_id, is_duty_manager, min_severity,
              coalesce(sms_enabled, true) as sms_enabled, coalesce(email_enabled, true) as email_enabled
       from public.staff_alert_contacts
       where alert_enabled = true
         and (
           department_id = $1
           or department_id is null
           or (is_duty_manager = true and $2 = 'critical')
         )`,
      [departmentId, severity]
    ).catch(async () => {
      // Fallback if email columns not yet applied
      return client.query(
        `select id, name, phone_e164, '' as email, department_id, is_duty_manager, min_severity,
                true as sms_enabled, true as email_enabled
         from public.staff_alert_contacts
         where alert_enabled = true
           and (
             department_id = $1
             or department_id is null
             or (is_duty_manager = true and $2 = 'critical')
           )`,
        [departmentId, severity]
      );
    });
  });

  const filterContacts = (targetChannel) => {
    const seen = new Set();
    const matched = [];
    for (const rawContact of contactsResult.rows || []) {
      const normalizedPhone = rawContact.phone_e164 ? normalizePhoneE164(rawContact.phone_e164) : '';
      const contact = { ...rawContact, phone_e164: normalizedPhone };

      // Department-scoped manual contacts only match their assigned department unless duty manager on critical.
      if (contact.department_id && contact.department_id !== departmentId && !(contact.is_duty_manager && severity === 'critical')) {
        continue;
      }

      // Check severity threshold hierarchy: normal (all) < high < critical
      if (contact.min_severity === 'critical' && severity !== 'critical') continue;
      if (contact.min_severity === 'high' && severity === 'normal') continue;

      if (targetChannel === 'sms') {
        if (contact.sms_enabled === false) continue;
        if (!isValidIntouchPhone(contact.phone_e164) && !isValidE164(contact.phone_e164)) continue;
        const dedupeKey = formatIntouchRecipient(contact.phone_e164) || contact.phone_e164;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        matched.push(contact);
      } else {
        // targetChannel === 'email'
        if (contact.email_enabled === false || !isValidEmail(contact.email)) continue;
        const dedupeKey = contact.email.trim().toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        matched.push(contact);
      }
    }
    return matched;
  };

  let eligibleContacts = filterContacts(channel);

  // If normal severity attempted email but staff accounts only have phone numbers configured, fall back to SMS
  if (eligibleContacts.length === 0 && channel === 'email') {
    const smsMatches = filterContacts('sms');
    if (smsMatches.length > 0) {
      channel = 'sms';
      provider = process.env.SMS_PROVIDER || 'intouch';
      eligibleContacts = smsMatches;
    }
  }

  // 2. Fallback routing if no configured staff member matched
  if (eligibleContacts.length === 0) {
    if (channel === 'sms') {
      const fallbackPhone = formatIntouchRecipient(process.env.ALERT_FALLBACK_PHONE || '') || sanitizeE164(process.env.ALERT_FALLBACK_PHONE || '');
      if (isValidIntouchPhone(fallbackPhone) || isValidE164(fallbackPhone)) {
        eligibleContacts.push({
          id: null,
          name: 'Duty Manager (Fallback)',
          phone_e164: fallbackPhone,
          email: '',
          department_id: departmentId,
          is_duty_manager: true
        });
      }
    } else {
      const fallbackEmail = (process.env.ALERT_FALLBACK_EMAIL || process.env.EMAIL_FROM || '').trim();
      if (isValidEmail(fallbackEmail)) {
        eligibleContacts.push({
          id: null,
          name: 'Quality Lead (Fallback)',
          phone_e164: '',
          email: fallbackEmail,
          department_id: departmentId,
          is_duty_manager: true
        });
      }
    }
  }

  if (eligibleContacts.length === 0) {
    console.warn(`[ALERT DISPATCHER] No eligible ${channel.toUpperCase()} contacts found for department: ${departmentName} (${severity}).`);
    return 0;
  }

  // 3. Rate limiting / deduplication for NORMAL (email) alerts only.
  // Immediate-attention alerts ('critical' and 'high' -> SMS) are NEVER batched, delayed or suppressed:
  // suppressing 'high' here previously dropped urgent SMS after 3 alerts per department in 30 minutes.
  if (severity === 'normal') {
    const recentAlerts = await client.query(
      `select count(*)::int as count
       from public.alert_outbox
       where department_id = $1
         and severity = 'normal'
         and created_at >= now() - ($2 || ' minutes')::interval`,
      [departmentId, RATE_LIMIT_WINDOW_MINUTES]
    ).catch(() => ({ rows: [] }));

    if ((recentAlerts.rows[0]?.count || 0) >= 3) {
      console.log(`[ALERT RATE LIMIT] Department ${departmentName} has received 3+ alerts in last ${RATE_LIMIT_WINDOW_MINUTES}m. Suppressing duplicate.`);
      return 0;
    }
  }

  // 4. Insert pending rows into alert_outbox within the transaction
  let queuedCount = 0;
  for (const contact of eligibleContacts) {
    const insertRes = await client.query(
      `insert into public.alert_outbox
        (feedback_id, recipient_id, recipient_phone, recipient_email, recipient_name, department_id, department_name, severity, target_category, channel, provider, reason, detected_language, status, next_retry_at, metadata)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending', now(), $14::jsonb)
       on conflict do nothing
       returning id`,
      [
        feedbackId,
        contact.id,
        contact.phone_e164 || '',
        contact.email || '',
        contact.name,
        departmentId,
        departmentName,
        severity,
        'all',
        channel,
        provider,
        reason,
        language,
        JSON.stringify(alertMetadata)
      ]
    ).catch(async () => {
      // Fallback query if metadata column is not yet migrated
      return client.query(
        `insert into public.alert_outbox
          (feedback_id, recipient_id, recipient_phone, recipient_email, recipient_name, department_id, department_name, severity, target_category, channel, provider, reason, detected_language, status, next_retry_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending', now())
         on conflict do nothing
         returning id`,
        [
          feedbackId,
          contact.id,
          contact.phone_e164 || '',
          contact.email || '',
          contact.name,
          departmentId,
          departmentName,
          severity,
          'all',
          channel,
          provider,
          reason,
          language
        ]
      ).catch(async () => {
        // Fallback query if target_category is not yet migrated
        return client.query(
          `insert into public.alert_outbox
            (feedback_id, recipient_id, recipient_phone, recipient_email, recipient_name, department_id, department_name, severity, channel, provider, reason, detected_language, status, next_retry_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'pending', now())
           on conflict do nothing
           returning id`,
          [
            feedbackId,
            contact.id,
            contact.phone_e164 || '',
            contact.email || '',
            contact.name,
            departmentId,
            departmentName,
            severity,
            channel,
            provider,
            reason,
            language
          ]
        );
      });
    });

    if (insertRes.rowCount > 0) queuedCount += 1;
  }

  // Record audit event for alert creation (generic metadata only, NO patient text)
  await recordAuditEvent(client, {
    actorId: null,
    action: 'feedback.alert_queued',
    summary: `Queued ${queuedCount} ${channel.toUpperCase()} alert(s) via ${provider} for ${departmentName} (${severity}).`,
    targetType: 'feedback',
    targetId: feedbackId,
    metadata: {
      severity,
      channel,
      provider,
      reason,
      recipients: eligibleContacts.map((c) => ({ name: c.name, phone: c.phone_e164, email: c.email }))
    }
  });

  return queuedCount;
}

/**
 * Processes pending alert outbox rows using row locking (FOR UPDATE SKIP LOCKED).
 *
 * @param {object} pool PostgreSQL pool connection
 * @param {object} options
 * @param {number} options.limit Maximum batch size (default: 15)
 * @returns {Promise<{ processed: number, succeeded: number, failed: number }>}
 */
export async function processPendingAlerts(pool, options = {}) {
  const limit = options.limit || 15;
  const defaultSmsProvider = process.env.SMS_PROVIDER || 'intouch';
  const client = await pool.connect();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;

  try {
    await client.query('begin');

    // Lock up to `limit` pending rows that are ready for delivery
    const outboxRows = await client.query(
      `select id, feedback_id, recipient_id, recipient_phone,
              coalesce(recipient_email, '') as recipient_email, recipient_name,
              department_name, severity,
              coalesce(channel, case when severity in ('critical', 'high') then 'sms' else 'email' end) as channel,
              coalesce(provider, case when severity in ('critical', 'high') then $2 else 'nodemailer' end) as provider,
              reason, detected_language, attempts, max_attempts,
              coalesce(metadata, '{}'::jsonb) as metadata
       from public.alert_outbox
       where status in ('pending', 'failed')
         and attempts < max_attempts
         and next_retry_at <= now()
       order by created_at asc
       limit $1
       for update skip locked`,
      [limit, defaultSmsProvider]
    ).catch(async () => {
      await client.query('rollback').catch(() => { });
      await client.query('begin');
      return client.query(
        `select id, feedback_id, recipient_id, recipient_phone,
                coalesce(recipient_email, '') as recipient_email, recipient_name,
                department_name, severity,
                coalesce(channel, case when severity in ('critical', 'high') then 'sms' else 'email' end) as channel,
                coalesce(provider, case when severity in ('critical', 'high') then $2 else 'nodemailer' end) as provider,
                reason, detected_language, attempts, max_attempts,
                '{}'::jsonb as metadata
         from public.alert_outbox
         where status in ('pending', 'failed')
           and attempts < max_attempts
           and next_retry_at <= now()
         order by created_at asc
         limit $1
         for update skip locked`,
        [limit, defaultSmsProvider]
      ).catch(async () => {
        await client.query('rollback').catch(() => { });
        await client.query('begin');
        return client.query(
          `select id, feedback_id, recipient_id, recipient_phone,
                  '' as recipient_email, recipient_name,
                  department_name, severity, 'sms' as channel,
                  coalesce(provider, 'intouch') as provider,
                  reason, detected_language, attempts, max_attempts,
                  '{}'::jsonb as metadata
           from public.alert_outbox
           where status in ('pending', 'failed')
             and attempts < max_attempts
             and next_retry_at <= now()
           order by created_at asc
           limit $1
           for update skip locked`,
          [limit]
        );
      });
    });

    // Claim the locked rows before releasing the lock so the background worker and the
    // immediate post-submit dispatch cannot both pick up (and double-send) the same alert.
    // A successful send overwrites the status; a failed send overwrites next_retry_at with its backoff.
    const claimedIds = outboxRows.rows.map((row) => row.id);
    if (claimedIds.length > 0) {
      await client.query(
        `update public.alert_outbox
         set next_retry_at = now() + interval '2 minutes'
         where id = any($1)`,
        [claimedIds]
      ).catch((claimErr) => {
        // Non-fatal: never block delivery because the claim could not be recorded.
        console.warn('[ALERT DISPATCHER] Could not claim outbox rows:', claimErr.message);
      });
    }

    await client.query('commit'); // release transaction lock

    // Dispatch all locked alerts in parallel for minimal end-to-end SMS latency
    await Promise.allSettled(
      outboxRows.rows.map(async (row) => {
        processed += 1;
        let livePhone = row.recipient_phone;
        let liveName = row.recipient_name;
        let liveEmail = row.recipient_email;

        // Resolve the latest phone/name from the linked contact/account right before dispatch
        if (row.recipient_id) {
          const latestContact = await pool.query(
            `select c.alert_enabled, c.sms_enabled,
                    coalesce(nullif(trim(u.name), ''), c.name) as name,
                    case
                      when c.user_id is not null then coalesce(nullif(trim(u.phone), ''), c.phone_e164)
                      else c.phone_e164
                    end as phone_e164,
                    coalesce(c.email, '') as email,
                    c.user_id,
                    u.id as linked_user_id,
                    coalesce(approval.status, 'pending') as account_status
             from public.staff_alert_contacts as c
             left join public."user" as u on u.id = c.user_id
             left join public.feedback_account_approvals as approval on approval.user_id = c.user_id
             where c.id = $1`,
            [row.recipient_id]
          ).catch(() => null);

          if (latestContact && latestContact.rowCount === 0) {
            await pool.query(
              `update public.alert_outbox
               set status = 'failed',
                   attempts = max_attempts,
                   last_error = 'Recipient contact was removed.'
               where id = $1`,
              [row.id]
            ).catch(() => { });
            return;
          }
          const c = latestContact?.rows?.[0];
          if (c) {
            const accountBlocked = c.user_id && (!c.linked_user_id || c.account_status === 'deactivated' || c.account_status === 'rejected');
            if (accountBlocked || c.alert_enabled === false || (row.channel === 'sms' && c.sms_enabled === false)) {
              await pool.query(
                `update public.alert_outbox
                 set status = 'failed',
                     attempts = max_attempts,
                     last_error = 'Recipient alerts disabled or account inactive.'
                 where id = $1`,
                [row.id]
              ).catch(() => { });
              return;
            }
            if (c.phone_e164) livePhone = normalizePhoneE164(c.phone_e164);
            if (c.name) liveName = c.name;
            if (c.email) liveEmail = c.email;
          }
        }

        const recipient = {
          id: row.recipient_id,
          name: liveName,
          phone_e164: livePhone,
          email: liveEmail
        };

        const meta = (row.metadata && typeof row.metadata === 'object') ? row.metadata : {};
        const payload = {
          feedbackId: row.feedback_id,
          severity: row.severity,
          departmentName: row.department_name,
          reason: row.reason,
          complaint: row.reason,
          waitTime: meta.waitTime || '',
          patientType: meta.patientType || '',
          visitTime: meta.visitTime || '',
          answers: meta.answers || meta,
          metadata: meta,
          language: row.detected_language,
          dashboardUrl: `${process.env.BETTER_AUTH_URL || 'https://dmc.rw'}#admin`,
          channel: row.channel,
          provider: row.provider
        };

        try {
          const sendResult = await sendAlert(recipient, payload);

          await pool.query(
            `update public.alert_outbox
             set status = 'sent',
                 sent_at = now(),
                 attempts = attempts + 1,
                 recipient_phone = $1,
                 recipient_name = $2,
                 provider_message_id = $3,
                 last_error = null
             where id = $4`,
            [livePhone || '', liveName || '', sendResult.messageId || 'sent_mock', row.id]
          );
          succeeded += 1;
        } catch (err) {
          failed += 1;
          const nextAttempt = row.attempts + 1;
          const backoffMinutes = BACKOFF_SCHEDULE_MINUTES[Math.min(nextAttempt - 1, BACKOFF_SCHEDULE_MINUTES.length - 1)];
          const isFinalFailure = nextAttempt >= row.max_attempts;

          await pool.query(
            `update public.alert_outbox
             set attempts = $1,
                 status = case when $2 = true then 'failed' else 'pending' end,
                 next_retry_at = now() + ($3 || ' minutes')::interval,
                 last_error = $4
             where id = $5`,
            [nextAttempt, isFinalFailure, backoffMinutes, err.message.slice(0, 500), row.id]
          );
        }
      })
    );
  } catch (error) {
    await client.query('rollback').catch(() => { });
    console.error('[ALERT DISPATCHER ERROR]', error.message);
  } finally {
    client.release();
  }

  return { processed, succeeded, failed };
}

/**
 * Checks for unacknowledged critical and high alerts that exceed the escalation threshold.
 *
 * @param {object} pool PostgreSQL pool connection
 * @returns {Promise<number>} Number of escalated alerts
 */
export async function processAlertEscalations(pool) {
  const criticalMinutes = Number(process.env.ESCALATE_CRITICAL_MINUTES || 15);
  const highMinutes = Number(process.env.ESCALATE_HIGH_MINUTES || 60);

  const client = await pool.connect();
  let escalatedCount = 0;

  try {
    // Find sent SMS alerts that have not been acknowledged within their threshold and not yet escalated
    const unacked = await client.query(
      `select id, feedback_id, recipient_phone, coalesce(recipient_email, '') as recipient_email, recipient_name, department_name, severity, reason, detected_language
       from public.alert_outbox
       where status in ('sent', 'delivered', 'read')
         and acknowledged_at is null
         and escalated_at is null
         and (
           (severity = 'critical' and sent_at <= now() - ($1 || ' minutes')::interval)
           or (severity = 'high' and sent_at <= now() - ($2 || ' minutes')::interval)
         )
       limit 10`,
      [criticalMinutes, highMinutes]
    );

    for (const alert of unacked.rows) {
      // Find duty manager contacts for escalation, falling back to all active SMS contacts
      const dutyManagerRes = await client.query(
        `select c.id,
                coalesce(nullif(trim(u.name), ''), c.name) as name,
                case
                  when c.user_id is not null then coalesce(nullif(trim(u.phone), ''), c.phone_e164)
                  else c.phone_e164
                end as phone_e164,
                coalesce(c.email, '') as email,
                c.is_duty_manager
         from public.staff_alert_contacts as c
         left join public."user" as u on u.id = c.user_id
         left join public.feedback_account_approvals as approval on approval.user_id = c.user_id
         where c.alert_enabled = true
           and coalesce(c.sms_enabled, true) = true
           and (
             c.user_id is null
             or (u.id is not null and coalesce(approval.status, 'pending') not in ('deactivated', 'rejected'))
           )
         order by c.is_duty_manager desc`
      ).catch(async () => {
        return client.query(
          `select id, name, phone_e164, coalesce(email, '') as email, is_duty_manager
           from public.staff_alert_contacts
           where alert_enabled = true
           order by is_duty_manager desc`
        );
      });

      const dutyManagers = (dutyManagerRes.rows || []).filter((r) => r.is_duty_manager);
      const targets = dutyManagers.length > 0 ? dutyManagers : (dutyManagerRes.rows || []);
      const seenPhones = new Set();

      for (const target of targets) {
        const livePhone = target.phone_e164 ? normalizePhoneE164(target.phone_e164) : '';
        if (!isValidIntouchPhone(livePhone) && !isValidE164(livePhone)) continue;
        const key = formatIntouchRecipient(livePhone) || livePhone;
        if (seenPhones.has(key)) continue;
        seenPhones.add(key);

        await sendAlert({ ...target, phone_e164: livePhone }, {
          feedbackId: alert.feedback_id,
          severity: alert.severity,
          departmentName: alert.department_name,
          reason: `UNACKNOWLEDGED ESCALATION: ${alert.reason}`,
          language: alert.detected_language,
          isEscalation: true,
          channel: 'sms',
          provider: process.env.SMS_PROVIDER || 'intouch'
        });
      }

      await client.query(
        `update public.alert_outbox
         set escalated_at = now()
         where id = $1`,
        [alert.id]
      );
      escalatedCount += 1;
    }
  } catch (error) {
    console.error('[ESCALATION ERROR]', error.message);
  } finally {
    client.release();
  }

  return escalatedCount;
}

let workerInterval = null;

export function isAlertDryRun() {
  return process.env.ALERTS_DRY_RUN !== 'false' && process.env.ALERTS_DRY_RUN !== '0';
}

export function startAlertWorker(pool, intervalMs = 5000) {
  if (workerInterval !== null) return;
  if (isAlertDryRun()) {
    console.warn(
      '[ALERT WORKER] ALERTS_DRY_RUN is not "false": SMS and email alerts are only LOGGED, never delivered. ' +
      'Set ALERTS_DRY_RUN=false in the server environment to send real SMS via InTouch.'
    );
  } else if (!process.env.INTOUCH_SMS_USERNAME || !process.env.INTOUCH_SMS_PASSWORD) {
    console.warn('[ALERT WORKER] Live mode, but INTOUCH_SMS_USERNAME / INTOUCH_SMS_PASSWORD are missing: SMS alerts will fail.');
  }
  workerInterval = setInterval(async () => {
    try {
      await processPendingAlerts(pool, { limit: 10 });
      await processAlertEscalations(pool);
    } catch (err) {
      console.error('[ALERT WORKER CYCLE ERROR]', err.message);
    }
  }, intervalMs);
  if (workerInterval.unref) workerInterval.unref();
}

export function stopAlertWorker() {
  if (workerInterval !== null) {
    clearInterval(workerInterval);
    workerInterval = null;
  }
}
