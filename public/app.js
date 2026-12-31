import { openConnection, checkConnection, connectionKey } from './connections.js';
import { isolated, linkedAccount, sessionKey, brandAction } from './brand-sessions.js';
import { readViewState, saveViewState, saveViewFile, readViewFile } from './view-state.js';
import { downloadVideo } from './download-video.js';
import { prepareHandoff } from './handoffs.js';
import { readWorkspace, storePost, updatePost, storeBrand, selectBrand } from './storage.js';

import { platforms, calendarEntries, withSchedule, withoutSchedule } from './schedules.js';

const $ = (id) => document.getElementById(id);
const today = new Date();
const savedView = readViewState();
let focusDate = savedView?.date && !Number.isNaN(Date.parse(savedView.date)) ? new Date(savedView.date) : new Date(today);
let view = savedView?.view === 'month' ? 'month' : 'week';
let dayPostsDate;
let dayPostsSelection;
let restoringView = true;
let posts = [];
let file = null;
let objectUrl = null;
let editingId = null;
let postingBrandId = null;
let collaborators = [];
let collaboratorRender = 0;
let instagramConnected = false;
let thumbnail = null;
let thumbnailRequest = 0;
let saving = false;
let toastTimer;
let brands = [];
let activeBrandId = null;
let editingBrandId = null;
let connectionRender = 0;
let brandPicture = null;
let brandBusy = false;
let pictureRequest = 0;
let returnToAccounts = false;
const activeBrand = () => brands.find(brand => brand.id === activeBrandId);
const brandPosts = () => posts.filter(post => post.brandId === activeBrandId).flatMap(calendarEntries);
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const localDate = (value) => new Date(`${value}T12:00:00`);
const readableDate = (d) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

function showToast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200);
}

function renderAvatar(element, brand) {
  element.replaceChildren();
  if (brand.picture) {
    const image = document.createElement('img');
    image.src = brand.picture; image.alt = '';
    element.append(image);
  } else {
    element.textContent = brand.name.trim().slice(0, 2).toUpperCase() || '+';
  }
}

function renderBrands() {
  const brand = activeBrand();
  $('active-brand-name').textContent = brand.name;
  $('brand-switcher').setAttribute('aria-label', `Switch brand, current brand: ${brand.name}`);
  $('accounts-brand-name').textContent = brand.name;
  renderAvatar($('active-avatar'), brand);
  renderAvatar($('active-photo'), brand);
  $('preview-active-photo').hidden = !brand.picture;
  $('active-avatar').hidden = Boolean(brand.picture);
  renderAvatar($('accounts-avatar'), brand);
  for (const listId of ['brand-list', 'account-brand-list']) {
    $(listId).replaceChildren();
    for (const item of brands) {
    const button = document.createElement('button'); button.className = 'brand-option';
    button.setAttribute('aria-pressed', String(item.id === activeBrandId));
    const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.setAttribute('aria-hidden', 'true');
    renderAvatar(avatar, item);
    const name = document.createElement('span'); name.className = 'brand-option-name'; name.textContent = item.name;
    const check = document.createElement('span'); check.className = 'brand-check'; check.setAttribute('aria-hidden', 'true'); check.textContent = item.id === activeBrandId ? '✓' : '';
    button.append(avatar, name, check);
    button.addEventListener('click', async () => {
      if (brandBusy) return;
      brandBusy = true;
      try {
        await selectBrand(item.id); activeBrandId = item.id;
        renderBrands(); renderCalendar(); $('brand-menu').hidePopover();
        closeBrandOptions();
        if (listId === 'account-brand-list') $('brand-options-toggle').focus();
      } catch { showToast('Could not switch brands. Please try again.'); }
      finally { brandBusy = false; }
    });
      $(listId).append(button);
    }
  }
}

function closeBrandOptions() {
  $('account-brand-menu').hidden = true;
  $('brand-options-toggle').setAttribute('aria-expanded', 'false');
}

$('brand-options-toggle').addEventListener('click', () => {
  const opening = $('account-brand-menu').hidden;
  $('account-brand-menu').hidden = !opening;
  $('brand-options-toggle').setAttribute('aria-expanded', String(opening));
  $('account-brand-actions').hidden = false;
  $('account-brand-picker').hidden = true;
  if (opening) $('switch-brand-from-accounts').focus();
});
$('switch-brand-from-accounts').addEventListener('click', () => {
  $('account-brand-actions').hidden = true;
  $('account-brand-picker').hidden = false;
  $('account-brand-list').querySelector('button')?.focus();
});
document.addEventListener('click', event => {
  if (!$('account-brand-options').contains(event.target)) closeBrandOptions();
});
$('accounts').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('account-brand-menu').hidden) {
    event.preventDefault(); event.stopPropagation(); closeBrandOptions(); $('brand-options-toggle').focus();
  }
});
$('accounts').addEventListener('close', closeBrandOptions);

function openBrandEditor(brand = null, fromAccounts = false) {
  if (brandBusy) return;
  if ($('brand-menu').matches(':popover-open')) $('brand-menu').hidePopover();
  returnToAccounts = fromAccounts;
  if (fromAccounts) $('accounts').close();
  editingBrandId = brand?.id || null;
  brandPicture = brand?.picture || null;
  $('brand-form').reset();
  $('save-brand').disabled = false;
  $('brand-name').value = brand?.name || '';
  $('brand-editor-title').textContent = brand ? 'Edit brand' : 'New brand';
  $('save-brand').textContent = brand ? 'Save brand' : 'Create brand';
  $('brand-error').hidden = true;
  updatePicturePreview();
  renderConnections().catch(() => brandError('Could not load account connections.'));
  $('brand-editor').showModal();
  $('brand-name').focus();
}

function updatePicturePreview() {
  renderAvatar($('brand-picture-preview'), { name: $('brand-name').value, picture: brandPicture });
  $('remove-brand-picture').hidden = !brandPicture;
  $('preview-editor-photo').disabled = !brandPicture;
}

