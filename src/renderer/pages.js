/* Behaviour for the pages Yophuim serves itself. One file, switched on
   document.body.dataset.page, so the pages stay small and the shared pieces
   (links, times, empty states) are written once. */

const invoke = (type, payload = {}) => window.yoph.invoke(type, payload);

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const when = iso => {
  const at = Date.parse(String(iso || ''));
  if (!Number.isFinite(at)) return '';
  const seconds = Math.round((Date.now() - at) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  if (days < 7) return days === 1 ? 'yesterday' : days + ' days ago';
  return new Date(at).toLocaleDateString();
};

const host = url => {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
};

const open = url => invoke('nav.go', { text: url });

/** A real link: it looks and behaves like one, and it opens in this tab, in a
    new tab with Ctrl, or in a background tab with the middle button. */
const link = (url, className) => {
  const node = el('a', className);
  node.href = url;
  node.addEventListener('click', event => {
    event.preventDefault();
    if (event.metaKey || event.ctrlKey) invoke('tab.new', { url, background: true });
    else open(url);
  });
  node.addEventListener('auxclick', event => {
    if (event.button !== 1) return;
    event.preventDefault();
    invoke('tab.new', { url, background: true });
  });
  return node;
};

const faviconCandidates = (url, stored) => {
  const list = [];
  if (stored) list.push(stored);
  try {
    const origin = new URL(url).origin;
    for (const path of ['/favicon.ico', '/favicon.png', '/apple-touch-icon.png']) {
      const src = origin + path;
      if (!list.includes(src)) list.push(src);
    }
  } catch { /* not a web address */ }
  return list;
};

/** A page's icon. The picture is only put in the row once it has loaded, so a
    missing favicon leaves the site's first letter in place of a broken image. */
const favicon = (url, stored) => {
  const box = el('span', 'fav');
  box.append(el('i', 'letter', firstLetter(url)));
  const sources = faviconCandidates(url, stored);
  if (!sources.length) return box;
  const probe = new Image();
  probe.alt = '';
  let source = 0;
  probe.addEventListener('load', () => {
    box.classList.add('has-img');
    box.append(probe);
  });
  probe.addEventListener('error', () => {
    if (source < sources.length) probe.src = sources[source++];
    else probe.remove();
  });
  probe.src = sources[source++];
  return box;
};

const firstLetter = url => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').slice(0, 1).toUpperCase();
  } catch {
    return '•';
  }
};

/** The app's own logo. Until the picture is in the build the name stands in
    for it, so the page never shows a mark that is not the app's. */
function paintLogo(node) {
  const img = el('img');
  img.alt = 'Yophuim';
  img.src = '../../../Yophuim.png';
  img.addEventListener('error', () => {
    img.remove();
    node.append(el('span', 'wordmark', 'Yophuim'));
  });
  node.append(img);
}

const MEDIA_ICONS = {
  skip_previous: 'M6 6h2v12H6zm3.5 6l8.5 6V6z',
  skip_next: 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z',
  play_arrow: 'M8 5v14l11-7z',
  pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
  music_note: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z',
};

function mediaIcon(name) {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + MEDIA_ICONS[name] + '"/></svg>';
}

/* ------------------------------------------------------------------ new tab */
/* AI mode turns the search bar into a question box for the website's AI page:
   the left glyph becomes the assistant's sparkle, the right button becomes the
   way out, and Enter opens Yoph AI in this tab with the question already sent.
   Every new page starts in search mode; AI mode is a choice for this page. */

