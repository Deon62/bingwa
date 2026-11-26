(() => {
  const API = window.API_BASE || '';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  const state = { data: null, offer: null, ref: null, pollTimer: null, pollUntil: 0 };

  const sheet = $('#sheet');
  const form = $('#payForm');
  const payPhone = $('#payPhone');
  const recipientPhone = $('#recipientPhone');
  const otherNumber = $('#otherNumber');
  const payBtn = $('#payBtn');
  const formError = $('#formError');

  const fmt = (n) => 'KSh ' + Number(n).toLocaleString('en-KE');
  const waLink = (p) => 'https://wa.me/254' + String(p).replace(/\D/g, '').replace(/^0|^254/, '');

  function validPhone(v) {
    return /^(?:254|0)?[17]\d{8}$/.test(String(v).replace(/\D/g, ''));
  }

  function prettyPhone(v) {
    const d = String(v).replace(/\D/g, '').replace(/^254/, '0').replace(/^([17])/, '0$1');
    return d.replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3');
  }

  // ---------- render ----------

  const CAT_TITLES = { data: 'Data deals', minutes: 'Minutes', tunukiwa: 'Tunukiwa data' };

  function offerButton(o) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'offer';
    btn.disabled = !o.available;
    const tag = o.window ? 'Midnight – 7PM' : o.note || '';
    btn.innerHTML = `
      <span class="o-main">
        <span class="o-size"></span>
        <span class="o-meta">
          ${o.extra ? '<span class="o-extra"></span>' : ''}
          <span class="o-valid"></span>
          ${tag ? '<span class="o-tag"></span>' : ''}
        </span>
      </span>
      <span class="o-side">
        <span class="o-price"><small>KSh</small>${Number(o.price).toLocaleString('en-KE')}</span>
        <span class="o-buy">${o.available ? 'Buy' : 'Opens 12AM'}</span>
      </span>`;
    $('.o-size', btn).textContent = o.title;
    if (o.extra) $('.o-extra', btn).textContent = o.extra.replace(/^\+\s*/, '+ ');
    $('.o-valid', btn).textContent = o.validity;
    if (tag) $('.o-tag', btn).textContent = tag;
    btn.setAttribute('aria-label', `${o.title} ${o.extra || ''}, ${o.validity}, ${fmt(o.price)}`);
    btn.addEventListener('click', () => openSheet(o));
    return btn;
  }

  function render() {
    const main = $('#offers');
    main.innerHTML = '';
    $('#catbar').innerHTML = '<div class="seg"><span class="seg-thumb" aria-hidden="true"></span></div>';
    const bar = $('#catbar .seg');

    state.data.categories.forEach((c, i) => {
      const offers = state.data.offers.filter((o) => o.cat === c.id).sort((a, b) => a.price - b.price);
      if (!offers.length) return;

      const chip = document.createElement('a');
      chip.className = 'cat-chip';
      chip.href = `#${c.id}`;
      chip.dataset.cat = c.id;
      chip.innerHTML = `<b></b><span>${offers.length}</span>`;
      $('b', chip).textContent = c.label;
      bar.appendChild(chip);

      const section = document.createElement('section');
      section.className = 'cat';
      section.id = c.id;
      section.innerHTML = `
        <header class="cat-head">
          <span class="label">${String(i + 1).padStart(2, '0')}</span>
          <div class="cat-head-row"><h2 class="statement"></h2><p class="cat-note"></p></div>
        </header>
        <div class="offer-grid"></div>`;
      $('h2', section).textContent = CAT_TITLES[c.id] || c.label;
      $('.cat-note', section).textContent = c.note || '';
      const grid = $('.offer-grid', section);
      offers.forEach((o, n) => {
        const card = offerButton(o);
        card.style.animationDelay = Math.min(n * 30, 180) + 'ms';
        grid.appendChild(card);
      });
      main.appendChild(section);
    });

    trackActiveCategory();
  }

  // Highlight the chip for the section currently in view.
  function trackActiveCategory() {
    const chips = $$('.cat-chip');
    const thumb = $('.seg-thumb');
    let activeId = chips[0]?.dataset.cat;
    const moveThumb = () => {
      const ch = chips.find((c) => c.dataset.cat === activeId);
      if (!ch || !thumb) return;
      thumb.style.width = ch.offsetWidth + 'px';
      thumb.style.transform = `translateX(${ch.offsetLeft}px)`;
    };
    const setActive = (id) => {
      activeId = id;
      chips.forEach((ch) => ch.setAttribute('aria-current', String(ch.dataset.cat === id)));
      moveThumb();
    };
    chips.forEach((ch) => ch.addEventListener('click', () => setActive(ch.dataset.cat)));
    addEventListener('resize', moveThumb);
    document.fonts?.ready.then(moveThumb);
    setActive(activeId);
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible[0]) setActive(visible[0].target.id);
    }, { rootMargin: '-140px 0px -55% 0px' });
    $$('.cat').forEach((s) => observer.observe(s));
  }

  // ---------- sheet ----------

  function show(view) {
    $$('.view', sheet).forEach((v) => (v.hidden = v.dataset.view !== view));
  }

  function openSheet(o) {
    state.offer = o;
    $('#sheetTitle').textContent = o.extra ? `${o.title} ${o.extra}` : o.title;
    $('#sheetSub').textContent = o.validity + (o.window ? ' · Available midnight – 7PM' : o.note ? ` · ${o.note}` : '');
    $('#sheetPrice').textContent = fmt(o.price);
    payBtn.textContent = `Pay ${fmt(o.price)}`;
    payBtn.disabled = false;
    setError('');
    payPhone.value = localStorage.getItem('bd_phone') || '';
    show('form');
    sheet.showModal();
    if (!payPhone.value) payPhone.focus();
  }

  function closeSheet() {
    stopPolling();
    sheet.close();
  }

  function setError(msg, input) {
    formError.textContent = msg;
    formError.hidden = !msg;
    [payPhone, recipientPhone].forEach((i) => i.removeAttribute('aria-invalid'));
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
  }

  otherNumber.addEventListener('change', () => {
    $('#recipientField').hidden = !otherNumber.checked;
    if (otherNumber.checked) recipientPhone.focus();
  });

  [payPhone, recipientPhone].forEach((i) => i.addEventListener('input', () => {
    i.value = i.value.replace(/[^\d+ ]/g, '');
    i.removeAttribute('aria-invalid');
    formError.hidden = true;
  }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pay = payPhone.value.trim();
    const to = otherNumber.checked ? recipientPhone.value.trim() : '';
    if (!validPhone(pay)) return setError('Enter a valid Safaricom number, e.g. 0712 345 678.', payPhone);
    if (otherNumber.checked && !validPhone(to)) return setError('Enter a valid number to receive the bundle.', recipientPhone);

    payBtn.disabled = true;
    payBtn.textContent = 'Sending prompt…';
    try {
      const res = await fetch(`${API}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offerId: state.offer.id, payPhone: pay, recipientPhone: to || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');

      localStorage.setItem('bd_phone', pay);
      state.ref = data.ref;
      $$('.ref-code', sheet).forEach((el) => (el.textContent = data.ref));
      $('#waitPhone').textContent = prettyPhone(pay);
      show('waiting');
      startPolling(90_000);
    } catch (err) {
      setError(err.message);
      payBtn.disabled = false;
      payBtn.textContent = `Pay ${fmt(state.offer.price)}`;
    }
  });

  // ---------- polling ----------

  function startPolling(ms) {
    stopPolling();
    state.pollUntil = Date.now() + ms;
    tick();
  }

  function stopPolling() {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  async function tick() {
    try {
      const res = await fetch(`${API}/api/orders/${state.ref}`, { cache: 'no-store' });
      const o = await res.json();
      if (o.status === 'paid' || o.status === 'delivered') {
        $('#okOffer').textContent = o.offer.split(' · ')[0];
        $('#okPhone').textContent = o.recipient;
        $('#okReceipt').textContent = o.receipt || '—';
        show('success');
        return stopPolling();
      }
      if (o.status === 'failed') {
        $('#failMsg').textContent = o.message || 'The M-PESA prompt was not completed.';
        show('failed');
        return stopPolling();
      }
    } catch { /* network blip: keep polling */ }

    if (Date.now() > state.pollUntil) {
      show('timeout');
      return stopPolling();
    }
    state.pollTimer = setTimeout(tick, 3000);
  }

  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) return closeSheet(); // backdrop
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'done') closeSheet();
    if (action === 'retry') openSheet(state.offer);
    if (action === 'recheck') { show('waiting'); startPolling(30_000); }
  });
  $('#closeSheet').addEventListener('click', closeSheet);
  sheet.addEventListener('close', stopPolling);

  // ---------- boot ----------

  // ---------- menu drawer ----------

  const drawer = $('#drawer');
  const menuBtn = $('#menuBtn');
  menuBtn.addEventListener('click', () => { drawer.showModal(); menuBtn.setAttribute('aria-expanded', 'true'); });
  drawer.addEventListener('close', () => menuBtn.setAttribute('aria-expanded', 'false'));
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('[data-close-drawer]')) drawer.close();
  });

  // Offers are embedded in the HTML by the server, so the page renders with no extra request.
  (window.__BOOT__ ? Promise.resolve(window.__BOOT__) : fetch(`${API}/api/offers`).then((r) => r.json()))
    .then((data) => {
      state.data = data;
      const b = data.business;
      $('#brandName').textContent = b.shortName;
      $('#footName').textContent = b.name;
      $('#footName2').textContent = b.name;
      document.title = `${b.shortName} · Bingwa Sokoni bundles`;
      for (const id of ['#helpLink', '#footSupport', '#timeoutHelp', '#waFloat', '#drawerCare']) $(id).href = waLink(b.support);
      $('#footSupport').textContent = prettyPhone(b.support);
      $('#drawerCare').textContent = prettyPhone(b.support);
      if (b.till) { $('#drawerTill').textContent = b.till; $('#footTill').textContent = b.till; }
      render();
    })
    .catch(() => {
      $('#offers').innerHTML = '<p class="cat-note" style="padding:48px 0">Could not load offers. Please refresh.</p>';
    });

  $('#year').textContent = new Date().getFullYear();
})();