function brandError(message) { $('brand-error').textContent = message; $('brand-error').hidden = false; }

$('edit-active-brand').addEventListener('click', () => openBrandEditor(activeBrand()));
$('add-brand').addEventListener('click', () => openBrandEditor());
$('edit-brand-from-accounts').addEventListener('click', () => openBrandEditor(activeBrand(), true));
$('brand-name').addEventListener('input', updatePicturePreview);
for (const id of ['close-brand-editor', 'cancel-brand-editor']) $(id).addEventListener('click', () => {
  if (!brandBusy) $('brand-editor').close();
});
$('brand-editor').addEventListener('cancel', event => { if (brandBusy) event.preventDefault(); });
$('brand-editor').addEventListener('close', () => {
  pictureRequest++;
  if (returnToAccounts) { returnToAccounts = false; $('accounts').showModal(); }
});
$('upload-brand-picture').addEventListener('click', () => $('brand-picture-file').click());
$('remove-brand-picture').addEventListener('click', () => {
  pictureRequest++; brandPicture = null; $('brand-picture-file').value = ''; $('save-brand').disabled = false; updatePicturePreview();
});
$('brand-picture-file').addEventListener('change', async () => {
  const candidate = $('brand-picture-file').files[0];
  if (!candidate) return;
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(candidate.type)) {
    brandError('Choose a PNG, JPG, WebP, or GIF image.'); return;
  }
  if (candidate.size > 5 * 1024 * 1024) { brandError('Choose an image smaller than 5 MB.'); return; }
  const request = ++pictureRequest;
  $('save-brand').disabled = true;
  try {
    const picture = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(candidate);
    });
    const image = new Image(); image.src = picture; await image.decode();
    if (request !== pictureRequest) return;
    brandPicture = picture; updatePicturePreview(); $('brand-error').hidden = true;
  } catch { if (request === pictureRequest) brandError('This image could not be opened. Choose another picture.'); }
  finally { if (request === pictureRequest) $('save-brand').disabled = false; }
});
function brandFromEditor() {
  const name = $('brand-name').value.trim();
  let error;
  if (!name) error = 'Give your brand a name.';
  else if (brands.some(brand => brand.id !== editingBrandId && brand.name.toLowerCase() === name.toLowerCase())) {
    error = 'A brand with this name already exists. Choose another name.';
  }
  if (error) {
    brandError(error);
    $('brand-name').focus();
    return null;
  }
  return { id: editingBrandId || crypto.randomUUID(), name, picture: brandPicture };
}

async function persistBrand(brand) {
  try { await storeBrand(brand); }
  catch { throw new Error('Could not save this brand on your device. Please try again.'); }
  brands = brands.filter(item => item.id !== brand.id).concat(brand);
  activeBrandId = brand.id;
  renderBrands();
  renderCalendar();
  window.dispatchEvent(new Event('cuesprig:schedules-changed'));
}

$('brand-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (brandBusy || $('save-brand').disabled) return;
  const brand = brandFromEditor();
  if (!brand) return;
  brandBusy = true; $('save-brand').disabled = true;
  try {
    await persistBrand(brand);
    $('brand-editor').close();
  } catch (error) { brandError(error.message); }
  finally { brandBusy = false; $('save-brand').disabled = false; }
});

const postTime = post => new Date(`${post.date}T${post.time}`).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const postTitle = post => post.title || 'Untitled video';
function postCard(post) {
  const card = document.createElement('button'); card.className = 'post-card';
  const status = post.destinations.map(id => platforms[id].name).join(', ') || 'Draft';
  card.setAttribute('aria-label', `${postTitle(post)}, ${postTime(post)}, ${status}`);
  card.title = postTitle(post);
  const name = document.createElement('strong'); name.textContent = postTitle(post);
  const detail = document.createElement('small'); detail.textContent = `${postTime(post)} · ${status}`;
  card.append(name, detail);
  card.addEventListener('click', () => openDayPosts(post.date, post.id));
  return card;
}

function brandControls(post, platform, name) {
  const row = document.createElement('div'); row.className = 'platform-actions';
  const key = sessionKey(post.brandId, platform);
  const link = connectionKey(post.brandId, platform);
  row.dataset.brandWindow = key;
  const status = document.createElement('span'); status.setAttribute('role', 'status');
  let pending = false;
  function button(action, label) {
    const item = document.createElement('button');
    item.type = 'button'; item.className = 'today-button'; item.textContent = label;
    item.onclick = async () => {
      if (pending) return;
      pending = true;
      for (const control of row.querySelectorAll('button')) control.disabled = true;
      status.textContent = 'Opening ' + name + '…';
      let problem;
      try { await brandAction(action, post.brandId, platform, post.id); }
      catch (error) { problem = error.message; }
      finally {
        pending = false;
        await row.refresh();
        if (problem) status.textContent = problem;
      }
    };
    row.append(item);
    return item;
  }
  const prepare = button('prepare', 'Prepare for ' + name);
  const send = button('send', 'Send to ' + name);
  const focus = button('focus', 'Open ' + name);
  const fill = button('fill', 'Fill text');
  row.append(status);
  row.hidden = true;
  let version = 0;
  row.refresh = async () => {
    const render = ++version;
    const [links, windows] = await Promise.all([chrome.storage.local.get(link), chrome.storage.session.get(key)]);
    if (version !== render) return;
    const account = linkedAccount(links[link]);
    const current = windows[key];
    const here = current?.id === post.id;
    row.hidden = !account;
    prepare.hidden = here;
    focus.hidden = fill.hidden = !here;
    send.hidden = !post.video || Boolean(post.schedules?.[platform]) || Boolean(here && current.transferred);
    for (const control of row.querySelectorAll('button')) control.disabled = pending || Boolean(current?.running);
    status.textContent = (here && current.message) || account?.name || '';
  };
  row.refresh();
  return row;
}