function newtab(root) {
  root.innerHTML = `
    <div class="wrap">
      <div class="mark" id="mark"></div>
      <form class="search" id="search">
        <button type="button" class="search-icon" id="search-icon" tabindex="-1" aria-hidden="true"></button>
        <input id="q" placeholder="Search or type a web address" spellcheck="false" autocomplete="off" aria-label="Search or type a web address">
        <button type="button" class="mode" id="mode" aria-pressed="false">AI mode</button>
      </form>
      <div class="widgets" id="widgets">
        <section class="widget audio" id="w-audio" aria-label="Now playing" hidden>
          <span class="audio-art" id="audio-art">
            <img id="audio-art-img" alt="" hidden>
            <span class="audio-art-glyph" id="audio-art-glyph" aria-hidden="true"></span>
          </span>
          <div class="widget-text">
            <b id="audio-title"></b>
            <span id="audio-artist"></span>
          </div>
          <div class="widget-controls">
            <button type="button" id="audio-prev" title="Previous track" aria-label="Previous track">${mediaIcon('skip_previous')}</button>
            <button type="button" id="audio-toggle" title="Play or pause" aria-label="Play or pause">${mediaIcon('play_arrow')}</button>
            <button type="button" id="audio-next" title="Next track" aria-label="Next track">${mediaIcon('skip_next')}</button>
          </div>
        </section>
        <section class="widget weather" id="w-weather" aria-label="Weather" hidden>
          <span class="weather-glyph" id="weather-glyph" aria-hidden="true"></span>
          <div class="widget-text">
            <b id="weather-temp"></b>
            <span id="weather-city"></span>
          </div>
        </section>
      </div>
    </div>`;

  paintLogo(root.querySelector('#mark'));

  const input = root.querySelector('#q');
  const icon = root.querySelector('#search-icon');
  const mode = root.querySelector('#mode');
  let ai = false;
  let incognito = false;

  function paintMode() {
    icon.innerHTML = iconSvg(ai ? 'sparkle' : incognito ? 'shield' : 'search', 16);
    icon.title = ai ? 'Yoph AI' : incognito ? 'Incognito mode' : 'Search';
    mode.classList.toggle('on', ai);
    mode.setAttribute('aria-pressed', String(ai));
    mode.title = ai ? 'Exit AI mode' : 'Ask Yoph AI instead of searching';
    mode.innerHTML = ai ? iconSvg('close', 14) : 'AI mode';
    input.placeholder = ai ? 'Ask Yoph AI' : 'Search or type a web address';
    document.body.classList.toggle('ai-mode', ai);
  }
  paintMode();

  mode.addEventListener('click', () => {
    ai = !ai;
    paintMode();
    input.focus();
  });

  icon.addEventListener('click', () => root.querySelector('#search').requestSubmit());

  root.querySelector('#search').addEventListener('submit', event => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    if (ai) invoke('ai.open', { text: question });
    else open(question);
  });

  /* Two widgets under the bar: what is playing anywhere on the computer, and
     the weather. Both can be turned off in Settings. The weather is cached for
     half an hour. */
  const audioBox = root.querySelector('#w-audio');
  const weatherBox = root.querySelector('#w-weather');
  const audioArt = root.querySelector('#audio-art');
  const audioArtImg = root.querySelector('#audio-art-img');
  const audioArtGlyph = root.querySelector('#audio-art-glyph');
  audioArtGlyph.innerHTML = mediaIcon('music_note');
  const WEATHER_KEY = 'yophuim.weather.v2';
  let weather = null;
  let weatherTryAt = 0;

  try {
    const saved = JSON.parse(localStorage.getItem(WEATHER_KEY) || 'null');
    if (saved && Date.now() - Number(saved.at || 0) < 30 * 60 * 1000) weather = saved;
  } catch { /* no cache */ }

  function weatherLook(code) {
    const n = Number(code);
    if (n === 0) return ['Clear', '\u2600\ufe0f'];
    if (n <= 2) return ['Mostly clear', '\u26c5'];
    if (n <= 3) return ['Cloudy', '\u2601\ufe0f'];
    if (n <= 48) return ['Fog', '\ud83c\udf2b\ufe0f'];
    if (n <= 67) return ['Rain', '\ud83c\udf27\ufe0f'];
    if (n <= 77) return ['Snow', '\u2744\ufe0f'];
    if (n <= 82) return ['Showers', '\ud83c\udf26\ufe0f'];
    if (n <= 86) return ['Snow', '\ud83c\udf28\ufe0f'];
    return ['Storm', '\u26c8\ufe0f'];
  }

  async function roughPlace() {
    for (const url of ['https://ipwho.is/', 'https://ipapi.co/json/']) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const place = await res.json();
        const lat = Number(place.latitude);
        const lon = Number(place.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        return {
          lat,
          lon,
          city: String(place.city || place.region || place.country || place.country_name || '').slice(0, 60),
        };
      } catch { /* try the next one */ }
    }
    return null;
  }

  async function loadWeather() {
    if (weather || Date.now() - weatherTryAt < 10 * 60 * 1000) return;
    weatherTryAt = Date.now();
    try {
      const place = await roughPlace();
      if (!place) return;
      const res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + place.lat
        + '&longitude=' + place.lon + '&current=temperature_2m,weather_code,wind_speed_10m&wind_speed_unit=kmh&timezone=auto');
      if (!res.ok) return;
      const body = await res.json();
      const current = body.current || {};
      const temp = Math.round(Number(current.temperature_2m));
      if (!Number.isFinite(temp)) return;
      weather = {
        temp,
        wind: Math.round(Number(current.wind_speed_10m)),
        code: Number(current.weather_code),
        city: place.city,
        at: Date.now(),
      };
      try { localStorage.setItem(WEATHER_KEY, JSON.stringify(weather)); } catch { /* private */ }
    } catch { /* hide the widget; try again later */ }
  }

  function paintWidgets(data) {
    const privateMode = Boolean(data && data.incognito);
    if (privateMode !== incognito) {
      incognito = privateMode;
      paintMode();
    }
    const prefs = (data && data.settings) || {};
    const audio = data && data.widgets && data.widgets.audio;
    const showAudio = prefs.widgetAudio !== false && Boolean(audio);
    audioBox.hidden = !showAudio;
    if (showAudio) {
      root.querySelector('#audio-title').textContent = audio.title || 'Playing';
      root.querySelector('#audio-artist').textContent = [audio.artist || audio.app, audio.album].filter(Boolean).join(' · ');
      const art = /^(https:|data:image\/|file:)/.test(String(audio.art || '')) ? audio.art : '';
      /* The box keeps its place whether or not the track has a cover, so the
         title and the buttons do not jump when one arrives. */
      audioArt.classList.toggle('has-art', Boolean(art));
      audioArtImg.hidden = !art;
      if (art) audioArtImg.src = art;
      else audioArtImg.removeAttribute('src');
      const toggle = root.querySelector('#audio-toggle');
      toggle.innerHTML = mediaIcon(audio.paused ? 'play_arrow' : 'pause');
      toggle.title = audio.paused ? 'Play' : 'Pause';
      toggle.setAttribute('aria-label', toggle.title);
    }

    const showWeather = prefs.widgetWeather !== false && Boolean(weather);
    weatherBox.hidden = !showWeather;
    if (showWeather) {
      const [words, glyph] = weatherLook(weather.code);
      root.querySelector('#weather-glyph').textContent = glyph;
      root.querySelector('#weather-temp').textContent = `${weather.temp}° · ${words}`;
      const wind = Number.isFinite(weather.wind) ? `Wind ${weather.wind} km/h · ` : '';
      root.querySelector('#weather-city').textContent = wind + (weather.city || 'Current location');
    }
  }

  async function refreshWidgets() {
    try {
      const data = await invoke('page.data');
      if (!data || !data.ok) return;
      paintWidgets(data);
      if (data.settings && data.settings.widgetWeather !== false) {
        await loadWeather();
        paintWidgets(data);
      }
    } catch { /* the page is closing, or the main process is busy */ }
  }

  for (const [id, action] of [['audio-prev', 'prev'], ['audio-toggle', 'toggle'], ['audio-next', 'next']]) {
    root.querySelector('#' + id).addEventListener('click', () => invoke('media.control', { action }));
  }

  refreshWidgets();
  setInterval(() => { if (!document.hidden) refreshWidgets(); }, 4000);
  setTimeout(() => input.focus(), 30);
}

