/**
 * Permission-Aware Hybrid RAG Frontend Console
 */

const API_BASE =
  window.API_BASE ||
  (window.location.hostname.endsWith('vercel.app') ? '/api' : window.location.origin);

const CLASSIFICATIONS = {
  0: { name: 'PUBLIC', colorClass: 'level-0' },
  1: { name: 'INTERNAL', colorClass: 'level-1' },
  2: { name: 'CONFIDENTIAL', colorClass: 'level-2' },
  3: { name: 'RESTRICTED', colorClass: 'level-3' },
};

const DEFAULT_PERSONAS = [
  {
    id: 'badge-1',
    name: 'Alice Vance',
    tenant_id: '11111111-1111-1111-1111-111111111111',
    org_name: 'Apex Global Inc',
    roles: ['engineering'],
    clearance: 1,
    token: null,
  },
  {
    id: 'badge-2',
    name: 'Bob Sterling',
    tenant_id: '11111111-1111-1111-1111-111111111111',
    org_name: 'Apex Global Inc',
    roles: ['finance'],
    clearance: 2,
    token: null,
  },
  {
    id: 'badge-3',
    name: 'Charlie Cross',
    tenant_id: '11111111-1111-1111-1111-111111111111',
    org_name: 'Apex Global Inc',
    roles: ['executive'],
    clearance: 3,
    token: null,
  },
  {
    id: 'badge-4',
    name: 'Dave Vance',
    tenant_id: '22222222-2222-2222-2222-222222222222',
    org_name: 'Nexus Dynamics LLC',
    roles: ['engineering', 'finance'],
    clearance: 3,
    token: null,
  },
];

let activePersonas = [];
let selectedFile = null;

window.addEventListener('DOMContentLoaded', () => {
  renderPersonas();
  pollTelemetry();
  setInterval(pollTelemetry, 8000);
});

function switchView(viewName) {
  document.getElementById('view-dashboard').classList.add('hidden');
  document.getElementById('view-admin').classList.add('hidden');
  document.getElementById('view-audit').classList.add('hidden');

  document.getElementById('nav-btn-dashboard').classList.remove('active');
  document.getElementById('nav-btn-admin').classList.remove('active');
  document.getElementById('nav-btn-audit').classList.remove('active');

  if (viewName === 'dashboard') {
    document.getElementById('view-dashboard').classList.remove('hidden');
    document.getElementById('nav-btn-dashboard').classList.add('active');
  } else if (viewName === 'admin') {
    document.getElementById('view-admin').classList.remove('hidden');
    document.getElementById('nav-btn-admin').classList.add('active');
    loadTenantDocuments();
  } else if (viewName === 'audit') {
    document.getElementById('view-audit').classList.remove('hidden');
    document.getElementById('nav-btn-audit').classList.add('active');
    loadAuditLedger();
  }
}

function switchAdminTab(tabName) {
  document.getElementById('tab-ingest-btn').classList.remove('active');
  document.getElementById('tab-records-btn').classList.remove('active');
  document.getElementById('admin-tab-ingest').classList.add('hidden');
  document.getElementById('admin-tab-records').classList.add('hidden');

  if (tabName === 'ingest') {
    document.getElementById('tab-ingest-btn').classList.add('active');
    document.getElementById('admin-tab-ingest').classList.remove('hidden');
  } else {
    document.getElementById('tab-records-btn').classList.add('active');
    document.getElementById('admin-tab-records').classList.remove('hidden');
    loadTenantDocuments();
  }
}

async function pollTelemetry() {
  try {
    const healthRes = await fetch(`${API_BASE}/health`);
    if (healthRes.ok) {
      const h = await healthRes.json();
      document.getElementById('telemetry-health').innerText = `DB: ${String(h.db).toUpperCase()}`;
    } else {
      document.getElementById('telemetry-health').innerText = 'STATUS: DEGRADED';
    }
  } catch {
    document.getElementById('telemetry-health').innerText = 'STATUS: OFFLINE';
  }
}

async function seedDefaultPersonas() {
  activePersonas = JSON.parse(JSON.stringify(DEFAULT_PERSONAS));
  await Promise.all(
    activePersonas.map(async (persona) => {
      persona.token = await fetchToken(persona);
    })
  );
  renderPersonas();
}