function backgroundUploadControls(id, platform, name, url) {
  const row = document.createElement('div'); row.className = 'platform-actions';
  row.dataset.uploadJob = `send:${id}:${platform}`;
  const send = document.createElement('button'); send.className = 'today-button'; send.textContent = `Send to ${name}`;
  const review = document.createElement('button'); review.className = 'today-button';
  review.textContent = `Open ${name} tab`; review.hidden = true;
  const status = document.createElement('span'); status.setAttribute('role', 'status');
  let job;
  row.renderUpload = value => {
    job = value;
    status.textContent = job?.message ?? '';
    review.hidden = !job?.tabId || job.state === 'running';
    send.disabled = job?.state === 'running' || Boolean(job?.tabId);
  };
  chrome.storage.session.get(row.dataset.uploadJob).then(records => row.renderUpload(records[row.dataset.uploadJob])).catch(() => {});
  send.addEventListener('click', async () => {
    send.disabled = true;
    try {
      if (!await chrome.permissions.request({ origins: [new URL(url).origin + '/*'] })) {
        throw new Error(`Allow ${name} access to send in the background.`);
      }
      status.textContent = 'Starting background upload…';
      const result = await chrome.runtime.sendMessage({ type: 'cuesprig:send', id, platform });
      if (!result?.ok) throw new Error(result?.error || 'Could not start background upload.');
    } catch (error) { status.textContent = error.message; }
    finally { send.disabled = job?.state === 'running' || Boolean(job?.tabId); }
  });
  review.addEventListener('click', async () => {
    try {
      const tab = await chrome.tabs.update(job.tabId, { active: true });
      if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
    } catch { status.textContent = 'The upload tab is closed.'; }
  });
  row.append(send, review, status);
  return row;
}

if (globalThis.chrome?.runtime?.id) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (isolated) {
      for (const row of document.querySelectorAll('[data-brand-window]')) {
        if (changes[row.dataset.brandWindow] || area === 'local') row.refresh();
      }
      return;
    }
    if (area !== 'session') return;
    for (const row of document.querySelectorAll('[data-upload-job]')) {
      const change = changes[row.dataset.uploadJob];
      if (change) row.renderUpload(change.newValue);
    }
  });
}

function openDayPosts(date, selectedId = null) {
  dayPostsDate = date; dayPostsSelection = selectedId;
  $('day-posts-title').textContent = readableDate(localDate(date));
  const list = $('day-posts-list'); list.replaceChildren();
  const items = brandPosts().filter(post => post.date === date).sort((a,b) => a.time.localeCompare(b.time));
  $('day-posts-count').textContent = `${items.length} ${items.length === 1 ? 'video' : 'videos'} · ${activeBrand().name}`;
  for (const post of items) {
    const row = document.createElement('article'); row.className = 'day-post-row' + (post.id === selectedId ? ' selected-post' : '');
    const time = document.createElement('time'); time.textContent = postTime(post);
    const content = document.createElement('div');
    const title = document.createElement('h3'); title.textContent = postTitle(post);
    const status = document.createElement('p');
    status.textContent = post.destinations.length
      ? `Scheduled (recorded by you) · ${post.destinations.map(id => platforms[id].name).join(', ')}`
      : 'Draft · Not scheduled on any platform';
    content.append(title, status);
    if (post.description) {
      const description = document.createElement('p'); description.className = 'post-description';
      description.textContent = post.description; content.append(description);
    }
    const original = posts.find(item => item.id === post.id);
    const actions = document.createElement('div'); actions.className = 'platform-actions';
    const record = document.createElement('button'); record.className = 'today-button'; record.textContent = 'Record schedule';
    record.addEventListener('click', () => openScheduleEditor(original));
    actions.append(record);
    if (original.video) {
      const download = document.createElement('button');
      download.className = 'today-button'; download.textContent = 'Download video';
      download.addEventListener('click', () => downloadVideo(original.video));
      actions.append(download);
    }
    if (globalThis.chrome?.runtime?.id) {
      for (const [platform, { name, url }] of Object.entries(platforms)) {
        if (isolated) {
          content.append(brandControls(original, platform, name));
          continue;
        }
        const prepare = document.createElement('button'); prepare.className = 'today-button'; prepare.textContent = `Prepare for ${name}`;
        prepare.addEventListener('click', async () => {
          try {
            await prepareHandoff(chrome, post.id, platform, url, { brandId: post.brandId });
          } catch { showToast('Could not open the platform. Try again.'); }
        });
        actions.append(prepare);
        if (original.video && !original.schedules?.[platform]) {
          content.append(backgroundUploadControls(post.id, platform, name, url));
        }
      }
    }
    content.append(actions);
    const edit = document.createElement('button'); edit.className = 'today-button'; edit.textContent = 'Edit';
    edit.addEventListener('click', () => { $('day-posts').close(); openComposer(original.date, original); });
    row.append(time, content, edit); list.append(row);
  }
  if (!items.length) list.textContent = 'No posts planned for this day.';
  $('day-posts').showModal();
  if (selectedId) list.querySelector('.selected-post')?.scrollIntoView({block:'nearest'});
}
$('close-day-posts').addEventListener('click', () => $('day-posts').close());

