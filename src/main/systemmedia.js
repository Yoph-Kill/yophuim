/* System-wide now-playing. Windows uses the WinRT media session manager,
   Linux uses playerctl, and macOS uses the Music/Spotify AppleScript bridge.
   Each call is a short-lived OS process, so results are cached briefly. */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const TIMEOUT = 3500;
const CACHE_MS = 1500;

const psArgs = script => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];

const text = (value, max = 200) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

export function parsePlayerctl(output) {
  const line = String(output || '').split('\n').find(Boolean);
  if (!line) return null;
  const [status, title, artist, album, art] = line.split('\t');
  if (!title && !artist) return null;
  return {
    title: text(title) || 'Playing',
    artist: text(artist),
    album: text(album),
    art: /^(https?:|data:image\/|file:)/i.test(String(art || '')) ? String(art).trim() : '',
    paused: text(status).toLowerCase() !== 'playing',
    source: 'system',
  };
}

export function parseAppleScript(output) {
  const line = String(output || '').trim();
  if (!line) return null;
  const [app, status, title, artist, album, art] = line.split('\t');
  if (!title && !artist) return null;
  return {
    title: text(title) || text(app) || 'Playing',
    artist: text(artist),
    album: text(album),
    art: /^(https?:|data:image\/|file:)/i.test(String(art || '')) ? String(art).trim() : '',
    paused: text(status).toLowerCase() !== 'playing',
    source: 'system',
    app: text(app),
  };
}

export const WINDOWS_MEDIA_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.RandomAccessStreamReference,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  $task.Result
}
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$session = $manager.GetCurrentSession()
if ($null -eq $session) { exit 0 }
$props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
$play = $session.GetPlaybackInfo()
$art = ''
try {
  if ($null -ne $props.Thumbnail) {
    $stream = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $size = [uint32]$stream.Size
    if ($size -gt 0 -and $size -lt 1500000) {
      $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
      $memory = New-Object System.IO.MemoryStream
      $netStream.CopyTo($memory)
      $bytes = $memory.ToArray()
      $art = 'data:image/png;base64,' + [Convert]::ToBase64String($bytes)
      $memory.Dispose()
      $netStream.Dispose()
    }
    $stream.Dispose()
  }
} catch { $art = '' }
[pscustomobject]@{
  title = $props.Title
  artist = $props.Artist
  album = $props.AlbumTitle
  art = $art
  paused = ($play.PlaybackStatus -ne 'Playing')
  app = $session.SourceAppUserModelId
} | ConvertTo-Json -Compress
`;

const POWERSHELL_CONTROL = action => `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  $task.Result
}
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$session = $manager.GetCurrentSession()
if ($null -eq $session) { exit 1 }
if ('${action}' -eq 'next') { Await ($session.TrySkipNextAsync()) ([bool]) | Out-Null }
elseif ('${action}' -eq 'prev') { Await ($session.TrySkipPreviousAsync()) ([bool]) | Out-Null }
elseif ($session.GetPlaybackInfo().PlaybackStatus -eq 'Playing') { Await ($session.TryPauseAsync()) ([bool]) | Out-Null }
else { Await ($session.TryPlayAsync()) ([bool]) | Out-Null }
`;

const APPLESCRIPT_INFO = `
set tabChar to character id 9
tell application "System Events" to set runningApps to name of every process
set out to ""
if runningApps contains "Spotify" then
  tell application "Spotify"
    if player state is playing or player state is paused then
      set artUrl to ""
      try
        set artUrl to artwork url of current track
      end try
      if artUrl is missing value then set artUrl to ""
      set out to "Spotify" & tabChar & (player state as text) & tabChar & name of current track & tabChar & artist of current track & tabChar & album of current track & tabChar & artUrl
    end if
  end tell
end if
if out is "" and runningApps contains "Music" then
  tell application "Music"
    if player state is playing or player state is paused then
      set out to "Music" & tabChar & (player state as text) & tabChar & name of current track & tabChar & artist of current track & tabChar & album of current track & tabChar & ""
    end if
  end tell
end if
return out
`;

const APPLESCRIPT_CONTROL = action => `
tell application "System Events" to set runningApps to name of every process
if runningApps contains "Spotify" then
  tell application "Spotify"
    ${action === 'next' ? 'next track' : action === 'prev' ? 'previous track' : 'playpause'}
  end tell
else if runningApps contains "Music" then
  tell application "Music"
    ${action === 'next' ? 'next track' : action === 'prev' ? 'previous track' : 'playpause'}
  end tell
else
  error "Nothing is playing"
end if
`;

export const windowsMediaArgs = script => psArgs(script);

export function createSystemMedia({ platform = process.platform, execute = execFileAsync } = {}) {
  let cache = { at: 0, value: null };
  let pending = null;

  const run = async (file, args, options = {}) => {
    const result = await execute(file, args, { timeout: TIMEOUT, windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...options });
    return String(result.stdout || '');
  };

  async function read() {
    if (platform === 'win32') {
      const out = await run('powershell.exe', psArgs(WINDOWS_MEDIA_SCRIPT));
      const data = JSON.parse(out.replace(/^\uFEFF/, '').trim() || 'null');
      if (!data || (!data.title && !data.artist)) return null;
      return {
        title: text(data.title) || text(String(data.app || '').replace(/\.exe$/i, '')) || 'Playing',
        artist: text(data.artist),
        album: text(data.album),
        art: /^data:image\//i.test(String(data.art || '')) ? String(data.art) : '',
        paused: Boolean(data.paused),
        source: 'system',
        app: text(String(data.app || '').replace(/\.exe$/i, '')),
      };
    }
    if (platform === 'linux') {
      const out = await run('playerctl', ['metadata', '--format',
        '{{status}}\t{{title}}\t{{artist}}\t{{album}}\t{{mpris:artUrl}}']);
      return parsePlayerctl(out);
    }
    if (platform === 'darwin') {
      const out = await run('osascript', ['-e', APPLESCRIPT_INFO]);
      return parseAppleScript(out);
    }
    return null;
  }

  async function info() {
    if (cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
    if (pending) return pending;
    pending = (async () => {
      let value = null;
      try { value = await read(); } catch { value = null; }
      cache = { at: Date.now(), value };
      return value;
    })().finally(() => { pending = null; });
    return pending;
  }

  async function control(action) {
    const command = action === 'next' || action === 'prev' ? action : 'toggle';
    cache = { at: 0, value: null };
    try {
      if (platform === 'win32') {
        await run('powershell.exe', psArgs(POWERSHELL_CONTROL(command)));
        return { ok: true };
      }
      if (platform === 'linux') {
        const command = action === 'next' ? 'next' : action === 'prev' ? 'previous' : 'play-pause';
        await run('playerctl', [command]);
        return { ok: true };
      }
      if (platform === 'darwin') {
        await run('osascript', ['-e', APPLESCRIPT_CONTROL(command)]);
        return { ok: true };
      }
    } catch { /* fall through to the tab controls */ }
    return { ok: false };
  }

  return { info, control, clear: () => { cache = { at: 0, value: null }; } };
}