/* ----------------------------------------------------------------- settings */
function paintGroup(group, value) {
  if (!group) return;
  for (const button of group.querySelectorAll('button[data-value]')) {
    button.setAttribute('aria-checked', String(button.dataset.value === value));
  }
}

/** A modal dialog for the pages that need one. It returns a promise: null when
    the person cancels, or the field values when they confirm. */
function showModal({ title, message, fields = [], confirm = 'Continue', cancel = 'Cancel', danger = false } = {}) {
  return new Promise(resolve => {
    const scrim = el('div', 'modal-scrim');
    const card = el('div', 'modal-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    if (title) card.append(el('h2', null, title));
    if (message) card.append(el('p', 'modal-copy', message));

    const form = el('form');
    const inputs = [];
    for (const spec of fields) {
      const field = el('label', 'field');
      field.append(el('span', null, spec.label || spec.name));
      const input = el('input', 'input');
      input.type = spec.type || 'text';
      input.name = spec.name;
      input.placeholder = spec.placeholder || '';
      input.value = spec.value || '';
      input.autocomplete = spec.autocomplete || 'off';
      field.append(input);
      form.append(field);
      inputs.push(input);
    }

    const actions = el('div', 'modal-actions');
    const cancelButton = el('button', 'btn', cancel);
    cancelButton.type = 'button';
    const confirmButton = el('button', 'btn ' + (danger ? 'danger' : 'primary'), confirm);
    confirmButton.type = 'submit';
    actions.append(cancelButton, confirmButton);
    form.append(actions);
    card.append(form);
    scrim.append(card);

    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close(null);
    };
    const close = value => {
      document.removeEventListener('keydown', onKey);
      scrim.remove();
      resolve(value);
    };
    cancelButton.addEventListener('click', () => close(null));
    scrim.addEventListener('click', event => { if (event.target === scrim) close(null); });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const values = {};
      for (const input of inputs) values[input.name] = input.value;
      close(values);
    });
    document.addEventListener('keydown', onKey);
    document.body.append(scrim);
    setTimeout(() => (inputs[0] || confirmButton).focus(), 20);
  });
}
window.yophModal = showModal;

