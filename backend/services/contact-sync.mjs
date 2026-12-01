/**
 * contact-sync.mjs
 * Synchronizes user accounts with public.staff_alert_contacts so all SMS alerts
 * are routed to every registered account with a phone number, and keeps phone
 * numbers up to date whenever an account changes.
 */

import { isValidIntouchPhone, isValidE164 } from './intouch.js';

/**
 * Normalizes any phone number input to E.164 format (+250...).
 * @param {string} rawPhone
 * @returns {string}
 */
export function normalizePhoneE164(rawPhone) {
  if (typeof rawPhone !== 'string') return '';
  const cleaned = rawPhone.replace(/[\s\-\(\)\.]/g, '').trim();
  if (cleaned.startsWith('07') && cleaned.length === 10) {
    return '+250' + cleaned.slice(1);
  }
  if (cleaned.startsWith('2507') && cleaned.length === 12) {
    return '+' + cleaned;
  }
  if (cleaned.startsWith('7') && cleaned.length === 9) {
    return '+250' + cleaned;
  }
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }
  return cleaned;
}

/**
 * Updates unsent/retrying outbox rows when a contact's phone number or name changes.
 * @param {object} pool PostgreSQL pool or transaction client
 * @param {string} contactId staff_alert_contacts.id
 * @param {string} e164Phone Normalized E.164 phone number
 * @param {string} [displayName] Optional updated recipient name
 */
export async function syncOutboxRecipientPhone(pool, contactId, e164Phone, displayName) {
  if (!pool || !contactId) return;
  try {
    if (e164Phone) {
      await pool.query(
        `update public.alert_outbox
         set recipient_phone = $1,
             recipient_name = coalesce(nullif($2, ''), recipient_name)
         where recipient_id = $3
           and channel = 'sms'
           and status in ('pending', 'failed')`,
        [e164Phone, displayName || '', contactId]
      );
    } else {
      await pool.query(
        `delete from public.alert_outbox
         where recipient_id = $1
           and channel = 'sms'
           and status = 'pending'`,
        [contactId]
      );
    }
  } catch {
    // Graceful no-op in minimal test mocks or before alert_outbox exists
  }
}

/**
 * Syncs a user account to the staff_alert_contacts directory (all alerts, no categories).
 * If the user's phone is empty, disables/clears the linked SMS contact instead.
 *
 * @param {object} pool PostgreSQL pool or transaction client
 * @param {object} user { userId, id, name, username, phone, alertEnabled }
 * @returns {Promise<object|null>}
 */
