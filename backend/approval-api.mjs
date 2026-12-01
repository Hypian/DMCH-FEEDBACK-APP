import { recordAuditEvent } from './audit-log.mjs';
import {
  syncUserAlertContact,
  disableUserAlertContact,
  removeUserAlertContact,
  normalizePhoneE164
} from './services/contact-sync.mjs';
import { isValidIntouchPhone, isValidE164 } from './services/intouch.js';

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8'
  });
  response.end(JSON.stringify(body));
}

function requireTrustedOrigin(request, response, env = process.env) {
  const trustedOrigins = [
    env.FRONTEND_ORIGIN,
    env.BETTER_AUTH_URL,
    ...(typeof env.TRUSTED_ORIGINS === 'string' ? env.TRUSTED_ORIGINS.split(',') : [])
  ]
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean)
    .flatMap((origin) => {
      try {
        return [new URL(origin).origin];
      } catch {
        return [];
      }
    });
  if (!request.headers.origin || !trustedOrigins.includes(request.headers.origin)) {
    sendJson(response, 403, { error: 'invalid_origin' });
    return false;
  }
  return true;
}

async function readJson(request, response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024) {
      const error = new Error('Request body is too large.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

export const SESSION_INACTIVITY_TIMEOUT_SECONDS = 3600;

export async function validateSessionActivity(session, request, pool) {
  if (!session?.user) return { valid: false, error: 'authentication_required' };
  const token = session.session?.token || session.session?.id || session.user.id;
  const isBackgroundPoll = request?.headers && (
    request.headers['x-background-poll'] === '1' ||
    request.headers['x-background-poll'] === 'true'
  );

  let existing = null;
  try {
    const result = await pool.query(
      'select last_active_at from public.feedback_session_activity where session_token = $1',
      [token]
    );
    existing = result.rows?.[0];
  } catch {
    // Graceful fallback for mock tests or before table initialization
  }

  const now = Date.now();
  if (existing?.last_active_at) {
    const lastActive = new Date(existing.last_active_at).getTime();
    const elapsedSeconds = (now - lastActive) / 1000;
    if (elapsedSeconds >= SESSION_INACTIVITY_TIMEOUT_SECONDS) {
      try {
        await pool.query('delete from public.feedback_session_activity where session_token = $1', [token]);
        await pool.query('delete from public."session" where token = $1 or id = $1', [token]);
        await recordAuditEvent(pool, {
          actorId: session.user.id,
          action: 'auth.session_timeout',
          summary: 'Session expired after 1 hour of inactivity.',
          targetType: 'session',
          targetId: token
        });
      } catch {}
      return {
        valid: false,
        error: 'session_expired_inactivity',
        message: 'Your session has expired after 1 hour of inactivity. Please sign in again.'
      };
    }
  }

  if (!isBackgroundPoll) {
    try {
      await pool.query(
        `insert into public.feedback_session_activity (session_token, user_id, last_active_at)
         values ($1, $2, now())
         on conflict (session_token) do update
           set last_active_at = excluded.last_active_at`,
        [token, session.user.id]
      );
    } catch {}
  }

  return { valid: true };
}

async function requireAdmin(request, response, pool, getAuthSession) {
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

export async function ensureSupremeAdminBootstrap(pool) {
  try {
    const supremeCount = await pool.query(
      'select count(*)::int as total from public.feedback_supreme_admins'
    );
    if (supremeCount.rows?.[0]?.total === 0) {
      await pool.query(`
        insert into public.feedback_supreme_admins (user_id)
        select user_id from public.feedback_admins
        order by created_at asc
        limit 1
        on conflict (user_id) do nothing
      `);
    }
  } catch {
    // Graceful fallback for mock tests or before table initialization
  }
}

async function requireSupremeAdmin(request, response, pool, getAuthSession) {
  const session = await requireAdmin(request, response, pool, getAuthSession);
  if (!session) return null;
  await ensureSupremeAdminBootstrap(pool);
  const result = await pool.query(
    'select 1 from public.feedback_supreme_admins where user_id = $1',
    [session.user.id]
  );
  if (result.rowCount === 0) {
    sendJson(response, 403, { error: 'supreme_admin_access_required' });
    return null;
  }
  return session;
}

export async function requireApprovedAccount(request, response, pool, getAuthSession) {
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
  const status = await getAccountApproval(pool, session.user.id);
  if (status !== 'approved') {
    sendJson(response, 403, { error: 'account_approval_required', status });
    return null;
  }
  await ensureSupremeAdminBootstrap(pool);
  const admin = await pool.query(
    'select 1 from public.feedback_admins where user_id = $1',
    [session.user.id]
  );
  const supreme = admin.rowCount > 0
    ? await pool.query(
      'select 1 from public.feedback_supreme_admins where user_id = $1',
      [session.user.id]
    )
    : { rowCount: 0 };
  return {
    session,
    isAdmin: admin.rowCount > 0,
    isSupremeAdmin: supreme.rowCount > 0
  };
}

export async function createPendingApproval(pool, userId) {
  await pool.query(
    `with approval as (
       insert into public.feedback_account_approvals (user_id, status)
       values ($1, 'pending') on conflict (user_id) do nothing
       returning user_id
     )
     insert into public.feedback_audit_events
       (actor_user_id, action, summary, target_type, target_id, metadata)
     select user_id, 'account.created', 'Account created and submitted for approval.',
            'account', user_id, '{}'::jsonb
     from approval`,
    [userId]
  );
}

async function ensurePendingApprovals(pool) {
  await pool.query(
    `insert into public.feedback_account_approvals (user_id, status)
     select auth_user.id, 'pending'
     from public."user" as auth_user
     left join public.feedback_admins as admin on admin.user_id = auth_user.id
     where admin.user_id is null
       and not exists (
         select 1
         from public.feedback_account_approvals as approval
         where approval.user_id = auth_user.id
       )
     on conflict (user_id) do nothing`
  );
}

export async function getAccountApproval(pool, userId) {
  const existing = await pool.query(
    'select status from public.feedback_account_approvals where user_id = $1',
    [userId]
  );
  if (existing.rows[0]?.status === 'deactivated') {
    return 'deactivated';
  }
  const admin = await pool.query(
    'select 1 from public.feedback_admins where user_id = $1',
    [userId]
  );
  if (admin.rowCount > 0) return 'approved';

  await createPendingApproval(pool, userId);
  const result = await pool.query(
    'select status from public.feedback_account_approvals where user_id = $1',
    [userId]
  );
  return result.rows[0]?.status || 'pending';
}

export async function handleApprovalApi(request, response, url, { pool, getAuthSession, env = process.env }) {
  const { pathname } = url;
  if (pathname === '/api/session/activity') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    const account = await requireApprovedAccount(request, response, pool, getAuthSession);
    if (!account) return true;
    sendJson(response, 200, {
      ok: true,
      expiresInSeconds: SESSION_INACTIVITY_TIMEOUT_SECONDS
    });
    return true;
  }

  if (pathname === '/api/dashboard/session') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    const account = await requireApprovedAccount(request, response, pool, getAuthSession);
    if (!account) return true;
    sendJson(response, 200, {
      user: {
        id: account.session.user.id,
        name: account.session.user.name,
        username: account.session.user.username
      },
      isAdmin: account.isAdmin,
      isSupremeAdmin: account.isSupremeAdmin
    });
    return true;
  }

  if (pathname === '/api/account/status') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    const session = await getAuthSession(request.headers);
    if (!session?.user) {
      sendJson(response, 401, { error: 'authentication_required' });
      return true;
    }
    const status = await getAccountApproval(pool, session.user.id);
    sendJson(response, 200, { status });
    return true;
  }

  if (pathname === '/api/admin/directory') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!await requireAdmin(request, response, pool, getAuthSession)) return true;
    const result = await pool.query(
      `select auth_user.name, auth_user.username, supreme.user_id is not null as is_supreme_admin
       from public.feedback_admins as admin
       join public."user" as auth_user on auth_user.id = admin.user_id
       left join public.feedback_supreme_admins as supreme on supreme.user_id = admin.user_id
       order by auth_user.name asc, auth_user.username asc`
    );
    sendJson(response, 200, { admins: result.rows });
    return true;
  }

  if (pathname === '/api/admin/active-users') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!await requireAdmin(request, response, pool, getAuthSession)) return true;
    await ensurePendingApprovals(pool);
    const result = await pool.query(
      `select auth_user.name, auth_user.username
       from public."user" as auth_user
       left join public.feedback_account_approvals as approval on approval.user_id = auth_user.id
       left join public.feedback_admins as admin on admin.user_id = auth_user.id
       where approval.status = 'approved' or admin.user_id is not null
       order by auth_user.name asc, auth_user.username asc`
    );
    sendJson(response, 200, { users: result.rows });
    return true;
  }

  if (pathname === '/api/admin/users') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (!await requireAdmin(request, response, pool, getAuthSession)) return true;
    await ensurePendingApprovals(pool);
    let result;
    try {
      result = await pool.query(
        `select auth_user.id as user_id, auth_user.name, auth_user.username,
                coalesce(auth_user.phone, '') as phone,
                case when approval.status = 'deactivated' then 'deactivated'
                     when admin.user_id is not null then 'approved'
                     else coalesce(approval.status, 'pending')
                end as status,
                approval.created_at,
                admin.user_id is not null as is_admin,
                supreme.user_id is not null as is_supreme_admin
         from public."user" as auth_user
         left join public.feedback_account_approvals as approval on approval.user_id = auth_user.id
         left join public.feedback_admins as admin on admin.user_id = auth_user.id
         left join public.feedback_supreme_admins as supreme on supreme.user_id = auth_user.id
         order by auth_user.name asc, auth_user.username asc`
      );
    } catch {
      result = await pool.query(
        `select auth_user.id as user_id, auth_user.name, auth_user.username,
                case when approval.status = 'deactivated' then 'deactivated'
                     when admin.user_id is not null then 'approved'
                     else coalesce(approval.status, 'pending')
                end as status,
                approval.created_at,
                admin.user_id is not null as is_admin,
                supreme.user_id is not null as is_supreme_admin
         from public."user" as auth_user
         left join public.feedback_account_approvals as approval on approval.user_id = auth_user.id
         left join public.feedback_admins as admin on admin.user_id = auth_user.id
         left join public.feedback_supreme_admins as supreme on supreme.user_id = auth_user.id
         order by auth_user.name asc, auth_user.username asc`
      );
    }
    sendJson(response, 200, { users: result.rows });
    return true;
  }

  if (pathname === '/api/admin/users/pending') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    const adminSession = await requireSupremeAdmin(request, response, pool, getAuthSession);
    if (!adminSession) return true;
    await ensurePendingApprovals(pool);
    const result = await pool.query(
      `select approval.user_id, auth_user.name, auth_user.username, approval.created_at
       from public.feedback_account_approvals as approval
       join public."user" as auth_user on auth_user.id = approval.user_id
       where approval.status = 'pending'
       order by approval.created_at asc`
    );
    sendJson(response, 200, { users: result.rows });
    return true;
  }

  const userDeleteMatch = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)$/);
  if (userDeleteMatch) {
    if (request.method !== 'DELETE') {
      response.setHeader('Allow', 'DELETE');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    const adminSession = await requireSupremeAdmin(request, response, pool, getAuthSession);
    if (!adminSession) return true;
    if (!requireTrustedOrigin(request, response, env)) return true;
    const targetUserId = userDeleteMatch[1];
    if (targetUserId === adminSession.user.id) {
      sendJson(response, 400, { error: 'cannot_delete_own_account' });
      return true;
    }
    const client = await pool.connect();
    let transactionStarted = false;
    try {
      await client.query('begin');
      transactionStarted = true;
      await client.query('select pg_advisory_xact_lock($1)', [74192831]);
      const targetUser = await client.query(
        'select id, name, username from public."user" where id = $1',
        [targetUserId]
      );
      if (targetUser.rowCount === 0) {
        await client.query('rollback');
        sendJson(response, 404, { error: 'user_not_found' });
        return true;
      }
      const targetSupreme = await client.query(
        'select 1 from public.feedback_supreme_admins where user_id = $1',
        [targetUserId]
      );
      if (targetSupreme.rowCount > 0) {
        const count = await client.query(
          'select count(*)::int as total from public.feedback_supreme_admins'
        );
        if (count.rows[0].total <= 1) {
          await client.query('rollback');
          sendJson(response, 409, { error: 'last_supreme_admin_cannot_be_removed' });
          return true;
        }
        await client.query(
          'delete from public.feedback_supreme_admins where user_id = $1',
          [targetUserId]
        );
      }
      const targetAdmin = await client.query(
        'select 1 from public.feedback_admins where user_id = $1',
        [targetUserId]
      );
      if (targetAdmin.rowCount > 0) {
        const count = await client.query(
          'select count(*)::int as total from public.feedback_admins'
        );
        if (count.rows[0].total <= 1) {
          await client.query('rollback');
          sendJson(response, 409, { error: 'last_admin_cannot_be_removed' });
          return true;
        }
        await client.query(
          'delete from public.feedback_admins where user_id = $1',
          [targetUserId]
        );
      }
      await client.query(
        'delete from public.feedback_account_approvals where user_id = $1',
        [targetUserId]
      );
      await removeUserAlertContact(client, targetUserId);
      try {
        await client.query(
          'delete from public."session" where "userId" = $1',
          [targetUserId]
        );
      } catch {}
      await client.query(
        'delete from public."user" where id = $1',
        [targetUserId]
      );
      const targetDisplayName = targetUser.rows[0]?.name || (targetUser.rows[0]?.username ? `@${targetUser.rows[0].username}` : '') || targetUserId;
      await recordAuditEvent(client, {
        actorId: adminSession.user.id,
        action: 'account.deleted',
        summary: `Permanently deleted account ${targetDisplayName}.`,
        targetType: 'account',
        targetId: targetUserId,
        metadata: {
          username: targetUser.rows[0]?.username || null,
          name: targetUser.rows[0]?.name || null
        }
      });
      await client.query('commit');
      transactionStarted = false;
      sendJson(response, 200, { deleted: true, userId: targetUserId });
      return true;
    } catch (error) {
      if (transactionStarted) await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  const phoneMatch = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/(phone|profile)$/);
  if (phoneMatch) {
    if (request.method !== 'PATCH') {
      response.setHeader('Allow', 'PATCH');
      sendJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    const session = await getAuthSession(request.headers || request);
    if (!session?.user) {
      sendJson(response, 401, { error: 'authentication_required' });
      return true;
    }
    const targetUserId = phoneMatch[1];
    const isSelf = targetUserId === session.user.id;
    const adminCheck = await pool.query('select 1 from public.feedback_admins where user_id = $1', [session.user.id]);
    const isAdmin = adminCheck.rowCount > 0;

    if (!isSelf && !isAdmin) {
      sendJson(response, 403, { error: 'admin_access_required' });
      return true;
    }
    if (!requireTrustedOrigin(request, response, env)) return true;

    let body;
    try {
      body = await readJson(request, response);
    } catch (err) {
      sendJson(response, 413, { error: 'request_body_too_large' });
      return true;
    }
    if (!body) {
      sendJson(response, 400, { error: 'invalid_json' });
      return true;
    }

    let phone = body.phone !== undefined ? String(body.phone || '').trim() : null;
    const rawName = body.name !== undefined ? String(body.name || '').trim() : null;

    if (phone) {
      phone = normalizePhoneE164(phone);
      if (!isValidIntouchPhone(phone) && !isValidE164(phone)) {
        sendJson(response, 400, {
          error: 'invalid_phone',
          message: 'Please provide a valid Rwandan (078...) or international (+250...) mobile number.'
        });
        return true;
      }
    }

    const userRes = await pool.query(
      'select id, name, username, coalesce(phone, \'\') as phone from public."user" where id = $1',
      [targetUserId]
    );
    if (userRes.rowCount === 0) {
      sendJson(response, 404, { error: 'user_not_found' });
      return true;
    }

    const existingUser = userRes.rows[0];
    const newPhone = phone !== null ? phone : existingUser.phone;
    const newName = (rawName && rawName.length >= 2) ? rawName : existingUser.name;

    if (rawName && rawName.length >= 2 && newName !== existingUser.name) {
      await pool.query(
        `update public."user"
         set phone = $1, name = $2
         where id = $3`,
        [newPhone, newName, targetUserId]
      );
    } else {
      await pool.query(
        `update public."user"
         set phone = $1
         where id = $2`,
        [newPhone, targetUserId]
      );
    }

    const approvalStatusRes = await pool.query(
      'select status from public.feedback_account_approvals where user_id = $1',
      [targetUserId]
    ).catch(() => ({ rows: [] }));
    const accountStatus = approvalStatusRes.rows?.[0]?.status;
    const isBlockedAccount = accountStatus === 'deactivated' || accountStatus === 'rejected';

    if (newPhone) {
      await syncUserAlertContact(pool, {
        userId: targetUserId,
        name: newName,
        username: existingUser.username,
        phone: newPhone,
        alertEnabled: !isBlockedAccount
      }).catch((err) => console.warn('[CONTACT SYNC WARN]', err.message));
    } else {
      await disableUserAlertContact(pool, targetUserId, { clearPhone: true })
        .catch((err) => console.warn('[CONTACT SYNC WARN]', err.message));
    }

    await recordAuditEvent(pool, {
      actorId: session.user.id,
      action: 'user.phone_updated',
      summary: `Updated phone number for @${existingUser.username} to ${newPhone || 'none'}.`,
      targetType: 'account',
      targetId: targetUserId,
      metadata: { phone: newPhone, name: newName }
    });

    sendJson(response, 200, {
      ok: true,
      user: {
        id: targetUserId,
        name: newName,
        phone: newPhone
      }
    });
    return true;
  }

  const roleMatch = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/(admin|supreme)$/);
  const approvalMatch = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/approval$/);
  const statusMatch = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/status$/);
  const deactivateMatch = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/deactivate$/);
  if (!approvalMatch && !roleMatch && !statusMatch && !deactivateMatch) return false;
  if (request.method !== 'PATCH') {
    response.setHeader('Allow', 'PATCH');
    sendJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }
  const adminSession = await requireSupremeAdmin(request, response, pool, getAuthSession);
  if (!adminSession) return true;
  if (!requireTrustedOrigin(request, response, env)) return true;
  if (!request.headers['content-type']?.startsWith('application/json')) {
    sendJson(response, 415, { error: 'content_type_must_be_json' });
    return true;
  }
  let body;
  try {
    body = await readJson(request, response);
  } catch (error) {
    if (error.status !== 413) throw error;
    sendJson(response, 413, { error: 'request_body_too_large' });
    return true;
  }
  if (statusMatch || deactivateMatch) {
    const targetUserId = (statusMatch || deactivateMatch)[1];
    let targetStatus = null;
    if (statusMatch) {
      if (body?.status === 'approved' || body?.status === 'deactivated') {
        targetStatus = body.status;
      }
    } else if (deactivateMatch) {
      if (typeof body?.deactivated === 'boolean') {
        targetStatus = body.deactivated ? 'deactivated' : 'approved';
      }
    }
    if (!targetStatus) {
      sendJson(response, 400, { error: 'invalid_status' });
      return true;
    }
    if (targetUserId === adminSession.user.id && targetStatus === 'deactivated') {
      sendJson(response, 400, { error: 'cannot_deactivate_own_account' });
      return true;
    }
    const client = await pool.connect();
    let transactionStarted = false;
    try {
      await client.query('begin');
      transactionStarted = true;
      await client.query('select pg_advisory_xact_lock($1)', [74192831]);
      const targetUser = await client.query(
        'select id, name, username, coalesce(phone, \'\') as phone from public."user" where id = $1',
        [targetUserId]
      );
      if (targetUser.rowCount === 0) {
        await client.query('rollback');
        sendJson(response, 404, { error: 'user_not_found' });
        return true;
      }
      if (targetStatus === 'deactivated') {
        const targetSupreme = await client.query(
          'select 1 from public.feedback_supreme_admins where user_id = $1',
          [targetUserId]
        );
        if (targetSupreme.rowCount > 0) {
          await client.query('rollback');
          sendJson(response, 409, { error: 'supreme_admin_must_be_demoted_first' });
          return true;
        }
        const targetAdmin = await client.query(
          'select 1 from public.feedback_admins where user_id = $1',
          [targetUserId]
        );
        if (targetAdmin.rowCount > 0) {
          const count = await client.query(
            'select count(*)::int as total from public.feedback_admins'
          );
          if (count.rows[0].total <= 1) {
            await client.query('rollback');
            sendJson(response, 409, { error: 'last_admin_cannot_be_removed' });
            return true;
          }
          await client.query(
            'delete from public.feedback_admins where user_id = $1',
            [targetUserId]
          );
        }
      }
      const result = await client.query(
        `insert into public.feedback_account_approvals
           (user_id, status, reviewed_at, reviewed_by)
         values ($1, $2, now(), $3)
         on conflict (user_id) do update
           set status = $2, reviewed_at = now(), reviewed_by = $3
         returning user_id, status, reviewed_at`,
        [targetUserId, targetStatus, adminSession.user.id]
      );
      const targetProfile = targetUser.rows[0];
      if (targetStatus === 'deactivated') {
        await disableUserAlertContact(client, targetUserId);
      } else if (targetProfile?.phone) {
        await syncUserAlertContact(client, {
          userId: targetUserId,
          name: targetProfile.name,
          username: targetProfile.username,
          phone: targetProfile.phone,
          alertEnabled: true
        });
      }
      const targetDisplayName = targetProfile?.name || (targetProfile?.username ? `@${targetProfile.username}` : '') || targetUserId;
      await recordAuditEvent(client, {
        actorId: adminSession.user.id,
        action: `account.${targetStatus === 'deactivated' ? 'deactivated' : 'reactivated'}`,
        summary: `${targetStatus === 'deactivated' ? 'Deactivated' : 'Reactivated'} account ${targetDisplayName}.`,
        targetType: 'account',
        targetId: targetUserId,
        metadata: {
          status: targetStatus,
          name: targetProfile?.name || null,
          username: targetProfile?.username || null
        }
      });
      await client.query('commit');
      transactionStarted = false;
      sendJson(response, 200, { user: result.rows[0] });
      return true;
    } catch (error) {
      if (transactionStarted) await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }
  if (roleMatch) {
    if (typeof body?.enabled !== 'boolean') {
      sendJson(response, 400, { error: `invalid_${roleMatch[2]}_status` });
      return true;
    }
    const client = await pool.connect();
    let transactionStarted = false;
    try {
      await client.query('begin');
      transactionStarted = true;
      await client.query('select pg_advisory_xact_lock($1)', [74192831]);
      const targetUser = await client.query(
        'select id, name, username, coalesce(phone, \'\') as phone from public."user" where id = $1',
        [roleMatch[1]]
      );
      if (targetUser.rowCount === 0) {
        await client.query('rollback');
        sendJson(response, 404, { error: 'user_not_found' });
        return true;
      }
      if (roleMatch[2] === 'admin') {
        if (body.enabled) {
          await client.query(
            `insert into public.feedback_admins (user_id)
             values ($1) on conflict (user_id) do nothing`,
            [roleMatch[1]]
          );
          await client.query(
            `insert into public.feedback_account_approvals
               (user_id, status, reviewed_at, reviewed_by)
             values ($1, 'approved', now(), $2)
             on conflict (user_id) do update
               set status = 'approved', reviewed_at = now(), reviewed_by = $2`,
            [roleMatch[1], adminSession.user.id]
          );
          if (targetUser.rows[0]?.phone) {
            await syncUserAlertContact(client, {
              userId: roleMatch[1],
              name: targetUser.rows[0].name,
              username: targetUser.rows[0].username,
              phone: targetUser.rows[0].phone,
              alertEnabled: true
            });
          }
        } else {
          const targetSupreme = await client.query(
            'select 1 from public.feedback_supreme_admins where user_id = $1',
            [roleMatch[1]]
          );
          if (targetSupreme.rowCount > 0) {
            await client.query('rollback');
            sendJson(response, 409, { error: 'supreme_admin_must_be_demoted_first' });
            return true;
          }
          const count = await client.query(
            'select count(*)::int as total from public.feedback_admins'
          );
          const targetAdmin = await client.query(
            'select 1 from public.feedback_admins where user_id = $1',
            [roleMatch[1]]
          );
          if (targetAdmin.rowCount > 0 && count.rows[0].total <= 1) {
            await client.query('rollback');
            sendJson(response, 409, { error: 'last_admin_cannot_be_removed' });
            return true;
          }
          await client.query(
            'delete from public.feedback_admins where user_id = $1',
            [roleMatch[1]]
          );
        }
      } else {
        const targetAdmin = await client.query(
          'select 1 from public.feedback_admins where user_id = $1',
          [roleMatch[1]]
        );
        if (body.enabled && targetAdmin.rowCount === 0) {
          await client.query('rollback');
          sendJson(response, 409, { error: 'supreme_admin_must_be_an_admin' });
          return true;
        }
        if (body.enabled) {
          await client.query(
            `insert into public.feedback_supreme_admins (user_id)
             values ($1) on conflict (user_id) do nothing`,
            [roleMatch[1]]
          );
        } else {
          const count = await client.query(
            'select count(*)::int as total from public.feedback_supreme_admins'
          );
          const targetSupreme = await client.query(
            'select 1 from public.feedback_supreme_admins where user_id = $1',
            [roleMatch[1]]
          );
          if (targetSupreme.rowCount > 0 && count.rows[0].total <= 1) {
            await client.query('rollback');
            sendJson(response, 409, { error: 'last_supreme_admin_cannot_be_removed' });
            return true;
          }
          await client.query(
            'delete from public.feedback_supreme_admins where user_id = $1',
            [roleMatch[1]]
          );
        }
      }
      const targetProfile = targetUser.rows[0];
      const targetDisplayName = targetProfile?.name || (targetProfile?.username ? `@${targetProfile.username}` : '') || roleMatch[1];
      await recordAuditEvent(client, {
        actorId: adminSession.user.id,
        action: `account.${roleMatch[2]}_${body.enabled ? 'granted' : 'revoked'}`,
        summary: `${body.enabled ? 'Granted' : 'Revoked'} ${roleMatch[2]} access for account ${targetDisplayName}.`,
        targetType: 'account',
        targetId: roleMatch[1],
        metadata: {
          role: roleMatch[2],
          enabled: body.enabled,
          name: targetProfile?.name || null,
          username: targetProfile?.username || null
        }
      });
      await client.query('commit');
      transactionStarted = false;
    } catch (error) {
      if (transactionStarted) await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    sendJson(response, 200, {
      user: {
        user_id: roleMatch[1],
        [roleMatch[2] === 'admin' ? 'is_admin' : 'is_supreme_admin']: body.enabled
      }
    });
    return true;
  }

  if (!body || !['approved', 'rejected'].includes(body.status)) {
    sendJson(response, 400, { error: 'invalid_approval_status' });
    return true;
  }

  const client = await pool.connect();
  try {
    await client.query('begin');
    const targetUser = await client.query(
      'select id, name, username, coalesce(phone, \'\') as phone from public."user" where id = $1',
      [approvalMatch[1]]
    );
    const result = await client.query(
      `update public.feedback_account_approvals
       set status = $2, reviewed_at = now(), reviewed_by = $3
       where user_id = $1 and status = 'pending'
       returning user_id, status, reviewed_at`,
      [approvalMatch[1], body.status, adminSession.user.id]
    );
    if (result.rowCount === 0) {
      await client.query('rollback');
      sendJson(response, 404, { error: 'pending_user_not_found' });
      return true;
    }
    const targetProfile = targetUser.rows[0];
    if (body.status === 'rejected') {
      await disableUserAlertContact(client, approvalMatch[1]);
    } else if (body.status === 'approved' && targetProfile?.phone) {
      await syncUserAlertContact(client, {
        userId: approvalMatch[1],
        name: targetProfile.name,
        username: targetProfile.username,
        phone: targetProfile.phone,
        alertEnabled: true
      });
    }
    const targetDisplayName = targetProfile?.name || (targetProfile?.username ? `@${targetProfile.username}` : '') || approvalMatch[1];
    await recordAuditEvent(client, {
      actorId: adminSession.user.id,
      action: `account.${body.status}`,
      summary: `${body.status === 'approved' ? 'Approved' : 'Declined'} account ${targetDisplayName}.`,
      targetType: 'account',
      targetId: approvalMatch[1],
      metadata: {
        status: body.status,
        name: targetProfile?.name || null,
        username: targetProfile?.username || null
      }
    });
    await client.query('commit');
    sendJson(response, 200, { user: result.rows[0] });
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
  return true;
}