let recordingPostId;
let recordingBusy = false;
function populateScheduleEditor() {
  const post = posts.find(item => item.id === recordingPostId);
  const schedule = post.schedules?.[$('schedule-platform').value];
  $('schedule-date').value = schedule?.date ?? post.date;
  $('schedule-time').value = schedule?.time ?? post.time;
  $('remove-schedule').hidden = !schedule;
  $('schedule-error').hidden = true;
}
function openScheduleEditor(post, platform = 'youtube') {
  recordingPostId = post.id;
  $('schedule-platform').value = platform;
  $('schedule-video-title').textContent = postTitle(post);
  populateScheduleEditor();
  $('schedule-editor').showModal();
}
async function saveSchedule(remove) {
  if (recordingBusy) return;
  recordingBusy = true;
  $('schedule-error').hidden = true;
  try {
    const platform = $('schedule-platform').value;
    const date = $('schedule-date').value;
    const time = $('schedule-time').value;
    const updated = await updatePost(recordingPostId, post => remove
      ? withoutSchedule(post, platform)
      : withSchedule(post, platform, date, time));
    window.dispatchEvent(new Event('cuesprig:schedules-changed'));
    posts = posts.map(item => item.id === updated.id ? updated : item);
    focusDate = localDate(remove ? updated.date : updated.schedules[platform].date);
    renderCalendar();
    $('schedule-editor').close(); $('day-posts').close();
    showToast(remove ? 'Schedule record removed.' : 'Schedule recorded.');
  } catch (error) {
    $('schedule-error').textContent = error.message || 'Could not save the schedule record.';
    $('schedule-error').hidden = false;
  } finally { recordingBusy = false; }
}
$('schedule-platform').addEventListener('change', populateScheduleEditor);
$('schedule-form').addEventListener('submit', event => { event.preventDefault(); saveSchedule(false); });
$('remove-schedule').addEventListener('click', () => saveSchedule(true));
$('close-schedule').addEventListener('click', () => { if (!recordingBusy) $('schedule-editor').close(); });
$('schedule-editor').addEventListener('cancel', event => { if (recordingBusy) event.preventDefault(); });

function weekStart(date) {
  const start = new Date(date);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  return start;
}

function renderCalendar() {
  $('week-view').hidden = view !== 'week';
  $('month-view').hidden = view !== 'month';
  for (const mode of ['week', 'month']) $('view-' + mode).setAttribute('aria-pressed', String(view === mode));
  $('previous').setAttribute('aria-label', `Previous ${view}`);
  $('next').setAttribute('aria-label', `Next ${view}`);
  if (view === 'week') renderWeek(); else renderMonth();
}

function renderWeek() {
  const first = weekStart(focusDate);
  const last = new Date(first); last.setDate(first.getDate() + 6);
  $('month-title').textContent = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' }).formatRange(first, last);
  const heading = $('week-heading'); heading.replaceChildren(document.createElement('span'));
  const grid = $('week-grid'); grid.replaceChildren();
  const times = document.createElement('div'); times.className = 'time-labels';
  for (let hour = 0; hour < 24; hour++) {
    const label = document.createElement('span');
    label.textContent = new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' });
    times.append(label);
  }
  grid.append(times);
  for (let i = 0; i < 7; i++) {
    const date = new Date(first); date.setDate(first.getDate() + i);
    const key = dayKey(date);
    const current = key === dayKey(today);
    const head = document.createElement('div'); head.className = 'week-day-heading';
    const label = document.createElement('span'); label.textContent = date.toLocaleDateString(undefined, { weekday: 'short' });
    const number = document.createElement('span'); number.className = 'day-number' + (current ? ' is-today' : ''); number.textContent = date.getDate();
    if (current) number.setAttribute('aria-current', 'date');
    head.append(label, number); heading.append(head);
    const column = document.createElement('div'); column.className = 'week-day' + (current ? ' current-day' : '');
    for (let hour = 0; hour < 24; hour++) {
      const slot = document.createElement('button'); slot.className = 'time-slot';
      const time = `${String(hour).padStart(2, '0')}:00`;
      slot.setAttribute('aria-label', `Add post for ${readableDate(date)} at ${time}`);
      slot.addEventListener('click', () => openComposer(key, null, time));
      column.append(slot);
    }
    const dayPosts = brandPosts().filter(post => post.date === key).sort((a, b) => a.time.localeCompare(b.time));
    // Group overlapping 48-minute cards so every draft stays reachable.
    const groups = [];
    for (const post of dayPosts) {
      const [hours, minutes] = post.time.split(':').map(Number);
      const minute = hours * 60 + minutes;
      let group = groups.at(-1);
      if (!group || minute >= group.end) { group = { end: minute + 48, items: [] }; groups.push(group); }
      group.end = minute + 48; group.items.push({ post, minute });
    }
    for (const group of groups) {
      const { post, minute } = group.items[0];
      let card;
      if (group.items.length === 1) card = postCard(post);
      else {
        card = document.createElement('button'); card.className = 'post-card';
        const title = document.createElement('strong'); title.textContent = `${group.items.length} videos`;
        const detail = document.createElement('small'); detail.textContent = `${postTime(post)} · View posts`;
        card.append(title, detail);
        card.setAttribute('aria-label', `${group.items.length} videos from ${postTime(post)}. View posts for ${readableDate(date)}`);
        card.addEventListener('click', () => openDayPosts(key));
      }
      card.classList.add('week-post'); card.style.top = `${Math.min(minute, 1392)}px`;
      card.style.left = '3px'; card.style.width = 'calc(100% - 6px)';
      column.append(card);
    }
    grid.append(column);
  }
}

function renderMonth() {
  const month = new Date(focusDate.getFullYear(), focusDate.getMonth(), 1);
  $('month-title').textContent = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const first = weekStart(month);
  const offset = (month.getDay() + 6) % 7;
  const weeks = Math.ceil((offset + new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()) / 7);
  const grid = $('calendar-grid'); grid.style.setProperty('--weeks', weeks); grid.replaceChildren();
  for (let i = 0; i < weeks * 7; i++) {
    const date = new Date(first); date.setDate(first.getDate() + i);
    const key = dayKey(date);
    const cell = document.createElement('div'); cell.className = 'day-cell' + (date.getMonth() !== month.getMonth() ? ' outside' : '');
    const button = document.createElement('button'); button.className = 'day-head';
    button.setAttribute('aria-label', `Add post for ${readableDate(date)}`);
    const number = document.createElement('span'); number.className = 'day-number' + (key === dayKey(today) ? ' is-today' : ''); number.textContent = date.getDate();
    if (key === dayKey(today)) number.setAttribute('aria-current', 'date');
    button.append(number); button.addEventListener('click', () => openComposer(key)); cell.append(button);
    const items = brandPosts().filter(post => post.date === key).sort((a,b) => a.time.localeCompare(b.time));
    items.slice(0, 2).forEach(post => cell.append(postCard(post)));
    if (items.length > 2) {
      const more = document.createElement('button'); more.className = 'more-posts'; more.textContent = `+${items.length - 2} more`;
      more.setAttribute('aria-label', `View all ${items.length} videos for ${readableDate(date)}`);
      more.addEventListener('click', () => openDayPosts(key)); cell.append(more);
    }
    grid.append(cell);
  }
}