export async function syncUserAlertContact(pool, user = {}) {
  const userId = user.userId || user.id;
  if (!pool || !userId) return null;

  const rawPhone = typeof user.phone === 'string' ? user.phone.trim() : '';
  if (!rawPhone) {
    await disableUserAlertContact(pool, userId, { clearPhone: true });
    return null;
  }

  const e164Phone = normalizePhoneE164(rawPhone);
  if (!isValidIntouchPhone(e164Phone) && !isValidE164(e164Phone)) {
    console.warn(`[CONTACT SYNC] Skipping invalid phone for user ${userId}: ${rawPhone}`);
    return null;
  }

  const displayName = (user.name || '').trim() || (user.username ? `@${user.username}` : 'Hospital Staff');
  const alertEnabled = user.alertEnabled !== false;
  const smsEnabled = alertEnabled;

  try {
    // 1. Link a single unlinked manual contact with this exact phone only if this user has no row yet
    await pool.query(
      `with candidate as (
         select id
         from public.staff_alert_contacts
         where phone_e164 = $2 and user_id is null
         limit 1
       )
       update public.staff_alert_contacts
       set user_id = $1
       where id in (select id from candidate)
         and not exists (select 1 from public.staff_alert_contacts where user_id = $1)`,
      [userId, e164Phone]
    ).catch(() => {});

    // 2. Insert or update contact linked to this user (routed to ALL alerts, hospital-wide)
    const result = await pool.query(
      `insert into public.staff_alert_contacts
        (user_id, name, phone_e164, department_id, role, is_duty_manager, alert_enabled, min_severity, target_category, sms_enabled, email_enabled)
       values
        ($1, $2, $3, null, 'Staff', false, $4, 'normal', 'all', $5, true)
       on conflict (user_id) do update
         set name = excluded.name,
             phone_e164 = excluded.phone_e164,
             department_id = null,
             target_category = 'all',
             alert_enabled = excluded.alert_enabled,
             sms_enabled = excluded.sms_enabled,
             updated_at = now()
       returning id, name, phone_e164, target_category, alert_enabled`,
      [userId, displayName, e164Phone, alertEnabled, smsEnabled]
    ).catch(async () => {
      // Fallback if target_category column is not present
      return pool.query(
        `insert into public.staff_alert_contacts
          (user_id, name, phone_e164, department_id, role, is_duty_manager, alert_enabled, min_severity, sms_enabled, email_enabled)
         values
          ($1, $2, $3, null, 'Staff', false, $4, 'normal', $5, true)
         on conflict (user_id) do update
           set name = excluded.name,
               phone_e164 = excluded.phone_e164,
               department_id = null,
               alert_enabled = excluded.alert_enabled,
               sms_enabled = excluded.sms_enabled,
               updated_at = now()
         returning id, name, phone_e164, alert_enabled`,
        [userId, displayName, e164Phone, alertEnabled, smsEnabled]
      );
    });

    const synced = result.rows?.[0] || null;
    if (synced?.id) {
      await syncOutboxRecipientPhone(pool, synced.id, alertEnabled ? e164Phone : '', displayName);
    }
    return synced;
  } catch (err) {
    console.warn(`[CONTACT SYNC ERROR] Could not sync user ${userId}:`, err.message);
    return null;
  }
}

/**
 * Disables (and optionally clears the phone number of) a user's linked alert contact.
 * Called when an account is deactivated, declined, or has its phone number removed.
 *
 * @param {object} pool PostgreSQL pool or transaction client
 * @param {string} userId
 * @param {{ clearPhone?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
export async function disableUserAlertContact(pool, userId, { clearPhone = false } = {}) {
  if (!pool || !userId) return false;
  try {
    const res = clearPhone
      ? await pool.query(
        `update public.staff_alert_contacts
         set phone_e164 = '',
             sms_enabled = false,
             alert_enabled = case when coalesce(email, '') = '' then false else alert_enabled end,
             updated_at = now()
         where user_id = $1
         returning id`,
        [userId]
      )
      : await pool.query(
        `update public.staff_alert_contacts
         set alert_enabled = false,
             sms_enabled = false,
             updated_at = now()
         where user_id = $1
         returning id`,
        [userId]
      );

    for (const row of (res.rows || [])) {
      if (row?.id) {
        await syncOutboxRecipientPhone(pool, row.id, '');
      }
    }
    return (res.rowCount || 0) > 0;
  } catch (err) {
    console.warn(`[CONTACT SYNC WARN] Could not disable contact for user ${userId}:`, err.message);
    return false;
  }
}

/**
 * Permanently removes a deleted user's linked alert contact and cancels pending alerts for it.
 *
 * @param {object} pool PostgreSQL pool or transaction client
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function removeUserAlertContact(pool, userId) {
  if (!pool || !userId) return false;
  try {
    await pool.query(
      `delete from public.alert_outbox
       where recipient_id in (select id from public.staff_alert_contacts where user_id = $1)
         and status = 'pending'`,
      [userId]
    ).catch(() => {});

    const res = await pool.query(
      `delete from public.staff_alert_contacts
       where user_id = $1`,
      [userId]
    );
    return (res.rowCount || 0) > 0;
  } catch (err) {
    console.warn(`[CONTACT SYNC WARN] Could not remove contact for user ${userId}:`, err.message);
    return false;
  }
}