function settings(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>Settings</h1>
      <section class="card"><h2>Account</h2><div id="account"></div></section>
      <section class="card"><h2>Search</h2>
        <div class="row">
          <div class="label"><b>Search engine</b><span>Used when what you type is not an address.</span></div>
          <div class="segmented" role="radiogroup" aria-label="Search engine">
            <button type="button" role="radio" aria-checked="false" data-value="yoph">Yoph Search</button>
            <button type="button" role="radio" aria-checked="false" data-value="ddg">DuckDuckGo</button>
            <button type="button" role="radio" aria-checked="false" data-value="google">Google</button>
            <button type="button" role="radio" aria-checked="false" data-value="bing">Bing</button>
          </div>
        </div>
      </section>
      <section class="card"><h2>Appearance and behaviour</h2>
        <div class="row">
          <div class="label"><b>Theme</b><span>Follow the system, or pick one.</span></div>
          <div class="segmented" role="radiogroup" aria-label="Theme">
            <button type="button" role="radio" aria-checked="false" data-value="system">System</button>
            <button type="button" role="radio" aria-checked="false" data-value="light">Light</button>
            <button type="button" role="radio" aria-checked="false" data-value="dark">Dark</button>
          </div>
        </div>
        <div class="row">
          <div class="label"><b>Show the bookmarks bar</b><span>A row of bookmarks under the address bar.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="bookmarksBar" aria-label="Show the bookmarks bar"></button>
        </div>
        <div class="row">
          <div class="label"><b>Reopen the tabs from last time</b><span>Start where you left off.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="restoreSession" aria-label="Reopen the tabs from last time"></button>
        </div>
        <div class="row">
          <div class="label"><b>Weather widget</b><span>Current weather under the new tab search bar.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="widgetWeather" aria-label="Show the weather widget"></button>
        </div>
        <div class="row">
          <div class="label"><b>Audio widget</b><span>Cover art and playback controls while something is playing.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="widgetAudio" aria-label="Show the audio widget"></button>
        </div>
        <div class="row">
          <div class="label"><b>Translate pages to English</b><span>Translate a page in another language. Its text is sent to a translation service.</span></div>
          <button type="button" class="switch" role="switch" aria-checked="false" id="translatePages" aria-label="Translate pages to English"></button>
        </div>
      </section>
      <section class="card"><h2>Browser</h2>
        <div class="row">
          <div class="label"><b>Make Yophuim your default browser</b><span id="default-note">Links you click elsewhere open here.</span></div>
          <button class="btn" id="default">Set as default</button>
        </div>
        <div class="row">
          <div class="label"><b>Site permissions</b><span>Camera, microphone, location, notifications and more, for each website.</span></div>
          <button class="btn" id="permissions">Manage permissions</button>
        </div>
      </section>
      <section class="card"><h2>Data</h2>
        <div class="row">
          <div class="label"><b>Sync now</b><span id="sync-note">Bookmarks, history and settings.</span></div>
          <button class="btn" id="sync">Sync now</button>
        </div>
        <div class="row">
          <div class="label"><b>History</b><span id="history-note"></span></div>
          <div class="buttons">
            <button class="btn" id="open-history">Open history</button>
            <button class="btn" id="clear">Clear history</button>
          </div>
        </div>
        <div class="row">
          <div class="label"><b>Cookies</b><span id="cookie-note">What sites have stored on this computer.</span></div>
          <button class="btn" id="cookies">View cookies</button>
        </div>
      </section>
      <section class="card"><h2>About</h2>
        <div class="row"><div class="label"><b>Yophuim</b><span id="about"></span></div></div>
        <div class="row">
          <div class="label"><b>Updates</b><span id="update-note">Checked when Yophuim starts.</span></div>
          <button class="btn" id="update">Check for updates</button>
        </div>
      </section>
    </div>`;

  const set = patch => invoke('settings.set', { patch });

  for (const group of root.querySelectorAll('.segmented')) {
    group.addEventListener('click', event => {
      const choice = event.target.closest('button[data-value]');
      if (!choice) return;
      const key = group.getAttribute('aria-label') === 'Theme' ? 'theme' : 'engine';
      set({ [key]: choice.dataset.value });
      if (key === 'theme' && window.yophTheme) window.yophTheme.apply(choice.dataset.value);
      paintGroup(group, choice.dataset.value);
    });
  }

  for (const id of ['bookmarksBar', 'restoreSession', 'widgetWeather', 'widgetAudio', 'translatePages']) {
    root.querySelector('#' + id).addEventListener('click', event => {
      const on = event.currentTarget.getAttribute('aria-checked') !== 'true';
      event.currentTarget.setAttribute('aria-checked', String(on));
      set({ [id]: on });
    });
  }

  root.querySelector('#sync').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Saving…';
    const result = await invoke('sync.now');
    button.disabled = false;
    button.textContent = 'Sync now';
    root.querySelector('#sync-note').textContent = result.ok ? 'Saved just now.' : (result.message || 'Could not save.');
  });

  root.querySelector('#open-history').addEventListener('click', () => invoke('tab.new', { url: 'yoph://history' }));
  root.querySelector('#permissions').addEventListener('click', () => invoke('tab.new', { url: 'yoph://permissions' }));

  root.querySelector('#clear').addEventListener('click', async () => {
    await invoke('history.clear');
    root.querySelector('#history-note').textContent = 'History is empty.';
  });

  root.querySelector('#cookies').addEventListener('click', () => invoke('tab.new', { url: 'yoph://cookies' }));

  const defaultButton = root.querySelector('#default');
  const defaultNote = root.querySelector('#default-note');
  const paintDefault = state => {
    const on = Boolean(state && state.isDefault);
    defaultButton.textContent = on ? 'Default browser' : 'Set as default';
    defaultButton.disabled = on;
    if (on) defaultNote.textContent = 'Yophuim opens links from other apps.';
  };
  invoke('default.state').then(paintDefault);
  defaultButton.addEventListener('click', async () => {
    const result = await invoke('default.set');
    paintDefault(result);
    if (result && !result.isDefault) {
      /* Windows and macOS keep the last word: say where the switch is. */
      defaultNote.textContent = result.openedSettings
        ? 'Confirm Yophuim in the settings window that just opened.'
        : 'Set Yophuim as the default in your system settings.';
    }
  });

  const updateButton = root.querySelector('#update');
  const updateNote = root.querySelector('#update-note');

  const paintUpdate = result => {
    if (!result) return;
    if (result.available) {
      updateNote.textContent = `Version ${result.version} is ready.${result.notes ? ' ' + result.notes : ''}`;
      updateButton.textContent = `Download ${result.version}`;
      updateButton.classList.add('primary');
    } else if (result.ok) {
      updateNote.textContent = result.version ? `You have the newest version (${result.version}).` : 'You have the newest version.';
      updateButton.textContent = 'Check for updates';
      updateButton.classList.remove('primary');
    } else {
      updateNote.textContent = result.message || 'Could not check for updates.';
    }
  };

  updateButton.addEventListener('click', async () => {
    if (updateButton.classList.contains('primary')) {
      const started = await invoke('download.update');
      updateNote.textContent = started.ok
        ? 'Downloading. The download button in the toolbar shows the progress.'
        : started.message || 'Could not start the download.';
      return;
    }
    updateButton.disabled = true;
    updateButton.textContent = 'Checking…';
    const result = await invoke('update.check', { force: true });
    updateButton.disabled = false;
    paintUpdate(result);
  });

  Promise.all([invoke('page.data'), invoke('app.info')]).then(([data, info]) => {
    if (window.yophTheme) window.yophTheme.apply(data.settings && data.settings.theme);
    if (data && data.ok) {
      paintGroup(root.querySelector('[aria-label="Search engine"]'), data.settings.engine);
      paintGroup(root.querySelector('[aria-label="Theme"]'), data.settings.theme);
      root.querySelector('#bookmarksBar').setAttribute('aria-checked', String(Boolean(data.settings.bookmarksBar)));
      root.querySelector('#restoreSession').setAttribute('aria-checked', String(Boolean(data.settings.restoreSession)));
      root.querySelector('#widgetWeather').setAttribute('aria-checked', String(data.settings.widgetWeather !== false));
      root.querySelector('#widgetAudio').setAttribute('aria-checked', String(data.settings.widgetAudio !== false));
      root.querySelector('#translatePages').setAttribute('aria-checked', String(Boolean(data.settings.translatePages)));
      root.querySelector('#history-note').textContent = `${(data.recent || []).length} pages.`;
      paintUpdate({ ...(data.update || {}), ok: true, version: (data.update && data.update.version) || data.version });

      const account = root.querySelector('#account');
      account.textContent = '';
      const row = el('div', 'row');
      const label = el('div', 'label');
      const name = el('b', null, data.account.signedIn
        ? ((data.account.user && (data.account.user.displayName || data.account.user.username)) || data.account.username)
        : 'Not signed in');
      const sub = el('span', null, data.account.signedIn
        ? 'Bookmarks, history and settings are in your account.'
        : 'Sign in with your Yoph account. A code or a passkey is asked on the site.');
      label.append(name, sub);
      row.append(label);
      if (data.account.signedIn) {
        const out = el('button', 'btn', 'Sign out');
        out.addEventListener('click', async () => {
          await invoke('account.signout');
          location.reload();
        });
        row.append(out);
      } else {
        const into = el('button', 'btn primary', 'Sign in');
        into.addEventListener('click', () => invoke('account.prompt'));
        row.append(into);
      }
      account.append(row);
    }
    if (info && info.ok) {
      root.querySelector('#about').textContent = `Version ${info.version} · Electron ${info.electron} · Chromium ${info.chrome}`;
    }
  });
}

/* ------------------------------------------------------------------ history */
function history(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>History</h1>
      <div class="searchline">
        <input type="text" id="q" placeholder="Search history" spellcheck="false">
        <button class="btn" id="clear">Clear all</button>
      </div>
      <section class="card"><ul class="list" id="list"></ul></section>
    </div>`;

  const list = root.querySelector('#list');
  const query = root.querySelector('#q');

  const paint = rows => {
    list.textContent = '';
    if (!rows || rows.length === 0) {
      list.append(el('li', 'empty', 'Nothing here yet.'));
      return;
    }
    for (const row of rows) {
      const item = el('li');
      const what = el('div', 'what');
      const go = link(row.url);
      go.append(el('b', null, row.title || row.url), el('span', 'url', row.url));
      what.append(go);
      const time = el('span', 'when', when(row.at));
      const drop = el('button', 'drop');
      drop.innerHTML = iconSvg('close', 14);
      drop.title = 'Remove from history';
      drop.addEventListener('click', async () => {
        await invoke('history.remove', { url: row.url });
        item.remove();
      });
      item.append(what, time, drop);
      list.append(item);
    }
  };

  const load = async () => {
    const result = await invoke('history.list', { query: query.value });
    paint(result.ok ? result.history : []);
  };

  let timer = null;
  query.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 120);
  });

  root.querySelector('#clear').addEventListener('click', async () => {
    await invoke('history.clear');
    paint([]);
  });
  load();
}