function clearPreview() {
  $('preview-player').pause();
  $('preview-player').removeAttribute('src');
  $('preview-player').load();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
}

function attachFile(candidate) {
  if (!candidate) return;
  if (!candidate.type.startsWith('video/') && !/\.(mp4|mov|webm|m4v|ogv|avi|mkv)$/i.test(candidate.name)) {
    showError('Choose a video file, such as MP4, MOV, or WEBM.'); return;
  }
  if (!candidate.size) { showError('This video is empty. Please choose another file.'); return; }
  if (file && candidate !== file) { thumbnail = null; renderThumbnail(); }
  $('capture-thumbnail').disabled = true;
  clearPreview(); file = candidate;
  if (!restoringView) saveViewFile(file).catch(() => showToast('Could not preserve this video for refresh.'));
  objectUrl = URL.createObjectURL(file);
  $('preview-player').src = objectUrl;
  $('video-preview').hidden = false;
  $('choose-video').hidden = true;
  $('file-name').textContent = file.name;
  const unit = file.size < 1024 * 1024 ? 'KB' : 'MB';
  const size = file.size / (unit === 'KB' ? 1024 : 1024 * 1024);
  $('file-size').textContent = `${size.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit} · Stored on this device`;
  $('form-error').hidden = true;
}

function showError(message) { $('form-error').textContent = message; $('form-error').hidden = false; }
function titleCounter() { $('title-count').textContent = `${$('post-title').value.length} / 100`; }
function openComposer(date = dayKey(today), post = null, time = '17:00') {
  if (!activeBrandId) { showToast('Your workspace is still loading.'); return; }
  collaborators = [...(post?.instagramCollaborators || [])];
  postingBrandId = post?.brandId || activeBrandId;
  renderPostingBrand();
  thumbnail = post?.thumbnail || null;
  renderThumbnail();
  $('capture-thumbnail').disabled = true;
  $('collaborator-picker').hidden = true;
  $('collaborator-error').textContent = '';
  $('post-form').reset(); clearPreview(); file = null;
  if (!restoringView) saveViewFile(null).catch(() => {});
  editingId = post?.id || null;
  $('composer-title').innerHTML = post ? 'Edit post<span>.</span>' : 'New post<span>.</span>';
  $('save-post').textContent = post ? 'Save changes' : 'Schedule Post';
  $('post-title').value = post?.title || '';
  $('post-description').value = post?.description || '';
  $('post-date').value = date;
  $('post-time').value = post?.time || time;
  $('video-preview').hidden = true; $('choose-video').hidden = false;
  $('file-name').textContent = 'One video. Three possibilities.';
  $('file-size').textContent = 'Start with the video. The rest comes together.';
  $('form-error').hidden = true;
  if (post?.video) attachFile(post.video);
  titleCounter();
  $('composer').showModal();
}

$('add-post').addEventListener('click', () => openComposer(dayKey(focusDate)));
$('close-accounts').addEventListener('click', () => $('accounts').close());
for (const id of ['close-composer', 'cancel']) $(id).addEventListener('click', () => { if (!saving) $('composer').close(); });
$('composer').addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
$('composer').addEventListener('close', () => { thumbnailRequest++; clearPreview(); });
function navigate(direction) {
  if (view === 'week') focusDate.setDate(focusDate.getDate() + direction * 7);
  else focusDate = new Date(focusDate.getFullYear(), focusDate.getMonth() + direction, 1);
  renderCalendar();
}
$('previous').addEventListener('click', () => navigate(-1));
$('next').addEventListener('click', () => navigate(1));
$('today').addEventListener('click', () => { focusDate = new Date(today); renderCalendar(); });
for (const mode of ['week', 'month']) $('view-' + mode).addEventListener('click', () => {
  view = mode; renderCalendar();
  if (mode === 'week') $('week-scroll').scrollTop = 8 * 60;
});
$('post-title').addEventListener('input', titleCounter);
for (const id of ['choose-video', 'replace-video']) $(id).addEventListener('click', () => $('video-file').click());
$('video-file').addEventListener('change', () => attachFile($('video-file').files[0]));
$('preview-player').addEventListener('error', () => {
  if (file && objectUrl) $('file-size').textContent = 'Preview unavailable in this browser. The original file can still be saved.';
});
let dragDepth = 0;
const dropZone = $('drop-zone');
dropZone.addEventListener('dragenter', (event) => { event.preventDefault(); dragDepth++; dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
dropZone.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; dropZone.classList.remove('drag-over'); } });
dropZone.addEventListener('drop', (event) => {
  event.preventDefault(); dragDepth = 0; dropZone.classList.remove('drag-over');
  if (event.dataTransfer.files.length > 1) { showError('Please add one video at a time.'); return; }
  attachFile(event.dataTransfer.files[0]);
});
window.addEventListener('dragover', (event) => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
window.addEventListener('drop', (event) => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
$('post-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (saving) return;
  if (!$('post-title').value.trim()) { showError('Give your video a title.'); $('post-title').focus(); return; }
  saving = true; $('save-post').disabled = true;
  const previous = posts.find(item => item.id === editingId);
  const changes = { id: editingId || crypto.randomUUID(), brandId: postingBrandId, instagramCollaborators: [...collaborators], thumbnail, title: $('post-title').value.trim(), description: $('post-description').value, date: $('post-date').value, time: $('post-time').value, video: file };
  try {
    const post = previous ? await updatePost(previous.id, current => ({ ...current, ...changes })) : changes;
    if (!previous) await storePost(post);
    window.dispatchEvent(new Event('cuesprig:schedules-changed'));
    posts = posts.filter((item) => item.id !== post.id).concat(post);
    const [entry] = calendarEntries(post);
    if (post.brandId !== activeBrandId) { await selectBrand(post.brandId); activeBrandId = post.brandId; renderBrands(); }
    focusDate = localDate(entry.date);
    renderCalendar();
    if (view === 'week') $('week-scroll').scrollTop = Math.max(0, Number(entry.time.split(':')[0]) - 2) * 60;
    $('composer').close();
    showToast(previous ? 'Post updated.' : 'Draft saved to your calendar.');
  } catch { showError('Could not save this video on your device. Browser storage may be full or unavailable. Your draft is still here.'); }
  finally { saving = false; $('save-post').disabled = false; }
});

window.addEventListener('cuesprig:calendar-imported', async () => {
  try {
    const workspace = await readWorkspace();
    posts = workspace.posts;
    renderCalendar();
  } catch { showToast('Reload Cuesprig to see the synced changes.'); }
});

renderCalendar();
try {
  const workspace = await readWorkspace();
  posts = workspace.posts; brands = workspace.brands; activeBrandId = workspace.activeBrandId;
  renderBrands(); renderCalendar();
  $('brand-switcher').disabled = false;
  $('add-post').disabled = false;
  await restoreView();
  const route = new URLSearchParams(window.location.hash.slice(1));
  if (globalThis.chrome?.runtime?.id && route.has('record')) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    const post = posts.find(item => item.id === route.get('record'));
    const platform = route.get('platform');
    if (post && brands.some(brand => brand.id === post.brandId) && Object.hasOwn(platforms, platform)) {
      if (post.brandId !== activeBrandId) {
        await selectBrand(post.brandId);
        activeBrandId = post.brandId;
        renderBrands();
      }
      focusDate = localDate(post.schedules?.[platform]?.date ?? post.date);
      renderCalendar();
      openScheduleEditor(post, platform);
    } else showToast('That upload handoff is no longer available.');
  }
} catch (error) { showToast(error.message || 'Local storage is unavailable. Reload to try again.'); }
restoringView = false;
$('week-scroll').scrollTop = savedView?.weekScroll ?? 8 * 60;
installViewPersistence();

