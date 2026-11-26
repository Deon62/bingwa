(() => {
  const API = window.API_BASE || '';
  // Admin auth uses a bearer token (cookies don't work between the Vercel UI and the Render API).
  const TOKEN_KEY = 'bd_admin_token';
  const authHeader = () => {
    const t = localStorage.getItem(TOKEN_KEY);
    return t ? { Authorization: `Bearer ${t}` } : {};
  };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const st = { status: 'paid', q: '', page: 1, limit: 50, total: 0, rows: [], current: null };

  const fmtMoney = (n) => 'KSh ' + Number(n || 0).toLocaleString('en-KE');
  const fmtPhone = (p) => (p ? String(p).replace(/^254/, '0').replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3') : '');
  const fmtTime = (t) => t ? new Date(t).toLocaleString('en-KE', {
    timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }) : '—';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(path, opts = {}) {
    const res = await fetch(API + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...authHeader(), ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.endsWith('/login')) { localStorage.removeItem(TOKEN_KEY); showLogin(); throw new Error('Signed out'); }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  // ---------- auth ----------

  function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#password').focus(); }
  function showApp() { $('#login').hidden = true; $('#app').hidden = false; refresh(); }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#loginError');
    err.hidden = true;
    try {
      const r = await api('/api/admin/login', { method: 'POST', body: { password: $('#password').value } });
      if (r.token) localStorage.setItem(TOKEN_KEY, r.token);
      $('#password').value = '';
      showApp();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });

  $('#csvLink').addEventListener('click', async (e) => {
    e.preventDefault();
    const res = await fetch(`${API}/api/admin/orders.csv${st.status ? `?status=${st.status}` : ''}`, { headers: authHeader() });
    if (!res.ok) return alertInline('Export failed');
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `orders-${Date.now()}.csv` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $('#logout').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    localStorage.removeItem(TOKEN_KEY);
    showLogin();
  });

  // ---------- list ----------

  async function refresh() {
    const params = new URLSearchParams({ page: st.page, limit: st.limit });
    if (st.status) params.set('status', st.status);
    if (st.q) params.set('q', st.q);
    const [stats, list] = await Promise.all([
      api('/api/admin/stats'),
      api('/api/admin/orders?' + params),
    ]);
    $('#sAwaiting').textContent = stats.awaiting_delivery;
    $('#sPending').textContent = stats.pending;
    $('#sPaidToday').textContent = stats.paid_today;
    $('#sRevenue').textContent = fmtMoney(stats.revenue_today);


    st.rows = list.rows;
    st.total = list.total;
    renderRows();
  }

  function renderRows() {
    const tbody = $('#rows');
    tbody.innerHTML = st.rows.map((o) => `
      <tr data-ref="${esc(o.ref)}">
        <td class="mono">${esc(fmtTime(o.created_at))}<span class="sub">${esc(o.ref)}</span></td>
        <td>${esc(o.offer_label)}</td>
        <td class="mono">${esc(fmtMoney(o.amount))}</td>
        <td class="mono">${esc(fmtPhone(o.pay_phone))}</td>
        <td class="mono">${esc(fmtPhone(o.recipient_phone))}${o.recipient_phone !== o.pay_phone ? '<span class="sub">different number</span>' : ''}</td>
        <td class="mono">${esc(o.mpesa_receipt || '—')}</td>
        <td><span class="chip ${esc(o.status)}">${esc(o.status)}</span>${o.note ? `<span class="sub" title="${esc(o.note)}">has note</span>` : ''}</td>
        <td>${o.status === 'paid' ? `<button class="row-btn" data-deliver="${esc(o.ref)}">Delivered</button>`
          : o.status === 'pending' ? `<button class="row-btn soft" data-recheck="${esc(o.ref)}">Re-check</button>` : ''}</td>
      </tr>`).join('');
    $('#empty').hidden = st.rows.length > 0;
    const pages = Math.max(1, Math.ceil(st.total / st.limit));
    $('#pageInfo').textContent = `${st.total} order${st.total === 1 ? '' : 's'} · page ${st.page} of ${pages}`;
    $('#prev').disabled = st.page <= 1;
    $('#next').disabled = st.page >= pages;
  }

  $('#rows').addEventListener('click', async (e) => {
    const deliver = e.target.closest('[data-deliver]')?.dataset.deliver;
    const recheck = e.target.closest('[data-recheck]')?.dataset.recheck;
    if (deliver || recheck) {
      e.stopPropagation();
      e.target.disabled = true;
      try {
        if (deliver) await api(`/api/admin/orders/${deliver}`, { method: 'POST', body: { status: 'delivered' } });
        else await api(`/api/admin/orders/${recheck}/recheck`, { method: 'POST' });
      } catch (ex) { alertInline(ex.message); }
      return refresh();
    }
    const ref = e.target.closest('tr[data-ref]')?.dataset.ref;
    if (ref) openDetail(st.rows.find((o) => o.ref === ref));
  });

  function alertInline(msg) { $('#pageInfo').textContent = msg; }

  $('#filters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-status]');
    if (!b) return;
    $$('#filters .tab').forEach((t) => t.setAttribute('aria-selected', String(t === b)));
    st.status = b.dataset.status;
    st.page = 1;
    refresh();
  });

  let searchTimer;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      st.q = e.target.value.trim();
      st.page = 1;
      // Searching should look across all statuses.
      if (st.q) {
        st.status = '';
        $$('#filters .tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.status === '')));
      }
      refresh();
    }, 250);
  });

  $('#prev').addEventListener('click', () => { st.page--; refresh(); });
  $('#next').addEventListener('click', () => { st.page++; refresh(); });

  // ---------- detail ----------

  const detail = $('#detail');

  function openDetail(o) {
    st.current = o;
    $('#dRef').textContent = o.ref;
    $('#dTitle').textContent = `${o.offer_label} · ${fmtMoney(o.amount)}`;
    const items = [
      ['Status', `<span class="chip ${esc(o.status)}">${esc(o.status)}</span>`],
      ['Paid by', esc(fmtPhone(o.pay_phone))],
      ['Receive on', esc(fmtPhone(o.recipient_phone))],
      ['M-PESA paid from', esc(fmtPhone(o.paid_phone) || '—')],
      ['Created', esc(fmtTime(o.created_at))],
      ['Paid', esc(fmtTime(o.paid_at))],
      ['Delivered', esc(fmtTime(o.delivered_at))],
      ['PayHero ref', esc(o.provider_ref || '—')],
      ['Result', esc(o.result_desc || '—')],
    ];
    $('#dList').innerHTML = items.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    $('#dReceipt').value = o.mpesa_receipt || '';
    $('#dNote').value = o.note || '';
    $('#dError').hidden = true;
    detail.showModal();
  }

  async function saveDetail(extra) {
    const err = $('#dError');
    err.hidden = true;
    try {
      const updated = await api(`/api/admin/orders/${st.current.ref}`, {
        method: 'POST',
        body: { note: $('#dNote').value, receipt: $('#dReceipt').value, ...extra },
      });
      await refresh();
      openDetail(updated);
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  }

  detail.addEventListener('click', async (e) => {
    if (e.target === detail || e.target.closest('[data-close]')) return detail.close();
    const set = e.target.closest('[data-set]')?.dataset.set;
    if (set) return saveDetail({ status: set });
    if (e.target.closest('[data-save]')) return saveDetail({});
    if (e.target.closest('[data-recheck]')) {
      try {
        const updated = await api(`/api/admin/orders/${st.current.ref}/recheck`, { method: 'POST' });
        await refresh();
        openDetail(updated);
      } catch (ex) { $('#dError').textContent = ex.message; $('#dError').hidden = false; }
    }
  });

  // ---------- boot ----------

  api('/api/admin/me').then((r) => (r.signedIn ? showApp() : showLogin())).catch(showLogin);
  setInterval(() => { if (!$('#app').hidden && !detail.open) refresh().catch(() => {}); }, 20_000);
})();
