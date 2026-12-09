import { toUserFriendlyError } from "../utils/friendlyErrors.js";
import { waitForImportJob } from "../utils/importJobClient.js";

const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL ||
  "https://summit-scene-backend.onrender.com";
const REQUEST_TIMEOUT_MS = 15000;

function buildHeaders(token) {
  return {
    "Content-Type": "application/json",
    ...(token && { Authorization: `Bearer ${token}` }),
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function readJsonSafely(response) {
  const text = await response.text();
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    if (/^\s*<!doctype|^\s*<html/i.test(text)) {
      return { message: `Unexpected server response (${response.status})` };
    }

    return { message: text };
  }
}

export async function fetchBusinessRequests(token, status = "pending") {
  try {
    const params = new URLSearchParams();
    params.set("status", status);

    const res = await fetchWithTimeout(
      `${API_BASE_URL}/api/users/admin/business-requests?${params.toString()}`,
      { headers: buildHeaders(token) }
    );
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(
        data.error ||
          data.message ||
          `Failed to load business requests (${res.status})`
      );
    }

    return Array.isArray(data) ? data : [];
  } catch (error) {
    const normalized =
      error?.name === "AbortError"
        ? new Error("Business requests timed out. Please try again.")
        : error;

    throw toUserFriendlyError(
      normalized,
      "We couldn't load business requests right now. Please try again."
    );
  }
}

export async function fetchAdminDashboardStats(token) {
  try {
    const res = await fetchWithTimeout(
      `${API_BASE_URL}/api/users/admin/dashboard-stats`,
      { headers: buildHeaders(token) }
    );
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(
        data.error ||
          data.message ||
          `Failed to load admin dashboard stats (${res.status})`
      );
    }

    return data && typeof data === "object" ? data : {};
  } catch (error) {
    const normalized =
      error?.name === "AbortError"
        ? new Error("Admin dashboard stats timed out. Please try again.")
        : error;

    throw toUserFriendlyError(
      normalized,
      "Dashboard stats are temporarily unavailable."
    );
  }
}

export async function updateBusinessRequest(userId, status, token) {
  try {
    const res = await fetchWithTimeout(
      `${API_BASE_URL}/api/users/admin/business-requests/${userId}`,
      {
        method: "PATCH",
        headers: buildHeaders(token),
        body: JSON.stringify({ status }),
      }
    );
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(
        data.error ||
          data.message ||
          `Failed to update business request (${res.status})`
      );
    }

    return data;
  } catch (error) {
    const normalized =
      error?.name === "AbortError"
        ? new Error("Business request update timed out. Please try again.")
        : error;

    throw toUserFriendlyError(
      normalized,
      "We couldn't update that business request right now. Please try again."
    );
  }
}

export async function fetchAdminAccounts(token) {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/api/users/admin/admins`, {
      headers: buildHeaders(token),
    });
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(
        data.error ||
          data.message ||
          `Failed to load admin accounts (${res.status})`
      );
    }

    return Array.isArray(data) ? data : [];
  } catch (error) {
    const normalized =
      error?.name === "AbortError"
        ? new Error("Admin accounts request timed out. Please try again.")
        : error;

    throw toUserFriendlyError(
      normalized,
      "We couldn't load admin accounts right now. Please try again."
    );
  }
}

export async function updateAdminAccount(email, isAdmin, token) {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/api/users/admin/admins`, {
      method: "PATCH",
      headers: buildHeaders(token),
      body: JSON.stringify({ email, isAdmin }),
    });
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(
        data.error ||
          data.message ||
          `Failed to update admin account (${res.status})`
      );
    }

    return data;
  } catch (error) {
    const normalized =
      error?.name === "AbortError"
        ? new Error("Admin account update timed out. Please try again.")
        : error;

    throw toUserFriendlyError(
      normalized,
      "We couldn't update admin access right now. Please try again."
    );
  }
}

export async function fetchImportCandidates(token, status = "pending", skip = 0) {
  try {
    const params = new URLSearchParams();
    params.set("status", status);
    params.set("skip", String(Math.max(0, Number(skip) || 0)));
    const res = await fetchWithTimeout(
      `${API_BASE_URL}/api/event-import/candidates?${params.toString()}`,
      { headers: buildHeaders(token) }
    );
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(data.message || `Failed to load import candidates (${res.status})`);
    }

    return Array.isArray(data) ? data : [];
  } catch (error) {
    const normalized =
      error?.name === "AbortError"
        ? new Error("Import candidates timed out. Please try again.")
        : error;
    throw toUserFriendlyError(
      normalized,
      "We couldn't load event import candidates right now."
    );
  }
}

export async function approveImportCandidate(candidateId, token, event = {}) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/${candidateId}/approve`,
    {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify({ event }),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to approve candidate (${res.status})`),
      "We couldn't approve that event right now."
    );
  }

  return data;
}