function openBrandPhoto(picture, name) {
  if (!picture) return;
  $('enlarged-brand-photo').onload = () => {
    const image = $('enlarged-brand-photo');
    const scale = Math.min(760 / image.naturalWidth, innerWidth * .9 / image.naturalWidth, innerHeight * .9 / image.naturalHeight);
    image.style.width = `${image.naturalWidth * scale}px`;
    image.style.height = `${image.naturalHeight * scale}px`;
  };
  $('enlarged-brand-photo').src = picture;
  $('enlarged-brand-photo').alt = `${name || 'Brand'} profile photo`;
  $('brand-photo-dialog').showModal();
}
$('preview-active-photo').addEventListener('click', () => openBrandPhoto(activeBrand()?.picture, activeBrand()?.name));
$('preview-editor-photo').addEventListener('click', () => openBrandPhoto(brandPicture, $('brand-name').value));
$('close-brand-photo').addEventListener('click', () => $('brand-photo-dialog').close());
$('brand-photo-dialog').addEventListener('click', event => {
  if (event.target !== $('brand-photo-dialog')) return;
  const bounds = event.currentTarget.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
});
$('brand-photo-dialog').addEventListener('close', () => $('enlarged-brand-photo').removeAttribute('src'));

function captureView() {
  if (restoringView) return;
  const fields = {};
  for (const input of document.querySelectorAll('input[id], textarea[id], select[id]')) {
    if (['file', 'password'].includes(input.type)) continue;
    fields[input.id] = input.type === 'checkbox' ? input.checked : input.value;
  }
  saveViewState({ date: focusDate.toISOString(), view, fields,
    dialogs: [...document.querySelectorAll('dialog[open]')].map(dialog => dialog.id),
    popovers: [...document.querySelectorAll(':popover-open')].map(menu => menu.id),
    postingBrandId, collaborators, collaboratorPickerOpen: !$('collaborator-picker').hidden, thumbnail, editingId, editingBrandId, brandPicture, dayPostsDate, dayPostsSelection, recordingPostId,
    photo: $('enlarged-brand-photo').getAttribute('src'), photoAlt: $('enlarged-brand-photo').alt,
    weekScroll: $('week-scroll').scrollTop,
    scroll: [...document.querySelectorAll('dialog[open]')].map(dialog => [dialog.id, dialog.scrollTop]),
    focused: document.activeElement?.id,
    selection: typeof document.activeElement?.selectionStart === 'number' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null });
}
async function restoreView() {
  if (!savedView) return;
  const dialogs = savedView.dialogs ?? [];
  if (dialogs.includes('brand-editor')) openBrandEditor(brands.find(brand => brand.id === savedView.editingBrandId));
  if (dialogs.includes('composer')) {
    openComposer(savedView.fields?.['post-date'], posts.find(post => post.id === savedView.editingId));
    const savedFile = await readViewFile().catch(() => null);
    if (savedFile) attachFile(savedFile);
    postingBrandId = brands.some(brand => brand.id === savedView.postingBrandId) ? savedView.postingBrandId : postingBrandId;
    collaborators = savedView.collaborators || [];
    $('collaborator-picker').hidden = !savedView.collaboratorPickerOpen;
    renderPostingBrand();
    thumbnail = savedView.thumbnail || null; renderThumbnail();
  }
  if (dialogs.includes('day-posts') && savedView.dayPostsDate) openDayPosts(savedView.dayPostsDate, savedView.dayPostsSelection);
  if (dialogs.includes('schedule-editor')) {
    const post = posts.find(item => item.id === savedView.recordingPostId);
    if (post) openScheduleEditor(post, savedView.fields?.['schedule-platform']);
  }
  for (const [id, value] of Object.entries(savedView.fields ?? {})) {
    const input = $(id);
    if (!input || ['file', 'password'].includes(input.type)) continue;
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  if (dialogs.includes('brand-editor')) { brandPicture = savedView.brandPicture; updatePicturePreview(); }
  titleCounter();
  if (dialogs.includes('phone-sync') && globalThis.chrome?.runtime?.id) {
    const { phoneSync } = await chrome.storage.local.get('phoneSync');
    $('sync-key').value = phoneSync?.token ?? '';
    $('disconnect-sync').hidden = !phoneSync;
  }
  for (const id of dialogs) {
    const dialog = $(id);
    if (id === 'brand-photo-dialog' && savedView.photo) openBrandPhoto(savedView.photo, savedView.photoAlt);
    else if (dialog instanceof HTMLDialogElement && !dialog.open && !['composer', 'brand-editor', 'day-posts', 'schedule-editor'].includes(id)) dialog.showModal();
  }
  for (const id of savedView.popovers ?? []) $(id)?.showPopover();
  for (const [id, top] of savedView.scroll ?? []) if ($(id)) $(id).scrollTop = top;
  $(savedView.focused)?.focus();
  if (savedView.selection) $(savedView.focused)?.setSelectionRange?.(...savedView.selection);
}
function installViewPersistence() {
  window.addEventListener('pagehide', captureView);
  document.addEventListener('input', captureView);
  document.addEventListener('change', captureView);
  document.addEventListener('click', () => setTimeout(captureView, 0));
  document.addEventListener('close', captureView, true);
  document.addEventListener('toggle', captureView, true);
  const observer = new MutationObserver(captureView);
  for (const dialog of document.querySelectorAll('dialog')) observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  $('composer').addEventListener('close', () => saveViewFile(null).catch(() => {}));
  $('week-scroll').addEventListener('scroll', captureView, { passive: true });
}

async function renderConnections() {
  const browser = globalThis.chrome;
  const brandId = editingBrandId;
  const render = ++connectionRender;
  const canConnect = Boolean(browser?.runtime?.id);
  $('brand-connect-note').textContent = isolated
    ? (brandId ? '' : 'Connecting saves this brand. ') + 'Use this brand’s separate Chrome window to sign in, then return here to check the account.'
    : canConnect && !brandId
    ? 'Connecting saves this brand first. Then sign in and check the account.'
    : 'Sign in, then check the account to link it to this brand.';
  await Promise.all(Object.keys(platforms).map(async platform => {
    const key = connectionKey(brandId, platform);
    const connection = canConnect && brandId ? (await browser.storage.local.get(key))[key] : null;
    const linked = linkedAccount(connection);
    const windowKey = sessionKey(brandId, platform);
    const opened = isolated && brandId ? (await browser.storage.session.get(windowKey))[windowKey] : null;
    const tab = !isolated && !linked && Number.isInteger(connection?.tabId)
      ? await browser.tabs.get(connection.tabId).catch(() => null) : null;
    if (render !== connectionRender || brandId !== editingBrandId) return;
    const detected = isolated ? opened?.candidate : tab && connection.state === 'detected' && connection.account;
    const action = linked ? 'disconnect' : detected ? 'confirm' : tab || opened?.linking ? 'check' : 'connect';
    for (const name of ['connect', 'check', 'confirm', 'disconnect']) {
      const button = document.querySelector(`[data-${name}="${platform}"]`);
      button.hidden = name !== action;
      if (name === 'connect') button.disabled = !canConnect;
    }
    $('account-status-' + platform).textContent = !canConnect ? 'Open the Chrome extension to connect'
      : linked ? `${linked.name} · Linked`
      : detected ? `${detected.name} · Confirm this account`
      : tab || opened?.linking ? 'Finish signing in, then check your account'
      : connection?.account ? connection.account.name + ' · Sign in again' : 'Not connected';
  }));
}
for (const button of document.querySelectorAll('[data-connect], [data-check], [data-confirm], [data-disconnect]')) {
  button.addEventListener('click', async () => {
    const platform = button.dataset.connect || button.dataset.check || button.dataset.confirm || button.dataset.disconnect;
    let brandId = editingBrandId;
    if (brandBusy || !globalThis.chrome?.runtime?.id) return;
    const creating = !brandId && Boolean(button.dataset.connect);
    if (!brandId && !creating) return;
    if (creating && $('save-brand').disabled) return;
    const newBrand = creating ? brandFromEditor() : null;
    if (creating && !newBrand) return;
    brandBusy = true;
    button.disabled = true;
    try {
      const key = connectionKey(brandId, platform);
      if (isolated) {
        if (newBrand) {
          await persistBrand(newBrand);
          brandId = editingBrandId = newBrand.id;
          $('brand-editor-title').textContent = 'Edit brand';
          $('save-brand').textContent = 'Save brand';
        }
        const action = ['connect','check','confirm','disconnect'].find(name => button.dataset[name]);
        await brandAction(action, brandId, platform);
      } else if (button.dataset.connect || button.dataset.check) {
        if (button.dataset.connect) {
          const origins = [new URL(platforms[platform].url).origin + '/*'];
          if (!await chrome.permissions.request({ origins })) throw new Error('Allow platform access to connect this account.');
          if (newBrand) {
            await persistBrand(newBrand);
            brandId = editingBrandId = newBrand.id;
            $('brand-editor-title').textContent = 'Edit brand';
            $('save-brand').textContent = 'Save brand';
          }
        }
        if (button.dataset.connect) await openConnection(chrome, brandId, platform);
        else await checkConnection(chrome, brandId, platform);
      } else if (button.dataset.confirm) {
        const connection = (await chrome.storage.local.get(key))[key];
        if (connection?.state !== 'detected') throw new Error('Check the account first.');
        const account = await checkConnection(chrome, brandId, platform, { save: false });
        if (account.id !== connection.account.id) {
          await checkConnection(chrome, brandId, platform);
          throw new Error('The active account changed. Review it before linking.');
        }
        await chrome.storage.local.set({ [key]: { state: 'connected', account, verifiedAt: Date.now() } });
      } else await chrome.storage.local.remove(key);
      $('brand-error').hidden = true;
    } catch (error) { brandError(error.message); }
    finally { brandBusy = false; button.disabled = false; refreshOpenConnections(); }
  });
}

function refreshOpenConnections() {
  if ($('brand-editor').open) renderConnections().catch(() => {});
}
window.addEventListener('focus', refreshOpenConnections);
if (globalThis.chrome?.runtime?.id) {
  chrome.tabs.onRemoved.addListener(refreshOpenConnections);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (isolated && area === 'session' && Object.keys(changes).some(key => key.startsWith('brand-window:' + editingBrandId + ':'))) {
      refreshOpenConnections();
    }
    if (area === 'local' && changes[connectionKey(postingBrandId, 'instagram')]) renderCollaborators();
    if (area === 'local' && Object.keys(changes).some(key => key.startsWith(`connection:${editingBrandId}:`))) {
      refreshOpenConnections();
    }
  });
}

