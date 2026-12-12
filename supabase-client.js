const crypto = require("crypto");

const BUCKET_NAME = "health-documents";

function isPlaceholder(value) {
  const trimmed = String(value || "").trim();
  return (
    !trimmed ||
    trimmed.startsWith("your-") ||
    trimmed.includes("placeholder") ||
    trimmed === "changeme"
  );
}

function getConfig() {
  const url = String(process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = String(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return {
    url,
    anonKey,
    serviceRoleKey,
    configured: Boolean(url && !isPlaceholder(serviceRoleKey)),
    anonKeyConfigured: Boolean(url && !isPlaceholder(anonKey)),
  };
}

function isSupabaseConfigured() {
  return getConfig().configured;
}

async function authReadUsers() {
  const rows = await rest("queueless_users", { query: "?select=record&limit=10000" });
  return (Array.isArray(rows) ? rows : []).map((row) => row.record).filter(Boolean);
}

async function authWriteUser(user) {
  await rest("queueless_users", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { id: user.id, phone_number: user.phoneNumber, record: user },
  });
  return rows;
}

async function authFindUserByPhone(phoneNumber) {
  const rows = await rest("queueless_users", {
    query: `?phone_number=eq.${encodeURIComponent(phoneNumber)}&select=record&limit=1`,
  });
  return rows?.[0]?.record || null;
}

async function authReadSession(sid) {
  const rows = await rest("queueless_sessions", {
    query: `?id=eq.${encodeURIComponent(sid)}&select=user_id,expires_at&limit=1`,
  });
  return rows?.[0] ? { userId: rows[0].user_id, expiresAt: new Date(rows[0].expires_at).getTime() } : null;
}

async function authWriteSession(sid, session) {
  await rest("queueless_sessions", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { id: sid, user_id: session.userId, expires_at: new Date(session.expiresAt).toISOString() },
  });
}

async function authDeleteSession(sid) {
  await rest("queueless_sessions", { method: "DELETE", query: `?id=eq.${encodeURIComponent(sid)}` });
}

function getSupabasePublicConfig() {
  const cfg = getConfig();
  return {
    configured: cfg.configured,
    url: cfg.url,
    anonKeyConfigured: cfg.anonKeyConfigured,
  };
}

async function supabaseFetch(pathname, options = {}) {
  const cfg = getConfig();
  if (!cfg.configured) {
    throw new Error("Supabase server configuration is missing.");
  }
  const headers = {
    apikey: cfg.serviceRoleKey,
    Authorization: `Bearer ${cfg.serviceRoleKey}`,
    ...(options.headers || {}),
  };
  const res = await fetch(`${cfg.url}${pathname}`, {
    ...options,
    headers,
    signal: options.signal || AbortSignal.timeout(15000),
  });
  return res;
}

async function rest(table, { method = "GET", query = "", body, prefer } = {}) {
  const headers = {
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;
  const res = await supabaseFetch(`/rest/v1/${table}${query}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = (json && (json.message || json.error || json.hint)) || `Supabase REST error (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.details = json;
    throw err;
  }
  return json;
}

async function createOrFindAuthUser({ phoneE164, firstName, lastName }) {
  const email = `u_${phoneE164.replace(/\D/g, "")}@queueless.local`;
  const createRes = await supabaseFetch("/auth/v1/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      email_confirm: true,
      user_metadata: {
        phone_e164: phoneE164,
        full_name: [firstName, lastName].filter(Boolean).join(" ").trim() || "Queueless User",
      },
    }),
  });
  if (createRes.ok) {
    const created = await createRes.json();
    return created.id || created.user?.id || null;
  }

  // Fallback: list users and match email/phone if user already exists
  const listRes = await supabaseFetch(`/auth/v1/admin/users?page=1&per_page=200`, {
    method: "GET",
  });
  if (!listRes.ok) return null;
  const payload = await listRes.json().catch(() => null);
  const users = Array.isArray(payload?.users) ? payload.users : [];
  const match = users.find(
    (u) => u.email === email || u.phone === phoneE164 || u.user_metadata?.phone_e164 === phoneE164
  );
  return match ? match.id : null;
}