/* ---------------------------------------------------------------- bookmarks */
function bookmarks(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>Bookmarks</h1>
      <section class="card"><ul class="list" id="list"></ul></section>
    </div>`;

  const list = root.querySelector('#list');
  const rows = new Map();

  const paint = items => {
    list.textContent = '';
    rows.clear();
    if (items.length === 0) {
      list.append(el('li', 'empty', 'No bookmarks yet. Press Ctrl+D on a page you want to keep.'));
      return;
    }
    for (const item of items) {
      const row = el('li');
      row.dataset.id = item.id;
      const what = el('div', 'what');
      const go = link(item.url, 'with-icon');
      go.append(favicon(item.url, item.favicon), el('b', null, item.title), el('span', 'url', item.url));
      what.append(go);
      const drop = el('button', 'drop');
      drop.innerHTML = iconSvg('close', 14);
      drop.title = 'Remove bookmark';
      drop.addEventListener('click', async () => {
        await invoke('bookmark.remove', { id: item.id });
        load();
      });
      row.append(what, drop);
      row.addEventListener('contextmenu', event => {
        event.preventDefault();
        invoke('bookmark.menu', { id: item.id, from: 'page' });
        /* The native menu has no callback; refresh once it has gone. */
        setTimeout(load, 600);
      });
      rows.set(item.id, { row, item });
      list.append(row);
    }
  };

  const edit = id => {
    const entry = rows.get(id);
    if (!entry) return;
    const { row, item } = entry;
    row.textContent = '';
    const form = el('form', 'edit');
    const title = el('input');
    title.type = 'text';
    title.value = item.title;
    title.placeholder = 'Name';
    const url = el('input');
    url.type = 'text';
    url.value = item.url;
    url.placeholder = 'Address';
    const buttons = el('div', 'buttons');
    const save = el('button', 'btn primary', 'Save');
    save.type = 'submit';
    const cancel = el('button', 'btn', 'Cancel');
    cancel.type = 'button';
    buttons.append(save, cancel);
    form.append(title, url, buttons);
    row.append(form);
    title.focus();
    title.select();

    cancel.addEventListener('click', () => load());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const result = await invoke('bookmark.update', { id, title: title.value, url: url.value });
      if (result.ok) load();
      else url.focus();
    });
  };

  let loadToken = 0;
  const load = async () => {
    const token = ++loadToken;
    const result = await invoke('bookmark.list');
    if (token !== loadToken) return;
    const items = result && result.ok && Array.isArray(result.bookmarks.items) ? result.bookmarks.items : [];
    paint(items.filter(item => !item.deleted));
  };

  window.yoph.onEvent(event => {
    if (event && event.type === 'edit-bookmark') edit(event.id);
  });

  /* The bar and this page read the same store. A star, a removal or an icon
     filled in on another tab bumps the revision, so this list follows it. */
  let lastRevision = null;
  window.yoph.onState(next => {
    const revision = next && next.bookmarksRevision;
    if (revision == null || revision === lastRevision) return;
    lastRevision = revision;
    load();
  });

  load();
}

/* ------------------------------------------------------------------ cookies */
const dayOf = at => {
  if (!at) return '';
  const date = new Date(at * 1000);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

/** Every cookie the app's own session holds: what a site set, where, and when
    it goes. httpOnly values stay hidden until asked for - they are the ones
    that carry a login, and a screen is a public place. */
function cookies(root) {
  root.innerHTML = `
    <div class="wrap">
      <h1>Cookies</h1>
      <div class="searchline">
        <input type="text" id="q" placeholder="Filter by site or name" spellcheck="false">
        <button class="btn" id="reveal" type="button">Show values</button>
        <button class="btn" id="clear" type="button">Remove all</button>
      </div>
      <p class="note" id="note"></p>
      <section class="card"><ul class="list" id="list"></ul></section>
    </div>`;

  const list = root.querySelector('#list');
  const query = root.querySelector('#q');
  const note = root.querySelector('#note');
  const reveal = root.querySelector('#reveal');
  let rows = [];
  let showValues = false;

  const key = cookie => `${cookie.domain}${cookie.path}|${cookie.name}`;

  const matches = cookie => {
    const needle = query.value.trim().toLowerCase();
    if (!needle) return true;
    return String(cookie.domain).toLowerCase().includes(needle)
      || String(cookie.name).toLowerCase().includes(needle);
  };

  const valueText = cookie => {
    if (!cookie.value) return '(empty)';
    if (!showValues) return '•••';
    return cookie.value.length > 40 ? cookie.value.slice(0, 40) + '…' : cookie.value;
  };

  const paint = () => {
    list.textContent = '';
    const shown = rows.filter(matches);
    note.textContent = rows.length === 0
      ? 'No cookies yet. Pages add them as you browse.'
      : `${shown.length} of ${rows.length} cookies.`;
    if (shown.length === 0) {
      list.append(el('li', 'empty', rows.length ? 'No cookie matches that.' : 'No cookies yet.'));
      return;
    }
    for (const cookie of shown) {
      const item = el('li');
      item.dataset.key = key(cookie);
      const what = el('div', 'what');
      const name = el('b', null, cookie.name || '(no name)');
      const where = el('span', 'url', `${cookie.domain}${cookie.path || '/'}`);
      const flags = el('span', 'url', [
        cookie.secure ? 'secure' : '',
        cookie.httpOnly ? 'httpOnly' : '',
        cookie.session ? 'session' : `until ${dayOf(cookie.expirationDate)}`,
        cookie.sameSite && cookie.sameSite !== 'unspecified' ? String(cookie.sameSite).toLowerCase() : '',
      ].filter(Boolean).join(' · '));
      what.append(name, where, flags);
      const value = el('span', 'when', valueText(cookie));
      value.title = showValues ? String(cookie.value || '') : 'Show values to read this one';
      const drop = el('button', 'drop');
      drop.innerHTML = iconSvg('close', 14);
      drop.title = 'Remove this cookie';
      drop.addEventListener('click', async () => {
        const result = await invoke('cookie.remove', {
          url: `${cookie.secure ? 'https' : 'http'}://${String(cookie.domain).replace(/^\./, '')}${cookie.path || '/'}`,
          name: cookie.name,
        });
        if (result && result.ok) {
          rows = rows.filter(row => key(row) !== key(cookie));
          paint();
        } else {
          note.textContent = (result && result.message) || 'That cookie could not be removed.';
        }
      });
      item.append(what, value, drop);
      list.append(item);
    }
  };

  const load = async () => {
    const result = await invoke('cookie.list');
    rows = result && result.ok ? result.cookies : [];
    if (result && !result.ok) note.textContent = result.message || 'Cookies could not be read.';
    paint();
  };

  let timer = null;
  query.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(paint, 80);
  });

  reveal.addEventListener('click', () => {
    showValues = !showValues;
    reveal.textContent = showValues ? 'Hide values' : 'Show values';
    paint();
  });


  root.querySelector('#clear').addEventListener('click', async () => {
    const result = await invoke('cookie.clear');
    if (result && result.ok) {
      rows = [];
      paint();
      note.textContent = result.removed === 1 ? 'Removed 1 cookie.' : `Removed ${result.removed || 0} cookies.`;
    } else {
      note.textContent = (result && result.message) || 'Cookies could not be removed.';
    }
  });

  load();
}