function renderPostingBrand() {
  const brand = brands.find(item => item.id === postingBrandId) || activeBrand();
  renderAvatar($('composer-avatar'), brand);
  $('composer-brand').textContent = brand.name;
  const select = $('composer-brand-select');
  select.replaceChildren(...brands.map(item => new Option(item.name, item.id)));
  select.value = brand.id;
  select.hidden = brands.length < 2;
  $('composer-brand').hidden = brands.length > 1;
  renderCollaborators();
}
$('composer-brand-select').addEventListener('change', () => {
  collaborators = [];
  $('collaborator-input').value = '';
  postingBrandId = $('composer-brand-select').value;
  renderPostingBrand();
});
function renderThumbnail() {
  thumbnailRequest++;
  $('thumbnail-preview').hidden = !thumbnail;
  if (thumbnail) $('thumbnail-preview').src = thumbnail;
  else $('thumbnail-preview').removeAttribute('src');
  $('remove-thumbnail').hidden = !thumbnail;
}
$('upload-thumbnail').addEventListener('click', () => $('thumbnail-file').click());
$('thumbnail-file').addEventListener('change', async () => {
  const image = $('thumbnail-file').files[0];
  if (!image) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type) || image.size > 5 * 1024 * 1024) {
    showError('Choose a PNG, JPG, or WebP thumbnail smaller than 5 MB.'); return;
  }
  const request = ++thumbnailRequest;
  try {
    const value = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(image);
    });
    const decoded = new Image(); decoded.src = value; await decoded.decode();
    if (request !== thumbnailRequest) return;
    thumbnail = value; renderThumbnail(); captureView();
  } catch { showError('This thumbnail could not be opened.'); }
});
$('remove-thumbnail').addEventListener('click', () => { thumbnail = null; renderThumbnail(); $('thumbnail-file').value = ''; });
function updateCaptureButton() {
  const video = $('preview-player');
  $('capture-thumbnail').disabled = video.readyState < 2 || !video.videoWidth;
}
for (const event of ['loadeddata', 'emptied', 'error']) $('preview-player').addEventListener(event, updateCaptureButton);
$('capture-thumbnail').addEventListener('click', () => {
  const video = $('preview-player');
  if (video.readyState < 2 || !video.videoWidth) return;
  try {
    video.pause();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1920 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    thumbnail = canvas.toDataURL('image/jpeg', .9); renderThumbnail(); captureView();
  } catch { showError('Could not capture this frame. Try uploading a thumbnail.'); }
});

