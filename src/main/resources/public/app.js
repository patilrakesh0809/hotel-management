const state = {
  summary: null,
  rooms: [],
  allRooms: [],
  reservations: [],
  extrasCatalog: [],
  roomStatusFilter: 'ALL',
  roomTypeFilter: 'ALL',
  resStatusFilter: 'ALL',
  resSearch: '',
  lastFocusedOpener: null,
};

const $ = (id) => document.getElementById(id);

function money(val) {
  return '$' + Number(val || 0).toFixed(2);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg, isError = false) {
  const toast = $('toast');
  toast.textContent = msg;
  toast.className = isError ? 'toast error' : 'toast';
  toast.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.hidden = true;
  }, 3800);
}

async function api(url, options = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
  } catch {
    throw new Error(`Cannot reach the Java backend server at ${window.location.origin}. Ensure the server is running (run.bat / ./run.sh) and try again.`);
  }
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${tabName}`);
  });
  if (tabName === 'empty') loadEmptyRooms();
  if (tabName === 'records') loadJsonPreview();
}

async function refreshAll() {
  const needsSeparateFilter = state.roomStatusFilter !== 'ALL' || state.roomTypeFilter !== 'ALL';
  const [summary, allRoomsRes, filteredRoomsRes, resRes] = await Promise.all([
    api('/api/summary'),
    api('/api/rooms?status=ALL&type=ALL'),
    needsSeparateFilter
      ? api(`/api/rooms?status=${encodeURIComponent(state.roomStatusFilter)}&type=${encodeURIComponent(state.roomTypeFilter)}`)
      : Promise.resolve(null),
    api(`/api/reservations?status=${encodeURIComponent(state.resStatusFilter)}&q=${encodeURIComponent(state.resSearch)}`),
  ]);

  state.summary = summary;
  state.allRooms = allRoomsRes.rooms || [];
  state.rooms = filteredRoomsRes ? (filteredRoomsRes.rooms || []) : state.allRooms;
  state.reservations = resRes.reservations || [];
  state.extrasCatalog = summary.extrasCatalog || [];

  renderSummary();
  renderFloorTiles();
  renderRooms();
  renderReservations();
  populateRoomSelectors();
  renderExtrasCheckboxes('calcExtrasList', 'calc');
  renderExtrasCheckboxes('resExtrasList', 'res');
  await loadEmptyRooms();
  await calculateStandaloneBill();
}

function renderSummary() {
  const s = state.summary;
  if (!s) return;
  $('kpiTotalRooms').textContent = s.totalRooms;
  $('kpiAvailableRooms').textContent = s.availableRooms;
  $('kpiOccupancyRate').textContent = `${s.occupancyPercent}% occupied`;
  $('kpiReservedRooms').textContent = s.reservedRooms;
  $('kpiOccupiedRooms').textContent = s.occupiedRooms;
  $('kpiRevenue').textContent = money(s.collectedRevenue);
  $('kpiPendingRevenue').textContent = `${money(s.pendingRevenue)} active stays`;
  $('availabilityPillText').textContent = `${s.availableRooms} / ${s.totalRooms} Empty Rooms`;
  $('jsonFilePath').textContent = s.jsonFilePath || 'data/hotel-records.json';
  $('csvFilePath').textContent = s.csvFilePath || 'data/reservations-log.csv';
  $('lastSavedAt').textContent = s.lastSavedAt || 'Just now';
}

function renderFloorTiles() {
  const container = $('floorTiles');
  if (!container) return;
  container.innerHTML = state.allRooms.map((room) => {
    const active = room.activeReservation;
    const subLabel = room.status === 'AVAILABLE'
      ? `${money(room.nightlyRate)}`
      : (active ? active.guestName : room.status);
    return `
      <button type="button"
        class="floor-tile tile-${escapeHtml(room.status)}"
        onclick="handleFloorTileClick(${room.roomNumber})"
        aria-label="Room ${room.roomNumber}, ${escapeHtml(room.type)}, ${escapeHtml(room.status)}">
        <span class="floor-tile-num tabular">${room.roomNumber}</span>
        <span class="floor-tile-type">${escapeHtml(subLabel)}</span>
      </button>
    `;
  }).join('');
}

function handleFloorTileClick(roomNumber) {
  const room = state.allRooms.find((r) => r.roomNumber === roomNumber);
  if (!room) return;
  if (room.status === 'AVAILABLE') {
    openBookingModal(roomNumber);
  } else if (room.activeReservation) {
    openEditModal(room.activeReservation.id);
  }
}

function renderRooms() {
  const grid = $('roomsGrid');
  if (!state.rooms.length) {
    grid.innerHTML = '<div class="card">No rooms match the selected filter.</div>';
    return;
  }
  grid.innerHTML = state.rooms.map((room) => roomCardHtml(room)).join('');
}

function roomCardHtml(room) {
  const active = room.activeReservation;
  const amenities = (room.amenities || []).map((a) => `<span class="amenity-tag">${escapeHtml(a)}</span>`).join('');
  let guestHtml = '';
  let actionsHtml = '';

  if (room.status === 'AVAILABLE') {
    actionsHtml = `
      <button class="btn btn-primary btn-sm" type="button" onclick="openBookingModal(${room.roomNumber}, false, this)">Reserve Room</button>
      <button class="btn btn-secondary btn-sm" type="button" onclick="jumpToCalculator(${room.roomNumber})">Estimate Bill</button>
    `;
  } else if (active) {
    guestHtml = `
      <div class="room-guest-box">
        <strong>${escapeHtml(active.guestName)} (${escapeHtml(active.id)})</strong>
        <div class="tabular">${escapeHtml(active.checkInDate)} → ${escapeHtml(active.checkOutDate)} (${active.nights} nights)</div>
        <div class="tabular">Total Bill: <strong>${money(active.bill?.totalAmount)}</strong></div>
      </div>
    `;
    if (active.status === 'RESERVED') {
      actionsHtml = `
        <button class="btn btn-success btn-sm" type="button" onclick="doCheckIn('${escapeHtml(active.id)}')">Check In</button>
        <button class="btn btn-secondary btn-sm" type="button" onclick="openEditModal('${escapeHtml(active.id)}', this)">Edit</button>
        <button class="btn btn-secondary btn-sm" type="button" onclick="viewInvoice('${escapeHtml(active.id)}', this)">Bill</button>
        <button class="btn btn-danger btn-sm" type="button" onclick="doCancel('${escapeHtml(active.id)}')">Cancel</button>
      `;
    } else if (active.status === 'CHECKED_IN') {
      actionsHtml = `
        <button class="btn btn-primary btn-sm" type="button" onclick="doCheckOut('${escapeHtml(active.id)}')">Check Out &amp; Pay</button>
        <button class="btn btn-secondary btn-sm" type="button" onclick="openEditModal('${escapeHtml(active.id)}', this)">Edit / Extras</button>
        <button class="btn btn-secondary btn-sm" type="button" onclick="viewInvoice('${escapeHtml(active.id)}', this)">View Bill</button>
      `;
    }
  }

  return `
    <article class="room-card">
      <div>
        <div class="room-card-top">
          <div>
            <div class="room-number tabular">Room ${room.roomNumber}</div>
            <div class="room-type">${escapeHtml(room.type)} · Max ${room.maxGuests} guests</div>
          </div>
          <span class="status-badge status-${escapeHtml(room.status)}">${escapeHtml(room.status)}</span>
        </div>
        <div class="room-rate tabular">${money(room.nightlyRate)} <span>/ night</span></div>
        <div class="amenities-list">${amenities}</div>
      </div>
      ${guestHtml}
      <div class="room-actions">${actionsHtml}</div>
    </article>
  `;
}

async function loadEmptyRooms() {
  const type = $('emptyTypeFilter').value;
  const minGuests = $('emptyGuestsFilter').value;
  const maxRate = $('emptyMaxRateFilter').value;
  const params = new URLSearchParams();
  if (type && type !== 'ALL') params.set('type', type);
  if (minGuests) params.set('minGuests', minGuests);
  if (maxRate) params.set('maxRate', maxRate);

  const data = await api(`/api/rooms/empty?${params.toString()}`);
  const empty = data.emptyRooms || [];
  $('emptySummaryText').textContent = `${empty.length} matching empty room(s) available right now (out of ${data.totalRooms} total rooms).`;
  const grid = $('emptyRoomsGrid');
  if (!empty.length) {
    grid.innerHTML = '<div class="card">No empty rooms match your criteria. Try widening the filters.</div>';
    return;
  }
  grid.innerHTML = empty.map((room) => roomCardHtml(room)).join('');
}

function renderReservations() {
  const tbody = $('reservationsTableBody');
  if (!state.reservations.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#475569;padding:24px;">No reservation records found yet. Click "New Reservation" to book a room.</td></tr>';
    return;
  }

  tbody.innerHTML = state.reservations.map((r) => {
    let actions = `<button class="btn btn-secondary btn-sm" type="button" onclick="viewInvoice('${escapeHtml(r.id)}', this)">Invoice</button>`;
    if (r.status === 'RESERVED') {
      actions = `
        <button class="btn btn-success btn-sm" type="button" onclick="doCheckIn('${escapeHtml(r.id)}')">Check In</button>
        <button class="btn btn-secondary btn-sm" type="button" onclick="openEditModal('${escapeHtml(r.id)}', this)">Edit</button>
        ${actions}
        <button class="btn btn-danger btn-sm" type="button" onclick="doCancel('${escapeHtml(r.id)}')">Cancel</button>
      `;
    } else if (r.status === 'CHECKED_IN') {
      actions = `
        <button class="btn btn-primary btn-sm" type="button" onclick="doCheckOut('${escapeHtml(r.id)}')">Check Out</button>
        <button class="btn btn-secondary btn-sm" type="button" onclick="openEditModal('${escapeHtml(r.id)}', this)">Edit</button>
        ${actions}
      `;
    }
    return `
      <tr>
        <td class="tabular"><strong>${escapeHtml(r.id)}</strong></td>
        <td class="tabular">Room ${r.roomNumber}<br><span class="muted">${escapeHtml(r.bill?.roomType || '')}</span></td>
        <td><strong>${escapeHtml(r.guestName)}</strong><br><span class="muted">${escapeHtml(r.guestEmail || r.guestPhone || '—')}</span></td>
        <td class="tabular">${escapeHtml(r.checkInDate)}<br><span class="muted">to ${escapeHtml(r.checkOutDate)}</span></td>
        <td class="tabular">${r.nights} night(s)<br><span class="muted">${r.guests} guest(s)</span></td>
        <td class="tabular"><strong>${money(r.bill?.totalAmount)}</strong><br><span class="muted">${r.paid ? 'PAID' : 'UNPAID'}</span></td>
        <td><span class="status-badge status-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span></td>
        <td><div class="room-actions">${actions}</div></td>
      </tr>
    `;
  }).join('');
}

function populateRoomSelectors() {
  const calcSelect = $('calcRoomSelect');
  const prevCalc = calcSelect.value;
  const rooms = state.allRooms;

  calcSelect.innerHTML = rooms.map((r) =>
    `<option value="${r.roomNumber}">Room ${r.roomNumber} — ${escapeHtml(r.type)} (${money(r.nightlyRate)}/night)</option>`
  ).join('');
  if (prevCalc && rooms.some((r) => String(r.roomNumber) === prevCalc)) {
    calcSelect.value = prevCalc;
  }
}

function renderExtrasCheckboxes(containerId, prefix) {
  const container = $(containerId);
  if (!container || container.dataset.populated === '1') return;
  if (!state.extrasCatalog.length) return;

  container.innerHTML = state.extrasCatalog.map((item) => `
    <label class="extra-option">
      <input type="checkbox" name="${prefix}-extra" value="${escapeHtml(item.code)}">
      <span>${escapeHtml(item.label)} (${money(item.price)}${item.perNight ? '/night' : ' flat'})</span>
    </label>
  `).join('');
  container.dataset.populated = '1';

  const handler = prefix === 'res' ? updateModalBillPreview : calculateStandaloneBill;
  container.querySelectorAll('input').forEach((cb) => cb.addEventListener('change', handler));
}

function selectedExtras(prefix) {
  return Array.from(document.querySelectorAll(`input[name="${prefix}-extra"]:checked`)).map((el) => el.value);
}

function renderBillHtml(bill) {
  if (!bill) return '<p class="muted">No bill calculated.</p>';
  const extrasRows = (bill.extraItems || []).map((item) => `
    <div class="invoice-line">
      <span>${escapeHtml(item.label)} (${item.quantity} × ${money(item.unitPrice)})</span>
      <span class="tabular">${money(item.amount)}</span>
    </div>
  `).join('');

  const customRow = bill.customFee > 0 ? `
    <div class="invoice-line">
      <span>${escapeHtml(bill.customFeeLabel || 'Custom Fee')}</span>
      <span class="tabular">${money(bill.customFee)}</span>
    </div>
  ` : '';

  const discountRow = bill.discountAmount > 0 ? `
    <div class="invoice-line" style="color:#065F46;">
      <span>Discount (${bill.discountPercent}%${bill.promoCode ? ' · ' + escapeHtml(bill.promoCode) : ''})</span>
      <span class="tabular">-${money(bill.discountAmount)}</span>
    </div>
  ` : '';

  return `
    <div class="invoice-lines">
      <div class="invoice-line">
        <span>Room ${bill.roomNumber} (${escapeHtml(bill.roomType)}) · ${bill.nights} night(s) × ${money(bill.nightlyRate)}</span>
        <span class="tabular">${money(bill.roomCharge)}</span>
      </div>
      ${extrasRows}
      ${customRow}
      <div class="invoice-divider"></div>
      <div class="invoice-line">
        <strong>Subtotal</strong>
        <strong class="tabular">${money(bill.subtotal)}</strong>
      </div>
      ${discountRow}
      <div class="invoice-line">
        <span>Hospitality Tax (${Math.round((bill.taxRate || 0.12) * 100)}%)</span>
        <span class="tabular">${money(bill.taxAmount)}</span>
      </div>
      <div class="invoice-total">
        <span>Grand Total</span>
        <span class="tabular">${money(bill.totalAmount)}</span>
      </div>
    </div>
  `;
}

async function calculateStandaloneBill() {
  const roomNumber = Number($('calcRoomSelect').value || 101);
  const nights = Math.max(1, Number($('calcNights').value || 1));
  const payload = {
    roomNumber,
    nights,
    extras: selectedExtras('calc'),
    customFee: Number($('calcCustomFee').value || 0),
    customFeeLabel: $('calcCustomFeeLabel').value,
    discountPercent: Number($('calcDiscount').value || 0),
    promoCode: $('calcPromo').value,
  };
  try {
    const data = await api('/api/bills/calculate', { method: 'POST', body: JSON.stringify(payload) });
    $('calcRoomSubtitle').textContent = `Room ${data.bill.roomNumber} · ${data.bill.roomType} · ${data.bill.nights} night(s)`;
    $('calcInvoiceBody').innerHTML = renderBillHtml(data.bill);
  } catch (err) {
    $('calcInvoiceBody').innerHTML = `<p style="color:#9F1239;">${escapeHtml(err.message)}</p>`;
  }
}

/* Accessible Modal Focus Management & Validation */
function getFocusableElements(container) {
  return Array.from(
    container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
  ).filter((el) => el.offsetParent !== null);
}

function openAccessibleModal(backdropEl, openerEl, initialFocusEl) {
  state.lastFocusedOpener = openerEl || document.activeElement;
  backdropEl.hidden = false;
  requestAnimationFrame(() => {
    const target = initialFocusEl || getFocusableElements(backdropEl)[0];
    if (target) target.focus();
  });
}

function closeAccessibleModal(backdropEl) {
  backdropEl.hidden = true;
  if (state.lastFocusedOpener && typeof state.lastFocusedOpener.focus === 'function') {
    state.lastFocusedOpener.focus();
  }
  state.lastFocusedOpener = null;
}

function clearFormErrors() {
  $('resErrorSummary').hidden = true;
  $('resErrorList').innerHTML = '';
  ['resRoomSelect', 'resGuestName', 'resGuestEmail', 'resGuests', 'resCheckIn', 'resCheckOut'].forEach((id) => {
    const input = $(id);
    if (input) input.removeAttribute('aria-invalid');
    const errSpan = $('err-' + id);
    if (errSpan) errSpan.textContent = '';
  });
}

function showFormErrors(errors) {
  if (!errors.length) return;
  const list = $('resErrorList');
  list.innerHTML = errors.map((e) =>
    e.fieldId
      ? `<li><a href="#${escapeHtml(e.fieldId)}">${escapeHtml(e.message)}</a></li>`
      : `<li>${escapeHtml(e.message)}</li>`
  ).join('');
  errors.forEach((e) => {
    if (!e.fieldId) return;
    const input = $(e.fieldId);
    if (input) input.setAttribute('aria-invalid', 'true');
    const errSpan = $('err-' + e.fieldId);
    if (errSpan) errSpan.textContent = e.message;
  });
  $('resErrorSummary').hidden = false;
  $('resErrorSummary').focus();
}

async function openBookingModal(prefillRoom = null, prefillCalc = false, openerEl = null) {
  clearFormErrors();
  $('resEditId').value = '';
  $('resModalTitle').textContent = 'New Room Reservation';
  $('submitResBtn').textContent = 'Confirm Reservation';
  $('resRoomSelect').disabled = false;
  $('immediateCheckInWrap').style.display = 'flex';
  $('resImmediateCheckIn').checked = false;

  const rooms = state.allRooms;
  const availableRooms = rooms.filter((r) => r.status === 'AVAILABLE');
  const chosen = prefillRoom || (availableRooms[0]?.roomNumber ?? 101);

  $('resRoomSelect').innerHTML = rooms.map((r) =>
    `<option value="${r.roomNumber}" ${r.status !== 'AVAILABLE' ? 'disabled' : ''}>Room ${r.roomNumber} — ${escapeHtml(r.type)} (${money(r.nightlyRate)}/night) [${r.status}]</option>`
  ).join('');
  $('resRoomSelect').value = String(chosen);

  $('resGuestName').value = '';
  $('resGuestPhone').value = '';
  $('resGuestEmail').value = '';
  $('resGuests').value = 1;
  $('resCheckIn').value = todayISO(0);
  $('resCheckOut').value = todayISO(prefillCalc ? Number($('calcNights').value || 1) : 2);
  $('resCustomFee').value = prefillCalc ? $('calcCustomFee').value : '0';
  $('resDiscount').value = prefillCalc ? $('calcDiscount').value : '0';
  $('resPromoCode').value = prefillCalc ? $('calcPromo').value : '';
  $('resNotes').value = '';

  const calcExtras = prefillCalc ? selectedExtras('calc') : [];
  document.querySelectorAll('input[name="res-extra"]').forEach((cb) => {
    cb.checked = calcExtras.includes(cb.value);
  });

  openAccessibleModal($('reservationModal'), openerEl, $('resGuestName'));
  await updateModalBillPreview();
}

async function openEditModal(id, openerEl = null) {
  const res = state.reservations.find((r) => r.id === id);
  if (!res) return;
  clearFormErrors();

  $('resEditId').value = res.id;
  $('resModalTitle').textContent = `Edit Reservation ${res.id} (Room ${res.roomNumber})`;
  $('submitResBtn').textContent = 'Save Changes';
  $('immediateCheckInWrap').style.display = 'none';

  const rooms = state.allRooms;
  $('resRoomSelect').innerHTML = rooms.map((r) =>
    `<option value="${r.roomNumber}">Room ${r.roomNumber} — ${escapeHtml(r.type)}</option>`
  ).join('');
  $('resRoomSelect').value = String(res.roomNumber);
  $('resRoomSelect').disabled = true;

  $('resGuestName').value = res.guestName || '';
  $('resGuestPhone').value = res.guestPhone || '';
  $('resGuestEmail').value = res.guestEmail || '';
  $('resGuests').value = res.guests || 1;
  $('resCheckIn').value = res.checkInDate || todayISO(0);
  $('resCheckOut').value = res.checkOutDate || todayISO(1);
  $('resCustomFee').value = res.customFee || 0;
  $('resDiscount').value = res.discountPercent || 0;
  $('resPromoCode').value = res.promoCode || '';
  $('resNotes').value = res.notes || '';

  const chosenExtras = res.extras || [];
  document.querySelectorAll('input[name="res-extra"]').forEach((cb) => {
    cb.checked = chosenExtras.includes(cb.value);
  });

  openAccessibleModal($('reservationModal'), openerEl, $('resGuestName'));
  await updateModalBillPreview();
}

function computeModalNights() {
  const inVal = $('resCheckIn').value;
  const outVal = $('resCheckOut').value;
  if (!inVal || !outVal) return 1;
  const diff = Math.round((new Date(outVal) - new Date(inVal)) / 86400000);
  return diff >= 1 ? diff : 1;
}

async function updateModalBillPreview() {
  const payload = {
    roomNumber: Number($('resRoomSelect').value || 101),
    nights: computeModalNights(),
    extras: selectedExtras('res'),
    customFee: Number($('resCustomFee').value || 0),
    discountPercent: Number($('resDiscount').value || 0),
    promoCode: $('resPromoCode').value,
  };
  try {
    const data = await api('/api/bills/calculate', { method: 'POST', body: JSON.stringify(payload) });
    $('resBillPreview').innerHTML = `<strong style="display:block;margin-bottom:8px;">Estimated Stay Bill (${data.bill.nights} night(s))</strong>` + renderBillHtml(data.bill);
  } catch (err) {
    $('resBillPreview').innerHTML = `<span style="color:#9F1239;">${escapeHtml(err.message)}</span>`;
  }
}

function validateReservationClient() {
  const errors = [];
  const roomNum = Number($('resRoomSelect').value);
  const room = state.allRooms.find((r) => r.roomNumber === roomNum);
  const guestName = $('resGuestName').value.trim();
  const guestEmail = $('resGuestEmail').value.trim();
  const guests = Number($('resGuests').value);
  const checkIn = $('resCheckIn').value;
  const checkOut = $('resCheckOut').value;

  if (!guestName) {
    errors.push({ fieldId: 'resGuestName', message: 'Enter the guest full name.' });
  }
  if (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
    errors.push({ fieldId: 'resGuestEmail', message: 'Enter a valid email address.' });
  }
  if (!guests || guests < 1 || (room && guests > room.maxGuests)) {
    const maxG = room ? room.maxGuests : 4;
    errors.push({ fieldId: 'resGuests', message: `Guests must be between 1 and ${maxG} for Room ${roomNum}.` });
  }
  if (!checkIn) {
    errors.push({ fieldId: 'resCheckIn', message: 'Select a check-in date.' });
  }
  if (!checkOut || (checkIn && checkOut <= checkIn)) {
    errors.push({ fieldId: 'resCheckOut', message: 'Check-out date must be at least 1 day after check-in.' });
  }
  return errors;
}

async function submitReservationForm(e) {
  e.preventDefault();
  clearFormErrors();
  const clientErrors = validateReservationClient();
  if (clientErrors.length) {
    showFormErrors(clientErrors);
    return;
  }

  const editId = $('resEditId').value;
  const payload = {
    roomNumber: Number($('resRoomSelect').value),
    guestName: $('resGuestName').value.trim(),
    guestPhone: $('resGuestPhone').value.trim(),
    guestEmail: $('resGuestEmail').value.trim(),
    guests: Number($('resGuests').value),
    checkInDate: $('resCheckIn').value,
    checkOutDate: $('resCheckOut').value,
    extras: selectedExtras('res'),
    customFee: Number($('resCustomFee').value || 0),
    discountPercent: Number($('resDiscount').value || 0),
    promoCode: $('resPromoCode').value.trim(),
    notes: $('resNotes').value.trim(),
    immediateCheckIn: $('resImmediateCheckIn').checked,
  };

  try {
    if (editId) {
      await api(`/api/reservations/${encodeURIComponent(editId)}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast(`Updated reservation ${editId} and saved to file.`);
    } else {
      const result = await api('/api/reservations', { method: 'POST', body: JSON.stringify(payload) });
      showToast(`Booked Room ${payload.roomNumber} (${result.reservation.id}) and saved to file.`);
    }
    closeAccessibleModal($('reservationModal'));
    await refreshAll();
  } catch (err) {
    const isRoomErr = /room/i.test(err.message);
    showFormErrors([{ fieldId: isRoomErr ? 'resRoomSelect' : null, message: err.message }]);
  }
}