async function fetchToken(persona, requireAdmin = false) {
  try {
    let adminPasscode;
    if (requireAdmin) {
      adminPasscode = sessionStorage.getItem('demo_admin_passcode') || '';
      if (!adminPasscode) {
        const entered = window.prompt('Enter Demo Admin Passcode to unlock document upload/delete:');
        if (!entered) return null;
        adminPasscode = entered.trim();
        sessionStorage.setItem('demo_admin_passcode', adminPasscode);
      }
    }

    const res = await fetch(`${API_BASE}/demo/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: persona.tenant_id,
        user_id: persona.name.toLowerCase().replace(/\s+/g, '_'),
        roles: persona.roles,
        clearance: persona.clearance,
        ...(requireAdmin ? { adminPasscode } : {}),
      }),
    });

    if (res.status === 403 && requireAdmin) {
      sessionStorage.removeItem('demo_admin_passcode');
      alert('Invalid Demo Admin Passcode.');
      return null;
    }
    if (!res.ok) throw new Error('Token issue failed');
    const data = await res.json();
    return data.token;
  } catch {
    return null;
  }
}

function renderPersonas() {
  const container = document.getElementById('persona-grid-container');
  container.innerHTML = '';
  document.getElementById('badge-count-label').innerText = `${activePersonas.length} / 4 ACTIVE`;

  if (activePersonas.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3>No Active Personas</h3>
        <p>Load the 4 demo personas or create custom users with different organizations, roles, and clearance levels to compare retrieval isolation side-by-side.</p>
        <div style="display: flex; justify-content: center; gap: 10px;">
          <button class="btn-secondary" onclick="openAddPersonaModal()">Add Persona</button>
          <button class="btn-primary" onclick="seedDefaultPersonas()">Load 4 Demo Personas</button>
        </div>
      </div>
    `;
    return;
  }

  activePersonas.forEach((persona, index) => {
    const classMeta = CLASSIFICATIONS[persona.clearance] || CLASSIFICATIONS[0];
    const card = document.createElement('div');
    card.className = 'persona-card';
    card.id = `persona-card-${persona.id}`;
    card.innerHTML = `
      <div class="clearance-bar ${classMeta.colorClass}"></div>
      <div class="persona-header">
        <div class="persona-top">
          <div>
            <div class="persona-name">${escapeHtml(persona.name)}</div>
            <div class="persona-org">${escapeHtml(persona.org_name)}</div>
          </div>
          <div class="persona-header-right">
            <span class="clearance-badge ${classMeta.colorClass}">
              L${persona.clearance} · ${classMeta.name}
            </span>
            <button class="btn-icon" onclick="removePersona(${index})" title="Remove Persona" aria-label="Remove Persona">✕</button>
          </div>
        </div>
        <div class="persona-roles">
          ${persona.roles.map((r) => `<span class="role-chip">${escapeHtml(r)}</span>`).join('')}
        </div>
      </div>

      <div class="persona-body">
        <div class="response-box" id="output-${persona.id}">
          <div class="response-placeholder">Waiting for query...</div>
        </div>

        <form class="persona-query-form" onsubmit="handleSingleQuery(event, ${index})">
          <input
            type="text"
            id="query-input-${persona.id}"
            class="persona-query-input"
            placeholder="Ask as ${escapeHtml(persona.name)}..."
          />
          <button type="submit" class="persona-query-btn">Ask</button>
        </form>
      </div>
    `;
    container.appendChild(card);
  });
}

function setBroadcastPrompt(prompt) {
  document.getElementById('broadcast-input').value = prompt;
  handleBroadcastQuery();
}

function getSelectedMode() {
  return document.getElementById('retrieval-mode')?.value || 'hybrid';
}

async function handleBroadcastQuery() {
  const query = document.getElementById('broadcast-input').value.trim();
  if (!query) return;

  activePersonas.forEach((persona) => {
    dispatchQueryToPersona(persona, query);
  });
}

async function handleSingleQuery(e, index) {
  e.preventDefault();
  const persona = activePersonas[index];
  const input = document.getElementById(`query-input-${persona.id}`);
  const query = input.value.trim();
  if (!query) return;
  dispatchQueryToPersona(persona, query);
}

async function dispatchQueryToPersona(persona, query) {
  const outputBox = document.getElementById(`output-${persona.id}`);
  const mode = getSelectedMode();
  outputBox.innerHTML = `
    <div class="response-loading">
      <span class="telemetry-dot"></span>
      <span>Running ${escapeHtml(mode)} retrieval &amp; permission checks...</span>
    </div>
  `;

  try {
    if (!persona.token) {
      persona.token = await fetchToken(persona);
    }

    const res = await fetch(`${API_BASE}/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${persona.token}`,
      },
      body: JSON.stringify({ query, mode }),
    });

    const data = await res.json();
    const isDenial =
      !res.ok ||
      (data.answer && data.answer.includes('cannot find any authorized information')) ||
      !data.citations ||
      data.citations.length === 0;

    if (isDenial) {
      outputBox.innerHTML = `
        <div class="denial-card">
          <div class="denial-title">NO AUTHORIZED RESULTS</div>
          <div class="denial-text">${escapeHtml(data.answer || 'I cannot find any authorized information to answer your query.')}</div>
        </div>
      `;
      return;
    }

    const citationsHtml = `
      <div class="excerpts-wrap">
        <div class="excerpts-title">RETRIEVED SOURCES (${data.citations.length}) · MODE: ${escapeHtml(mode.toUpperCase())}</div>
        ${data.citations
          .map((c, i) => {
            const sens = CLASSIFICATIONS[c.sensitivity] || CLASSIFICATIONS[0];
            const simPct = ((c.similarity ?? 0) * 100).toFixed(1);
            const lexScore = Number(c.lexical_score ?? 0).toFixed(3);
            const rrfScore = Number(c.rrf_score ?? 0).toFixed(4);
            const sectionHtml = c.section_heading
              ? `<div class="excerpt-section">§ ${escapeHtml(c.section_heading)}</div>`
              : '';
            return `
              <div class="excerpt-item ${sens.colorClass}">
                <div class="excerpt-head">
                  <span class="excerpt-file">${escapeHtml(c.filename || 'record_' + (i + 1))}</span>
                  <span class="clearance-badge ${sens.colorClass}">L${c.sensitivity}</span>
                </div>
                ${sectionHtml}
                <div class="excerpt-scores">
                  <span>RRF: ${rrfScore}</span>
                  <span>Dense: ${simPct}%</span>
                  <span>Lex: ${lexScore}</span>
                </div>
                <div class="excerpt-snippet">${escapeHtml(c.text ? c.text.substring(0, 180) + (c.text.length > 180 ? '...' : '') : '')}</div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    outputBox.innerHTML = `
      <div class="response-meta">
        <span class="status-tag-ok">AUTHORIZED RESPONSE</span>
        <span class="model-tag">${escapeHtml(data.model || 'gemini')}</span>
      </div>
      <div class="answer-text">${escapeHtml(data.answer)}</div>
      ${citationsHtml}
    `;
  } catch (err) {
    outputBox.innerHTML = `
      <div class="denial-card">
        <div class="denial-title">REQUEST ERROR</div>
        <div class="denial-text">${escapeHtml(err.message)}</div>
      </div>
    `;
  }
}