/* ---------------------------------------------------------------- passwords */
/* The vault is unreadable without the account password, so this page has two
   faces: a gate that unlocks or creates it, and the list once it is open.
   Plaintext is only in the page while a row is deliberately shown. */
function passwords(root) {
  root.innerHTML = `
    <div class="wrap">
      <div class="page-head">
        <h1>Passwords</h1>
        <button class="btn" id="reset" type="button" hidden>Reset</button>
        <button class="btn" id="lock" type="button" hidden>Lock</button>
      </div>
      <section class="auth-card" id="gate"></section>
      <section class="card" id="add" hidden></section>
      <section class="card" id="list-card" hidden><ul class="list" id="list"></ul></section>
      <p class="note" id="note"></p>
    </div>`;

  const gate = root.querySelector('#gate');
  const addCard = root.querySelector('#add');
  const listCard = root.querySelector('#list-card');
  const list = root.querySelector('#list');
  const note = root.querySelector('#note');
  const lock = root.querySelector('#lock');
  const reset = root.querySelector('#reset');
  let state = { signedIn: false, enabled: true, unlocked: false, hasVault: false, count: 0 };
  let entries = [];
  let hiding = [];
  /* The vault can be open for autofill while this page still asks for the
     password: the list is the one place that shows every saved login. */
  let pageUnlocked = false;

  const say = text => { note.textContent = text || ''; };

  const field = (label, placeholder, type) => {
    const wrap = el('label', 'field');
    wrap.append(el('span', null, label));
    const input = el('input', 'input');
    input.type = type;
    input.placeholder = placeholder;
    input.autocomplete = type === 'password' ? 'new-password' : 'off';
    input.spellcheck = false;
    wrap.append(input);
    return { wrap, input };
  };

  const hideSecrets = () => {
    for (const restore of hiding) restore();
    hiding = [];
  };
  window.addEventListener('blur', hideSecrets);

  const row = (title, sub, action) => {
    const line = el('div', 'row');
    const label = el('div', 'label');
    label.append(el('b', null, title), el('span', null, sub));
    line.append(label);
    if (action) line.append(action);
    return line;
  };

  const renderGate = () => {
    gate.textContent = '';
    if (!state.signedIn) {
      gate.hidden = false;
      const signIn = el('button', 'btn primary', 'Sign in');
      signIn.type = 'button';
      signIn.addEventListener('click', () => invoke('account.prompt'));
      gate.append(row('Sign in to save passwords', 'The vault belongs to your Yoph account.', signIn));
      return;
    }
    if (!state.enabled) {
      gate.hidden = false;
      gate.append(row('Not available in incognito', 'Turn off incognito mode to use saved passwords.'));
      return;
    }
    if (state.unlocked && pageUnlocked) { gate.hidden = true; return; }

    gate.hidden = false;
    const form = el('form', 'pm-gate');
    const label = el('label', 'field');
    label.append(el('span', null, 'Password'));
    const input = el('input', 'input');
    input.type = 'password';
    input.autocomplete = 'current-password';
    input.placeholder = 'Yoph account password';
    label.append(input);
    const go = el('button', 'btn primary', 'Unlock');
    go.type = 'submit';
    form.append(label, go);
    gate.append(form);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      go.disabled = true;
      const result = await invoke('password.unlock', { password: input.value });
      go.disabled = false;
      if (result && result.ok) {
        pageUnlocked = true;
        input.value = '';
        say('');
        await load();
      } else {
        say((result && result.message) || 'That password did not unlock your saved passwords.');
        input.focus();
        input.select();
      }
    });
    setTimeout(() => input.focus(), 30);
  };

  const renderAdd = () => {
    addCard.textContent = '';
    const form = el('form', 'pm-add');
    const site = field('Website', 'example.com', 'text');
    const user = field('Username or email', '', 'text');
    const secret = field('Password', '', 'password');
    const save = el('button', 'btn primary', 'Save password');
    save.type = 'submit';
    form.append(site.wrap, user.wrap, secret.wrap, save);
    addCard.append(form);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      const result = await invoke('password.save', {
        origin: site.input.value, username: user.input.value, password: secret.input.value,
      });
      save.disabled = false;
      if (result && result.ok) {
        site.input.value = '';
        user.input.value = '';
        secret.input.value = '';
        say('Password saved.');
        await load();
      } else {
        say((result && result.message) || 'That password could not be saved.');
      }
    });
  };

  const renderList = () => {
    list.textContent = '';
    if (entries.length === 0) {
      list.append(el('li', 'empty', 'No saved passwords yet. Add one above, or sign in to a site and Yophuim will offer to save it.'));
      return;
    }
    for (const entry of entries) {
      const item = el('li', 'pm-row');
      const what = el('div', 'what');
      what.append(
        el('b', null, host(entry.origin)),
        el('span', 'url', entry.username || 'No username'),
        el('span', 'url', when(entry.updatedAt)),
      );
      const actions = el('div', 'pm-actions');
      const secret = el('span', 'pm-secret', '••••••••');
      const show = el('button', 'btn pm-small', 'Show');
      show.type = 'button';
      let shown = false;
      let timer = null;
      const hide = () => {
        shown = false;
        secret.textContent = '••••••••';
        show.textContent = 'Show';
        if (timer) { clearTimeout(timer); timer = null; }
      };
      hiding.push(hide);
      show.addEventListener('click', async () => {
        if (shown) { hide(); return; }
        const result = await invoke('password.reveal', { id: entry.id });
        if (!result || !result.ok) {
          say((result && result.message) || 'That password could not be read.');
          return;
        }
        secret.textContent = result.password;
        shown = true;
        show.textContent = 'Hide';
        timer = setTimeout(hide, 15000);
      });
      const copy = el('button', 'btn pm-small', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        const result = await invoke('password.reveal', { id: entry.id });
        if (!result || !result.ok) {
          say((result && result.message) || 'That password could not be read.');
          return;
        }
        try {
          await navigator.clipboard.writeText(result.password);
          say('Password copied.');
        } catch {
          say('The clipboard is not available.');
        }
      });
      const drop = el('button', 'drop');
      drop.type = 'button';
      drop.innerHTML = iconSvg('delete', 14);
      drop.title = 'Remove saved password';
      let armed = false;
      drop.addEventListener('click', async () => {
        if (!armed) {
          armed = true;
          drop.classList.add('armed');
          say(`Press the bin again to remove ${host(entry.origin)}.`);
          setTimeout(() => { armed = false; drop.classList.remove('armed'); }, 4000);
          return;
        }
        const result = await invoke('password.remove', { id: entry.id });
        if (result && result.ok) {
          say('Saved password removed.');
          await load();
        } else {
          say((result && result.message) || 'That password could not be removed.');
        }
      });
      actions.append(secret, show, copy, drop);
      item.append(what, actions);
      list.append(item);
    }
  };

  const render = () => {
    hideSecrets();
    renderGate();
    const open = state.signedIn && state.enabled && state.unlocked && pageUnlocked;
    addCard.hidden = !open;
    listCard.hidden = !open;
    lock.hidden = !open;
    reset.hidden = !open;
    if (open) {
      renderAdd();
      renderList();
    }
  };

  let restored = false;
  const load = async () => {
    /* A boot may still be learning whether a vault exists. Restoring once
       here also opens it when this machine kept the sealed key. */
    if (!restored) {
      restored = true;
      await invoke('password.restore');
    }
    const status = await invoke('password.state');
    if (status && status.ok) state = status;
    if (!state.signedIn || !state.enabled || !state.unlocked) pageUnlocked = false;
    if (state.signedIn && state.enabled && state.unlocked && pageUnlocked) {
      const result = await invoke('password.list');
      entries = result && result.ok ? result.entries : [];
      if (result && !result.ok) say(result.message || 'Saved passwords could not be read.');
    } else {
      entries = [];
    }
    render();
  };

  lock.addEventListener('click', async () => {
    pageUnlocked = false;
    await invoke('password.lock');
    say('');
    await load();
  });

  reset.addEventListener('click', async () => {
    const values = await window.yophModal({
      title: 'Reset saved passwords?',
      message: 'This removes every saved password for this account and starts a new vault. The old entries cannot be recovered.',
      fields: [{ name: 'password', label: 'Yoph account password', type: 'password', autocomplete: 'current-password' }],
      confirm: 'Delete and start over',
      danger: true,
    });
    if (!values) return;
    const result = await invoke('password.reset', { password: values.password });
    if (result && result.ok) {
      pageUnlocked = true;
      say('The old vault is gone and a new one is ready.');
      await load();
    } else {
      say((result && result.message) || 'The vault could not be reset.');
    }
  });

  let lastStatus = '';
  window.yoph.onState(next => {
    const key = JSON.stringify(next && next.passwords);
    if (key === lastStatus) return;
    lastStatus = key;
    load();
  });

  load();
}