function collaboratorHistory() {
  try {
    const values = JSON.parse(localStorage.getItem(`cuesprig:collaborators:${postingBrandId}`) || '[]');
    return Array.isArray(values) ? values.filter(value => typeof value === 'string').slice(0, 50) : [];
  } catch { return []; }
}
async function renderCollaborators() {
  const request = ++collaboratorRender;
  const brandId = postingBrandId;
  const key = connectionKey(brandId, 'instagram');
  const connection = globalThis.chrome?.runtime?.id ? (await chrome.storage.local.get(key).catch(() => ({})))[key] : null;
  if (request !== collaboratorRender || brandId !== postingBrandId) return;
  instagramConnected = Boolean(linkedAccount(connection));
  $('instagram-collaborators').hidden = !instagramConnected;
  const selected = $('collaborator-selected'); selected.replaceChildren();
  for (const username of collaborators) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'collaborator-chip';
    button.textContent = `@${username} ×`; button.setAttribute('aria-label', `Remove collaborator @${username}`);
    button.onclick = () => { collaborators = collaborators.filter(item => item !== username); renderCollaborators(); captureView(); };
    selected.append(button);
  }
  const recent = $('collaborator-recent'); recent.replaceChildren();
  const query = $('collaborator-input').value.trim().replace(/^@/, '').toLowerCase();
  for (const username of collaboratorHistory().filter(item => !collaborators.includes(item) && item.includes(query))) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'collaborator-chip';
    button.textContent = `@${username}`; button.setAttribute('aria-label', `Add collaborator @${username}`);
    button.onclick = () => addCollaborator(username); recent.append(button);
  }
}
function addCollaborator(value) {
  if (!instagramConnected) return;
  const username = value.trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/.test(username) || username.includes('..')) {
    $('collaborator-error').textContent = 'Enter an Instagram username, not a profile link.'; return;
  }
  $('collaborator-error').textContent = '';
  if (!collaborators.includes(username)) collaborators.push(username);
  try { localStorage.setItem(`cuesprig:collaborators:${postingBrandId}`, JSON.stringify([username, ...collaboratorHistory().filter(item => item !== username)].slice(0, 50))); }
  catch { showToast('Could not remember this username on this device.'); }
  $('collaborator-input').value = ''; renderCollaborators(); captureView();
}
$('add-collaborator').onclick = () => { $('collaborator-picker').hidden = !$('collaborator-picker').hidden; if (!$('collaborator-picker').hidden) $('collaborator-input').focus(); };
$('confirm-collaborator').onclick = () => addCollaborator($('collaborator-input').value);
$('collaborator-input').addEventListener('input', renderCollaborators);
$('collaborator-input').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); addCollaborator(event.target.value); } });