export async function updateImportCandidate(candidateId, updates, token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/${candidateId}`,
    {
      method: "PATCH",
      headers: buildHeaders(token),
      body: JSON.stringify(updates || {}),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to update candidate (${res.status})`),
      "We couldn't save that imported event right now."
    );
  }

  return data;
}

export async function rejectSelectedImportCandidates(candidateIds, token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/reject-selected`,
    {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify({ candidateIds }),
    }
  );
  const data = await readJsonSafely(res);
  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to reject selected candidates (${res.status})`),
      "We couldn't reject those events right now."
    );
  }
  return data;
}

export async function rejectImportCandidate(candidateId, token, importNotes = "") {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/${candidateId}/reject`,
    {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify({ importNotes }),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to reject candidate (${res.status})`),
      "We couldn't reject that event right now."
    );
  }

  return data;
}

export async function approveHighConfidenceImportCandidates(token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/approve-high-confidence`,
    {
      method: "POST",
      headers: buildHeaders(token),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to approve high confidence events (${res.status})`),
      "We couldn't approve high confidence events right now."
    );
  }

  return data;
}

export async function cleanupStaleImportCandidates(token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/cleanup-stale`,
    {
      method: "POST",
      headers: buildHeaders(token),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to clean stale imports (${res.status})`),
      "We couldn't clean stale imported events right now."
    );
  }

  return data;
}

export async function cleanupDuplicateImportCandidates(token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/cleanup-duplicates`,
    { method: "POST", headers: buildHeaders(token) }
  );
  const data = await readJsonSafely(res);
  if (!res.ok) {
    throw toUserFriendlyError(new Error(data.message || `Failed to clean duplicate imports (${res.status})`),
      "We couldn't clean duplicate imported events right now.");
  }
  return data;
}

export async function archiveExpiredImportCandidates(token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/candidates/archive-expired`,
    { method: "POST", headers: buildHeaders(token) }
  );
  const data = await readJsonSafely(res);
  if (!res.ok) {
    throw toUserFriendlyError(new Error(data.message || `Failed to archive past imports (${res.status})`),
      "We couldn't archive past imported events right now.");
  }
  return data;
}

async function runImportJob(token, sourceId) {
  let res;
  try {
    res = await fetchWithTimeout(`${API_BASE_URL}/api/event-import/runs`, {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify(sourceId ? { sourceId } : {}),
    });
  } catch {
    throw new Error("Could not confirm the import started. It may already be running. Check your connection, then press Run Importer to reconnect.");
  }
  const data = await readJsonSafely(res);

  if (!res.ok) {
    if (res.status === 404) {
      throw new Error("The backend needs the importer update deployed before this app can run imports.");
    }
    throw toUserFriendlyError(
      new Error(data.message || `Failed to run event importer (${res.status})`),
      "We couldn't run the event importer right now."
    );
  }

  return waitForImportJob(data.job, async () => {
    const status = await fetchWithTimeout(`${API_BASE_URL}/api/event-import/runs/current`, {
      headers: buildHeaders(token),
    });
    const result = await readJsonSafely(status);
    if (!status.ok) throw new Error(result.message || "Could not read importer status.");
    return result.job;
  });
}

export async function runEventImporter(token) {
  return runImportJob(token);
}

export async function seedStarterEventSources(token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/sources/seed-starter`,
    {
      method: "POST",
      headers: buildHeaders(token),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to seed event sources (${res.status})`),
      "We couldn't add the starter event sources right now."
    );
  }

  return data;
}

export async function fetchEventSources(token) {
  const res = await fetchWithTimeout(`${API_BASE_URL}/api/event-import/sources`, {
    headers: buildHeaders(token),
  });
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to load event sources (${res.status})`),
      "We couldn't load event sources right now."
    );
  }

  return Array.isArray(data) ? data : [];
}

export async function createEventSource(source, token) {
  const res = await fetchWithTimeout(`${API_BASE_URL}/api/event-import/sources`, {
    method: "POST",
    headers: buildHeaders(token),
    body: JSON.stringify(source || {}),
  });
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to create event source (${res.status})`),
      "We couldn't create that event source right now."
    );
  }

  return data;
}

export async function updateEventSource(sourceId, updates, token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/sources/${sourceId}`,
    {
      method: "PATCH",
      headers: buildHeaders(token),
      body: JSON.stringify(updates || {}),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to update event source (${res.status})`),
      "We couldn't update that event source right now."
    );
  }

  return data;
}

export async function deleteEventSource(sourceId, token) {
  const res = await fetchWithTimeout(
    `${API_BASE_URL}/api/event-import/sources/${sourceId}`,
    {
      method: "DELETE",
      headers: buildHeaders(token),
    }
  );
  const data = await readJsonSafely(res);

  if (!res.ok) {
    throw toUserFriendlyError(
      new Error(data.message || `Failed to delete event source (${res.status})`),
      "We couldn't delete that event source right now."
    );
  }

  return data;
}

export async function retryEventSource(sourceId, token) {
  return runImportJob(token, sourceId);
}