function toE164(countryCode, phoneNumber) {
  const cc = String(countryCode || "+91").replace(/[^\d+]/g, "");
  const digits = String(phoneNumber || "").replace(/\D/g, "").slice(-10);
  const prefix = cc.startsWith("+") ? cc : `+${cc || "91"}`;
  return `${prefix}${digits}`;
}

async function ensureHouseholdForUser(user) {
  const phoneE164 = toE164(user.countryCode, user.phoneNumber);
  const encodedPhone = encodeURIComponent(phoneE164);

  const existingLinks = await rest("phone_links", {
    query: `?phone_e164=eq.${encodedPhone}&select=id,household_id,auth_user_id,phone_e164&limit=1`,
  });

  if (Array.isArray(existingLinks) && existingLinks.length > 0) {
    const link = existingLinks[0];
    const members = await rest("household_members", {
      query: `?household_id=eq.${encodeURIComponent(link.household_id)}&order=created_at.asc&select=id,household_id,auth_user_id,full_name,relation,date_of_birth,abha_number`,
    });
    const selfMember =
      members.find((m) => m.auth_user_id === link.auth_user_id) || members[0] || null;
    return {
      householdId: link.household_id,
      authUserId: link.auth_user_id,
      memberId: selfMember ? selfMember.id : null,
      members,
    };
  }

  const authUserId = await createOrFindAuthUser({
    phoneE164,
    firstName: user.firstName,
    lastName: user.lastName,
  });
  if (!authUserId) {
    throw new Error("Could not provision Supabase auth user for phone link.");
  }

  const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || "Queueless User";
  const householdRows = await rest("households", {
    method: "POST",
    prefer: "return=representation",
    body: { name: `${user.firstName || "My"}'s Family` },
  });
  const household = householdRows[0];

  await rest("household_access", {
    method: "POST",
    prefer: "return=minimal",
    body: {
      household_id: household.id,
      auth_user_id: authUserId,
      access_role: "owner",
    },
  });

  const memberRows = await rest("household_members", {
    method: "POST",
    prefer: "return=representation",
    body: {
      household_id: household.id,
      auth_user_id: authUserId,
      full_name: fullName,
      relation: "self",
      date_of_birth: user.dob || null,
    },
  });
  const member = memberRows[0];

  await rest("phone_links", {
    method: "POST",
    prefer: "return=minimal",
    body: {
      household_id: household.id,
      auth_user_id: authUserId,
      phone_e164: phoneE164,
      verified_at: user.verifiedAt || new Date().toISOString(),
    },
  });

  return {
    householdId: household.id,
    authUserId,
    memberId: member.id,
    members: [member],
  };
}

async function storageUpload(objectPath, buffer, contentType) {
  const res = await supabaseFetch(`/storage/v1/object/${BUCKET_NAME}/${objectPath}`, {
    method: "POST",
    headers: {
      "Content-Type": contentType || "application/octet-stream",
      "x-upsert": "false",
    },
    body: buffer,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Storage upload failed (${res.status}): ${errText || "Unknown error"}`);
  }
}

async function storageSignedUrl(objectPath, expiresIn = 300) {
  const cfg = getConfig();
  const res = await supabaseFetch(`/storage/v1/object/sign/${BUCKET_NAME}/${objectPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn }),
  });
  if (!res.ok) return null;
  const payload = await res.json().catch(() => null);
  if (!payload || !payload.signedURL) return null;
  return payload.signedURL.startsWith("http")
    ? payload.signedURL
    : `${cfg.url}/storage/v1${payload.signedURL.startsWith("/") ? "" : "/"}${payload.signedURL}`;
}