async function doCheckIn(id) {
  try {
    await api(`/api/reservations/${encodeURIComponent(id)}/checkin`, { method: 'POST', body: '{}' });
    showToast(`Guest checked in (${id}).`);
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function doCheckOut(id) {
  try {
    const res = await api(`/api/reservations/${encodeURIComponent(id)}/checkout`, { method: 'POST', body: '{}' });
    showToast(`Checked out ${id} · Total Paid: ${money(res.reservation.bill?.totalAmount)}.`);
    await refreshAll();
    viewInvoice(id);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function doCancel(id) {
  try {
    await api(`/api/reservations/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' });
    showToast(`Cancelled reservation ${id}. Room is now empty.`);
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function viewInvoice(id, openerEl = null) {
  try {
    const res = state.reservations.find((r) => r.id === id);
    const data = await api(`/api/reservations/${encodeURIComponent(id)}/bill`);
    $('invoiceModalTitle').textContent = `Invoice — ${id}`;
    $('invoiceModalBody').innerHTML = `
      <div style="margin-bottom:12px;">
        <strong>Guest:</strong> ${escapeHtml(res?.guestName || '')}<br>
        <strong>Stay:</strong> <span class="tabular">${escapeHtml(res?.checkInDate || '')} → ${escapeHtml(res?.checkOutDate || '')}</span><br>
        <strong>Status:</strong> ${escapeHtml(res?.status || '')} (${res?.paid ? 'PAID' : 'UNPAID'})
      </div>
      ${renderBillHtml(data.bill)}
    `;
    openAccessibleModal($('invoiceModal'), openerEl, $('closeInvoiceOkBtn'));
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveRecordsToFile() {
  try {
    const res = await api('/api/records/save', { method: 'POST', body: '{}' });
    const d = res.details;
    showToast(`Saved ${d.reservationCount} reservation(s) & ${d.roomCount} rooms to disk.`);
    await refreshAll();
    await loadJsonPreview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadJsonPreview() {
  try {
    const res = await fetch('/api/records/export/json');
    const text = await res.text();
    $('jsonPreviewBox').textContent = text;
  } catch {
    $('jsonPreviewBox').textContent = 'Unable to load preview.';
  }
}

function jumpToCalculator(roomNumber) {
  switchTab('billing');
  $('calcRoomSelect').value = String(roomNumber);
  calculateStandaloneBill();
}

function setupModalKeyboardHandlers(backdropEl) {
  backdropEl.addEventListener('click', (e) => {
    if (e.target === backdropEl) closeAccessibleModal(backdropEl);
  });
  backdropEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAccessibleModal(backdropEl);
      return;
    }
    if (e.key === 'Tab') {
      const focusable = getFocusableElements(backdropEl);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
}

function bindEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('quickEmptyBtn').addEventListener('click', () => switchTab('empty'));
  $('kpiEmptyCard').addEventListener('click', () => switchTab('empty'));
  $('kpiEmptyCard').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      switchTab('empty');
    }
  });

  $('roomStatusFilters').querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('roomStatusFilters').querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.roomStatusFilter = chip.dataset.status;
      refreshAll();
    });
  });

  $('roomTypeFilter').addEventListener('change', (e) => {
    state.roomTypeFilter = e.target.value;
    refreshAll();
  });

  $('resStatusFilters').querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('resStatusFilters').querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.resStatusFilter = chip.dataset.status;
      refreshAll();
    });
  });

  $('resSearchInput').addEventListener('input', (e) => {
    state.resSearch = e.target.value;
    refreshAll();
  });

  $('checkEmptyBtn').addEventListener('click', loadEmptyRooms);
  $('emptyTypeFilter').addEventListener('change', loadEmptyRooms);
  $('emptyGuestsFilter').addEventListener('change', loadEmptyRooms);

  $('newReservationBtn').addEventListener('click', (e) => openBookingModal(null, false, e.currentTarget));
  $('saveRecordsBtn').addEventListener('click', saveRecordsToFile);
  $('manualSaveBtn').addEventListener('click', saveRecordsToFile);

  $('closeResModalBtn').addEventListener('click', () => closeAccessibleModal($('reservationModal')));
  $('cancelResModalBtn').addEventListener('click', () => closeAccessibleModal($('reservationModal')));
  $('reservationForm').addEventListener('submit', submitReservationForm);

  ['resRoomSelect', 'resCheckIn', 'resCheckOut', 'resCustomFee', 'resDiscount', 'resPromoCode'].forEach((id) => {
    $(id).addEventListener('change', updateModalBillPreview);
    $(id).addEventListener('input', updateModalBillPreview);
  });

  $('billCalcForm').addEventListener('submit', (e) => {
    e.preventDefault();
    calculateStandaloneBill();
  });
  ['calcRoomSelect', 'calcNights', 'calcCustomFee', 'calcCustomFeeLabel', 'calcDiscount', 'calcPromo'].forEach((id) => {
    $(id).addEventListener('change', calculateStandaloneBill);
  });

  $('bookFromCalcBtn').addEventListener('click', (e) => {
    openBookingModal(Number($('calcRoomSelect').value), true, e.currentTarget);
  });

  $('printCalcInvoiceBtn').addEventListener('click', () => window.print());
  $('printModalInvoiceBtn').addEventListener('click', () => window.print());
  $('closeInvoiceModalBtn').addEventListener('click', () => closeAccessibleModal($('invoiceModal')));
  $('closeInvoiceOkBtn').addEventListener('click', () => closeAccessibleModal($('invoiceModal')));

  setupModalKeyboardHandlers($('reservationModal'));
  setupModalKeyboardHandlers($('invoiceModal'));
}

window.openBookingModal = openBookingModal;
window.openEditModal = openEditModal;
window.doCheckIn = doCheckIn;
window.doCheckOut = doCheckOut;
window.doCancel = doCancel;
window.viewInvoice = viewInvoice;
window.jumpToCalculator = jumpToCalculator;
window.handleFloorTileClick = handleFloorTileClick;

document.addEventListener('DOMContentLoaded', async () => {
  bindEvents();
  await refreshAll();
});