/* -------------------------------------------------------------- permissions */
/* Every site keeps three answers per permission: block, ask or allow. The
   card under the lock asks when the answer is ask; this page is where the
   answer can be changed without waiting for a prompt. */
function permissionsPage(root) {
  const rows = [
    { key: 'camera', label: 'Camera' },
    { key: 'microphone', label: 'Microphone' },
    { key: 'geolocation', label: 'Location' },
    { key: 'notifications', label: 'Notifications' },
    { key: 'clipboard', label: 'Clipboard' },
    { key: 'fullscreen', label: 'Full screen' },
  ];
  const choices = [
    { value: 'block', label: 'Block' },
    { value: 'ask', label: 'Ask' },
    { value: 'allow', label: 'Allow' },
  ];
  const params = new URLSearchParams(location.search);
  const focusSite = params.get('site') || '';

  root.innerHTML = `
    <div class="wrap wide">
      <h1>Permissions</h1>
      <p class="lede">Choose what each website may use. Block stops it, Ask shows a card under the lock, and Allow lets it through.</p>
      <div class="searchline">
        <input class="input" id="perm-search" type="search" placeholder="Search websites" autocomplete="off" spellcheck="false">
      </div>
      <label class="perm-pick"><span>Jump to</span><select id="perm-picker" aria-label="Jump to a website"></select></label>
      <div id="perm-list"></div>
      <p class="note" id="perm-note"></p>
    </div>`;

  const search = root.querySelector('#perm-search');
  const picker = root.querySelector('#perm-picker');
  const list = root.querySelector('#perm-list');
  const note = root.querySelector('#perm-note');
  let sites = [];

  const match = site => {
    const needle = search.value.trim().toLowerCase();
    return !needle
      || site.label.toLowerCase().includes(needle)
      || site.origin.toLowerCase().includes(needle);
  };

  const paintPicker = () => {
    const matches = sites.filter(match);
    picker.textContent = '';
    const first = el('option', null, matches.length ? 'Choose a website' : 'No websites match');
    first.value = '';
    picker.append(first);
    for (const site of matches) {
      const option = el('option', null, site.label);
      option.value = site.origin;
      picker.append(option);
    }
  };

  const focusCard = site => {
    const card = [...list.querySelectorAll('.perm-site')].find(node => node.dataset.origin === site);
    if (!card) return;
    card.scrollIntoView({ block: 'center' });
    card.classList.add('focus');
    setTimeout(() => card.classList.remove('focus'), 1400);
  };

  const paint = () => {
    const matches = sites.filter(match);
    list.textContent = '';
    if (matches.length === 0) {
      list.append(el('p', 'empty', search.value.trim() ? 'No websites match that search.' : 'No websites yet.'));
      return;
    }
    for (const site of matches) {
      const card = el('section', 'card perm-site');
      card.dataset.origin = site.origin;
      const head = el('div', 'perm-head');
      const what = el('div', 'what');
      what.append(el('b', null, site.label), el('span', 'url', site.origin));
      head.append(favicon(site.origin), what);
      card.append(head);

      const grid = el('div', 'perm-grid');
      for (const row of rows) {
        const line = el('div', 'perm-row');
        line.append(el('span', 'perm-label', row.label));
        const group = el('div', 'segmented');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', row.label + ' for ' + site.label);
        for (const choice of choices) {
          const button = el('button', null, choice.label);
          button.type = 'button';
          button.dataset.value = choice.value;
          button.setAttribute('role', 'radio');
          button.setAttribute('aria-checked', String(site.permissions[row.key] === choice.value));
          button.addEventListener('click', async () => {
            const result = await invoke('permission.set', {
              origin: site.origin, key: row.key, value: choice.value,
            });
            if (!result || !result.ok) {
              note.textContent = (result && result.message) || 'That permission could not be saved.';
              return;
            }
            site.permissions[row.key] = choice.value;
            for (const other of group.querySelectorAll('button[data-value]')) {
              other.setAttribute('aria-checked', String(other.dataset.value === choice.value));
            }
            note.textContent = `${row.label} for ${site.label}: ${choice.label.toLowerCase()}.`;
          });
          group.append(button);
        }
        line.append(group);
        grid.append(line);
      }
      card.append(grid);
      list.append(card);
    }
  };

  const load = async () => {
    const result = await invoke('permission.list');
    sites = result && result.ok && Array.isArray(result.sites) ? result.sites : [];
    if (result && !result.ok) note.textContent = result.message || 'Permissions could not be read.';
    if (focusSite && !sites.some(site => site.origin === focusSite)) {
      const one = await invoke('permission.site', { origin: focusSite });
      if (one && one.ok) {
        sites.push({ origin: one.origin, label: one.label, permissions: one.permissions });
        sites.sort((a, b) => a.label.localeCompare(b.label) || a.origin.localeCompare(b.origin));
      }
    }
    paintPicker();
    paint();
    if (focusSite) setTimeout(() => focusCard(focusSite), 40);
  };

  search.addEventListener('input', () => { paintPicker(); paint(); });
  picker.addEventListener('change', () => {
    if (!picker.value) return;
    if (![...list.querySelectorAll('.perm-site')].some(node => node.dataset.origin === picker.value)) {
      search.value = '';
      paintPicker();
      paint();
    }
    focusCard(picker.value);
  });

  let lastRevision = null;
  window.yoph.onState(next => {
    const revision = next && next.permissions && next.permissions.revision;
    if (revision == null || revision === lastRevision) return;
    lastRevision = revision;
    load();
  });

  load();
}

/* Every page follows the person's own theme, not only the desktop's, and the
   same Reduce motion answer the rest of the browser uses. */
if (window.yophTheme) {
  invoke('page.data').then(data => {
    if (!data) return;
    if (data.settings) window.yophTheme.apply(data.settings.theme);
    document.documentElement.dataset.motion = data.motion === 'reduced' ? 'reduced' : 'full';
  });
}

const page = document.body.dataset.page;
const root = document.getElementById('main');
if (page === 'newtab') newtab(root);
if (page === 'settings') settings(root);
if (page === 'history') history(root);
if (page === 'bookmarks') bookmarks(root);
if (page === 'cookies') cookies(root);
if (page === 'passwords') passwords(root);
if (page === 'permissions') permissionsPage(root);