async function storageRemove(objectPath) {
  await supabaseFetch(`/storage/v1/object/${BUCKET_NAME}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: [objectPath] }),
  }).catch(() => {});
}

async function listVaultDocuments(householdId, memberId = null) {
  const filter = memberId
    ? `household_id=eq.${encodeURIComponent(householdId)}&member_id=eq.${encodeURIComponent(memberId)}`
    : `household_id=eq.${encodeURIComponent(householdId)}`;
  const rows = await rest("documents", {
    query: `?${filter}&order=received_at.desc&limit=100`,
  });
  const records = await Promise.all(
    (rows || []).map(async (row) => {
      const signedUrl = row.storage_path ? await storageSignedUrl(row.storage_path, 300) : null;
      return { ...row, url: signedUrl };
    })
  );
  return records;
}

async function createVaultDocument({
  householdId,
  memberId,
  title,
  docType,
  inputMethod,
  pageCount,
  buffer,
  mimeType,
  originalFilename,
  metadata = {},
}) {
  const id = crypto.randomUUID();
  const safeExt = mimeType === "application/pdf" ? "pdf" : mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const storagePath = `${householdId}/${id}.${safeExt}`;

  await storageUpload(storagePath, buffer, mimeType);
  try {
    const inserted = await rest("documents", {
      method: "POST",
      prefer: "return=representation",
      body: {
        id,
        household_id: householdId,
        member_id: memberId,
        source: "app_upload",
        doc_type: docType,
        storage_path: storagePath,
        original_filename: originalFilename || `${title}.${safeExt}`,
        mime_type: mimeType,
        byte_size: buffer.length,
        input_method: inputMethod,
        page_count: pageCount,
        status: "unverified",
        metadata: { title, ...metadata },
      },
    });
    const record = inserted[0];
    const url = await storageSignedUrl(storagePath, 300);
    return { ...record, url };
  } catch (err) {
    await storageRemove(storagePath);
    throw err;
  }
}

async function getIdentityConnections(memberId) {
  return rest("identity_connections", {
    query: `?member_id=eq.${encodeURIComponent(memberId)}&order=created_at.desc`,
  });
}

async function upsertIdentityConnection({ memberId, provider, providerSubject, status, scopes = [], metadata = {} }) {
  const existing = await rest("identity_connections", {
    query: `?member_id=eq.${encodeURIComponent(memberId)}&provider=eq.${encodeURIComponent(provider)}&limit=1`,
  });
  const payload = {
    provider_subject: providerSubject || null,
    status,
    scopes,
    connected_at: status === "connected" ? new Date().toISOString() : null,
    metadata,
  };
  if (Array.isArray(existing) && existing.length > 0) {
    const updated = await rest("identity_connections", {
      method: "PATCH",
      query: `?id=eq.${encodeURIComponent(existing[0].id)}`,
      prefer: "return=representation",
      body: payload,
    });
    return updated[0];
  }
  const inserted = await rest("identity_connections", {
    method: "POST",
    prefer: "return=representation",
    body: {
      member_id: memberId,
      provider,
      ...payload,
    },
  });
  return inserted[0];
}

async function addFamilyMember({ householdId, fullName, dateOfBirth = null, abhaNumber = null }) {
  const inserted = await rest("household_members", {
    method: "POST",
    prefer: "return=representation",
    body: {
      household_id: householdId,
      full_name: fullName,
      date_of_birth: dateOfBirth,
      abha_number: abhaNumber,
    },
  });
  return inserted[0];
}

async function upsertConsent({ householdId, memberId = null, purpose, scope = {}, status }) {
  const inserted = await rest("consents", {
    method: "POST",
    prefer: "return=representation",
    body: {
      household_id: householdId,
      member_id: memberId,
      purpose,
      scope,
      status,
      granted_at: status === "granted" ? new Date().toISOString() : null,
      revoked_at: status === "revoked" ? new Date().toISOString() : null,
    },
  });
  return inserted[0];
}

async function createEncounter({
  householdId,
  memberId,
  hospitalName,
  visitToken,
  abhaNumber = null,
  clinicalSummary = {},
}) {
  const inserted = await rest("encounters", {
    method: "POST",
    prefer: "return=representation",
    body: {
      household_id: householdId,
      member_id: memberId,
      source_channel: "clinic",
      hospital_name: hospitalName,
      queueless_visit_token: visitToken,
      abha_number: abhaNumber,
      occurred_at: new Date().toISOString(),
      clinical_summary: clinicalSummary,
    },
  });
  return inserted[0];
}

module.exports = {
  isSupabaseConfigured,
  authReadUsers,
  authWriteUser,
  authFindUserByPhone,
  authReadSession,
  authWriteSession,
  authDeleteSession,
  getSupabasePublicConfig,
  ensureHouseholdForUser,
  listVaultDocuments,
  createVaultDocument,
  getIdentityConnections,
  upsertIdentityConnection,
  addFamilyMember,
  upsertConsent,
  createEncounter,
};