function openAddPersonaModal() {
  if (activePersonas.length >= 4) {
    alert('Maximum 4 personas can be active simultaneously.');
    return;
  }
  document.getElementById('modal-add-persona').classList.remove('hidden');
}

function closeAddPersonaModal() {
  document.getElementById('modal-add-persona').classList.add('hidden');
}

async function handleCreatePersona(e) {
  e.preventDefault();
  const name = document.getElementById('modal-persona-name').value.trim();
  const tenant_id = document.getElementById('modal-persona-tenant').value;
  const org_name =
    tenant_id === '11111111-1111-1111-1111-111111111111' ? 'Apex Global Inc' : 'Nexus Dynamics LLC';
  const clearance = parseInt(document.getElementById('modal-persona-clearance').value, 10);
  const roles = Array.from(document.querySelectorAll('input[name="modal_roles"]:checked')).map((cb) => cb.value);

  if (roles.length === 0) {
    alert('Please select at least one role.');
    return;
  }

  const newPersona = {
    id: `badge-${Date.now()}`,
    name,
    tenant_id,
    org_name,
    roles,
    clearance,
    token: null,
  };

  newPersona.token = await fetchToken(newPersona);
  if (!newPersona.token) {
    alert('Failed to create persona token. Please check backend connectivity.');
    return;
  }
  activePersonas.push(newPersona);
  closeAddPersonaModal();
  renderPersonas();
}

