import {FINGER_NAMES, RAINBOW_FINGERS, fingerRed} from './fingers.js?v=forearm-tilt';
import {ArmVision} from './vision.js?v=forearm-tilt';
import {cameraTiltDegrees, cameraTiltRange} from './arm-mapping.js?v=forearm-tilt';
import {requestBluetoothPort} from './bluetooth.js';
import {Lamp3D} from './lamp3d.js?v=tilt135';
import {loadTracks, saveTrack, deleteTrack} from './library.js';
import {clamp, clock, bandLevels, BeatRed, BeatDetector, estimateBeatGrid, limitServoFrame, controlFrame, devLedFrame, SongRainbow, MusicMotion, ThreeLedMusic} from './core.js?v=note-colors';
import {planSong, sweepAt, redAt, playbackClocks} from './performance.js?v=rainbow-wheel';
import {PitchTracker} from './pitch.js?v=note-colors';
import {LampSerial, runRedTest} from './serial.js?v=rainbow-wheel';
const $ = id => document.getElementById(id);
const serial = new LampSerial({requestPort:()=> $('transport').value==='ble'?requestBluetoothPort():navigator.serial?.requestPort()||Promise.reject(new Error('Use Chrome or Edge for USB.')),addEventListener(){}});
let cameraAutoCalibrate=false;
let cameraFollowing = false, cameraTilt = cameraTiltRange().center;
let cameraCenterUntil = 0, cameraStartRequest = null;
let motionArming = null, controlFrameAt = -Infinity, lastFrameError = '';
let wirePending = false, wirePositions = null, outputEpoch = 0;
let wirePositionAt = null, writeLatencyMs = null;
let lastFinger = null, fingerSince = 0;
let webSourceReady = false;
const vision=new ArmVision({video:$('cameraVideo'),canvas:$('cameraOverlay'),status:text=>$('cameraStatus').textContent=text,onLoss:()=>haltCamera('Tracking lost. Recenter.')});
const model=new Lamp3D($('lampModel'));
$('resetView').onclick=()=>model.reset();
const audio = new Audio(); audio.preload = 'metadata';
let context, analyser, volumeNode, speakerDelay, frequencies, pitchSamples;
let nextPitchAt = 0, dominantNote = null;
let speakerLeadMs = 0;
let current = 0, mode = 'music', motors = false, stopped = true, connecting = false;
let lightingMode = 'red';
let busyLoading = false, loadVersion = 0, noticeTimer, lastFrame = 0;
let wave = new Float32Array(220), levels = [0, 0, 0];
const detector = new BeatDetector();
const beatRed = new BeatRed();
const threeLeds = new ThreeLedMusic();
const songRainbow = new SongRainbow();
const pitchTracker = new PitchTracker();
const musicMotion = new MusicMotion();
const PAN_TRAVEL_US = 500;
let boardRanges=null, motionLimit=PAN_TRAVEL_US, smoothBoard=false;
let fullSweepBoard = false, trackSyncBoard = false, devLedBoard = false;
let appliedMotionRange = 0;
let telemetry = null, telemetryTime = 0, hardwareProfile='';
let redTest = null;
let devCanCenter = false, devCentering = null;
const config = () => ({brightness:devLedBoard ? 100 : fullSweepBoard ? 45 : smoothBoard ? 28 : 8,sensitivity:50,hold:280,slew:1000,gap:240,amount:motionLimit});
const tracks = [{name: 'Studio pulse', detail: 'An original 24-second loop / 100 BPM', duration: 24, builtin: true, url: null, wave: null, beatGrid: {bpm: 100, offset: 0}}];
const value = id => Number($(id).value);
function notify(message) { $('notice').textContent = message; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').hidden = true, 6500); }
function transmit(line, frame = false) { if (serial.connected) serial.send(line, frame).catch(error => notify(`Connection issue: ${error.message}`)); }
function sendControl(now, rgb, target, limits, tracked = false) {
  if (wirePending || now - controlFrameAt < 36) return;
  controlFrameAt = now;
  const epoch = outputEpoch;
  const previous = wirePositions ?? (telemetry?.servos.every(pulse => pulse > 0) ? telemetry.servos : [1500,1500]);
  const elapsed = wirePositionAt === null ? 40 : now - wirePositionAt;
  const positions = motors && !smoothBoard ? limitServoFrame(previous, target, elapsed) : target;
  const compact = smoothBoard && $('transport').value === 'ble';
  wirePending = true;
  const frame = devLedBoard && lightingMode === 'three'
    ? devLedFrame(rgb, positions, limits, tracked) : controlFrame(rgb, positions, limits, compact, tracked);
  serial.send(frame, true).then(sent => {
    if (sent && epoch === outputEpoch) {
      wirePositions = positions;
      wirePositionAt = now;
      const elapsed = clamp(performance.now() - now, 4, 140);
      writeLatencyMs = writeLatencyMs === null ? elapsed : writeLatencyMs + (elapsed - writeLatencyMs) * 0.15;
    }
  }).catch(error => notify(`Connection issue: ${error.message}`)).finally(() => { wirePending = false; });
}
function outputTiming(mediaMs, tracked) {
  if (!serial.connected) return {heard: mediaMs, light: mediaMs, motion: mediaMs};
  const bluetooth = $('transport').value === 'ble';
  const initial = bluetooth ? (smoothBoard ? 30 : 55) : 10;
  return playbackClocks(mediaMs, speakerLeadMs, writeLatencyMs ?? initial, smoothBoard, fullSweepBoard, tracked);
}
function setMotion(on, send = true) {
  motors = Boolean(on && serial.connected); $('motionToggle').setAttribute('aria-checked', String(motors));
  $('motionHelp').textContent = motors ? 'On · external 5 V' : serial.connected ? 'Off' : 'Connect to enable';
  if (send) transmit(`MOTION,${Number(motors)},${config().amount}`);
}
function connectionUI() {
  const connected = serial.connected;
  $('connectionBadge').innerHTML = `${connected ? 'Connected' : 'Preview'}`;
  $('connectionBadge').classList.toggle('connected', connected);
  $('connect').textContent = connected ? 'Disconnect' : 'Connect';
  $('transport').disabled=connected||connecting;
  $('motionToggle').disabled = !connected||mode==='camera';
  $('testRed').disabled = !connected || Boolean(redTest) || devCentering;
  $('centerDev').hidden = !connected || !devCanCenter;
  $('centerDev').disabled = devCentering || Boolean(redTest);
  $('threeLedMode').disabled = connected && !devLedBoard;
  if ($('threeLedMode').disabled && lightingMode === 'three') selectLighting('red');
  $('outputMode').textContent = connected ? 'BOARD OUTPUT' : 'LOCAL PREVIEW';
  $('controlNote').textContent = connected ? `${$('transport').value==='ble'?'Bluetooth':'USB'} connected. Showing commanded outputs.` : 'Preview works without a lamp. Connect by USB or Bluetooth for physical output.';
  $('footerStatus').textContent = connected ? `${devLedBoard ? 'ESP32-WROOM-32' : 'ESP32-S3'} / ${$('transport').value==='ble'?'Bluetooth LE':'USB'} / ${hardwareProfile||'profile unreported'}` : 'Disconnected';
  if (!connected) setMotion(false, false);
  syncSpeakerDelay();
}
serial.addEventListener('status', event => { connectionUI(); if (!serial.connected) { stopAll(false); notify(event.detail); } });
serial.addEventListener('error', event => notify(event.detail));
serial.addEventListener('line', event => {
  if(event.detail==='CAP,SMOOTH_RED') smoothBoard=true;
  if(event.detail==='CAP,FULL_SWEEP') fullSweepBoard=true;
  if(event.detail==='CAP,TRACK_SYNC') trackSyncBoard=true;
  if(event.detail==='CAP,DEV_CENTER') devCanCenter=true;
  if(event.detail==='CENTER DONE') {
    devCentering = null;
    connectionUI();
    notify('Center test complete. Switch off servo power before refitting the horns.');
  }
  if(event.detail==='CAP,DEV_3LED') {
    devLedBoard = true;
    selectLighting('three');
  }
  if(event.detail.startsWith('PROFILE,')){
    hardwareProfile=event.detail.split(',')[1];$('footerStatus').textContent=`${devLedBoard ? 'ESP32-WROOM-32' : 'ESP32-S3'} / ${hardwareProfile}`;
  }
  if(event.detail.startsWith('RANGES,')){
    const r=event.detail.split(',').slice(1).map(Number);
    if(r.length===4&&r.every(Number.isFinite)&&r[0]>=600&&r[1]<=2400&&r[2]>=600&&r[3]<=2400&&r[0]<1500&&r[1]>1500&&r[2]<1500&&r[3]>1500){
      boardRanges={min:[r[0],r[2]],max:[r[1],r[3]]};model.limits=boardRanges;
      motionLimit=Math.min(PAN_TRAVEL_US,1500-r[2],r[3]-1500);
      $('motionAmount').max=motionLimit;$('motionAmount').value=motionLimit;$('motionAmount').oninput();$('rangeNote').textContent='';
      if (!cameraFollowing || cameraCenterUntil) cameraTilt = cameraTiltRange(boardRanges).center;
      void syncWebOutput();
    }
  }
  if(event.detail.startsWith('STATE,')) {
    const v=event.detail.split(',').slice(1).map(Number);
    if(v.length===8&&v.every(Number.isFinite)) { telemetry={rgb:v.slice(0,3),servos:v.slice(3,5),strength:v[5],enabled:!!v[6],active:!!v[7]};telemetryTime=performance.now(); }
  }
  if (event.detail.startsWith('ERROR')) { stopAll(); notify(event.detail); }
  if (event.detail.startsWith('SERIAL TIMEOUT')) { stopAll(); notify('Lamp timed out. Outputs are off; press play to resume.'); }
});
$('connect').onclick = async () => {
  if (connecting) return;
  if (serial.connected) { stopAll(); await serial.disconnect(); hardwareProfile=''; return; }
  writeLatencyMs = null;
  fullSweepBoard = trackSyncBoard = devLedBoard = devCanCenter = false;
  boardRanges=null;motionLimit=PAN_TRAVEL_US;smoothBoard=false;model.limits=undefined;$('motionAmount').max=PAN_TRAVEL_US;$('motionAmount').value=PAN_TRAVEL_US;$('motionAmount').oninput();$('rangeNote').textContent='';hardwareProfile='';connecting = true; $('transport').disabled=true; $('connect').disabled = true; $('connect').textContent = 'Connecting…';
  try {
    await serial.connect();
    notify(mode === 'camera' ? 'Connected. Play music or start camera.' : 'Connected. Play to sync.');
  }
  catch (error) { notify(error.name==='NotFoundError'?'Choose Lamp Studio ESP32 in the Bluetooth device list.':error.message); }
  finally {
    connecting = false; $('connect').disabled = false; connectionUI();
    void syncWebOutput();
  }
};
function syncSpeakerDelay(flush = false) {
  if (!context || !volumeNode) return;
  if (!speakerDelay || flush) {
    if (speakerDelay) {
      volumeNode.disconnect(speakerDelay);
      speakerDelay.disconnect();
    }
    speakerDelay = context.createDelay(0.5);
    volumeNode.connect(speakerDelay);
    speakerDelay.connect(context.destination);
  }
  const hardware = serial.connected;
  const outputMs = 1000 * ((context.baseLatency || 0) + (context.outputLatency || 0));
  const lead = smoothBoard ? 165 : 235;
  const added = hardware ? clamp(lead - outputMs, 0, lead) : 0;
  speakerLeadMs = hardware ? added + outputMs : 0;
  speakerDelay.delayTime.value = added / 1000;
}
function ensureAudio() {
  if (!context) {
    context = new AudioContext(); analyser = context.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = .65;
    frequencies = new Float32Array(analyser.frequencyBinCount);
    pitchSamples = new Float32Array(analyser.fftSize);
    const source = context.createMediaElementSource(audio); volumeNode = context.createGain();
    source.connect(analyser); analyser.connect(volumeNode);
    syncSpeakerDelay();
    volumeNode.gain.value = value('volume') / 100;
  }
  return context;
}
// Original generated audio: a soft bass pulse and two alternating upper tones.
function demoWav() {
  const sr = 22050, samples = sr * 24, data = new ArrayBuffer(44 + samples * 2), view = new DataView(data);
  const text = (offset, s) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, data.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const t = i / sr, phase = t % .6, step = Math.floor(t / .6);
    const envelope = Math.exp(-phase * 13) * Math.min(phase / .008, 1);
    const bass = Math.sin(2 * Math.PI * (65 * phase + 1.2 * (1 - Math.exp(-phase * 25))));
    const note = Math.sin(2 * Math.PI * [220, 261.63, 329.63, 293.66][step % 4] * t) * Math.exp(-phase * 7);
    const highPhase = t % .3;
    const high = Math.sin(2 * Math.PI * 3300 * t) * Math.exp(-highPhase * 90) * Math.min(highPhase / .002, 1);
    const fade = Math.min(1, t * 10, (24 - t) * 10);
    view.setInt16(44 + i * 2, clamp((bass * envelope * .55 + note * .13 + high * .04) * fade, -1, 1) * 32767, true);
  }
  return new Blob([data], {type: 'audio/wav'});
}
async function decodeTrack(track) {
  if (track.wave) return;
  const source = track.file || track.blob;
  const bytes = source ? await source.arrayBuffer() : await fetch(track.url).then(response => {
    if (!response.ok) throw new Error('Track unavailable');
    return response.arrayBuffer();
  });
  const buffer = await ensureAudio().decodeAudioData(bytes);
  track.duration = buffer.duration;
  const samples = buffer.getChannelData(0), peaks = new Float32Array(220), stride = Math.max(1, Math.floor(samples.length / peaks.length));
  const channels = buffer.numberOfChannels > 1 ? [samples, buffer.getChannelData(1)] : [samples];
  track.beatGrid ??= estimateBeatGrid(samples, buffer.sampleRate);
  if (!track.beatGrid && channels.length > 1) track.beatGrid = estimateBeatGrid(channels[1], buffer.sampleRate);
  track.performance = planSong(channels, buffer.sampleRate, track.beatGrid);
  for (let i = 0; i < peaks.length; i++) {
    let sum = 0, count = 0;
    for (let j = i * stride; j < Math.min((i + 1) * stride, samples.length); j += 8) { sum += samples[j] ** 2; count++; }
    peaks[i] = Math.sqrt(sum / Math.max(1, count));
  }
  const max = Math.max(.001, ...peaks); track.wave = peaks.map(v => v / max);
}
async function selectTrack(index, autoplay = false) {
  const version = ++loadVersion; busyLoading = true;
  audio.pause();
  void syncWebOutput();
  resetMusic();
  current = clamp(index, 0, tracks.length - 1); const track = tracks[current];
  if (track.builtin && !track.url) { track.blob = demoWav(); track.url = URL.createObjectURL(track.blob); }
  audio.src = track.url; audio.load();
  $('trackTitle').textContent = track.name; $('trackSubtitle').textContent = track.detail;
  $('trackType').textContent = track.builtin ? 'BUILT-IN SOUND CHECK' : 'YOUR LOCAL AUDIO';
  $('duration').textContent = clock(track.duration); $('seek').value = 0; $('elapsed').textContent = '0:00';
  wave = new Float32Array(220); renderQueue(); updatePlayback();
  try { await decodeTrack(track); if (version !== loadVersion) return; wave = track.wave; $('duration').textContent = clock(track.duration); renderQueue(); }
  catch { if (version === loadVersion) notify('Waveform unavailable for this file. Playback may still work if your browser supports it.'); }
  finally { if (version === loadVersion) busyLoading = false; }
  if (version === loadVersion && autoplay) await playAudio();
}
async function playAudio() {
  if (redTest || devCentering) { notify('Press Stop all before playing music.'); return; }
  try {
    if (busyLoading) { notify('Preparing your track. Try play in a moment.'); return; }
    if (!audio.src) await selectTrack(current);
    await ensureAudio().resume();
    syncSpeakerDelay();
    stopped = false; await audio.play();
    void syncWebOutput();
    updatePlayback();
  } catch (error) { stopped = true; notify(`Could not play this track: ${error.message}`); }
}
function stopAll(send = true) {
  if (devCentering) {
    devCentering.abort();
    devCentering = null;
    connectionUI();
  }
  redTest?.abort();
  cameraAutoCalibrate = false;
  cameraFollowing = false;
  cameraTilt = cameraTiltRange(boardRanges).center;
  cameraCenterUntil = 0;
  cameraStartRequest = null;
  $('followArm').textContent = 'Follow tilt';
  $('followStatus').textContent = 'Motors off';
  stopped = true;
  audio.pause();
  resetMusic();
  stopWebMotion(send);
  updatePlayback();
}
function resetMusic() {
  detector.reset();
  beatRed.reset();
  threeLeds.reset();
  songRainbow.reset();
  pitchTracker.reset();
  nextPitchAt = 0;
  dominantNote = null;
  $('pitchNote').textContent = '—';
  musicMotion.reset();
  syncSpeakerDelay(true);
}
function pauseAudio() {
  audio.pause();
  resetMusic();
  void syncWebOutput();
  updatePlayback();
}
function updatePlayback() {
  const playing = !audio.paused;
  $('play').textContent = playing ? 'Ⅱ' : '▶'; $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('sessionState').textContent = playing ? (serial.connected ? 'Sound → light → motion' : 'Playing / audio preview') : 'Paused';
  $('waveHint').hidden = playing || audio.currentTime > 0;
}
function renderQueue() {
  $('queue').replaceChildren(); $('queueCount').textContent = `${String(tracks.length).padStart(2, '0')} ${tracks.length === 1 ? 'TRACK' : 'TRACKS'}`;
  tracks.forEach((track, i) => {
    const row = document.createElement('div'); row.className = `queue-row${i === current ? ' selected' : ''}`;
    const select = document.createElement('button'); select.className = 'queue-select'; select.setAttribute('aria-label', `Select ${track.name}`);
    const number = document.createElement('span'); number.className = 'queue-number'; number.textContent = String(i + 1).padStart(2, '0');
    const name = document.createElement('span'); name.className = 'queue-name'; name.textContent = track.name;
    const duration = document.createElement('span'); duration.className = 'queue-duration'; duration.textContent = track.duration ? clock(track.duration) : 'LOCAL FILE';
    select.append(number, name, duration); select.onclick = () => selectTrack(i, !audio.paused); row.append(select);
    if (!track.builtin) { const remove = document.createElement('button'); remove.className = 'icon-button'; remove.textContent = '×'; remove.setAttribute('aria-label', `Remove ${track.name}`); remove.onclick = async () => {
      try { await deleteTrack(track.id); } catch { notify('Could not remove the saved file. Please try again.'); return; }
      const index = tracks.indexOf(track); if(index < 0) return;
      const wasCurrent = index === current; if (wasCurrent) stopAll(); URL.revokeObjectURL(track.url); tracks.splice(index, 1);
      if (index < current) current--; if (wasCurrent) selectTrack(Math.min(current, tracks.length - 1)); else renderQueue();
    }; row.append(remove); }
    $('queue').append(row);
  });
}
function storedTrack(record) {
  return {id:record.id, name:record.name, detail:`${record.file.name.split('.').pop().toUpperCase()} / ${(record.file.size/1048576).toFixed(1)} MB / saved`, file:record.file, url:URL.createObjectURL(record.file), duration:0};
}
let libraryReady;
async function restoreLibrary() {
  try {
    const records=await loadTracks();
    if(!localStorage.getItem('lamp-clarity-imported')) {
      if(!records.some(record=>record.file.name.toLowerCase()==='clarity.wav')) {
        const response=await fetch('./audio/clarity.wav');
        if(!response.ok)throw new Error('Bundled Clarity unavailable');
        const file=new File([await response.blob()],'clarity.wav',{type:'audio/wav',lastModified:0});
        const record={id:'bundled-clarity',name:'Clarity',file,created:Date.now()};
        await saveTrack(record);records.push(record);
      }
      localStorage.setItem('lamp-clarity-imported','1');
    }
    records.sort((a,b)=>a.created-b.created).forEach(record=>tracks.push(storedTrack(record)));
    renderQueue(); $('libraryStatus').textContent='Saved locally';
    const clarity=tracks.findIndex(track=>track.file?.name.toLowerCase()==='clarity.wav');
    if(clarity>=0&&!audio.currentTime&&audio.paused)selectTrack(clarity);
  } catch { $('libraryStatus').textContent='Browser storage unavailable. Audio cannot be saved here.'; }
}
async function addFiles(files) {
  const incoming=Array.from(files); await libraryReady;
  let firstAdded=null;
  for (const file of incoming) {
    if (!(file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|flac|aac|opus)$/i.test(file.name))) { notify(`Skipped ${file.name}: choose an audio file.`); continue; }
    if (file.size > 150 * 1024 * 1024) { notify(`Skipped ${file.name}: please use a file under 150 MB.`); continue; }
    const id=`${file.name}:${file.size}:${file.lastModified}`;
    if(tracks.some(track=>track.id===id)){notify(`${file.name} is already in your library.`);continue;}
    const record={id,name:file.name.replace(/\.[^.]+$/, ''),file,created:Date.now()};
    try { await saveTrack(record); }
    catch { notify(`Could not save ${file.name}. Browser storage may be full or unavailable.`); continue; }
    if(tracks.some(track=>track.id===id))continue;
    const track=storedTrack(record);tracks.push(track); if(!firstAdded)firstAdded=track;
  }
  renderQueue();
  if(firstAdded){selectTrack(tracks.indexOf(firstAdded),false);$('libraryStatus').textContent='Saved locally';}
}
$('addMusic').onclick = () => $('fileInput').click();
$('fileInput').onchange = event => { addFiles(event.target.files); event.target.value = ''; };
let dragDepth = 0;
document.addEventListener('dragenter', event => { event.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) document.body.classList.remove('dragging'); });
document.addEventListener('drop', event => { event.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging'); addFiles(event.dataTransfer.files); });
$('play').onclick = () => { if (audio.paused) void playAudio(); else pauseAudio(); };
$('previous').onclick = () => selectTrack((current - 1 + tracks.length) % tracks.length, !audio.paused);
$('next').onclick = () => selectTrack((current + 1) % tracks.length, !audio.paused);
$('repeat').onclick = () => { audio.loop = !audio.loop; $('repeat').setAttribute('aria-pressed', String(audio.loop)); };
audio.onended = () => {
  const version = loadVersion;
  setTimeout(() => {
    if (version !== loadVersion || !audio.ended) return;
    if (current + 1 < tracks.length) selectTrack(current + 1, true);
    else pauseAudio();
  }, (speakerDelay?.delayTime.value ?? 0) * 1000);
};
audio.onpause = updatePlayback; audio.onplay = updatePlayback;
audio.onerror = () => { stopAll(); notify('This audio file could not be played. Try a WAV or MP3 file.'); };
$('seek').oninput = () => { if (Number.isFinite(audio.duration)) { audio.currentTime = value('seek') / 1000 * audio.duration; resetMusic(); } };
$('volume').oninput = () => { if (volumeNode) volumeNode.gain.value = value('volume') / 100; };
function setMode(next) {
  if (mode === next) return;
  const leavingCamera = mode === 'camera';
  mode = next;
  if (leavingCamera) {
    void vision.stop();
    stopCameraMotion();
  } else {
    cameraTilt = cameraTiltRange(boardRanges).center;
    $('followArm').textContent = 'Follow tilt';
    if (!vision.running) $('cameraStatus').textContent = 'Camera off';
    void syncWebOutput();
  }
  const inCamera = mode === 'camera';
  $('cameraMode').setAttribute('aria-pressed', String(inCamera));
  $('musicMode').setAttribute('aria-pressed', String(!inCamera));
  $('cameraPanel').hidden = !inCamera;
  document.querySelector('.workspace-grid').classList.toggle('camera-layout', inCamera);
  $('motionToggle').disabled = !serial.connected || inCamera;
}
$('fingerColors').onchange=()=>{
  vision.fingersEnabled = $('fingerColors').checked;
  vision.fingerHold.reset();
  void syncWebOutput();
};
$('cameraMode').onclick=()=>setMode('camera');
$('musicMode').onclick = () => setMode('music');
function selectLighting(selected) {
  lightingMode = selected;
  vision.rainbowFingers = selected === 'rainbow';
  $('fingerLabel').textContent = vision.rainbowFingers ? 'Finger colors' : 'Finger flash';
  $('fingerHelp').textContent = vision.rainbowFingers
    ? '1 Blue · 2 Purple · 3 Green · 4 Orange · 5 Pink · Fist off'
    : '1 Steady · 2 Slow flash · 3 Fast flash · Fist off';
  $('redMode').setAttribute('aria-pressed', String(selected === 'red'));
  $('rainbowMode').setAttribute('aria-pressed', String(selected === 'rainbow'));
  $('threeLedMode').setAttribute('aria-pressed', String(selected === 'three'));
  $('firstLedLabel').textContent = selected === 'three' ? 'BASS · LED 1' : 'RED';
  $('secondLedLabel').textContent = selected === 'three' ? 'MIDS · LED 2' : 'GREEN';
  $('thirdLedLabel').textContent = selected === 'three' ? 'TREBLE · LED 3' : 'BLUE';
}
$('redMode').onclick = () => selectLighting('red');
$('rainbowMode').onclick = () => selectLighting('rainbow');
$('threeLedMode').onclick = () => selectLighting('three');
$('motionToggle').onclick = () => { setMotion(!motors); if (motors) notify('Motion enabled. Use external motor power and keep the linkage clear.'); };
$('motionAmount').oninput = () => {
  const amount = value('motionAmount'); $('motionAmountOut').textContent = `±${amount/10}° (${amount/5}° total)`;
};
for(const [id,unit] of [['holdTime','ms'],['slewRate','µs/s'],['beatGap','ms']]) $(id).oninput=()=>{$(id+'Out').textContent=`${value(id)} ${unit}`;};
$('testRed').onclick = testRedOutput;
$('centerDev').onclick = async () => {
  if (!serial.connected || !devCanCenter || redTest || devCentering) return;
  stopAll();
  void vision.stop();
  const test = new AbortController();
  devCentering = test;
  connectionUI();
  try {
    await serial.command('CENTER', 'CENTERING', test.signal);
    if (devCentering === test) notify('Holding both servos at center for 10 seconds.');
  } catch (error) {
    if (!test.signal.aborted) { stopAll(); notify(error.message); }
  }
};
$('stop').onclick = () => { stopAll(); vision.stop();$('cameraStatus').textContent='Camera off'; notify('All outputs stopped. Servo holding torque is released.'); };
document.addEventListener('visibilitychange', () => { if (document.hidden) {stopAll();vision.stop();$('cameraStatus').textContent='Camera stopped while the tab was hidden.';} });
window.addEventListener('pagehide', () => { stopAll(); vision.stop(); serial.disconnect(); });
document.addEventListener('keydown', event => { if (event.code === 'Space' && !['INPUT', 'BUTTON', 'TEXTAREA'].includes(event.target.tagName)) { event.preventDefault(); $('play').click(); } });
function canvasContext(id) {
  const canvas = $(id), ratio = Math.min(devicePixelRatio || 1, 2), rect = canvas.getBoundingClientRect();
  const w = Math.round(rect.width * ratio), h = Math.round(rect.height * ratio);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, w, h); return {ctx, w, h};
}
function webMotionWanted() {
  return (!audio.paused && !stopped)
    || (mode === 'camera' && (cameraFollowing || cameraCenterUntil > 0));
}
function fingerColorsWanted() {
  return mode === 'camera' && vision.running && $('fingerColors').checked;
}
function webOutputWanted() {
  return webMotionWanted() || fingerColorsWanted();
}
function requestedMotionRange() {
  if (!webMotionWanted()) return 0;
  const tilt = cameraTiltRange(boardRanges);
  return Math.max(50, config().amount, 1500 - tilt.min, tilt.max - 1500);
}
function stopWebMotion(send = true) {
  motionArming?.abort();
  motionArming = null;
  webSourceReady = false;
  appliedMotionRange = 0;
  telemetry = null;
  wirePositions = null;
  wirePositionAt = null;
  outputEpoch++;
  setMotion(false, false);
  if (send) transmit('STOP');
}
async function syncWebOutput() {
  if (!serial.connected || connecting || redTest || devCentering) return;
  if (!webOutputWanted()) {
    if (webSourceReady || motionArming || motors) stopWebMotion();
    return;
  }
  if (motionArming || (webSourceReady && appliedMotionRange === requestedMotionRange())) return;
  const arm = new AbortController();
  motionArming = arm;
  telemetry = null;
  try {
    if (!webSourceReady) {
      await serial.command('SOURCE,WEB', 'SOURCE,WEB', arm.signal);
      arm.signal.throwIfAborted();
      const c = config();
      await serial.command(`CONFIG,${c.brightness},${c.sensitivity},${c.hold},${c.slew},${c.gap}`, 'OK CONFIG', arm.signal);
      arm.signal.throwIfAborted();
      webSourceReady = true;
    }
    while (appliedMotionRange !== requestedMotionRange()) {
      const range = requestedMotionRange();
      const enable = range > 0;
      await serial.command(`MOTION,${Number(enable)},${enable ? range : 50}`, 'OK MOTION', arm.signal);
      arm.signal.throwIfAborted();
      appliedMotionRange = range;
      setMotion(enable, false);
      wirePositions = null;
      wirePositionAt = null;
      outputEpoch++;
      if (enable && cameraCenterUntil) cameraCenterUntil = Math.max(cameraCenterUntil, performance.now() + 1200);
    }
    controlFrameAt = -Infinity;
  } catch (error) {
    if (!arm.signal.aborted) {
      stopWebMotion();
      notify(error.message);
    }
  } finally {
    if (motionArming === arm) motionArming = null;
  }
}
async function testRedOutput() {
  if (!serial.connected || redTest) return;
  stopAll();
  void vision.stop();
  const test = new AbortController();
  redTest = test;
  $('testRed').disabled = true;
  $('testRed').textContent = 'Testing red…';
  notify('Look at the red LED. Motor power is off.');
  try {
    await runRedTest(serial, test.signal, smoothBoard && $('transport').value === 'ble');
    const duty = telemetry?.active ? telemetry.rgb[0] : 0;
    notify(duty > 0 ? `Board reported red PWM ${duty}/256. Check whether the LED lit.`
      : 'The board did not report red PWM during the test.');
  } catch (error) {
    if (!test.signal.aborted) notify(error.message);
  } finally {
    if (serial.connected) transmit('STOP');
    redTest = null;
    $('testRed').textContent = 'Test red';
    $('testRed').disabled = !serial.connected;
  }
}

function stopCameraMotion() {
  cameraAutoCalibrate = false;
  cameraFollowing = false;
  cameraTilt = cameraTiltRange(boardRanges).center;
  cameraCenterUntil = 0;
  cameraStartRequest = null;
  $('followArm').textContent = 'Follow tilt';
  void syncWebOutput();
}
function haltCamera(message) {
  stopCameraMotion();
  vision.mapper.reset();
  $('followStatus').textContent = message;
}
function followCamera() {
  if (mode !== 'camera' || cameraFollowing || !vision.fresh() || vision.mapper.center === null) return;
  cameraFollowing = true;
  stopped = false;
  $('followArm').textContent = 'Pause tilt';
  $('followStatus').textContent = 'Tracking tilt';
  void syncWebOutput();
}
async function playCameraSong(request) {
  if (!audio.paused) return;
  try {
    await ensureAudio().resume();
    await libraryReady;
    if (cameraStartRequest !== request || mode !== 'camera' || !audio.paused) return;
    let index = tracks.findIndex(track => track.id === 'bundled-clarity' || track.file?.name.toLowerCase() === 'clarity.wav');
    if (index < 0) {
      index = tracks.length;
      tracks.push({id: 'bundled-clarity', name: 'Clarity', detail: 'Bundled WAV', url: './audio/clarity.wav', duration: 0, builtin: true});
    }
    if (index === current && !busyLoading) await playAudio();
    else await selectTrack(index, true);
  } catch (error) {
    if (cameraStartRequest === request) notify(`Could not start Clarity: ${error.message}`);
  }
}
$('startCamera').onclick = async () => {
  haltCamera('Hold your right elbow at 90°, forearm upright.');
  const request = Symbol();
  cameraStartRequest = request;
  $('startCamera').disabled = true;
  void playCameraSong(request);
  try {
    await vision.start();
    if (cameraStartRequest !== request || !vision.running) return;
    cameraAutoCalibrate = true;
    void syncWebOutput();
  } catch (error) {
    if (error.name !== 'AbortError') notify(error.message);
  } finally {
    $('startCamera').disabled = false;
  }
};
$('stopCamera').onclick=()=>{vision.stop();haltCamera('Camera off');$('cameraStatus').textContent='Camera off';};
$('calibrateArm').onclick = () => {
  cameraTilt = cameraTiltRange(boardRanges).center;
  cameraCenterUntil = performance.now() + 1200;
  controlFrameAt = -Infinity;
  if (vision.calibrate()) {
    cameraAutoCalibrate = false;
    followCamera();
  } else {
    cameraFollowing = false;
    cameraAutoCalibrate = vision.running;
    $('followArm').textContent = 'Follow tilt';
  }
  $('followStatus').textContent = 'Centering tilt…';
  void syncWebOutput();
};
$('followArm').onclick=()=>{
 if (cameraFollowing) {
   stopCameraMotion();
   $('followStatus').textContent = 'Tracking paused';
 } else {
   void followCamera();
 }
};
$('invertArmTilt').onchange = () => haltCamera('Recenter to continue.');
function draw(now) {
  try {
  if (now - lastFrame >= 40) {
    lastFrame = now;
    const inCamera = mode === 'camera';
    const tiltRange = cameraTiltRange(boardRanges);
    const playing = !audio.paused && !stopped;
    if (inCamera) {
      const freshPose = vision.fresh(now);
      if (cameraAutoCalibrate && freshPose && vision.calibrate()) {
        cameraAutoCalibrate = false;
        followCamera();
      }
      $('followArm').disabled = !cameraFollowing && (!freshPose || vision.mapper.center === null);
      if (cameraCenterUntil && now >= cameraCenterUntil && !motionArming) {
        cameraCenterUntil = 0;
        $('followStatus').textContent = cameraFollowing ? 'Tracking tilt'
          : cameraAutoCalibrate ? 'Hold your right elbow at 90°, forearm upright.' : 'Tilt centered.';
        void syncWebOutput();
      }
      if (!cameraCenterUntil && cameraFollowing) {
        const invertTilt = $('invertArmTilt').checked;
        cameraTilt = vision.tiltTarget({tiltRange, invertTilt});
        const angle = vision.mapper.tiltAngle(freshPose ? vision.observation : null, invertTilt);
        const status = angle === null ? 'Tilt centering. Show your right arm to resume.'
          : `Forearm ${angle.toFixed(0)}° · Lamp tilt ${cameraTiltDegrees(cameraTilt).toFixed(0)}°`;
        if ($('followStatus').textContent !== status) $('followStatus').textContent = status;
      }
    }

    if (playing) {
      analyser.getFloatFrequencyData(frequencies);
      if (now >= nextPitchAt) {
        nextPitchAt = now + 100;
        analyser.getFloatTimeDomainData(pitchSamples);
        dominantNote = pitchTracker.update(now, pitchSamples, context.sampleRate, frequencies);
      }
    }
    const raw = playing ? bandLevels(frequencies, context.sampleRate, analyser.fftSize) : [0, 0, 0];
    const {beatGrid: grid, performance: plan} = tracks[current];
    const beatGap = grid ? clamp(0.68 * 60000 / grid.bpm, 180, 420) : 280;
    const beatLevel = Math.round(0.85 * raw[0] + 0.15 * raw[1]);
    const mediaMs = audio.currentTime * 1000;
    const tracked = Boolean(trackSyncBoard && playing && plan && !inCamera);
    const timing = outputTiming(mediaMs, tracked);
    const beat = playing ? detector.update(beatLevel, mediaMs, config().sensitivity, beatGap) : 0;
    const fingerEnabled = fingerColorsWanted();
    const fingerCount = fingerEnabled ? vision.fingerHold.get(now) : null;
    const rainbowGesture = lightingMode === 'rainbow' && fingerCount !== null ? RAINBOW_FINGERS[fingerCount] : null;
    const note = rainbowGesture ? '—' : dominantNote ?? '—';
    if ($('pitchNote').textContent !== note) $('pitchNote').textContent = note;
    if (fingerCount !== lastFinger) {
      lastFinger = fingerCount;
      fingerSince = now;
    }
    $('fingerStatus').textContent = fingerEnabled
      ? (fingerCount === null ? 'Show one hand' : `${fingerCount} · ${rainbowGesture?.name ?? FINGER_NAMES[fingerCount]}`) : '';

    const active = webOutputWanted();
    if (!active && (webSourceReady || motionArming || motors)) stopWebMotion();
    const settings = config();
    let songMotion = {positions: [tiltRange.center, 1500], bpm: null};
    if (playing) songMotion = plan
      ? {positions: sweepAt(plan, timing.heard, settings.amount, tiltRange), bpm: grid.bpm}
      : musicMotion.step(audio.currentTime, beat, raw, settings.amount, grid, tiltRange);
    const [songTilt, songPan] = songMotion.positions;
    const energy = Math.max(...raw);
    if (playing && !plan) {
      beatRed.update(mediaMs, Boolean(beat), beatLevel / 255, energy / 255, songMotion.bpm, energy >= 15);
    }
    const songRed = playing ? (plan ? redAt(plan, timing.heard) : beatRed.levelAt(timing.heard)) : 0;
    if (playing) songRainbow.update(mediaMs, raw, songRed > 150, dominantNote);
    const positions = [inCamera ? clamp(cameraTilt, tiltRange.min, tiltRange.max) : songTilt, songPan];
    // A missing hand falls back to the song. A confirmed fist turns the light off.
    const gestureLevel = rainbowGesture ? (fingerCount === 0 ? 0 : 255)
      : fingerCount === null ? undefined : fingerRed(fingerCount, now - fingerSince);
    if (playing) threeLeds.update(mediaMs, raw);
    if (!active) levels = [0, 0, 0];
    else if (lightingMode === 'three') levels = playing ? threeLeds.levelsAt(timing.heard) : [0, 0, 0];
    else if (lightingMode === 'rainbow') levels = rainbowGesture?.rgb ?? songRainbow.rgb();
    else levels = [gestureLevel ?? songRed, 0, 0];

    const limits = {
      min: [tiltRange.min, Math.max(1000, boardRanges?.min[1] ?? 1000)],
      max: [tiltRange.max, Math.min(2000, boardRanges?.max[1] ?? 2000)]
    };
    const deviceReady = webSourceReady && !motionArming && appliedMotionRange === requestedMotionRange();
    if (serial.connected && active && deviceReady) {
      const plannedMotion = playing && plan ? sweepAt(plan, timing.motion, settings.amount, tiltRange) : positions;
      if (inCamera) plannedMotion[0] = positions[0];
      const plannedRed = playing ? (plan ? redAt(plan, timing.light) : beatRed.levelAt(timing.light)) : 0;
      const lampLeds = devLedBoard && lightingMode === 'three'
        ? (playing ? threeLeds.levelsAt(timing.light) : [0, 0, 0]) : [gestureLevel ?? plannedRed, 0, 0];
      sendControl(now, lampLeds, plannedMotion, limits, tracked);
    }
    const fresh = serial.connected && telemetry && now - telemetryTime < 500;
    const pwm = fresh && telemetry.active ? telemetry : null;
    const boardMotion = pwm && pwm.enabled && pwm.servos.every(pulse => pulse > 0);
    const displayedPositions = positions;
    const pose = model.draw(displayedPositions, levels, {limits, tiltRange});
    $('previewSource').textContent = boardMotion ? 'Motion targets' : 'Preview';
    const strength = playing ? Math.round(clamp(beatLevel / Math.max(22, detector.average * 1.05) * 50, 0, 100)) : 0;
    $('beatLabel').textContent = songMotion.bpm ? `${Math.round(songMotion.bpm)} BPM · Beat ${strength}%`
      : playing ? 'Finding tempo…' : inCamera ? 'Camera' : 'Beat 0%';
    ['bassValue','midValue','trebleValue'].forEach((id,i)=>$(id).textContent=String(levels[i]).padStart(3,'0'));
    $('colorSwatch').style.backgroundColor = `rgb(${levels.join(',')})`;
    $('colorHex').textContent = '#' + levels.map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    $('colorRGB').textContent = `Preview RGB ${levels.join(' / ')}`;
    const reply = $('deviceOutput');
    reply.hidden = !serial.connected || (!active && !redTest && !devCentering);
    if (!reply.hidden) {
      const status = devCentering ? 'Centering servos' : redTest ? (pwm ? `Red test · Board PWM ${pwm.rgb[0]}/256` : 'Red test · Waiting for board PWM')
        : motionArming ? 'Enabling ESP32 outputs…' : pwm
        ? `Board PWM · RGB ${pwm.rgb.join(' / ')}${boardMotion ? ` · Pan ${pwm.servos[1]} µs / tilt ${pwm.servos[0]} µs` : ''}`
        : 'Waiting for board output';
      if (reply.textContent !== status) reply.textContent = status;
    }
    const displayedTilt = inCamera ? cameraTiltDegrees(displayedPositions[0]) : pose.tilt;
    $('tiltAngle').textContent=`Tilt ${displayedTilt.toFixed(1)}°`;
    $('panAngle').textContent=`Pan ${pose.pan.toFixed(1)}°`;
    const heardTime = Math.max(0, (playing ? timing.heard : mediaMs) / 1000);
    $('elapsed').textContent = clock(heardTime); if (Number.isFinite(audio.duration)) $('seek').value = String(heardTime / audio.duration * 1000);
    const {ctx, w, h} = canvasContext('waveform'), progress = Number.isFinite(audio.duration) ? heardTime / audio.duration : 0;
    const barWidth = w / wave.length;
    for (let i = 0; i < wave.length; i++) {
      const live = playing ? clamp(raw[Math.min(2,Math.floor(i/wave.length*3))]/255,0,1) : 0;
      const amount = Math.max(wave[i]||0,live);
      const height = Math.max(2, amount * h * .83); ctx.fillStyle = i / wave.length < progress ? '#eee' : live ? '#aaa' : '#666';
      ctx.fillRect(i * barWidth, (h - height) / 2, Math.max(1, barWidth - 2), height);
    }
    const spec = canvasContext('spectrum');
    for (let i = 0; i < 40; i++) {
      const bin = Math.min(frequencies?.length - 1 || 0, Math.floor(2 ** (i / 39 * 9)));
      const amount = playing ? clamp(((frequencies?.[bin] ?? -100) + 85) / 75, 0, 1) : 0;
      spec.ctx.fillStyle = `rgb(${Math.round(95 + amount * 145)},${Math.round(95 + amount * 145)},${Math.round(95 + amount * 145)})`;
      const height = Math.max(2, amount * spec.h); spec.ctx.fillRect(i * spec.w / 40, spec.h - height, Math.max(1, spec.w / 40 - 3), height);
    }
  }
    lastFrameError = '';
  } catch (error) {
    if (lastFrameError !== error.message) console.error('Lamp Studio preview frame failed:', error);
    lastFrameError = error.message;
    if (mode === 'camera' && cameraFollowing) haltCamera('Tracking error. Recenter to retry.');
  }
  requestAnimationFrame(draw);
}
renderQueue(); connectionUI(); selectTrack(0); libraryReady=restoreLibrary(); requestAnimationFrame(draw);
if (!navigator.serial&&!navigator.bluetooth) $('footerStatus').textContent = 'Preview available / open in desktop Chrome or Edge to connect USB.';