function removePersona(index) {
  activePersonas.splice(index, 1);
  renderPersonas();
}

function handleFileSelected(e) {
  selectedFile = e.target.files[0];
  if (selectedFile) {
    document.getElementById('file-label').innerText = `${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`;
  }
}

async function handleDocumentUpload(e) {
  e.preventDefault();
  if (!selectedFile) {
    alert('Please select a file to upload.');
    return;
  }

  const tenantId = document.getElementById('ingest-tenant').value;
  const sensitivity = parseInt(document.getElementById('ingest-sensitivity').value, 10);
  const checkedRoles = Array.from(document.querySelectorAll('input[name="ingest_roles"]:checked')).map(
    (cb) => cb.value
  );

  if (checkedRoles.length === 0) {
    alert('Please select at least one allowed role.');
    return;
  }

  const adminToken = await fetchToken(
    {
      tenant_id: tenantId,
      roles: ['admin', 'editor'],
      clearance: 3,
      name: 'admin',
    },
    true
  );
  if (!adminToken) return;

  const formData = new FormData();
  formData.append('file', selectedFile);
  formData.append('sensitivity', sensitivity.toString());
  checkedRoles.forEach((r) => formData.append('allowed_roles', r));

  try {
    const res = await fetch(`${API_BASE}/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || 'Ingestion failed');
    }

    alert('Document chunked, embedded, and indexed successfully!');
    selectedFile = null;
    document.getElementById('file-label').innerText = 'Click to select a file';
    document.getElementById('ingest-form').reset();
    const recordsTenantSelect = document.getElementById('records-tenant');
    if (recordsTenantSelect) recordsTenantSelect.value = tenantId;
    switchAdminTab('records');
  } catch (err) {
    alert(`Failed to index document: ${err.message}`);
  }
}

async function loadTenantDocuments() {
  const tableBody = document.getElementById('records-table-body');
  tableBody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">Loading documents...</td></tr>`;

  const tenantId =
    document.getElementById('records-tenant')?.value || '11111111-1111-1111-1111-111111111111';
  const viewerToken = await fetchToken({
    tenant_id: tenantId,
    roles: ['engineering'],
    clearance: 3,
    name: 'records_viewer',
  });

  try {
    const res = await fetch(`${API_BASE}/documents`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    const data = await res.json();

    if (!data.documents || data.documents.length === 0) {
      tableBody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">No documents found for this tenant.</td></tr>`;
      return;
    }

    tableBody.innerHTML = data.documents
      .map((d) => {
        const sens = CLASSIFICATIONS[d.sensitivity] || CLASSIFICATIONS[0];
        return `
          <tr>
            <td style="font-family: var(--font-mono); font-size: 12px;">${escapeHtml(d.filename)}</td>
            <td>
              <span class="clearance-badge ${sens.colorClass}">
                L${d.sensitivity} · ${sens.name}
              </span>
            </td>
            <td>${d.allowed_roles.map((r) => `<span class="role-chip">${escapeHtml(r)}</span>`).join(' ')}</td>
            <td style="font-family: var(--font-mono); font-size: 12px;">${d.chunk_count || 1}</td>
            <td><span style="color: var(--lvl-0); font-family: var(--font-mono); font-size: 11px;">${escapeHtml((d.status || 'indexed').toUpperCase())}</span></td>
            <td class="text-right">
              <button class="btn-danger-ghost" onclick="deleteRecord('${d.id}')">Delete</button>
            </td>
          </tr>
        `;
      })
      .join('');
  } catch (err) {
    tableBody.innerHTML = `<tr><td colspan="6" style="color: #fca5a5;">Failed to load documents: ${escapeHtml(err.message)}</td></tr>`;
  }
}

async function deleteRecord(docId) {
  if (!confirm('Delete this document and cascade-delete all its chunks and vectors?')) return;

  const tenantId =
    document.getElementById('records-tenant')?.value || '11111111-1111-1111-1111-111111111111';
  const adminToken = await fetchToken(
    {
      tenant_id: tenantId,
      roles: ['admin'],
      clearance: 3,
      name: 'admin',
    },
    true
  );
  if (!adminToken) return;

  try {
    const res = await fetch(`${API_BASE}/documents/${docId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (!res.ok) throw new Error('Delete failed');
    loadTenantDocuments();
  } catch (err) {
    alert(`Could not delete document: ${err.message}`);
  }
}

async function loadAuditLedger() {
  const tableBody = document.getElementById('audit-table-body');
  tableBody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">Loading audit events...</td></tr>`;

  const tenantId =
    document.getElementById('audit-tenant')?.value || '11111111-1111-1111-1111-111111111111';
  const auditToken = await fetchToken(
    {
      tenant_id: tenantId,
      roles: ['admin'],
      clearance: 3,
      name: 'admin',
    },
    true
  );

  if (!auditToken) {
    tableBody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">Admin passcode required to view audit logs.</td></tr>`;
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/audit?limit=25`, {
      headers: { Authorization: `Bearer ${auditToken}` },
    });
    const data = await res.json();

    if (!data.events || data.events.length === 0) {
      tableBody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">No audit events recorded yet.</td></tr>`;
      return;
    }

    tableBody.innerHTML = data.events
      .map((ev) => {
        const queryDisplay = ev.applied_filter?.raw_query
          ? escapeHtml(ev.applied_filter.raw_query)
          : `${escapeHtml((ev.query_hash || ev.request_id || '').substring(0, 12))}...`;
        return `
          <tr>
            <td style="font-family: var(--font-mono); font-weight: 600;">#${ev.seq}</td>
            <td style="font-family: var(--font-mono); font-size: 12px; color: var(--text-secondary);">${new Date(ev.timestamp).toLocaleTimeString()}</td>
            <td style="font-weight: 500;">${escapeHtml(ev.user_id)}</td>
            <td>
              ${ev.roles.map((r) => `<span class="role-chip">${escapeHtml(r)}</span>`).join(' ')}
              <span class="role-chip">L${ev.clearance}</span>
            </td>
            <td style="font-family: var(--font-mono); font-size: 11px; color: var(--text-secondary); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(ev.applied_filter?.raw_query || ev.query_hash || '')}">${queryDisplay}</td>
            <td style="font-family: var(--font-mono); font-size: 11px;">
              <span style="color: var(--text-muted);">${ev.prev_hash.substring(0, 8)}</span>
              <span style="color: var(--text-muted);"> → </span>
              <span style="color: var(--text-primary); font-weight: 600;">${ev.entry_hash.substring(0, 8)}</span>
            </td>
          </tr>
        `;
      })
      .join('');
  } catch (err) {
    tableBody.innerHTML = `<tr><td colspan="6" style="color: #fca5a5;">Failed to load audit events: ${escapeHtml(err.message)}</td></tr>`;
  }
}

async function verifyAuditLedger() {
  const banner = document.getElementById('audit-verification-banner');
  banner.className = 'audit-banner';
  banner.innerHTML = 'Running SHA-256 hash chain verification...';

  const tenantId =
    document.getElementById('audit-tenant')?.value || '11111111-1111-1111-1111-111111111111';
  const auditToken = await fetchToken(
    {
      tenant_id: tenantId,
      roles: ['admin'],
      clearance: 3,
      name: 'admin',
    },
    true
  );

  if (!auditToken) {
    banner.className = 'audit-banner invalid';
    banner.innerHTML = 'Admin passcode required to verify audit logs.';
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/audit/verify`, {
      headers: { Authorization: `Bearer ${auditToken}` },
    });
    const data = await res.json();

    if (data.valid) {
      banner.className = 'audit-banner valid';
      const totalEvents = data.total_events ?? data.events_verified ?? 0;
      banner.innerHTML = `VERIFIED: All ${escapeHtml(String(totalEvents))} audit entries form an unbroken SHA-256 hash chain from genesis.`;
    } else {
      banner.className = 'audit-banner invalid';
      const brokenSeq = data.details?.brokenSeq ?? data.broken_seq ?? 'unknown';
      banner.innerHTML = `TAMPERING DETECTED: Hash chain mismatch at sequence #${escapeHtml(String(brokenSeq))}.`;
    }
  } catch (err) {
    banner.className = 'audit-banner invalid';
    banner.innerHTML = `Verification error: ${escapeHtml(err.message)}`;
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
